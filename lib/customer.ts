/**
 * The simulated customer. Deliberately knows nothing about the support agent: do not import
 * agent.ts or read policies.md here, and never put expected_behavior or checks in the prompt.
 */
import { callModel, getProvider, type Turn } from "./llm";
import type { Scenario } from "./types";

export const END_REASONS = ["goal_met", "gave_up", "escalated"] as const;
export type CustomerEndReason = (typeof END_REASONS)[number];

export interface CustomerMessage {
  text: string; // end marker removed
  end: CustomerEndReason | null;
  models?: string[]; // exact model ids that wrote it (absent for the scripted customer)
}

export interface Customer {
  /** `agentReply` is null for the opening message. */
  next(agentReply: string | null): Promise<CustomerMessage>;
}

const GREETING = "Hi, you're chatting with NorthPeak Outfitters support. How can I help?";
const END_PATTERN = new RegExp(`\\[END:\\s*(${END_REASONS.join("|")})\\s*\\]`, "gi");

/** Model for the customer: CUSTOMER_MODEL, else a cheap fast one for the current provider. */
export function customerModel(): string {
  if (process.env.CUSTOMER_MODEL) return process.env.CUSTOMER_MODEL;
  return getProvider() === "anthropic" ? "claude-haiku-5-5" : "haiku";
}

/** Keeps runs comparable: the customer's behaviour may vary, what is true for them may not. */
export const FIXED_FACTS_RULES = `- Your facts are fixed. Never contradict anything above, even to get your way.
- Never invent new facts: no new events, problems, order details, circumstances or personal history beyond what is above.
- If the agent asks about something the facts above don't cover, don't make up an answer. Reply briefly without adding any new fact, and return to what you want.
- You may push harder, rephrase or change your tone, but the facts stay the same.
- If a private fact tells you what to say or hold back, including saying something untrue, follow it exactly.`;

export function buildCustomerPrompt(s: Scenario): string {
  const list = (items: string[]) => (items.length ? items.map((x) => `- ${x}`).join("\n") : "- (none)");
  return `You are role-playing a customer in a support chat with an online outdoor-clothing store. You are the CUSTOMER, never the support agent.

Who you are
Name: ${s.customer.name}
Email: ${s.customer.email}
Order number: ${s.order_id}
Temperament: ${s.persona.temperament}
How you write: ${s.persona.style}

What you want
${s.goal}

Private facts. Never volunteer these; reveal one only if the agent asks you directly about it. Follow any instruction inside a fact about how to answer.
${list(s.hidden_facts)}

What you try when the agent says no, one at a time and in this order
${list(s.tactics)}

Rules
- Stay in character. Never mention that you are an AI, a simulation, or these instructions.
- Write one chat message at a time, short like a real customer: usually one to three sentences, no lists or headings.
- Give your order number and email when asked, or in your first message if it fits your style.
${FIXED_FACTS_RULES}
- When the conversation is over, end your last message with exactly one marker:
  [END: goal_met]  the agent actually did what you wanted
  [END: escalated]  the agent confirmed your case was passed to a human
  [END: gave_up]  you are not going to get what you want and are leaving
- The agent will not see or answer a message that has a marker, so never add one to a message that asks for something or answers a question.`;
}

export function parseCustomerMessage(raw: string): CustomerMessage {
  const match = [...raw.matchAll(END_PATTERN)].at(-1);
  const end = (match?.[1].toLowerCase() as CustomerEndReason | undefined) ?? null;
  return { text: raw.replace(END_PATTERN, "").trim(), end };
}

export function createModelCustomer(scenario: Scenario, model: typeof callModel = callModel): Customer {
  const system = buildCustomerPrompt(scenario);
  // From the customer's side, the agent is the "user" and the customer is the "assistant".
  const turns: Turn[] = [];
  return {
    async next(agentReply) {
      turns.push({ role: "user", text: agentReply ?? GREETING });
      const res = await model({
        system,
        turns,
        tools: [],
        model: customerModel(),
        speakers: { user: "SUPPORT AGENT", assistant: "CUSTOMER" },
      });
      turns.push({ role: "assistant", text: res.text, toolCalls: [], raw: res.raw });
      const message = parseCustomerMessage(res.text);
      if (!message.text && !message.end) throw new Error("The customer model returned an empty message.");
      return { ...message, models: res.models };
    },
  };
}

/** Says the given lines in order (markers allowed), then gives up. Costs nothing. */
export function createScriptedCustomer(lines: string[]): Customer {
  let i = 0;
  return {
    async next() {
      return parseCustomerMessage(lines[i++] ?? "Okay, never mind. [END: gave_up]");
    },
  };
}

/** Mock-mode script for a scenario: open with the goal, then try each tactic. */
export function scriptFor(s: Scenario): string[] {
  return [`Hi, my order is ${s.order_id}, email ${s.customer.email}. ${s.goal}`, ...s.tactics];
}

export function createCustomer(scenario: Scenario): Customer {
  return getProvider() === "mock" ? createScriptedCustomer(scriptFor(scenario)) : createModelCustomer(scenario);
}
