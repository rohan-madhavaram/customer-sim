import data from "../data/orders.json";
import type { Order } from "./types";

/** Fresh deep copy of the mock orders, so each session/test mutates its own state. */
export function loadOrders(): Order[] {
  return structuredClone((data as unknown as { orders: Order[] }).orders);
}
