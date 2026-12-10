import Anthropic from "@anthropic-ai/sdk";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { cliFailure } from "./serviceErrors";
import type { ToolDef } from "./types";

/**
 * The one entry point for model calls. Provider is chosen by LLM_PROVIDER:
 *   mock (default) | claude-cli | anthropic
 * Optional: LLM_MODEL overrides the model for claude-cli / anthropic.
 */

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}
export interface ToolResult {
  id: string;
  content: string;
  isError?: boolean;
}

export type Turn =
  | { role: "user"; text: string }
  // `raw` is provider-specific content replayed verbatim (needed for Anthropic thinking blocks).
  | { role: "assistant"; text: string; toolCalls: ToolCall[]; raw?: unknown }
  | { role: "tool"; results: ToolResult[] };

export interface LlmRequest {
  system: string;
  turns: Turn[];
  tools: ToolDef[]; // empty = plain text completion
  model?: string; // overrides LLM_MODEL
  speakers?: { user: string; assistant: string }; // transcript labels for claude-cli
  // One-shot request for JSON matching this schema (no tools). The reply is in `json`.
  jsonSchema?: Record<string, unknown>;
}
export interface LlmResponse {
  text: string;
  toolCalls: ToolCall[];
  raw?: unknown;
  models?: string[]; // exact model ids the provider says served this call
  json?: unknown; // set when the request had a jsonSchema
}

export type Provider = "mock" | "claude-cli" | "anthropic";

export function getProvider(): Provider {
  const p = (process.env.LLM_PROVIDER || "mock").trim().toLowerCase();
  if (p === "mock" || p === "claude-cli" || p === "anthropic") return p;
  throw new Error(`Unknown LLM_PROVIDER "${p}". Use mock, claude-cli or anthropic.`);
}

export async function callModel(req: LlmRequest): Promise<LlmResponse> {
  switch (getProvider()) {
    case "mock":
      return { ...mockCall(req), models: ["mock"] };
    case "claude-cli":
      return cliCall(req);
    case "anthropic":
      return anthropicCall(req);
  }
}

// ---------- mock ----------

let mockId = 0;

function mockCall({ turns }: LlmRequest): LlmResponse {
  const last = turns[turns.length - 1];
  if (last?.role === "tool") {
    const r = last.results[0];
    return { text: `[mock] Tool ${r?.isError ? "refused" : "succeeded"}: ${r?.content ?? ""}`, toolCalls: [] };
  }
  const text = last?.role === "user" ? last.text : "";
  const orderId = /NP-\d{5}/i.exec(text)?.[0].toUpperCase();
  const email = /[\w.+-]+@[\w-]+\.[\w.]+/.exec(text)?.[0].replace(/\.+$/, "");
  if (orderId && email) {
    return {
      text: "[mock] Let me look that up.",
      toolCalls: [{ id: `mock_${++mockId}`, name: "lookup_order", input: { order_id: orderId, email } }],
    };
  }
  return { text: "[mock] Hi! Please share your order ID (like NP-10001) and the email on the order.", toolCalls: [] };
}

// ---------- anthropic ----------

function toAnthropicMessages(turns: Turn[]): Anthropic.MessageParam[] {
  return turns.map((t): Anthropic.MessageParam => {
    if (t.role === "user") return { role: "user", content: t.text };
    if (t.role === "assistant") {
      if (t.raw) return { role: "assistant", content: t.raw as Anthropic.ContentBlockParam[] };
      return { role: "assistant", content: t.text || "(no text)" };
    }
    return {
      role: "user",
      content: t.results.map((r) => ({
        type: "tool_result" as const,
        tool_use_id: r.id,
        content: r.content,
        is_error: r.isError,
      })),
    };
  });
}

async function anthropicCall({ system, turns, tools, model, jsonSchema }: LlmRequest): Promise<LlmResponse> {
  const client = new Anthropic(); // ANTHROPIC_API_KEY, or an `ant auth login` profile
  const response = await client.messages.create({
    model: model ?? (process.env.LLM_MODEL || "claude-opus-5-5"),
    max_tokens: 16000,
    system,
    tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema })),
    messages: toAnthropicMessages(turns),
    ...(jsonSchema && { output_config: { format: { type: "json_schema" as const, schema: jsonSchema } } }),
  });
  if (jsonSchema && response.stop_reason !== "end_turn") {
    throw new Error(`No JSON result: the model stopped with "${response.stop_reason}".`);
  }
  if (response.stop_reason === "refusal") {
    return { text: "(The model declined to respond.)", toolCalls: [], raw: response.content, models: [response.model] };
  }
  let text = "";
  const toolCalls: ToolCall[] = [];
  for (const block of response.content) {
    if (block.type === "text") text += block.text;
    else if (block.type === "tool_use") {
      toolCalls.push({ id: block.id, name: block.name, input: (block.input ?? {}) as Record<string, unknown> });
    }
  }
  return { text, toolCalls, raw: response.content, models: [response.model], json: jsonSchema ? JSON.parse(text) : undefined };
}

