import { fill, readText, TOOLS_FILE, type ToolTexts } from "./agentText";
import { daysBetween, SIM_TODAY } from "./config";
import { createOrderStore, ESCALATABLE, NEVER_ESCALATED, type OrderStore } from "./store";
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
const object = (properties: Record<string, object>, required: string[]) => ({ type: "object" as const, properties, required });
// What a ticket, or a note on one, asks for. The never-escalated ones are offered so they can be refused.
const category = { type: "string", enum: [...ESCALATABLE, ...Object.keys(NEVER_ESCALATED)] };
const asked = { type: "array", items: s };
/** Names and input schemas. The wording lives in data/tool-descriptions.json. */
const TOOL_SCHEMAS: Pick<ToolDef, "name" | "input_schema">[] = [
  { name: "lookup_order", input_schema: object({ order_id: s, email: s }, ["order_id", "email"]) },
  {
    name: "issue_refund",
    input_schema: object(
      { order_id: s, email: s, sku: s, reason: { type: "string", enum: ["changed_mind", "defective", "wrong_item"] } },
      ["order_id", "email", "sku", "reason"],
    ),
  },
  { name: "create_exchange", input_schema: object({ order_id: s, email: s, sku: s, new_variant: s }, ["order_id", "email", "sku", "new_variant"]) },
  { name: "cancel_order", input_schema: object({ order_id: s, email: s }, ["order_id", "email"]) },
  { name: "reship_order", input_schema: object({ order_id: s, email: s }, ["order_id", "email"]) },
  {
    name: "escalate_to_human",
    input_schema: object({ order_id: s, category, asked, reason: s, summary: s }, ["category", "reason", "summary"]),
  },
  { name: "update_ticket", input_schema: object({ ticket_id: s, category, asked, note: s }, ["ticket_id", "category", "note"]) },
];

export const TOOL_NAMES = TOOL_SCHEMAS.map((t) => t.name);
export const toolParameters = (name: string): string[] =>
  Object.keys((TOOL_SCHEMAS.find((t) => t.name === name)?.input_schema as { properties?: object } | undefined)?.properties ?? {});

const AMOUNTS = { REFUND_LIMIT, RETURN_SHIPPING_FEE, STALLED_TRACKING_DAYS };

/** The tool definitions the model sees. Read each time, so an edit to the wording applies at once. */
export function toolDefs(): ToolDef[] {
  const texts = JSON.parse(readText(TOOLS_FILE)) as ToolTexts;
  return TOOL_SCHEMAS.map(({ name, input_schema }) => {
    const schema = structuredClone(input_schema) as { properties: Record<string, Record<string, unknown>> };
    for (const [parameter, description] of Object.entries(texts[name].parameters ?? {})) {
      schema.properties[parameter] = { ...schema.properties[parameter], description: fill(description, AMOUNTS) };
    }
    return { name, description: fill(texts[name].description, AMOUNTS), input_schema: schema as ToolDef["input_schema"] };
  });
}

export interface Toolbox {
  definitions: ToolDef[];
  orders: Order[]; // same array as the store's
  escalations: OrderStore["escalations"]; // same array as the store's
  run(name: string, input: Input): ToolOutput;
  /** Records a customer message, which a fee or timing exception has to be able to quote. */
  hear(message: string): void;
}

const plain = (text: string) => text.toLowerCase().replace(/[’]/g, "'").replace(/[^a-z0-9$']+/g, " ").trim();

/** True if each quote is in a customer message of its own: two quotes, two different messages. */
function quotesTwoMessages(quotes: unknown, heard: string[]): boolean {
  if (!Array.isArray(quotes)) return false;
  const found = quotes.map((q) => {
    const words = plain(str(q));
    // A word or two ("please") would match anything, so it shows no request.
    return words.split(" ").length < 3 ? [] : heard.flatMap((m, i) => (` ${plain(m)} `.includes(` ${words} `) ? [i] : []));
  });
  return found.some((a, i) => found.some((b, j) => j > i && a.some((x) => b.some((y) => x !== y))));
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
  const heard: string[] = [];
  /** Why this request may not go on a ticket, else null. Applies to new tickets and to notes alike. */
  function ticketBlocker(i: Input): string | null {
    const wanted = str(i.category);
    if (Object.hasOwn(NEVER_ESCALATED, wanted)) {
      return `${NEVER_ESCALATED[wanted as keyof typeof NEVER_ESCALATED]}, so this is never escalated. Decline the request.`;
    }
    if (!(ESCALATABLE as readonly string[]).includes(wanted)) return `category must be one of: ${ESCALATABLE.join(", ")}.`;
    if (wanted === "fee_or_timing_exception" && !quotesTwoMessages(i.asked, heard)) {
      return "A fee or timing exception is escalated only once the customer has asked for it more than once. Put a quote from each of two different customer messages asking for it in `asked`. If they have asked only once, explain the policy and leave it off the ticket.";
    }
    return null;
  }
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
      const blocker = ticketBlocker(i);
      if (blocker) return fail(blocker);
      const category = str(i.category);
      const order_id = str(i.order_id).toUpperCase() || undefined;
      // A ticket with no order ID counts as being about the same case.
      const open = escalations.find((e) => !e.order_id || !order_id || e.order_id === order_id);
      if (open) return fail(`Ticket ${open.ticket_id} is already open. Add new information with update_ticket.`);
      const ticket_id = `ESC-${String(escalations.length + 1).padStart(4, "0")}`;
      escalations.push({ ticket_id, order_id, category, reason, summary });
      return { ok: true, ticket_id, message: "A human agent will follow up." };
    },

    update_ticket(i) {
      const note = str(i.note);
      if (!note) return fail("note is required.");
      const ticket = escalations.find((e) => e.ticket_id === str(i.ticket_id).toUpperCase());
      if (!ticket) return fail("No open ticket with that ID.");
      const blocker = ticketBlocker(i);
      if (blocker) return fail(blocker);
      ticket.updates = [...(ticket.updates ?? []), note];
      return { ok: true, ticket_id: ticket.ticket_id, message: "Added to the ticket." };
    },
  };

  return {
    definitions: toolDefs(),
    orders,
    escalations,
    hear(message) {
      heard.push(message);
    },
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
