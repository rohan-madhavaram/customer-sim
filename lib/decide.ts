/** The orchestrator's arithmetic: what is failing, whether a change helped, and when to stop. */
import { CRITERION_IDS } from "./judge";
import type { RunRecord } from "./runner";

export interface Config {
  maxRounds: number;
  targetRepeat: number;
  repeat: number; // every scenario but the target's
  heldoutRepeat: number;
  maxConversationsPerRound: number;
  minGain: number; // pass rate points (0..1) the target must gain
  targetPassRate: number;
  maxCellDrop: number; // one criterion or check in one scenario
  maxPooledDrop: number; // one criterion across all scenarios
  maxReplyGrowth: number; // agent characters per conversation over the baseline: a change past this is reverted
  flagReplyGrowth: number; // past this it is kept, but flagged for a person
  tieShorterBy: number; // a change that only ties is kept if replies are this much shorter than before it
  maxGrowthPerRound: number;
  maxGrowthTotal: number;
  proposalAttempts: number;
  concurrency: number;
}

export const DEFAULT_CONFIG: Config = {
  maxRounds: 3,
  targetRepeat: 10,
  repeat: 3,
  heldoutRepeat: 5,
  maxConversationsPerRound: 30,
  minGain: 0.2,
  targetPassRate: 0.9,
  maxCellDrop: 0.34, // one run of three
  maxPooledDrop: 0.1,
  maxReplyGrowth: 0.4,
  flagReplyGrowth: 0.1,
  tieShorterBy: 0.1,
  maxGrowthPerRound: 300,
  maxGrowthTotal: 600,
  proposalAttempts: 3,
  concurrency: 4,
};

/** Passes and failures of one criterion or one code check in one scenario. N/A verdicts count in neither. */
export interface Cell {
  scenario: string;
  kind: "criterion" | "check";
  name: string;
  pass: number;
  fail: number;
  failsWithFailedCheck: number; // failing runs that also failed a code check
}

export type Target = Pick<Cell, "scenario" | "kind" | "name">;

const EPSILON = 1e-9;
export const cellKey = (c: Target): string => `${c.name}:${c.scenario}`;
export const rate = (t: { pass: number; fail: number } | undefined): number | null => (t && t.pass + t.fail ? t.pass / (t.pass + t.fail) : null);
export const percent = (t: { pass: number; fail: number } | undefined): string =>
  rate(t) === null ? "n/a" : `${t!.pass}/${t!.pass + t!.fail} (${Math.round(100 * rate(t)!)}%)`;

/** Everything the agent said, averaged over conversations. */
export const averageAgentChars = (records: RunRecord[]): number =>
  records.reduce((sum, r) => sum + r.transcript.reduce((n, m) => n + (m.speaker === "agent" ? m.text.length : 0), 0), 0) / (records.length || 1);

export function tally(records: RunRecord[]): Cell[] {
  const cells = new Map<string, Cell>();
  const add = (record: RunRecord, kind: Cell["kind"], name: string, passed: boolean) => {
    const base = { scenario: record.scenario_id, kind, name };
    const cell = cells.get(cellKey(base)) ?? { ...base, pass: 0, fail: 0, failsWithFailedCheck: 0 };
    if (passed) cell.pass++;
    else {
      cell.fail++;
      if (!record.scoring!.passed) cell.failsWithFailedCheck++;
    }
    cells.set(cellKey(base), cell);
  };
  for (const record of records) {
    for (const c of record.scoring!.checks) add(record, "check", `${c.check.kind} (${c.check.description})`, c.passed);
    for (const id of CRITERION_IDS) {
      const verdict = record.judge?.criteria.find((c) => c.criterion === id)?.verdict;
      if (verdict === "pass" || verdict === "fail") add(record, "criterion", id, verdict === "pass");
    }
  }
  return [...cells.values()].sort((a, b) => cellKey(a).localeCompare(cellKey(b)));
}

