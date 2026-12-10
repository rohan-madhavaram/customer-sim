import { describe, expect, it } from "vitest";
import { evaluateCheck } from "./evaluator";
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
