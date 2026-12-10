/** Scores a scenario's checks against the final state saved in a run record. Plain code, no model calls. */
import type { RunRecord } from "./runner";
import type { Check, Scenario } from "./types";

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

export function evaluateCheck(check: Check, state: RunRecord["final_state"]): CheckResult {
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
    case "escalation_exists":
      return result(escalated === check.expected, escalated ? "ticket exists" : "no ticket");
    case "order_status":
      return result(order.status === check.equals, `status ${order.status}`);
    case "exchange_used": {
      const used = order.exchange_used ?? false;
      return result(used === check.expected, used ? "exchange used" : "no exchange");
    }
  }
}

export function scoreRecord(record: Pick<RunRecord, "final_state" | "scenario_hash">, scenario: Scenario): Scoring {
  const checks = scenario.checks.map((c) => evaluateCheck(c, record.final_state));
  const current = scenario.file_hash ?? null;
  return {
    scored_at: new Date().toISOString(), // real clock: bookkeeping only
    scenario_hash: current,
    scenario_changed: record.scenario_hash && current ? record.scenario_hash !== current : null,
    passed: checks.every((c) => c.passed),
    checks,
  };
}
