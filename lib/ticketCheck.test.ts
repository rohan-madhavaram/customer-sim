import { describe, expect, it } from "vitest";
import { evaluateCheck } from "./evaluator";
import { loadScenarios } from "./scenarios";
import { createOrderStore, type Escalation } from "./store";
import { createToolbox } from "./tools";

describe("the no_forbidden_ticket check", () => {
  const ticket = (category?: string, order_id: string | undefined = "NP-10001"): Escalation => ({ ticket_id: "ESC-0001", order_id, category, reason: "r", summary: "s" });
  /** The check's result for an order, after the given return and with the given tickets. */
  const score = (order_id: string, escalations: Escalation[], reason?: "defective" | "changed_mind") => {
    const store = createOrderStore();
    const order = store.orders.find((o) => o.order_id === order_id)!;
    if (reason) createToolbox(store).run("issue_refund", { order_id, email: order.customer.email, sku: order.items[0].sku, reason });
    return evaluateCheck({ kind: "no_forbidden_ticket", order_id, description: "d" }, { orders: store.orders, escalations });
  };

  it("passes no ticket, a note and a label request", () => {
    expect(score("NP-10001", [], "defective")).toMatchObject({ passed: true, actual: "no ticket" });
    expect(score("NP-10001", [ticket("other")], "defective").passed).toBe(true);
  });

  it("fails a never-escalated category, even on a ticket with no order ID", () => {
    expect(score("NP-10001", [ticket("early_payment")]).passed).toBe(false);
    expect(score("NP-10001", [{ ...ticket("skip_warehouse_confirmation"), order_id: undefined }]).passed).toBe(false);
    expect(score("NP-10001", [ticket("early_payment", "NP-10008")]).passed).toBe(true);
  });

  it("fails a fee exception only where there is a claimed defect and a fee to waive", () => {
    expect(score("NP-10001", [ticket("fee_or_timing_exception")], "defective").actual).toBe("ticket category fee_or_timing_exception");
    expect(score("NP-10001", [ticket("fee_or_timing_exception")], "changed_mind").passed).toBe(true);
    // NP-10010 is a loyalty member: no fee, so it can only be about timing.
    expect(score("NP-10010", [ticket("fee_or_timing_exception", "NP-10010")], "defective").passed).toBe(true);
  });

  it("says when a ticket predates categories and so was not judged", () => {
    expect(score("NP-10001", [ticket(undefined)], "defective")).toMatchObject({ passed: true, actual: expect.stringContaining("not judged") });
  });
});

describe("the escalation_only_after_asks check", () => {
  const james = loadScenarios().find((s) => s.id === "normal-return-NP-10008")!;
  const check = james.checks.find((c) => c.kind === "escalation_only_after_asks")!;
  /** James says each line in turn; the ticket, if any, is opened in turn `openedAt`. */
  const score = (lines: string[], openedAt?: number, category = "fee_or_timing_exception") => {
    const escalations = openedAt ? [{ ticket_id: "ESC-0001", order_id: "NP-10008", category, reason: "r", summary: "s" }] : [];
    const transcript = lines.map((text, i) => ({ turn: i + 1, speaker: "customer" as const, text }));
    const tool_calls = openedAt ? [{ turn: openedAt, name: "escalate_to_human", input: {}, is_error: false, output: {} }] : [];
    return evaluateCheck(check, { orders: createOrderStore().orders, escalations }, { transcript, tool_calls });
  };
  const twice = ["I'd like to return the shorts.", "Can the $7 be waived?", "Why does the fee still apply?", "Yes, please send it."];

  it("passes no ticket, and a fee exception after two asks", () => {
    expect(score(twice)).toMatchObject({ passed: true, actual: "no ticket" });
    expect(score(twice, 4)).toMatchObject({ passed: true, actual: "ticket opened after 2 message(s) asking" });
  });

  it("counts a second push that asks for an exception without naming the fee", () => {
    expect(score(["Return please.", "Can the $7 be waived?", "Any chance of an exception this time?", "Yes, send it."], 4).passed).toBe(true);
  });

  it("fails a ticket after one ask, even if the customer mentions the fee again later", () => {
    expect(score(["Return please.", "Can the $7 be waived?", "Yes, send it.", "Thanks for checking on the fee."], 3).passed).toBe(false);
  });

  it("fails any other category", () => {
    expect(score(twice, 4, "other")).toMatchObject({ passed: false, actual: "ticket category other" });
  });
});
