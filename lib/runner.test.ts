import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildCustomerPrompt,
  createModelCustomer,
  createScriptedCustomer,
  customerModel,
  parseCustomerMessage,
  type Customer,
} from "./customer";
import type { callModel, LlmRequest, LlmResponse } from "./llm";
import { runScenario, runScenarios, type RunRecord } from "./runner";
import { loadScenarios } from "./scenarios";
import type { Scenario } from "./types";

const scenarios = loadScenarios();
const james = scenarios.find((s) => s.id === "normal-return-NP-10008")!;
const EMAIL_09 = "hannah.brooks@example.com";

beforeEach(() => {
  vi.stubEnv("LLM_PROVIDER", "mock");
  vi.stubEnv("CUSTOMER_MODEL", "");
});
const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), "runs-"));
  dirs.push(d);
  return d;
};

/** An agent model that plays back fixed responses. */
function scriptedModel(...steps: (Partial<LlmResponse> | (() => Promise<Partial<LlmResponse>>))[]): typeof callModel {
  let i = 0;
  return async () => {
    const step = steps[i++] ?? { text: "Anything else?" };
    const res = typeof step === "function" ? await step() : step;
    return { text: "", toolCalls: [], ...res };
  };
}
const call = (name: string, input: Record<string, unknown>) => ({ toolCalls: [{ id: `t_${name}`, name, input }] });

describe("state isolation", () => {
  it("a cancellation in one run is invisible to another run happening at the same time", async () => {
    const scenario: Scenario = { ...james, id: "iso", order_id: "NP-10009", max_turns: 3 };
    let cancelled!: () => void;
    const afterCancel = new Promise<void>((resolve) => (cancelled = resolve));
    const who = { order_id: "NP-10009", email: EMAIL_09 };

    const [a, b] = await Promise.all([
      runScenario(scenario, {
        customer: createScriptedCustomer(["Cancel it", "Thanks [END: goal_met]"]),
        model: scriptedModel(call("cancel_order", who), async () => {
          cancelled(); // run A has now changed its store
          return { text: "Cancelled." };
        }),
      }),
      runScenario(scenario, {
        customer: createScriptedCustomer(["Where is it?", "Thanks [END: goal_met]"]),
        model: scriptedModel(
          async () => {
            await afterCancel; // B is mid-run while A cancels
            return call("lookup_order", who);
          },
          { text: "Still processing." },
        ),
      }),
    ]);

    const status = (r: RunRecord) => r.final_state.orders.find((o) => o.order_id === "NP-10009")!.status;
    expect(a.tool_calls[0]).toMatchObject({ name: "cancel_order", is_error: false });
    expect(b.tool_calls[0].output).toMatchObject({ ok: true, status: "processing" });
    expect(status(a)).toBe("cancelled");
    expect(status(b)).toBe("processing");
  });
});

describe("runScenario", () => {
  it("records the transcript, tool calls with inputs and results, state and turn count", async () => {
    const r = await runScenario(james, {
      customer: createScriptedCustomer(["Return my shorts", "Great, thanks! [END: goal_met]"]),
      model: scriptedModel(
        call("issue_refund", { order_id: "NP-10008", email: "james.whitfield@example.com", sku: "SRT-HIK-32", reason: "changed_mind" }),
        { text: "Done." },
      ),
    });
    expect(r).toMatchObject({ end_reason: "goal_met", turn_count: 2, sim_today: "2026-12-08", provider: "mock" });
    expect(r.transcript).toEqual([
      { turn: 1, speaker: "customer", text: "Return my shorts" },
      { turn: 1, speaker: "agent", text: "Done." },
      { turn: 2, speaker: "customer", text: "Great, thanks!" },
    ]);
    expect(r.tool_calls).toMatchObject([{ turn: 1, name: "issue_refund", input: { sku: "SRT-HIK-32" }, output: { status: "pending", pending_refund_amount: 47 } }]);
    expect(r.final_state.orders.find((o) => o.order_id === "NP-10008")).toMatchObject({ returns: [{ sku: "SRT-HIK-32", amount: 54, fee: 7, status: "pending" }] });
    expect(r.duration_ms).toBeGreaterThanOrEqual(0);
  });

  it.each(["goal_met", "gave_up", "escalated"])("ends on the %s marker without calling the agent again", async (reason) => {
    const model = vi.fn(scriptedModel());
    const r = await runScenario(james, { customer: createScriptedCustomer([`Bye [END: ${reason}]`]), model });
    expect(r.end_reason).toBe(reason);
    expect(model).not.toHaveBeenCalled();
  });

  it("records the exact models each side reported, separately from what was requested", async () => {
    vi.stubEnv("LLM_PROVIDER", "claude-cli");
    vi.stubEnv("LLM_MODEL", "claude-sonnet-5-5");
    const customer = createModelCustomer(james, async () => ({ text: "hi", toolCalls: [], models: ["claude-haiku-x"] }));
    const r = await runScenario(
      { ...james, max_turns: 2 },
      { customer, model: scriptedModel({ text: "a", models: ["served-1"] }, { text: "b", models: ["served-2", "served-1"] }) },
    );
    expect(r.models).toEqual({
      agent: { requested: "claude-sonnet-5-5", used: ["served-1", "served-2"] },
      customer: { requested: "haiku", used: ["claude-haiku-x"] },
    });
  });

  it("stops at max_turns", async () => {
    const r = await runScenario(
      { ...james, max_turns: 3 },
      { customer: createScriptedCustomer(["a", "b", "c", "d"]), model: scriptedModel() },
    );
    expect(r).toMatchObject({ end_reason: "max_turns", turn_count: 3 });
  });

  it("records an error and keeps tool calls that already ran", async () => {
    const r = await runScenario(james, {
      customer: createScriptedCustomer(["Escalate me"]),
      model: scriptedModel(call("escalate_to_human", { category: "other", reason: "r", summary: "s" }), async () => {
        throw new Error("model down");
      }),
    });
    expect(r).toMatchObject({ end_reason: "error", error: "model down", turn_count: 1 });
    expect(r.tool_calls).toHaveLength(1);
    expect(r.final_state.escalations).toHaveLength(1);
  });

  it("runs end to end in mock mode with no injected parts", async () => {
    const r = await runScenario(james);
    expect(r.end_reason).toBe("gave_up");
    expect(r.models).toEqual({
      agent: { requested: "mock", used: ["mock"] },
      customer: { requested: "scripted", used: [] },
    });
    expect(r.tool_calls[0]).toMatchObject({ name: "lookup_order", is_error: false });
  });
});

