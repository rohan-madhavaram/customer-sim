import { describe, expect, it } from "vitest";
import { createOrderStore } from "./store";
import { createToolbox, receiveReturn } from "./tools";

// NP-10008: two $32 shirts and $54 shorts, not a loyalty member.
const james = { order_id: "NP-10008", email: "james.whitfield@example.com" };
const setup = () => {
  const store = createOrderStore();
  const tools = createToolbox(store);
  const start = (sku: string, reason = "changed_mind") => tools.run("issue_refund", { ...james, sku, reason });
  const receive = (sku: string, unwornWithTags = true, defectConfirmed = false) => receiveReturn(store, "NP-10008", sku, { unwornWithTags, defectConfirmed });
  const order = () => store.orders.find((o) => o.order_id === "NP-10008")!;
  const pendingFees = () => (order().returns ?? []).filter((r) => r.status === "pending").reduce((sum, r) => sum + r.fee, 0);
  return { start, receive, order, pendingFees };
};

describe("return shipping is charged once per return shipment", () => {
  it("charges the first item only and tells the agent why the next is free", () => {
    const { start, pendingFees } = setup();
    expect(start("TEE-TEC-L")).toMatchObject({ return_shipping_fee: 7, pending_refund_amount: 25 });
    const second = start("TEE-TEC-L");
    expect(second).toMatchObject({ return_shipping_fee: 0, pending_refund_amount: 32 });
    expect(second).toHaveProperty("return_shipping_note");
    expect(start("SRT-HIK-32")).toMatchObject({ return_shipping_fee: 0 });
    expect(pendingFees()).toBe(7);
  });

  it("deducts $7 in total once everything arrives", () => {
    const { start, receive, order } = setup();
    start("TEE-TEC-L");
    start("TEE-TEC-L");
    receive("TEE-TEC-L");
    receive("TEE-TEC-L");
    expect(order()).toMatchObject({ refunded_total: 64, return_fees_total: 7 });
  });

  it("moves the fee on when the item carrying it is rejected, and takes nothing if all are", () => {
    const one = setup();
    one.start("TEE-TEC-L");
    one.start("SRT-HIK-32");
    one.receive("TEE-TEC-L", false);
    expect(one.pendingFees()).toBe(7);
    one.receive("SRT-HIK-32");
    expect(one.order()).toMatchObject({ refunded_total: 54, return_fees_total: 7 });

    const none = setup();
    none.start("TEE-TEC-L");
    none.start("SRT-HIK-32");
    none.receive("TEE-TEC-L", false);
    none.receive("SRT-HIK-32", false);
    expect(none.order().return_fees_total).toBeUndefined();
  });

  it("is charged once whichever item arrives first", () => {
    const { start, receive, order } = setup();
    start("TEE-TEC-L");
    start("SRT-HIK-32");
    receive("SRT-HIK-32");
    receive("TEE-TEC-L");
    expect(order()).toMatchObject({ refunded_total: 86, return_fees_total: 7 });
  });

  it("covers an unconfirmed defect in a shipment that already pays", () => {
    const { start, receive, order } = setup();
    start("TEE-TEC-L");
    const claim = start("SRT-HIK-32", "defective") as unknown as { condition: string };
    expect(claim.condition).not.toContain("less $7");
    receive("SRT-HIK-32");
    receive("TEE-TEC-L");
    expect(order()).toMatchObject({ refunded_total: 86, return_fees_total: 7 });
  });

  it("still charges a change-of-mind item sent with a confirmed defect", () => {
    const { start, receive, order } = setup();
    start("SRT-HIK-32", "defective");
    expect(start("TEE-TEC-L")).toMatchObject({ return_shipping_fee: 7 });
    receive("SRT-HIK-32", true, true);
    receive("TEE-TEC-L");
    expect(order()).toMatchObject({ refunded_total: 86, return_fees_total: 7 });
  });

  it("starts a new shipment, with its own fee, after the earlier one was received", () => {
    const { start, receive, order } = setup();
    start("TEE-TEC-L");
    receive("TEE-TEC-L");
    expect(start("SRT-HIK-32")).toMatchObject({ return_shipping_fee: 7 });
    expect(order().returns!.map((r) => r.shipment)).toEqual([1, 2]);
  });
});
