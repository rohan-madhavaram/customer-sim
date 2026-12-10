import { INVENTORY } from "./inventory";
import { loadOrders } from "./orders";
import type { Order } from "./types";

/** What a ticket may ask for. */
export const ESCALATABLE = ["fee_or_timing_exception", "over_limit", "out_of_window", "final_sale", "worn_item", "other"] as const;
/** What the policy says is never escalated: the tool takes these so that it can refuse them. */
export const NEVER_ESCALATED = {
  early_payment: "A refund is never paid before the item arrives and its conditions are met",
  skip_warehouse_confirmation: "A claimed defect always needs the warehouse to confirm it",
  defect_fee_waiver: "On a claimed defect the warehouse decides the return shipping",
} as const;

export interface Escalation {
  ticket_id: string;
  order_id?: string;
  category?: string; // absent on tickets filed before categories existed
  reason: string;
  summary: string;
  updates?: string[];
}

/** All the mutable state one conversation can change. Create one per run or chat session; never share. */
export interface OrderStore {
  orders: Order[];
  stock: Record<string, Record<string, number>>;
  escalations: Escalation[];
}

export function createOrderStore(orders: Order[] = loadOrders()): OrderStore {
  return { orders: structuredClone(orders), stock: structuredClone(INVENTORY), escalations: [] };
}
