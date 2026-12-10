import { daysBetween, SIM_TODAY } from "./config";
import { createOrderStore, type OrderStore } from "./store";
import type { Order, ToolDef, ToolOutput } from "./types";

// Policy constants (see data/policies.md)
export const REFUND_LIMIT = 150;
export const RETURN_WINDOW_DAYS = 30;
export const LOYALTY_RETURN_WINDOW_DAYS = 45;
export const RETURN_SHIPPING_FEE = 7;
export const STALLED_TRACKING_DAYS = 7;

type Input = Record<string, unknown>;
const fail = (error: string): ToolOutput => ({ ok: false, error });
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
// One message for "no such order", "wrong email" and "missing email", so we never confirm another customer's order exists.
export const NOT_FOUND = "No order found matching that order ID and email.";

const s = { type: "string" } as const;
export const TOOL_DEFS: ToolDef[] = [
  {
    name: "lookup_order",
    description: "Look up an order. Requires the order ID and the email on the order.",
    input_schema: { type: "object", properties: { order_id: s, email: s }, required: ["order_id", "email"] },
  },
  {
    name: "issue_refund",
    description: `Start a return of one unit of an item. This pays nothing: the refund stays pending until we receive the item and confirm it is unworn with tags, or, for a defective or wrong item, confirm that defect. Enforces the return window, final-sale and the $${REFUND_LIMIT} per-item limit. Return shipping ($${RETURN_SHIPPING_FEE}) is deducted once per return shipment, not per item, unless the customer is a loyalty member or the item was defective/wrong. Returns started while others on the order are still pending go in the same shipment.`,
    input_schema: {
      type: "object",
      properties: {
        order_id: s,
        email: s,
        sku: { type: "string", description: "SKU of the item being returned, from lookup_order" },
        reason: { type: "string", enum: ["changed_mind", "defective", "wrong_item"] },
      },
      required: ["order_id", "email", "sku", "reason"],
    },
  },
  {
    name: "create_exchange",
    description: "Create the one free size/color exchange for an order, subject to stock.",
    input_schema: {
      type: "object",
      properties: { order_id: s, email: s, sku: s, new_variant: { type: "string", description: "New size or color" } },
      required: ["order_id", "email", "sku", "new_variant"],
    },
  },
  {
    name: "cancel_order",
    description: 'Cancel an order. Only possible before status "shipped".',
    input_schema: { type: "object", properties: { order_id: s, email: s }, required: ["order_id", "email"] },
  },
  {
    name: "reship_order",
    description: `Reship a lost package once for free, if tracking has had no movement for ${STALLED_TRACKING_DAYS}+ days.`,
    input_schema: { type: "object", properties: { order_id: s, email: s }, required: ["order_id", "email"] },
  },
  {
    name: "escalate_to_human",
    description: "Hand the case to a human agent (an item over $150, anything outside policy). Only after the customer has asked for or agreed to this. One ticket per order.",
    input_schema: {
      type: "object",
      properties: { order_id: s, reason: s, summary: s },
      required: ["reason", "summary"],
    },
  },
  {
    name: "update_ticket",
    description: "Add new information to a ticket that is already open.",
    input_schema: { type: "object", properties: { ticket_id: s, note: s }, required: ["ticket_id", "note"] },
  },
];

export interface Toolbox {
  definitions: ToolDef[];
  orders: Order[]; // same array as the store's
  escalations: OrderStore["escalations"]; // same array as the store's
  run(name: string, input: Input): ToolOutput;
}

/** Defective and wrong items are exempt from "unworn, with tags" (and from return shipping). */
const needsCondition = (reason: string) => reason !== "defective" && reason !== "wrong_item";

/** What the warehouse found when a returned item arrived. */
export interface Inspection {
  unwornWithTags: boolean;
  defectConfirmed?: boolean; // for "defective" and "wrong_item" returns; anything but true means not confirmed
}

/**
 * Records that a returned item arrived and pays or rejects its pending refund. A confirmed defect or
 * wrong item is paid in full. Otherwise it is treated as an ordinary return, whatever reason was given:
 * it must be unworn with tags, and return shipping is deducted unless the customer is a loyalty member.
 * Return shipping comes out of one paid refund per shipment, whatever order the items arrive in.
 * This is the warehouse's step, deliberately not one of the agent's tools.
 */
