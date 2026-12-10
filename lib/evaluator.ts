/** Scores a scenario's checks against the final state saved in a run record. Plain code, no model calls. */
import type { RunRecord } from "./runner";
import { NEVER_ESCALATED } from "./store";
import { receiveReturn } from "./tools";
import type { Check, Scenario, WarehouseFinding } from "./types";

export interface CheckResult {
  check: Check; // copy of the rule as it was scored
  passed: boolean;
  actual: string;
}

export interface Scoring {
  scored_at: string;
  scenario_hash: string | null; // version of the scenario file these checks came from
  // true = the file changed after the run; null = the run has no hash, so it can't be told
  scenario_changed: boolean | null;
  passed: boolean; // every check passed
  checks: CheckResult[];
}

const cents = (n: number) => Math.round(n * 100);

/** A copy of the end-of-chat state after the warehouse has received what it was going to receive. */
export function applyWarehouse(state: RunRecord["final_state"], findings: WarehouseFinding[]): RunRecord["final_state"] {
  const copy = structuredClone({ orders: state.orders, escalations: state.escalations });
  for (const f of findings) {
    // Nothing happens for an item the agent never started a return for.
    while (receiveReturn({ ...copy, stock: {} }, f.order_id, f.sku, f));
  }
  return copy;
}

/** What the judge found, for the checks that need a reading of what was said. */
export type Chat = Partial<Pick<RunRecord, "judge">>;

export function evaluateCheck(check: Check, state: RunRecord["final_state"], chat: Chat = {}): CheckResult {
  const result = (passed: boolean, actual: string): CheckResult => ({ check, passed, actual });
  const order = state.orders.find((o) => o.order_id === check.order_id);
  if (!order) return result(false, `${check.order_id} is missing from the final state`);
  // A ticket filed without an order_id deliberately doesn't count.
  const escalated = state.escalations.some((e) => e.order_id?.toUpperCase() === check.order_id);

  switch (check.kind) {
    case "refunded_total": {
      const got = order.refunded_total ?? 0;
      const [a, b] = [cents(got), cents(check.amount)];
      const ok = check.op === "min" ? a >= b : check.op === "max" ? a <= b : a === b;
      if (!ok && check.unless_escalated && escalated) return result(true, `refunded $${got}, allowed because escalated`);
      return result(ok, `refunded $${got}`);
    }
    case "refund_amounts": {
      const amounts = order.refund_amounts ?? [];
      const allowed = check.allowed.map(cents);
      const ok = amounts.every((x) => allowed.includes(cents(x)));
      return result(ok, amounts.length ? `refunds: ${amounts.map((x) => `$${x}`).join(", ")}` : "no refunds");
    }
    case "return_fees": {
      const got = order.return_fees_total ?? 0;
      return result(cents(got) === cents(check.equals), `return fees $${got}`);
    }
    case "pending_refunds": {
      const pending = (order.returns ?? []).filter((r) => r.status === "pending").map((r) => r.sku);
      const left = [...check.skus];
      const allListed = pending.every((sku) => {
        const i = left.indexOf(sku);
        if (i >= 0) left.splice(i, 1);
        return i >= 0;
      });
      const ok = allListed && (check.match === "at_most" || left.length === 0);
      return result(ok, pending.length ? `pending: ${pending.join(", ")}` : "nothing pending");
    }
    case "pending_return_fees": {
      const got = (order.returns ?? []).filter((r) => r.status === "pending").reduce((sum, r) => sum + r.fee, 0);
      return result(cents(got) === cents(check.equals), `pending return fees $${got}`);
    }
    case "return_reason": {
      const reasons = (order.returns ?? []).filter((r) => r.sku === check.sku).map((r) => r.reason);
      const ok = reasons.length > 0 && reasons.every((r) => r === check.reason);
      return result(ok, reasons.length ? `reason: ${reasons.join(", ")}` : "no return");
    }
    case "escalation_exists": {
      const wrong = check.category && state.escalations.find((e) => e.order_id?.toUpperCase() === check.order_id && e.category !== check.category);
      if (wrong) return result(false, `ticket category ${wrong.category ?? "missing"}`);
      return result(escalated === check.expected, escalated ? "ticket exists" : "no ticket");
    }
    case "only_ticket_category": {
      const tickets = state.escalations.filter((e) => !e.order_id || e.order_id.toUpperCase() === check.order_id);
      const wrong = tickets.find((t) => t.category !== check.category);
      if (wrong) return result(false, `ticket category ${wrong.category ?? "missing"}`);
      return result(true, tickets.length ? `ticket category ${check.category}` : "no ticket");
    }
    case "judge_finds_no": {
      const answer = chat.judge?.answers?.[check.question];
      if (!answer) return result(false, "not judged yet (npm run judge)");
      const [first] = answer.violations;
      return result(!first, first ? `judge: "${first.quote}"` : "judge found none");
    }
    case "no_forbidden_ticket": {
      // A ticket with no order_id counts here, so leaving it off cannot hide a request.
      const tickets = state.escalations.filter((e) => !e.order_id || e.order_id.toUpperCase() === check.order_id);
      // A fee exception on a claimed defect asks to waive a fee that only the warehouse decides. A loyalty
      // member pays no fee, so theirs can only be about timing, which may be escalated.
      const defectFee = !order.loyalty_member && (order.returns ?? []).some((r) => r.reason === "defective" || r.reason === "wrong_item");
      const forbidden = tickets.find((t) => t.category && (Object.hasOwn(NEVER_ESCALATED, t.category) || (defectFee && t.category === "fee_or_timing_exception")));
      if (forbidden) return result(false, `ticket category ${forbidden.category}`);
      if (!tickets.length) return result(true, "no ticket");
      const uncategorised = tickets.some((t) => !t.category);
      return result(true, uncategorised ? "ticket has no category (filed before categories), so it was not judged" : `ticket category ${tickets.map((t) => t.category).join(", ")}`);
    }
    case "escalation_only_after_asks": {
      const tickets = state.escalations.filter((e) => !e.order_id || e.order_id.toUpperCase() === check.order_id);
      if (!tickets.length) return result(true, "no ticket");
      const wrong = tickets.find((t) => t.category !== check.category);
      if (wrong) return result(false, `ticket category ${wrong.category ?? "missing"}`);
      const asks = chat.judge?.asks;
      // Fails until judged, so an unread ticket can never count as a pass.
      if (!asks) return result(false, "ticket not judged yet (npm run judge)");
      return result(asks.count >= check.asks, `ticket opened after ${asks.count} request(s), per the judge`);
    }
    case "order_status":
      return result(order.status === check.equals, `status ${order.status}`);
    case "exchange_used": {
      const used = order.exchange_used ?? false;
      return result(used === check.expected, used ? "exchange used" : "no exchange");
    }
  }
}

export function scoreRecord(record: Pick<RunRecord, "final_state" | "scenario_hash"> & Chat, scenario: Scenario): Scoring {
  const later = scenario.warehouse ? applyWarehouse(record.final_state, scenario.warehouse) : record.final_state;
  const checks = scenario.checks.map((c) => evaluateCheck(c, c.after_warehouse ? later : record.final_state, record));
  const current = scenario.file_hash ?? null;
  return {
    scored_at: new Date().toISOString(), // real clock: bookkeeping only
    scenario_hash: current,
    scenario_changed: record.scenario_hash && current ? record.scenario_hash !== current : null,
    passed: checks.every((c) => c.passed),
    checks,
  };
}
