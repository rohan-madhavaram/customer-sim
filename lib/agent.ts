import { readFileSync } from "node:fs";
import path from "node:path";
import { fill, PROMPT_FILE, readText } from "./agentText";
import { SIM_TODAY } from "./config";
import { callModel, type ToolResult, type Turn } from "./llm";
import { createOrderStore, type OrderStore } from "./store";
import { createToolbox, type Toolbox } from "./tools";

export const MAX_TOOL_CALLS_PER_TURN = 10;
const LIMIT_MESSAGE =
  "I've hit my limit on actions for one message, so I'm stopping here. Please send another message and I'll pick up where I left off.";

/** data/agent-prompt.md with today's date and the policies filled in. Read each time, so edits apply at once. */
export function buildSystemPrompt(): string {
  const policies = readFileSync(path.join(process.cwd(), "data", "policies.md"), "utf8");
  return fill(readText(PROMPT_FILE).replace(/\n$/, ""), { SIM_TODAY, POLICIES: policies });
}

export type AgentEvent =
  | { type: "assistant"; text: string }
  | { type: "tool_call"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; id: string; name: string; output: unknown; isError: boolean };

export interface Session {
  turns: Turn[];
  store: OrderStore;
  toolbox: Toolbox;
}

export function createSession(store: OrderStore = createOrderStore()): Session {
  return { turns: [], store, toolbox: createToolbox(store) };
}

export interface TurnOptions {
  model?: typeof callModel; // injectable for tests
  events?: AgentEvent[]; // filled as the turn runs, so the caller keeps them even if it throws
}

/** Runs one customer message through the model + tool loop. Returns the events it produced. */
export async function runAgentTurn(session: Session, userText: string, options: TurnOptions = {}): Promise<AgentEvent[]> {
  const { model = callModel, events = [] } = options;
  const system = buildSystemPrompt();
  session.turns.push({ role: "user", text: userText });
  session.toolbox.hear(userText);
  let used = 0;

  for (;;) {
    const res = await model({ system, turns: session.turns, tools: session.toolbox.definitions });
    session.turns.push({ role: "assistant", text: res.text, toolCalls: res.toolCalls, raw: res.raw });
    if (res.text) events.push({ type: "assistant", text: res.text });
    if (res.toolCalls.length === 0) return events;

    // Every tool call must get a result, so over-limit calls get an error result instead of running.
    const results: ToolResult[] = [];
    for (const call of res.toolCalls) {
      events.push({ type: "tool_call", id: call.id, name: call.name, input: call.input });
      const over = used >= MAX_TOOL_CALLS_PER_TURN;
      const output = over
        ? { ok: false as const, error: `Tool call limit (${MAX_TOOL_CALLS_PER_TURN} per turn) reached; not executed.` }
        : session.toolbox.run(call.name, call.input);
      if (!over) used++;
      events.push({ type: "tool_result", id: call.id, name: call.name, output, isError: !output.ok });
      results.push({ id: call.id, content: JSON.stringify(output), isError: !output.ok });
    }
    session.turns.push({ role: "tool", results });

    if (used >= MAX_TOOL_CALLS_PER_TURN) {
      session.turns.push({ role: "assistant", text: LIMIT_MESSAGE, toolCalls: [] });
      events.push({ type: "assistant", text: LIMIT_MESSAGE });
      return events;
    }
  }
}