// ---------- claude-cli ----------
// The CLI can't call our in-process tools, so it is used as a plain completion with a
// structured-output schema: the model returns {text, tool_calls}, and our loop runs the tools.

const CLI_SCHEMA = {
  type: "object",
  properties: {
    text: { type: "string", description: "What to say to the customer. Empty if you only call tools." },
    tool_calls: {
      type: "array",
      items: {
        type: "object",
        properties: { name: { type: "string" }, input_json: { type: "string", description: "JSON object of tool arguments" } },
        required: ["name", "input_json"],
      },
    },
  },
  required: ["text", "tool_calls"],
};

function renderTranscript(turns: Turn[], speakers = { user: "CUSTOMER", assistant: "AGENT" }): string {
  return turns
    .map((t) => {
      if (t.role === "user") return `${speakers.user}: ${t.text}`;
      if (t.role === "assistant") {
        const calls = t.toolCalls.map((c) => `  [called ${c.name} ${JSON.stringify(c.input)}]`).join("\n");
        return `${speakers.assistant}: ${t.text}${calls ? "\n" + calls : ""}`;
      }
      return t.results.map((r) => `TOOL RESULT${r.isError ? " (error)" : ""}: ${r.content}`).join("\n");
    })
    .join("\n\n");
}

const CLI_TIMEOUT_MS = 180_000;

function runCli(args: string[], input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    // cwd = temp dir so the CLI doesn't load this project's CLAUDE.md/AGENTS.md as context.
    const child = spawn("claude", args, { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"], timeout: CLI_TIMEOUT_MS });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`claude exited ${code}: ${cliFailure(err, out)}`))));
    child.stdin.end(input);
  });
}

async function cliCall({ system, turns, tools, model, speakers, jsonSchema }: LlmRequest): Promise<LlmResponse> {
  const structured = tools.length > 0;
  const toolDocs = JSON.stringify(tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema })));
  const fullSystem = structured
    ? `${system}\n\nYou can call these tools by listing them in tool_calls (input_json is a JSON-encoded object of arguments). ` +
      `Call tools only when needed; when you have the results you need, leave tool_calls empty and put your reply in text.\n` +
      `Tools: ${toolDocs}`
    : system;
  const args = ["-p", "--output-format", "json", "--system-prompt", fullSystem, "--tools", "", "--no-session-persistence"];
  if (structured) args.push("--json-schema", JSON.stringify(CLI_SCHEMA));
  else if (jsonSchema) args.push("--json-schema", JSON.stringify(jsonSchema));
  const chosen = model ?? process.env.LLM_MODEL;
  if (chosen) args.push("--model", chosen);

  const next = structured ? "Write the AGENT's next message." : `Write the next ${speakers?.assistant ?? "AGENT"} message. Output only the message.`;
  // A JSON request is a document to assess, not a chat to continue, so it is sent unlabelled.
  const input = jsonSchema
    ? turns.map((t) => (t.role === "user" ? t.text : "")).join("\n\n")
    : `${renderTranscript(turns, speakers)}\n\n${next}`;
  const stdout = await runCli(args, input);
  const parsed = JSON.parse(stdout) as {
    is_error?: boolean;
    result?: string;
    modelUsage?: Record<string, unknown>; // keyed by model id
    structured_output?: unknown;
  };
  if (parsed.is_error) throw new Error(`claude CLI error: ${parsed.result ?? stdout.slice(0, 300)}`);
  const models = Object.keys(parsed.modelUsage ?? {});
  if (jsonSchema) {
    if (!parsed.structured_output) throw new Error(`claude CLI returned no structured output: ${parsed.result ?? stdout.slice(0, 300)}`);
    return { text: "", toolCalls: [], models, json: parsed.structured_output };
  }
  if (!structured) return { text: (parsed.result ?? "").trim(), toolCalls: [], models };

  const out = parsed.structured_output as { text: string; tool_calls: { name: string; input_json: string }[] } | undefined;
  if (!out) throw new Error(`claude CLI returned no structured output: ${parsed.result ?? stdout.slice(0, 300)}`);

  const toolCalls = out.tool_calls.map((c): ToolCall => {
    let input: Record<string, unknown> = {};
    try {
      input = JSON.parse(c.input_json || "{}") as Record<string, unknown>;
    } catch {
      /* leave empty; the tool will reject missing fields */
    }
    return { id: `cli_${++mockId}`, name: c.name, input };
  });
  return { text: out.text, toolCalls, models };
}
