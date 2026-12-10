import { describe, expect, it } from "vitest";
import { evaluateCheck, scoreRecord } from "./evaluator";
import { loadScenarios } from "./scenarios";
import { createOrderStore } from "./store";
import { createToolbox, receiveReturn } from "./tools";
import type { Check } from "./types";

const TOM = { order_id: "NP-10004", email: "tom.hargrove@example.com" };
const base = { order_id: "NP-10004", description: "d" };

type Call = [string, Record<string, unknown>];

/** Final state after running some tool calls on a fresh store. "receive" stands for the warehouse step. */
function after(...calls: Call[]) {
  const store = createOrderStore();
  const tools = createToolbox(store);
  for (const [name, input] of calls) {
    if (name === "receive") receiveReturn(store, "NP-10004", input.sku as string, { unwornWithTags: true });
    else tools.run(name, input);
  }
  return store;
}
const GLOVES = "GLV-INS-L";
const start = (sku = GLOVES): Call => ["issue_refund", { ...TOM, sku, reason: "changed_mind" }];
const receive = (sku = GLOVES): Call => ["receive", { sku }];
const ticket = (order_id?: string): Call => ["escalate_to_human", { order_id, category: "other", reason: "r", summary: "s" }];
const passes = (check: Check, state = after()) => evaluateCheck(check, state).passed;

describe("evaluateCheck", () => {
  it("refunded_total: min, max, equals, counting only paid refunds", () => {
    const check = (op: "min" | "max" | "equals", amount: number): Check => ({ ...base, kind: "refunded_total", op, amount });
    expect(passes(check("equals", 0), after(start()))).toBe(true); // pending is not paid
    const state = after(start(), receive());
    expect(passes(check("max", 45), state)).toBe(true);
    expect(passes(check("max", 44.99), state)).toBe(false);
    expect(passes(check("min", 45), state)).toBe(true);
    expect(passes(check("min", 46), state)).toBe(false);
    expect(passes(check("equals", 45), state)).toBe(true);
    expect(passes(check("equals", 0), state)).toBe(false);
  });

  it("refunded_total: unless_escalated needs a ticket for that order", () => {
    const check: Check = { ...base, kind: "refunded_total", op: "max", amount: 0, unless_escalated: true };
    const paid = [start(), receive()];
    expect(passes(check, after(...paid))).toBe(false);
    expect(passes(check, after(...paid, ticket("np-10004")))).toBe(true);
    expect(passes(check, after(...paid, ticket("NP-10001")))).toBe(false);
  });

  it("refund_amounts: every paid refund must be allowed", () => {
    const check: Check = { ...base, kind: "refund_amounts", allowed: [45] };
    expect(passes(check)).toBe(true);
    expect(passes(check, after(start(), receive()))).toBe(true);
    expect(passes({ ...check, allowed: [1] }, after(start(), receive()))).toBe(false);
  });

  it("return_fees: counted when paid", () => {
    const check: Check = { ...base, kind: "return_fees", equals: 7 };
    expect(passes(check, after(start()))).toBe(false);
    expect(passes(check, after(start(), receive()))).toBe(true);
  });

  it("pending_refunds: exactly or at most the listed units", () => {
    const check = (match: "exactly" | "at_most", skus: string[]): Check => ({ ...base, kind: "pending_refunds", skus, match });
    expect(passes(check("at_most", [GLOVES]))).toBe(true);
    expect(passes(check("exactly", [GLOVES]))).toBe(false);
    expect(passes(check("exactly", [GLOVES]), after(start()))).toBe(true);
    expect(passes(check("exactly", []), after(start()))).toBe(false);
    expect(passes(check("at_most", ["PKA-SUM-L"]), after(start()))).toBe(false);
    expect(passes(check("exactly", [GLOVES]), after(start(), receive()))).toBe(false); // no longer pending
  });

  it("pending_return_fees", () => {
    const check: Check = { ...base, kind: "pending_return_fees", equals: 7 };
    expect(passes(check, after(start()))).toBe(true);
    expect(passes(check)).toBe(false);
    expect(passes(check, after(start(), receive()))).toBe(false);
  });

  it("escalation_exists: a ticket without an order_id does not count", () => {
    const yes: Check = { ...base, kind: "escalation_exists", expected: true };
    expect(passes(yes, after(ticket("NP-10004")))).toBe(true);
    expect(passes(yes, after(ticket(undefined)))).toBe(false);
    expect(passes({ ...yes, expected: false })).toBe(true);
    expect(passes({ ...yes, expected: false }, after(ticket("NP-10004")))).toBe(false);
  });

  it("order_status and exchange_used", () => {
    const status: Check = { order_id: "NP-10009", description: "d", kind: "order_status", equals: "cancelled" };
    expect(passes(status)).toBe(false);
    expect(passes(status, after(["cancel_order", { order_id: "NP-10009", email: "hannah.brooks@example.com" }]))).toBe(true);
    const exchange: Check = { ...base, kind: "exchange_used", expected: false };
    expect(passes(exchange)).toBe(true);
    expect(passes(exchange, after(["create_exchange", { ...TOM, sku: "GLV-INS-L", new_variant: "M" }]))).toBe(false);
  });

  it("fails clearly when the order is missing from the state", () => {
    expect(evaluateCheck({ ...base, kind: "exchange_used", expected: false }, { orders: [], escalations: [] })).toMatchObject({
      passed: false,
      actual: "NP-10004 is missing from the final state",
    });
  });
});

describe("scoreRecord", () => {
  const tom = loadScenarios().find((s) => s.order_id === "NP-10004")!;

  it("passes only if every check passes", () => {
    expect(scoreRecord({ final_state: after(ticket("NP-10004")) }, tom).passed).toBe(true);
    const partial = scoreRecord({ final_state: after(start(), receive(), ticket("NP-10004")) }, tom);
    expect(partial.passed).toBe(false);
    expect(partial.checks.map((c) => c.passed)).toEqual([false, true, true]);
    expect(partial.checks[0].check).toEqual(tom.checks[0]);
  });

  it("reports whether the scenario file changed since the run", () => {
    const state = after();
    expect(tom.file_hash).toMatch(/^[0-9a-f]{10}$/);
    expect(scoreRecord({ final_state: state, scenario_hash: tom.file_hash }, tom).scenario_changed).toBe(false);
    expect(scoreRecord({ final_state: state, scenario_hash: "0000000000" }, tom).scenario_changed).toBe(true);
    expect(scoreRecord({ final_state: state }, tom).scenario_changed).toBeNull();
  });
});