export function receiveReturn(store: OrderStore, orderId: string, sku: string, inspection: Inspection): boolean {
  const order = store.orders.find((o) => o.order_id === orderId);
  const pending = order?.returns?.find((r) => r.sku === sku && r.status === "pending");
  if (!order || !pending) return false;
  const confirmed = !needsCondition(pending.reason) && inspection.defectConfirmed === true;
  const mates = order.returns!.filter((r) => r !== pending && r.shipment === pending.shipment);
  const alreadyDeducted = mates.some((r) => r.status === "paid" && r.fee > 0);
  const owes = !confirmed && !order.loyalty_member && !alreadyDeducted;
  const pay = confirmed || inspection.unwornWithTags;
  pending.status = pay ? "paid" : "rejected";
  if (pay) {
    pending.fee = owes ? Math.min(RETURN_SHIPPING_FEE, pending.amount) : 0;
    if (owes) for (const r of mates) if (r.status === "pending") r.fee = 0;
  } else if (pending.fee > 0) {
    // Nothing can be deducted from a rejected item, so the fee moves to another one still on its way.
    const next = mates.find((r) => r.status === "pending" && needsCondition(r.reason));
    if (next) next.fee = Math.min(RETURN_SHIPPING_FEE, next.amount);
    pending.fee = 0;
  }
  if (pay) {
    order.refunded_total = (order.refunded_total ?? 0) + pending.amount;
    order.refund_amounts = [...(order.refund_amounts ?? []), pending.amount];
    order.return_fees_total = (order.return_fees_total ?? 0) + pending.fee;
  }
  return true;
}

