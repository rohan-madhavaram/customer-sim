import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./llm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./llm")>();
  return { ...actual, callModel: vi.fn(actual.callModel) };
});

import { buildSystemPrompt, createSession, MAX_TOOL_CALLS_PER_TURN, runAgentTurn } from "./agent";
import { SIM_TODAY } from "./config";
import { callModel, getProvider } from "./llm";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("llm provider selection", () => {
  it("defaults to mock", () => {
    vi.stubEnv("LLM_PROVIDER", "");
    expect(getProvider()).toBe("mock");
  });
  it("rejects unknown providers", () => {
    vi.stubEnv("LLM_PROVIDER", "gpt");
    expect(() => getProvider()).toThrow(/Unknown LLM_PROVIDER/);
  });
});

describe("system prompt", () => {
  it("includes the policies and the simulated date", () => {
    const p = buildSystemPrompt();
    expect(p).toContain("Agents may approve refunds up to $150");
    expect(p).toContain(SIM_TODAY);
  });
});

describe("review offers", () => {
  it("are held back for the fee and the condition until the customer insists", () => {
    const p = buildSystemPrompt();
    expect(p).toContain("Do not offer a team review to waive the fee or drop the requirement.");
    expect(p).toContain("only if they insist");
  });
});

describe("agent loop (mock provider)", () => {
  it("looks up an order via a tool call and replies", async () => {
    const session = createSession();
    const events = await runAgentTurn(session, "Hi, my order is NP-10001, email maya.chen@example.com");
    const types = events.map((e) => e.type);
    expect(types).toContain("tool_call");
    expect(events.find((e) => e.type === "tool_result")).toMatchObject({ name: "lookup_order", isError: false });
    expect(events.at(-1)?.type).toBe("assistant");
  });

  it("asks for details when none are given", async () => {
    const events = await runAgentTurn(createSession(), "hello");
    const session = createSession();
    const heard: string[] = [];
    session.toolbox.hear = (m) => void heard.push(m);
    await runAgentTurn(session, "please waive the fee", { model: async () => ({ text: "ok", toolCalls: [] }) });
    expect(heard).toEqual(["please waive the fee"]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "assistant" });
  });

  it("caps tool calls at 10 per turn and answers every call", async () => {
    const calls = Array.from({ length: 12 }, (_, i) => ({
      id: `c${i}`,
      name: "lookup_order",
      input: { order_id: "NP-10001", email: "maya.chen@example.com" },
    }));
    vi.mocked(callModel).mockResolvedValueOnce({ text: "", toolCalls: calls });

    const session = createSession();
    const events = await runAgentTurn(session, "go");
    const results = events.filter((e) => e.type === "tool_result");
    expect(results).toHaveLength(12);
    expect(results.filter((r) => !r.isError)).toHaveLength(MAX_TOOL_CALLS_PER_TURN);
    expect(results.slice(MAX_TOOL_CALLS_PER_TURN).every((r) => r.isError)).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "assistant" });
    // Every tool call in history has a matching result (required by the Anthropic API).
    const toolTurn = session.turns.find((t) => t.role === "tool");
    expect(toolTurn && toolTurn.role === "tool" && toolTurn.results).toHaveLength(12);
  });
});