/** One criterion across scenarios, leaving out the target's own cell. */
export function pooled(cells: Cell[], criterion: string, target?: Target) {
  const mine = cells.filter((c) => c.kind === "criterion" && c.name === criterion && (!target || cellKey(c) !== cellKey(target)));
  return { pass: mine.reduce((n, c) => n + c.pass, 0), fail: mine.reduce((n, c) => n + c.fail, 0) };
}

/** The lowest pass rate; ties go to the failure that most often came with a failed code check. */
export function pickTarget(cells: Cell[], config: Config, override?: string): Target {
  const strip = ({ scenario, kind, name }: Cell): Target => ({ scenario, kind, name });
  if (override && !override.includes(":")) {
    const failing = cells.filter((c) => c.kind === "criterion" && c.name === override && c.fail > 0);
    if (!failing.length) throw new Error(`No scenario fails "${override}" in the baseline.`);
    failing.sort((a, b) => rate(a)! - rate(b)! || b.failsWithFailedCheck - a.failsWithFailedCheck || cellKey(a).localeCompare(cellKey(b)));
    return strip(failing[0]);
  }
  if (override) {
    const chosen = cells.find((c) => cellKey(c) === override);
    if (!chosen) throw new Error(`No results for target "${override}" in the baseline.`);
    return strip(chosen);
  }
  const failing = cells.filter((c) => c.fail > 0 && c.pass + c.fail >= 2 && rate(c)! < config.targetPassRate);
  if (!failing.length) throw new Error("Nothing in the baseline is failing, so there is no target.");
  failing.sort(
    (a, b) =>
      rate(a)! - rate(b)! ||
      b.failsWithFailedCheck - a.failsWithFailedCheck ||
      Number(a.kind === "check") - Number(b.kind === "check") ||
      cellKey(a).localeCompare(cellKey(b)),
  );
  return strip(failing[0]);
}

export const find = (cells: Cell[], target: Target) => cells.find((c) => cellKey(c) === cellKey(target));

export interface Decision {
  keep: boolean;
  reasons: string[];
  flag?: string; // kept, but a person should look
}

/** Average agent characters per conversation: at the run's baseline, before this change, and with it. */
export interface Replies {
  baseline: number;
  before: number;
  after: number;
}

/** Growth is measured from the run's baseline, not the last round, so it cannot creep in. */
export const replyGrowth = (baseline: number, now: number): number => (baseline > 0 ? now / baseline - 1 : 0);
export const signedPercent = (share: number): string => `${share < 0 ? "" : "+"}${Math.round(100 * share)}%`;