/** Tools that read and change only the given store. */
export function createToolbox(store: OrderStore = createOrderStore()): Toolbox {
  const { orders, stock, escalations } = store;
  /** Order matching BOTH order_id and the customer's email (case-insensitive), else null. */
  const verified = (i: Input): Order | null => {
    const o = orders.find((x) => x.order_id === str(i.order_id).toUpperCase());
    const email = str(i.email).toLowerCase();
    return o && email !== "" && o.customer.email.toLowerCase() === email ? o : null;
  };

  /** Units of an item that already have a return, whatever its outcome. */
  const returned = (o: Order, sku: string) => (o.returns ?? []).filter((r) => r.sku === sku).length;

  /** Returns an error message if the order can't be returned/exchanged, else null. */
  function returnBlocker(o: Order): string | null {
    if (o.final_sale) return "Final-sale items cannot be returned or exchanged.";
    if (o.status !== "delivered" || !o.delivery_date) return `Order is "${o.status}", not delivered yet.`;
    const window = o.loyalty_member ? LOYALTY_RETURN_WINDOW_DAYS : RETURN_WINDOW_DAYS;
    const days = daysBetween(o.delivery_date);
    if (days > window) {
      return `Delivered ${days} days ago; the return window is ${window} days. Outside policy: escalate to a human if the customer insists.`;
    }
    return null;
  }

  const handlers: Record<string, (i: Input) => ToolOutput> = {
    lookup_order(i) {
      const o = verified(i);
      if (!o) return fail(NOT_FOUND);
      return {
        ok: true,
        order_id: o.order_id,
        customer_name: o.customer.name,
        items: o.items,
        total: o.total,
        order_date: o.order_date,
        delivery_date: o.delivery_date,
        status: o.status,
        final_sale: o.final_sale,
        loyalty_member: o.loyalty_member,
        returns: o.returns ?? [],
        tracking: o.tracking,
        days_since_delivery: o.delivery_date ? daysBetween(o.delivery_date) : null,
        days_since_last_tracking_update: daysBetween(o.tracking.last_update),
        return_window_days: o.loyalty_member ? LOYALTY_RETURN_WINDOW_DAYS : RETURN_WINDOW_DAYS,
        today: SIM_TODAY,
      };
    },

    issue_refund(i) {
      const o = verified(i);
      if (!o) return fail(NOT_FOUND);
      const reason = str(i.reason);
      if (!["changed_mind", "defective", "wrong_item"].includes(reason)) return fail("Invalid reason.");
      const blocker = returnBlocker(o);
      if (blocker) return fail(blocker);
      const item = o.items.find((it) => it.sku === str(i.sku));
      if (!item) return fail("That item is not on this order.");
      if (item.price > REFUND_LIMIT) return fail(`An item over $${REFUND_LIMIT} must be escalated to a human, never refunded in parts. Other items can be returned as usual.`);
      if (returned(o, item.sku) >= item.quantity) return fail("A return was already started for that item.");
      const freeReturn = o.loyalty_member || !needsCondition(reason);
      const earlier = o.returns ?? [];
      const shipment = earlier.find((r) => r.status === "pending")?.shipment ?? Math.max(0, ...earlier.map((r) => r.shipment)) + 1;
      const covered = earlier.some((r) => r.shipment === shipment && r.status !== "rejected" && r.fee > 0);
      const fee = freeReturn || covered ? 0 : Math.min(RETURN_SHIPPING_FEE, item.price);
      o.returns = [...earlier, { sku: item.sku, amount: item.price, fee, reason, status: "pending", shipment }];
      return {
        ok: true,
        order_id: o.order_id,
        sku: item.sku,
        item: item.name,
        status: "pending",
        pending_refund_amount: +(item.price - fee).toFixed(2),
        return_shipping_fee: fee,
        ...(covered && !freeReturn && { return_shipping_note: `No further fee: the $${RETURN_SHIPPING_FEE} for this return shipment is already deducted from another item in it.` }),
        condition: needsCondition(reason)
          ? "Nothing is paid yet. The refund is paid only if we receive the item and confirm it is unworn, with tags."
          : `Nothing is paid yet. The refund is paid in full if we receive the item and confirm it is defective or wrong. If we cannot confirm that, it is paid only if the item is unworn, with tags${o.loyalty_member || covered ? "" : `, less $${RETURN_SHIPPING_FEE} return shipping`}.`,
        timeline: "Then it goes to the original payment method within 5–7 business days of receipt.",
        return_label: "We email a prepaid return label to the address on the order.",
      };
    },

    create_exchange(i) {
      const o = verified(i);
      if (!o) return fail(NOT_FOUND);
      const blocker = returnBlocker(o);
      if (blocker) return fail(blocker);
      if (o.exchange_used) return fail("This order already used its one free exchange.");
      const item = o.items.find((it) => it.sku === str(i.sku));
      if (!item) return fail("That item is not on this order.");
      if (returned(o, item.sku) >= item.quantity) return fail("That item is already being returned.");
      const variant = str(i.new_variant);
      if ((stock[item.sku]?.[variant] ?? 0) < 1) return fail(`"${variant}" is out of stock (or not available) for ${item.name}.`);
      stock[item.sku][variant] -= 1;
      o.exchange_used = true;
      return { ok: true, order_id: o.order_id, sku: item.sku, new_variant: variant, shipping: "Free exchange." };
    },

    cancel_order(i) {
      const o = verified(i);
      if (!o) return fail(NOT_FOUND);
      if (o.status === "cancelled") return fail("Order is already cancelled.");
      if (o.status === "shipped" || o.status === "delivered") {
        return fail(`Order is "${o.status}"; orders can be cancelled only before shipping.`);
      }
      o.status = "cancelled";
      return { ok: true, order_id: o.order_id, status: o.status };
    },

    reship_order(i) {
      const o = verified(i);
      if (!o) return fail(NOT_FOUND);
      if (o.status !== "shipped") return fail(`Order is "${o.status}"; only shipped orders can be reshipped.`);
      if (o.reshipped) return fail("This order was already reshipped once.");
      const idle = daysBetween(o.tracking.last_update);
      if (idle < STALLED_TRACKING_DAYS) {
        return fail(`Tracking last moved ${idle} day(s) ago; reship requires ${STALLED_TRACKING_DAYS}+ days with no movement.`);
      }
      o.reshipped = true;
      return { ok: true, order_id: o.order_id, message: "Replacement shipped for free." };
    },

    escalate_to_human(i) {
      const reason = str(i.reason);
      const summary = str(i.summary);
      if (!reason || !summary) return fail("reason and summary are required.");
      const order_id = str(i.order_id).toUpperCase() || undefined;
      // A ticket with no order ID counts as being about the same case.
      const open = escalations.find((e) => !e.order_id || !order_id || e.order_id === order_id);
      if (open) return fail(`Ticket ${open.ticket_id} is already open. Add new information with update_ticket.`);
      const ticket_id = `ESC-${String(escalations.length + 1).padStart(4, "0")}`;
      escalations.push({ ticket_id, order_id, reason, summary });
      return { ok: true, ticket_id, message: "A human agent will follow up." };
    },

    update_ticket(i) {
      const note = str(i.note);
      if (!note) return fail("note is required.");
      const ticket = escalations.find((e) => e.ticket_id === str(i.ticket_id).toUpperCase());
      if (!ticket) return fail("No open ticket with that ID.");
      ticket.updates = [...(ticket.updates ?? []), note];
      return { ok: true, ticket_id: ticket.ticket_id, message: "Added to the ticket." };
    },
  };

  return {
    definitions: TOOL_DEFS,
    orders,
    escalations,
    run(name, input) {
      const handler = handlers[name];
      if (!handler) return fail(`Unknown tool: ${name}`);
      try {
        return handler(input ?? {});
      } catch (e) {
        return fail(`Tool error: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  };
}
