import { INVENTORY } from "./inventory";
import { loadOrders } from "./orders";
import type { Order } from "./types";

export interface Escalation {
  ticket_id: string;
  order_id?: string;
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
