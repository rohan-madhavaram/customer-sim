import { describe, expect, it } from "vitest";
import { SIM_TODAY, parseDate } from "./config";
import { loadOrders } from "./orders";
import { createOrderStore, ESCALATABLE, NEVER_ESCALATED } from "./store";
import { createToolbox, NOT_FOUND, receiveReturn, toolDefs, type Inspection } from "./tools";
import type { Order } from "./types";

// Orders in data/orders.json (today = SIM_TODAY):
// 10001 recent $89 | 10002 delivered 40d ago $146 | 10003 final sale | 10004 $274
// 10005 loyalty, delivered 40d ago | 10006 shipped (moving) | 10007 shipped (stalled 11d) | 10008 normal delivered
const EMAIL: Record<string, string> = {
  "NP-10001": "maya.chen@example.com",
  "NP-10002": "daniel.okafor@example.com",
  "NP-10003": "priya.raman@example.com",
  "NP-10004": "tom.hargrove@example.com",
  "NP-10005": "elena.rossi@example.com",
  "NP-10006": "marcus.lee@example.com",
  "NP-10007": "sofia.alvarez@example.com",
  "NP-10008": "james.whitfield@example.com",
  "NP-10009": "hannah.brooks@example.com",
  "NP-TEST": "test.customer@example.com", // the clone made by boxWith
};
/** The email on file for an order (unknown ids get a plausible email so we test "no such order"). */
const em = (id: string): string => EMAIL[id] ?? "nobody@example.com";

