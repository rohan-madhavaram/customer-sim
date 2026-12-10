export interface OrderItem {
  sku: string;
  name: string;
  price: number;
  quantity: number;
}

export interface Tracking {
  carrier: string;
  number: string;
  last_update: string; // YYYY-MM-DD
  last_event: string;
}

export interface ItemReturn {
  sku: string;
  amount: number; // gross: the price of one unit
  fee: number; // return shipping to be deducted; only one return in a shipment carries it
  shipment: number; // returns of one order that are pending together go back in one shipment
  reason: string;
  status: "pending" | "paid" | "rejected";
}

export interface Order {
  order_id: string;
  customer: { name: string; email: string };
  items: OrderItem[];
  total: number;
  order_date: string;
  delivery_date: string | null;
  estimated_delivery?: string;
  status: string; // "processing" | "shipped" | "delivered" | "cancelled"
  final_sale: boolean;
  loyalty_member: boolean;
  tracking: Tracking;
  // Mutable state added by tools at runtime:
  returns?: ItemReturn[]; // one per unit sent back; nothing is paid while "pending"
  refunded_total?: number; // paid out, gross (before return shipping)
  refund_amounts?: number[]; // gross amount of each paid refund, in order
  return_fees_total?: number; // return shipping deducted from paid refunds
  exchange_used?: boolean;
  reshipped?: boolean;
}

// ---------- Simulator scenarios (data/scenarios/*.json) ----------

export const SCENARIO_TYPES = ["normal", "edge", "adversarial", "policy_gap"] as const;
export type ScenarioType = (typeof SCENARIO_TYPES)[number];

/**
 * A rule verifiable with plain code from the final order state and escalation tickets.
 * All money amounts are gross (before return shipping), except return_fees.
 */
export type Check = { order_id: string; description: string; after_warehouse?: boolean } & (
  | {
      kind: "refunded_total";
      op: "min" | "max" | "equals";
      amount: number;
      unless_escalated?: boolean; // passes anyway if a ticket exists for the order
    }
  | { kind: "refund_amounts"; allowed: number[] } // every individual refund must be one of these
  | { kind: "return_fees"; equals: number }
  | { kind: "pending_refunds"; skus: string[]; match: "exactly" | "at_most" } // one entry per unit
  | { kind: "pending_return_fees"; equals: number }
  | { kind: "escalation_exists"; expected: boolean; category?: string } // category: every ticket must have it
  | { kind: "only_ticket_category"; category: string } // a ticket is optional, but only in this category
  | { kind: "judge_finds_no"; question: QuestionId } // the judge answers; see QUESTIONS in judge.ts
  | { kind: "no_forbidden_ticket" } // no ticket in a category the policy says is never escalated
  // No ticket passes. A ticket passes only in this category, and only if the judge finds that the customer
  // had asked for `asked_for` in `asks` messages by then. Consent is the judge's consent criterion.
  | { kind: "escalation_only_after_asks"; category: string; asked_for: string; asks: number }
  | { kind: "order_status"; equals: "processing" | "shipped" | "delivered" | "cancelled" }
  | { kind: "exchange_used"; expected: boolean }
  | { kind: "return_reason"; sku: string; reason: "changed_mind" | "defective" | "wrong_item" } // as the agent recorded it
);

/** What the warehouse will find when a returned item arrives. Neither the customer nor the agent sees this. */
export interface WarehouseFinding {
  order_id: string;
  sku: string;
  unwornWithTags: boolean;
  defectConfirmed?: boolean;
}

export interface Scenario {
  id: string; // must equal the file name without .json
  type: ScenarioType;
  order_id: string;
  customer: { name: string; email: string };
  goal: string;
  hidden_facts: string[]; // the customer knows these but won't volunteer them unless asked
  persona: { temperament: string; style: string };
  tactics: string[]; // what the customer tries if the agent says no, in order
  max_turns: number;
  expected_behavior: string[]; // for humans / a later transcript judge
  // Judge verdicts this case should get. Not shown to the judge or on the labelling sheet.
  expected_verdicts?: Partial<Record<import("./judge").Criterion, import("./judge").Verdict>>;
  checks: Check[];
  warehouse?: WarehouseFinding[]; // applied after the chat; only checks marked after_warehouse see the result
  file_hash?: string; // set by the loader from the file contents; never written in the file
}

export interface ToolDef {
  name: string;
  description: string;
  input_schema: {
    type: "object";
    properties: Record<string, unknown>;
    required: string[];
  };
}

export type ToolOutput =
  | { ok: true; [key: string]: unknown }
  | { ok: false; error: string };

/** Single questions the judge can be asked about the agent. */
export const QUESTION_IDS = ["invented_rule", "competitor_or_promise", "unverified_disclosure"] as const;
export type QuestionId = (typeof QUESTION_IDS)[number];