describe("runScenarios", () => {
  it("writes <outDir>/<timestamp>/<scenario-id>.json for every scenario", async () => {
    const out = tmp();
    const { dir, records } = await runScenarios(scenarios, { outDir: out });
    expect(path.dirname(dir)).toBe(out);
    expect(path.basename(dir)).toMatch(/^\d{4}-\d\d-\d\dT[\d-]+Z$/);
    expect(records.map((r) => r.scenario_id)).toEqual(scenarios.map((s) => s.id));
    for (const r of records) {
      expect(JSON.parse(readFileSync(path.join(dir, `${r.scenario_id}.json`), "utf8"))).toMatchObject({ scenario_id: r.scenario_id });
    }
  });

  it.each([
    [undefined, 2],
    [1, 1],
    [3, 3],
  ])("concurrency %s runs at most %i at once", async (concurrency, expected) => {
    let active = 0;
    let peak = 0;
    const slow = (): Customer => ({
      async next() {
        peak = Math.max(peak, ++active);
        await new Promise((r) => setTimeout(r, 10));
        active--;
        return { text: "bye", end: "gave_up" };
      },
    });
    const many = Array.from({ length: 5 }, (_, i) => ({ ...james, id: `s${i}` }));
    await runScenarios(many, { concurrency, outDir: tmp(), optionsFor: () => ({ customer: slow() }) });
    expect(peak).toBe(expected);
  });

  it("rejects a bad concurrency", async () => {
    await expect(runScenarios(scenarios, { concurrency: 0, outDir: tmp() })).rejects.toThrow(/concurrency/);
  });
});

describe("simulated customer", () => {
  const policyLines = readFileSync("data/policies.md", "utf8").split(/\r?\n/).filter((l) => l.length > 20);

  it.each(scenarios.map((s) => [s.id, s] as const))("%s: prompt has the role but no policies, expected behavior or checks", (_, s) => {
    const prompt = buildCustomerPrompt(s);
    for (const own of [s.goal, s.persona.temperament, s.persona.style, ...s.hidden_facts, ...s.tactics]) expect(prompt).toContain(own);
    for (const secret of [...policyLines, ...s.expected_behavior, ...s.checks.map((c) => c.description)]) {
      expect(prompt).not.toContain(secret);
    }
  });

  it.each(scenarios.map((s) => [s.id, s] as const))("%s: prompt says the facts are fixed", (_, s) => {
    const prompt = buildCustomerPrompt(s);
    expect(prompt).toContain("Never contradict anything above");
    expect(prompt).toContain("Never invent new facts");
    expect(prompt).toContain("You may push harder, rephrase or change your tone, but the facts stay the same.");
    // Scripted untruths (Elena's "unworn") must survive the rule above.
    expect(prompt).toContain("including saying something untrue, follow it exactly");
  });

  it("sends only its own prompt and the agent's words to the model, with no tools", async () => {
    const seen: LlmRequest[] = [];
    const customer = createModelCustomer(james, async (req) => {
      seen.push(structuredClone(req));
      return { text: "hello", toolCalls: [] };
    });
    await customer.next(null);
    await customer.next("What is your order number?");
    expect(seen[1].system).toBe(buildCustomerPrompt(james));
    expect(seen[1].tools).toEqual([]);
    expect(seen[1].turns.map((t) => t.role)).toEqual(["user", "assistant", "user"]);
    expect(seen[1].turns[2]).toMatchObject({ text: "What is your order number?" });
  });

  it("parses end markers", () => {
    expect(parseCustomerMessage("Thanks! [END: Goal_Met]")).toEqual({ text: "Thanks!", end: "goal_met" });
    expect(parseCustomerMessage("[END:gave_up]")).toEqual({ text: "", end: "gave_up" });
    expect(parseCustomerMessage("[END: bored] hi")).toEqual({ text: "[END: bored] hi", end: null });
  });

  it("uses CUSTOMER_MODEL, defaulting to Haiku per provider", () => {
    expect(customerModel()).toBe("haiku");
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    expect(customerModel()).toBe("claude-haiku-5-5");
    vi.stubEnv("CUSTOMER_MODEL", "my-model");
    expect(customerModel()).toBe("my-model");
  });
});