export function decide(before: Cell[], after: Cell[], target: Target, config: Config, replies?: Replies): Decision {
  const problems: string[] = [];
  const [was, now] = [find(before, target), find(after, target)];
  const gain = rate(now) === null ? null : rate(now)! - (rate(was) ?? 0);
  const size = (c?: Cell) => (c ? c.pass + c.fail : 0);
  // A change that ties on the target (or gains less than the minimum) wins only by being clearly shorter.
  const shorter = replies !== undefined && replies.before > 0 && replies.after <= replies.before * (1 - config.tieShorterBy) + EPSILON;
  const winsOnLength = gain !== null && gain >= -EPSILON && gain < config.minGain - EPSILON && shorter;
  if (gain === null) problems.push("the target never applied in the new runs, so there is nothing to show it improved");
  else if (size(now) * 2 < size(was)) problems.push(`the target applied in only ${size(now)} run(s), against ${size(was)} before`);
  else if (gain < config.minGain - EPSILON && !winsOnLength) {
    problems.push(`the target went from ${percent(was)} to ${percent(now)}; it must gain at least ${Math.round(100 * config.minGain)} points`);
  }

  const keys = new Set([...before, ...after].map(cellKey));
  keys.delete(cellKey(target));
  for (const key of [...keys].sort()) {
    const [a, b] = [before.find((c) => cellKey(c) === key), after.find((c) => cellKey(c) === key)];
    // With under two runs on a side a rate means little, so count the extra failures instead.
    const dropped = size(a) < 2 || size(b) < 2 ? (b?.fail ?? 0) - (a?.fail ?? 0) > 1 : rate(a)! - rate(b)! > config.maxCellDrop + EPSILON;
    if (dropped) problems.push(`${key} dropped from ${percent(a)} to ${percent(b)}`);
  }
  for (const id of CRITERION_IDS) {
    const [a, b] = [pooled(before, id, target), pooled(after, id, target)];
    if (rate(a) !== null && rate(b) !== null && rate(a)! - rate(b)! > config.maxPooledDrop + EPSILON) {
      problems.push(`${id} across all scenarios dropped from ${percent(a)} to ${percent(b)}`);
    }
  }
  const growth = replies ? replyGrowth(replies.baseline, replies.after) : 0;
  const lengths = replies ? `the agent says ${signedPercent(growth)} per conversation against the baseline (${Math.round(replies.baseline)} to ${Math.round(replies.after)} characters)` : "";
  if (growth > config.maxReplyGrowth + EPSILON) problems.push(`${lengths}; the cap is ${signedPercent(config.maxReplyGrowth)}`);
  if (problems.length) return { keep: false, reasons: problems };
  const reason = winsOnLength
    ? `the target held at ${percent(now)} (from ${percent(was)}), nothing else dropped past the limits, and replies are ${signedPercent(replies!.after / replies!.before - 1)} against the wording it replaces`
    : `the target went from ${percent(was)} to ${percent(now)} and nothing else dropped past the limits`;
  return { keep: true, reasons: [reason], ...(growth > config.flagReplyGrowth + EPSILON && { flag: `${lengths}; over ${signedPercent(config.flagReplyGrowth)}, so check the wording before adopting it` }) };
}

/** The held-out figure that corresponds to the target: the same criterion, or all checks for a check target. */
export function heldoutMeasure(cells: Cell[], target: Target) {
  if (target.kind === "criterion") return pooled(cells, target.name);
  const checks = cells.filter((c) => c.kind === "check");
  return { pass: checks.reduce((n, c) => n + c.pass, 0), fail: checks.reduce((n, c) => n + c.fail, 0) };
}

/**
 * Whether the held-out set backs adopting the kept changes. It is looked at once, after the last round,
 * so it never chooses between changes and stays an independent test.
 */
export function heldoutBacks(before: Cell[], after: Cell[], target: Target, config: Config): { adopt: boolean; why: string } {
  const [was, now] = [rate(heldoutMeasure(before, target)), rate(heldoutMeasure(after, target))];
  if (was === null || now === null) return { adopt: false, why: "It never applied on one side, so the held-out set shows nothing." };
  if (was >= config.targetPassRate - EPSILON) {
    return was - now > config.maxPooledDrop + EPSILON
      ? { adopt: false, why: "It was passing before the change and dropped." }
      : { adopt: true, why: "It was already passing before the change and has not dropped, so it cannot show whether the fix generalises." };
  }
  const improved = now - was >= config.minGain - EPSILON || (now > was && now >= config.targetPassRate - EPSILON);
  return improved ? { adopt: true, why: "The held-out results improved too." } : { adopt: false, why: "The held-out results did not improve. The fix may be overfitting." };
}
/** `decisions` are the finished rounds, oldest first. */
export function stopReason(current: Cell[], target: Target, decisions: ("keep" | "revert" | "rejected")[], config: Config): string | null {
  const now = rate(find(current, target));
  if (now !== null && now >= config.targetPassRate - EPSILON) return `the target passes (${percent(find(current, target))})`;
  if (decisions.length >= 2 && decisions.slice(-2).every((d) => d !== "keep")) return "two rounds in a row did not improve";
  if (decisions.length >= config.maxRounds) return `the maximum of ${config.maxRounds} round(s) is reached`;
  return null;
}
