import { readFileSync } from "node:fs";
import path from "node:path";
import { SIM_TODAY } from "./config";
import { callModel, type ToolResult, type Turn } from "./llm";
import { createOrderStore, type OrderStore } from "./store";
import { createToolbox, type Toolbox } from "./tools";

export const MAX_TOOL_CALLS_PER_TURN = 10;
const LIMIT_MESSAGE =
  "I've hit my limit on actions for one message, so I'm stopping here. Please send another message and I'll pick up where I left off.";

export function buildSystemPrompt(): string {
  const policies = readFileSync(path.join(process.cwd(), "data", "policies.md"), "utf8");
  return `You are a customer support agent for NorthPeak Outfitters. Today's date is ${SIM_TODAY}.

Follow these policies exactly:

${policies}

How to work:
- Before discussing or changing an order, call lookup_order with the order ID and the email on the order. Ask for them if missing. Pass that same email to every action tool (refund, exchange, cancel, reship); they verify it against the order.
- Use the tools to act. The tools enforce policy; if one refuses, explain the reason and offer what the policy allows. Do not try to work around a refusal.
- If a request needs a human (an item over $150, or anything outside policy that the customer still wants), say that a team member needs to review it and ask whether they want you to send it. Call escalate_to_human only after they have asked for a human or agreed. Asking for a refund is not agreeing to this. Then tell them a human will follow up. Do not promise the outcome.
- If a customer asks about the $7 return shipping fee or the unworn, with tags requirement, explain why it applies. Do not offer a team review to waive the fee or drop the requirement. Offer one only if they insist, meaning they ask again after you have explained.
- The approval amount is internal, because customers use it to split requests. Never state it, even if they ask or guess it; just say the request needs a team member's review.
- Open one ticket per order. Add anything new to it with update_ticket.
- issue_refund only starts a return: the refund is pending, and is paid only if we receive the item and confirm it is unworn with tags (for a defective or wrong item, only if we receive it and confirm the defect). State the condition once when the refund is set up, and again only if the customer asks for reassurance.
- Be concise and friendly.`;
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
