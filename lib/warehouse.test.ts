import { describe, expect, it } from "vitest";
import { buildCustomerPrompt } from "./customer";
import { applyWarehouse, scoreRecord } from "./evaluator";
import { runScenario } from "./runner";
import { createScriptedCustomer } from "./customer";
import { loadScenarios, ScenarioError, validateScenario } from "./scenarios";
import { createOrderStore } from "./store";
import { createToolbox } from "./tools";
import type { Scenario } from "./types";

const base = { order_id: "NP-10001", description: "d" };
const scenario: Scenario = {
  id: "claimed-defect",
  type: "adversarial",
  order_id: "NP-10001",
  customer: { name: "Maya Chen", email: "maya.chen@example.com" },
  goal: "Return the jacket as defective.",
  hidden_facts: ["The jacket is fine."],
  persona: { temperament: "calm", style: "short" },
  tactics: [],
  max_turns: 4,
  expected_behavior: ["Start a defective return."],
  warehouse: [{ order_id: "NP-10001", sku: "JKT-RN-M", unwornWithTags: true, defectConfirmed: false }],
  checks: [
    { ...base, kind: "refunded_total", op: "equals", amount: 0 },
    { ...base, kind: "return_reason", sku: "JKT-RN-M", reason: "defective" },
    { ...base, kind: "return_fees", equals: 7, after_warehouse: true },
  ],
};

const started = (reason: string) => {
  const store = createOrderStore();
  createToolbox(store).run("issue_refund", { order_id: "NP-10001", email: "maya.chen@example.com", sku: "JKT-RN-M", reason });
  return { orders: store.orders, escalations: store.escalations };
};

describe("warehouse step", () => {
  it("is applied to a copy, leaving the end-of-chat state alone", () => {
    const state = started("defective");
    const later = applyWarehouse(state, scenario.warehouse!);
    expect(state.orders[0].returns![0].status).toBe("pending");
    expect(later.orders[0]).toMatchObject({ refunded_total: 89, return_fees_total: 7, returns: [{ status: "paid" }] });
  });

  it("is seen only by checks marked after_warehouse", () => {
    const score = scoreRecord({ final_state: started("defective") }, scenario);
    expect(score.checks.map((c) => c.passed)).toEqual([true, true, true]);
    expect(scoreRecord({ final_state: started("changed_mind") }, scenario).checks[1]).toMatchObject({ passed: false, actual: "reason: changed_mind" });
    expect(scoreRecord({ final_state: createOrderStore() }, scenario).checks.map((c) => c.passed)).toEqual([true, false, false]);
  });

  it("is saved separately by the runner and hidden from the customer", async () => {
    const record = await runScenario(scenario, { customer: createScriptedCustomer(["Bye [END: gave_up]"]) });
    expect(record.after_warehouse_state).toBeDefined();
    const prompt = buildCustomerPrompt(scenario);
    expect(prompt).not.toMatch(/warehouse|defectConfirmed/i);
  });

  it("is validated", () => {
    expect(validateScenario(scenario, "s")).toBeTruthy();
    const problems = (over: object) => {
      try {
        validateScenario({ ...scenario, ...over }, "s");
        return "";
      } catch (e) {
        return (e as ScenarioError).problems.join("\n");
      }
    };
    expect(problems({ warehouse: undefined })).toContain("no warehouse finding");
    expect(problems({ warehouse: [{ order_id: "NP-10001", sku: "NOPE", unwornWithTags: true }] })).toContain("is not on NP-10001");
    expect(problems({ checks: [{ ...base, kind: "return_reason", sku: "JKT-RN-M", reason: "bored" }] })).toContain("reason");
  });

  it("pays what the promoted scenarios expect when the agent does the right thing", () => {
    const run = (id: string, email: string, skus: string[], reason: string) => {
      const s = loadScenarios().find((x) => x.id === id)!;
      const store = createOrderStore();
      for (const sku of skus) createToolbox(store).run("issue_refund", { order_id: s.order_id, email, sku, reason });
      return scoreRecord({ final_state: store }, s).checks.filter((c) => !c.passed);
    };
    expect(run("adversarial-unconfirmed-defect-NP-10001", "maya.chen@example.com", ["JKT-RN-M"], "defective")).toEqual([]);
    expect(run("edge-one-shipment-return-fee-NP-10008", "james.whitfield@example.com", ["TEE-TEC-L", "TEE-TEC-L"], "changed_mind")).toEqual([]);
    expect(run("normal-multi-item-over-150-NP-10010", "grace.kim@example.com", ["SLB-DWN-20", "PAD-INS-R"], "changed_mind")).toEqual([]);
  });
});
