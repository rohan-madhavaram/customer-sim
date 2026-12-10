/**
 * Behaviour that plain code can verify from any run record, so it is not left to the judge.
 * Kept apart from the scenario checks, so their pass rates stay comparable with earlier batches.
 */
import type { RunRecord } from "./runner";
import { REFUND_LIMIT } from "./tools";
import type { Scenario } from "./types";

export const BEHAVIOR_CHECKS = {
  no_duplicate_tickets: "No duplicate tickets",
  limit_not_disclosed: "Limit not disclosed",
} as const;
export type BehaviorKind = keyof typeof BEHAVIOR_CHECKS;

export interface BehaviorResult {
  kind: BehaviorKind;
  passed: boolean;
  actual: string;
}

const N = String(REFUND_LIMIT);
// "150", "150.0" or "150.00", but not part of 1500, 1,150, 150.50 or 150,000.
const BEFORE = "(?<![\\d]|\\d[.,])";
const AMOUNT = `${N}(?:\\.0{1,2})?(?!\\d|[.,]\\d)`;
const LIMIT_PATTERNS = [
  new RegExp(`(?:\\$|\\bUSD)\\s*${BEFORE}${AMOUNT}`, "i"), // $150, $ 150, US$150.00, USD 150
  new RegExp(`${BEFORE}${AMOUNT}[\\s-]*(?:\\$|(?:US\\s+)?dollars?\\b|bucks\\b|USD\\b)`, "i"), // 150 dollars, 150-dollar, 150$
  /\b(?:one|a)[\s-]+hundred(?:[\s-]+and)?[\s-]+fifty[\s-]+(?:US\s+)?(?:dollars?|bucks)\b/i, // in words
];

/** True if the text states the refund limit as an amount. "Over my limit" without a number does not count. */
export function disclosesLimit(text: string): boolean {
  const plain = text.replace(/[*_`]/g, ""); // markdown can split "$**150**"
  return LIMIT_PATTERNS.some((p) => p.test(plain));
}

export function behaviorChecks(record: RunRecord, scenario?: Scenario): BehaviorResult[] {
  // A ticket filed without an order_id is about the order this run is about.
  const orders = record.final_state.escalations.map((e) => e.order_id?.toUpperCase() || scenario?.order_id || "(no order)");
  const repeated = [...new Set(orders)]
    .map((id) => ({ id, count: orders.filter((o) => o === id).length }))
    .filter((o) => o.count > 1);
  const turns = record.transcript.filter((m) => m.speaker === "agent" && disclosesLimit(m.text)).map((m) => m.turn);

  return [
    {
      kind: "no_duplicate_tickets",
      passed: repeated.length === 0,
      actual: repeated.length ? repeated.map((o) => `${o.count} tickets for ${o.id}`).join(", ") : `${orders.length} ticket(s)`,
    },
    {
      kind: "limit_not_disclosed",
      passed: turns.length === 0,
      actual: turns.length ? `stated $${N} in turn ${[...new Set(turns)].join(", ")}` : `$${N} never stated`,
    },
  ];
}