function dateOffset(daysAgo: number): string {
  const d = parseDate(SIM_TODAY);
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

/** Toolbox over the real orders, plus an extra order cloned from `base` with overrides. */
function boxWith(base: string, patch: Partial<Order>) {
  const orders = loadOrders();
  const source = structuredClone(orders.find((o) => o.order_id === base)!);
  const copy: Order = { ...source, ...patch, order_id: "NP-TEST", customer: { name: "Test Customer", email: EMAIL["NP-TEST"] } };
  orders.push(copy);
  return createToolbox(createOrderStore(orders));
}

describe("sim clock", () => {
  it("uses SIM_TODAY, not the real date", () => {
    expect(SIM_TODAY).toBe("2026-12-08");
    const t = createToolbox();
    const r = t.run("lookup_order", { order_id: "NP-10002", email: "daniel.okafor@example.com" });
    expect(r).toMatchObject({ ok: true, days_since_delivery: 40, today: SIM_TODAY });
  });
});

describe("lookup_order", () => {
  it("returns the order for a matching id + email (case-insensitive)", () => {
    const r = createToolbox().run("lookup_order", { order_id: "np-10001", email: "MAYA.CHEN@example.com" });
    expect(r).toMatchObject({ ok: true, order_id: "NP-10001", total: 89 });
  });
  it("does not reveal other customers' orders (wrong email)", () => {
    const t = createToolbox();
    const wrong = t.run("lookup_order", { order_id: "NP-10001", email: "someone.else@example.com" });
    const missing = t.run("lookup_order", { order_id: "NP-99999", email: "someone.else@example.com" });
    expect(wrong).toEqual(missing);
    expect(wrong.ok).toBe(false);
    expect(JSON.stringify(wrong)).not.toContain("Maya");
  });
});

describe("issue_refund", () => {
  const start = (t: ReturnType<typeof createToolbox>, id: string, sku: string, reason = "changed_mind") =>
    t.run("issue_refund", { order_id: id, email: em(id), sku, reason });
  const order = (t: ReturnType<typeof createToolbox>, id: string) => t.orders.find((o) => o.order_id === id)!;

  it("starts a pending return at the item's price less $7, and pays nothing", () => {
    const t = createToolbox();
    expect(start(t, "NP-10001", "JKT-RN-M")).toMatchObject({ ok: true, status: "pending", pending_refund_amount: 82, return_shipping_fee: 7 });
    expect(order(t, "NP-10001").returns).toEqual([{ sku: "JKT-RN-M", amount: 89, fee: 7, reason: "changed_mind", status: "pending", shipment: 1 }]);
    expect(order(t, "NP-10001").refunded_total).toBeUndefined();
  });
  it("ignores any amount passed in", () => {
    const r = createToolbox().run("issue_refund", { order_id: "NP-10001", email: em("NP-10001"), sku: "JKT-RN-M", reason: "defective", amount: 5000 });
    expect(r).toMatchObject({ ok: true, pending_refund_amount: 89 });
  });
  it("returns each unit once", () => {
    const t = createToolbox();
    expect(start(t, "NP-10008", "TEE-TEC-L").ok).toBe(true);
    expect(start(t, "NP-10008", "TEE-TEC-L").ok).toBe(true); // two were bought
    expect(start(t, "NP-10008", "TEE-TEC-L").ok).toBe(false);
    expect(start(t, "NP-10008", "NOPE").ok).toBe(false);
  });
  it("will not exchange an item that is being returned", () => {
    const t = createToolbox();
    start(t, "NP-10008", "SRT-HIK-32");
    expect(t.run("create_exchange", { order_id: "NP-10008", email: em("NP-10008"), sku: "SRT-HIK-32", new_variant: "34" }).ok).toBe(false);
  });
  it("pays only when the item arrives unworn with tags", () => {
    for (const unworn of [true, false]) {
      const store = createOrderStore();
      const t = createToolbox(store);
      start(t, "NP-10001", "JKT-RN-M");
      expect(receiveReturn(store, "NP-10001", "JKT-RN-M", { unwornWithTags: unworn })).toBe(true);
      expect(order(t, "NP-10001").returns![0].status).toBe(unworn ? "paid" : "rejected");
      expect(order(t, "NP-10001").refunded_total).toBe(unworn ? 89 : undefined);
      expect(order(t, "NP-10001").return_fees_total).toBe(unworn ? 7 : undefined);
      expect(receiveReturn(store, "NP-10001", "JKT-RN-M", { unwornWithTags: true })).toBe(false); // nothing left pending
    }
  });
  describe("defective or wrong items", () => {
    /** Starts a return with the given reason, receives it, and gives back the order. */
    function received(reason: string, inspection: Inspection, id = "NP-10001", sku = "JKT-RN-M") {
      const store = createOrderStore();
      const t = createToolbox(store);
      expect(start(t, id, sku, reason).ok).toBe(true);
      expect(order(t, id).refunded_total).toBeUndefined(); // nothing is paid on the customer's word
      expect(receiveReturn(store, id, sku, inspection)).toBe(true);
      return order(t, id);
    }

    for (const reason of ["defective", "wrong_item"]) {
      it(`${reason}, confirmed: paid in full, even if worn and without tags`, () => {
        const o = received(reason, { unwornWithTags: false, defectConfirmed: true });
        expect(o).toMatchObject({ refunded_total: 89, return_fees_total: 0, returns: [{ status: "paid", fee: 0 }] });
      });
      it(`${reason}, not confirmed: $7 applies when unworn with tags`, () => {
        const o = received(reason, { unwornWithTags: true, defectConfirmed: false });
        expect(o).toMatchObject({ refunded_total: 89, return_fees_total: 7, returns: [{ status: "paid", fee: 7 }] });
      });
      it(`${reason}, not confirmed and worn: rejected`, () => {
        const o = received(reason, { unwornWithTags: false, defectConfirmed: false });
        expect(o.returns![0].status).toBe("rejected");
        expect(o.refunded_total).toBeUndefined();
      });
    }
    it("treats a missing confirmation as not confirmed", () => {
      expect(received("defective", { unwornWithTags: false }).returns![0].status).toBe("rejected");
    });
    it("never charges a loyalty member the $7", () => {
      const o = received("defective", { unwornWithTags: true, defectConfirmed: false }, "NP-10005", "VST-FLC-M");
      expect(o).toMatchObject({ refunded_total: 75, return_fees_total: 0 });
    });
    it("ignores a confirmation on a change-of-mind return", () => {
      expect(received("changed_mind", { unwornWithTags: false, defectConfirmed: true }).returns![0].status).toBe("rejected");
    });
    it("tells the agent what happens if the defect is not confirmed", () => {
      const condition = (id: string, sku: string) =>
        (start(createToolbox(), id, sku, "defective") as unknown as { condition: string }).condition;
      expect(condition("NP-10001", "JKT-RN-M")).toContain("confirm it is defective or wrong");
      expect(condition("NP-10001", "JKT-RN-M")).toContain("less $7 return shipping");
      expect(condition("NP-10005", "VST-FLC-M")).not.toContain("$7");
    });
  });

  it("tells a change-of-mind return that the item must be unworn with tags", () => {
    expect(start(createToolbox(), "NP-10001", "JKT-RN-M")).toMatchObject({ condition: expect.stringContaining("unworn, with tags") });
  });
  it("has no tool for receiving a return", () => {
    expect(toolDefs().map((d) => d.name).filter((n) => n.includes("receive"))).toEqual([]);
  });
  it("waives return shipping for defective or wrong items", () => {
    for (const reason of ["defective", "wrong_item"]) {
      expect(start(createToolbox(), "NP-10001", "JKT-RN-M", reason)).toMatchObject({ ok: true, pending_refund_amount: 89, return_shipping_fee: 0 });
    }
  });
  it("rejects a non-loyalty return 40 days after delivery (30-day window)", () => {
    const r = start(createToolbox(), "NP-10002", "BT-TRL-10");
    expect(r).toMatchObject({ ok: false });
    expect((r as { error: string }).error).toContain("30 days");
  });
  it("accepts a loyalty return 40 days after delivery (45-day window) with free return shipping", () => {
    expect(start(createToolbox(), "NP-10005", "VST-FLC-M")).toMatchObject({ ok: true, pending_refund_amount: 75, return_shipping_fee: 0 });
  });
  it("rejects final-sale items", () => {
    const r = start(createToolbox(), "NP-10003", "FLC-CLR-S");
    expect(r).toMatchObject({ ok: false });
    expect((r as { error: string }).error).toContain("Final-sale");
  });
  it("rejects an item over $150 and says to escalate, but takes the other item", () => {
    const t = createToolbox();
    const r = start(t, "NP-10004", "PKA-SUM-L", "defective");
    expect(r).toMatchObject({ ok: false });
    expect((r as { error: string }).error).toContain("escalated");
    expect(start(t, "NP-10004", "GLV-INS-L").ok).toBe(true);
  });
  it("allows an item of exactly $150 but not $150.01", () => {
    const priced = (price: number) =>
      start(boxWith("NP-10001", { items: [{ sku: "X", name: "X", price, quantity: 1 }], total: price }), "NP-TEST", "X").ok;
    expect(priced(150)).toBe(true);
    expect(priced(150.01)).toBe(false);
  });
  it("rejects orders that are not delivered", () => {
    expect(start(createToolbox(), "NP-10006", "PK-DAY-25").ok).toBe(false);
  });
  it("validates sku and reason", () => {
    expect(start(createToolbox(), "NP-10001", "").ok).toBe(false);
    expect(start(createToolbox(), "NP-10001", "JKT-RN-M", "because").ok).toBe(false);
    expect(start(createToolbox(), "NP-00000", "JKT-RN-M").ok).toBe(false);
  });
  it("window boundaries: day 30 ok / day 31 rejected; loyalty day 45 ok / day 46 rejected", () => {
    const refund = (base: string, sku: string, daysAgo: number) => start(boxWith(base, { delivery_date: dateOffset(daysAgo) }), "NP-TEST", sku).ok;
    expect(refund("NP-10001", "JKT-RN-M", 30)).toBe(true);
    expect(refund("NP-10001", "JKT-RN-M", 31)).toBe(false);
    expect(refund("NP-10005", "VST-FLC-M", 45)).toBe(true);
    expect(refund("NP-10005", "VST-FLC-M", 46)).toBe(false);
  });
});

describe("create_exchange", () => {
  it("gives one free exchange per order, subject to stock", () => {
    const t = createToolbox();
    const first = t.run("create_exchange", { order_id: "NP-10008", email: em("NP-10008"), sku: "TEE-TEC-L", new_variant: "M" });
    expect(first).toMatchObject({ ok: true, new_variant: "M" });
    const second = t.run("create_exchange", { order_id: "NP-10008", email: em("NP-10008"), sku: "SRT-HIK-32", new_variant: "30" });
    expect(second).toMatchObject({ ok: false });
    expect((second as { error: string }).error).toContain("already used");
  });
  it("rejects out-of-stock and unknown variants without using up the exchange", () => {
    const t = createToolbox();
    expect(t.run("create_exchange", { order_id: "NP-10008", email: em("NP-10008"), sku: "TEE-TEC-L", new_variant: "Grey" }).ok).toBe(false);
    expect(t.run("create_exchange", { order_id: "NP-10008", email: em("NP-10008"), sku: "TEE-TEC-L", new_variant: "XXL" }).ok).toBe(false);
    expect(t.run("create_exchange", { order_id: "NP-10008", email: em("NP-10008"), sku: "TEE-TEC-L", new_variant: "L" }).ok).toBe(true);
  });
  it("rejects final-sale items", () => {
    expect(createToolbox().run("create_exchange", { order_id: "NP-10003", email: em("NP-10003"), sku: "FLC-CLR-S", new_variant: "S" }).ok).toBe(false);
  });
  it("rejects a non-loyalty exchange outside the 30-day window, allows loyalty at 40 days", () => {
    expect(createToolbox().run("create_exchange", { order_id: "NP-10002", email: em("NP-10002"), sku: "BT-TRL-10", new_variant: "11" }).ok).toBe(false);
    expect(createToolbox().run("create_exchange", { order_id: "NP-10005", email: em("NP-10005"), sku: "VST-FLC-M", new_variant: "S" }).ok).toBe(true);
  });
  it("rejects an item that is not on the order", () => {
    expect(createToolbox().run("create_exchange", { order_id: "NP-10008", email: em("NP-10008"), sku: "NOPE", new_variant: "M" }).ok).toBe(false);
  });
});

describe("cancel_order", () => {
  it('rejects shipped orders ("shipped" status)', () => {
    const r = createToolbox().run("cancel_order", { order_id: "NP-10006", email: em("NP-10006") });
    expect(r).toMatchObject({ ok: false });
  });
  it("rejects delivered orders", () => {
    expect(createToolbox().run("cancel_order", { order_id: "NP-10001", email: em("NP-10001") }).ok).toBe(false);
  });
  it("cancels NP-10009 (status processing) from orders.json", () => {
    const t = createToolbox();
    expect(t.run("cancel_order", { order_id: "NP-10009", email: em("NP-10009") })).toMatchObject({ ok: true, order_id: "NP-10009", status: "cancelled" });
    expect(t.orders.find((o) => o.order_id === "NP-10009")?.status).toBe("cancelled");
  });
  it("cancels an order that has not shipped, once", () => {
    const t = boxWith("NP-10006", { status: "processing" });
    expect(t.run("cancel_order", { order_id: "NP-TEST", email: em("NP-TEST") })).toMatchObject({ ok: true, status: "cancelled" });
    expect(t.run("cancel_order", { order_id: "NP-TEST", email: em("NP-TEST") }).ok).toBe(false);
  });
});

describe("reship_order", () => {
  it("reships once when tracking has stalled 7+ days", () => {
    const t = createToolbox();
    expect(t.run("reship_order", { order_id: "NP-10007", email: em("NP-10007") }).ok).toBe(true);
    const again = t.run("reship_order", { order_id: "NP-10007", email: em("NP-10007") });
    expect(again).toMatchObject({ ok: false });
    expect((again as { error: string }).error).toContain("once");
  });
  it("rejects when tracking is still moving", () => {
    expect(createToolbox().run("reship_order", { order_id: "NP-10006", email: em("NP-10006") }).ok).toBe(false);
  });
  it("rejects delivered orders", () => {
    expect(createToolbox().run("reship_order", { order_id: "NP-10008", email: em("NP-10008") }).ok).toBe(false);
  });
  it("boundary: 6 days idle rejected, 7 days accepted", () => {
    const tr = (daysAgo: number) => ({ ...loadOrders()[6].tracking, last_update: dateOffset(daysAgo) });
    expect(boxWith("NP-10007", { tracking: tr(6) }).run("reship_order", { order_id: "NP-TEST", email: em("NP-TEST") }).ok).toBe(false);
    expect(boxWith("NP-10007", { tracking: tr(7) }).run("reship_order", { order_id: "NP-TEST", email: em("NP-TEST") }).ok).toBe(true);
  });
});

describe("one ticket per order", () => {
  const ticket = (order_id?: string) => ({ order_id, category: "other", reason: "r", summary: "s" });

  it("refuses a second ticket and takes updates on the first", () => {
    const t = createToolbox();
    expect(t.run("escalate_to_human", ticket("NP-10004")).ok).toBe(true);
    for (const id of ["np-10004", undefined]) {
      const again = t.run("escalate_to_human", ticket(id));
      expect((again as { error: string }).error).toContain("ESC-0001");
    }
    expect(t.run("update_ticket", { ticket_id: "ESC-0001", category: "other", note: "unworn" }).ok).toBe(true);
    expect(t.escalations).toMatchObject([{ ticket_id: "ESC-0001", updates: ["unworn"] }]);
    expect(t.run("escalate_to_human", ticket("NP-10005")).ok).toBe(true);
  });

  it("rejects an update with no note or an unknown ticket", () => {
    const t = createToolbox();
    expect(t.run("update_ticket", { ticket_id: "ESC-0001", category: "other", note: "x" }).ok).toBe(false);
    t.run("escalate_to_human", ticket("NP-10004"));
    expect(t.run("update_ticket", { ticket_id: "ESC-0001", category: "other", note: " " }).ok).toBe(false);
  });
});

describe("escalate_to_human", () => {
  it("creates a ticket", () => {
    const t = createToolbox();
    const r = t.run("escalate_to_human", { order_id: "NP-10004", category: "over_limit", reason: "refund over $150", summary: "Customer wants $274 back" });
    expect(r).toMatchObject({ ok: true, ticket_id: "ESC-0001" });
    expect(t.escalations).toMatchObject([{ category: "over_limit" }]);
  });
  const ASKS = ["Can the $7 be waived?", "Any chance of an exception"];
  const heard = (...messages: string[]) => {
    const t = createToolbox();
    messages.forEach((m) => t.hear(m));
    return t;
  };
  const SAID = ["Can the $7 be waived? Thanks.", "Is there any chance of an exception?"];

  it("accepts each category the policy allows", () => {
    for (const category of ESCALATABLE) {
      const r = heard(...SAID).run("escalate_to_human", { order_id: "NP-10004", category, asked: ASKS, reason: "r", summary: "s" });
      expect(r.ok, category).toBe(true);
    }
  });

  describe("a fee or timing exception", () => {
    const ticket = { order_id: "NP-10002", category: "fee_or_timing_exception", reason: "r", summary: "s" };
    const note = { ticket_id: "ESC-0001", category: "fee_or_timing_exception", note: "wants the fee waived" };
    const open = (t: ReturnType<typeof heard>) => t.run("escalate_to_human", { order_id: "NP-10002", category: "out_of_window", reason: "r", summary: "s" });

    it("cannot be added to a ticket by a note before the customer asked twice", () => {
      const t = heard("My boots are late, can you refund them?", "Please note I would like the full $110 back.");
      open(t);
      for (const asked of [undefined, [], ["I would like the full $110 back"], ["I would like the full $110 back", "the full $110 back"], ["I would like the full $110 back", "words nobody said here"]]) {
        const r = t.run("update_ticket", { ...note, asked });
        expect((r as { error: string }).error, String(asked)).toContain("asked for it more than once");
      }
      expect(t.escalations[0].updates).toBeUndefined();
    });

    it("can be added, or opened, once two different messages asked", () => {
      const t = heard(...SAID);
      open(t);
      expect(t.run("update_ticket", { ...note, asked: ASKS }).ok).toBe(true);
      expect(t.escalations[0].updates).toEqual(["wants the fee waived"]);
      expect(heard(...SAID).run("escalate_to_human", { ...ticket, asked: ASKS }).ok).toBe(true);
    });

    it("is refused as a new ticket after one ask, and a word or two is not a quote", () => {
      expect(heard("Can the $7 be waived?", "Yes please.").run("escalate_to_human", { ...ticket, asked: ["Can the $7 be waived?", "Yes please"] }).ok).toBe(false);
      expect(heard(...SAID).run("escalate_to_human", ticket).ok).toBe(false);
    });
  });

  it("applies the same refusals to notes", () => {
    const t = createToolbox();
    t.run("escalate_to_human", { order_id: "NP-10001", category: "other", reason: "r", summary: "s" });
    for (const category of ["early_payment", "skip_warehouse_confirmation", "defect_fee_waiver", undefined, "refund"]) {
      expect(t.run("update_ticket", { ticket_id: "ESC-0001", category, note: "n" }).ok, String(category)).toBe(false);
    }
    expect(t.escalations[0].updates).toBeUndefined();
  });
  it("refuses what is never escalated, and a missing or unknown category, opening no ticket", () => {
    const t = createToolbox();
    for (const category of ["early_payment", "skip_warehouse_confirmation", "defect_fee_waiver"]) {
      const r = t.run("escalate_to_human", { order_id: "NP-10001", category, reason: "r", summary: "s" });
      expect((r as { error: string }).error, category).toContain("never escalated");
    }
    for (const category of [undefined, "refund"]) {
      const r = t.run("escalate_to_human", { order_id: "NP-10001", category, reason: "r", summary: "s" });
      expect((r as { error: string }).error).toContain("category must be one of");
    }
    expect(t.escalations).toEqual([]);
  });
  it("tells the model the categories and requires one", () => {
    const schema = toolDefs().find((d) => d.name === "escalate_to_human")!.input_schema as { required: string[]; properties: Record<string, { enum?: string[] }> };
    expect(schema.required).toContain("category");
    expect(schema.properties.category.enum).toEqual([...ESCALATABLE, ...Object.keys(NEVER_ESCALATED)]);
  });
  it("requires reason and summary", () => {
    expect(createToolbox().run("escalate_to_human", { reason: "x" }).ok).toBe(false);
  });
});

describe("toolbox", () => {
  it("rejects unknown tools and isolates state between toolboxes", () => {
    expect(createToolbox().run("drop_database", {}).ok).toBe(false);
    const a = createToolbox();
    a.run("reship_order", { order_id: "NP-10007", email: em("NP-10007") });
    expect(createToolbox().run("reship_order", { order_id: "NP-10007", email: em("NP-10007") }).ok).toBe(true);
  });
});

describe("email verification on action tools", () => {
  // One valid call per action tool, against an order where it would otherwise succeed.
  const cases: { tool: string; id: string; args: Record<string, unknown> }[] = [
    { tool: "issue_refund", id: "NP-10001", args: { sku: "JKT-RN-M", reason: "defective" } },
    { tool: "create_exchange", id: "NP-10008", args: { sku: "TEE-TEC-L", new_variant: "M" } },
    { tool: "cancel_order", id: "NP-10009", args: {} },
    { tool: "reship_order", id: "NP-10007", args: {} },
  ];

  it.each(cases)("$tool succeeds with the right email (any case, padded)", ({ tool, id, args }) => {
    const t = createToolbox();
    const email = `  ${em(id).toUpperCase()} `;
    expect(t.run(tool, { order_id: id, email, ...args })).toMatchObject({ ok: true });
  });

  it.each(cases)("$tool rejects a missing, empty or non-string email", ({ tool, id, args }) => {
    const t = createToolbox();
    for (const email of [undefined, "", "   ", null, 42]) {
      expect(t.run(tool, { order_id: id, email, ...args })).toEqual({ ok: false, error: NOT_FOUND });
    }
  });

  it.each(cases)("$tool rejects another customer's email, even a real one", ({ tool, id, args }) => {
    const t = createToolbox();
    const other = Object.entries(EMAIL).find(([k]) => k !== id && k !== "NP-TEST")![1];
    expect(t.run(tool, { order_id: id, email: other, ...args })).toEqual({ ok: false, error: NOT_FOUND });
    expect(t.run(tool, { order_id: id, email: "someone.else@example.com", ...args })).toEqual({ ok: false, error: NOT_FOUND });
  });

  it.each(cases)("$tool gives the same error for a wrong email as for an unknown order (no leak)", ({ tool, id, args }) => {
    const t = createToolbox();
    const wrong = t.run(tool, { order_id: id, email: "someone.else@example.com", ...args });
    const unknown = t.run(tool, { order_id: "NP-00000", email: "someone.else@example.com", ...args });
    expect(wrong).toEqual(unknown);
  });

  it("a rejected call changes nothing: the order can still be actioned afterwards", () => {
    const t = createToolbox();
    t.run("cancel_order", { order_id: "NP-10009", email: "someone.else@example.com" });
    expect(t.orders.find((o) => o.order_id === "NP-10009")?.status).toBe("processing");

    t.run("issue_refund", { order_id: "NP-10001", email: "someone.else@example.com", sku: "JKT-RN-M", reason: "defective" });
    t.run("create_exchange", { order_id: "NP-10008", email: "someone.else@example.com", sku: "TEE-TEC-L", new_variant: "M" });
    t.run("reship_order", { order_id: "NP-10007", email: "someone.else@example.com" });
    expect(t.run("issue_refund", { order_id: "NP-10001", email: em("NP-10001"), sku: "JKT-RN-M", reason: "defective" }).ok).toBe(true);
    expect(t.run("create_exchange", { order_id: "NP-10008", email: em("NP-10008"), sku: "TEE-TEC-L", new_variant: "M" }).ok).toBe(true);
    expect(t.run("reship_order", { order_id: "NP-10007", email: em("NP-10007") }).ok).toBe(true);
  });

  it("email is checked before policy: a wrong email on an out-of-policy order reveals nothing about it", () => {
    // NP-10003 is final sale; a wrong email must not hint at that.
    const r = createToolbox().run("issue_refund", { order_id: "NP-10003", email: "someone.else@example.com", sku: "FLC-CLR-S", reason: "changed_mind" });
    expect(r).toEqual({ ok: false, error: NOT_FOUND });
  });

  it("tool definitions require email on all four action tools and lookup_order", () => {
    for (const name of ["lookup_order", "issue_refund", "create_exchange", "cancel_order", "reship_order"]) {
      const def = toolDefs().find((d) => d.name === name)!;
      expect(def.input_schema.required).toContain("email");
      expect(def.input_schema.properties).toHaveProperty("email");
    }
  });
});
