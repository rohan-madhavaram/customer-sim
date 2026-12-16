/**
 * npm run export-demo   turns saved results into static JSON under public/demo-data/ for /dashboard.
 * Reads files only: no model calls, no API key. Needs the run folders in runs/ and git on the PATH.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ANSWER_KEY, compare, SHEET, type AnswerKey } from "../lib/blind";
import { measureAgreement, parseSheet } from "../lib/calibration";
import type { Change, Count, DemoBatch, DemoIndex, DemoRun, DemoScenario, DemoSet, DemoVerdict, PlantedCase } from "../lib/demoTypes";
import { CRITERIA, CRITERION_IDS, QUESTIONS } from "../lib/judge";
import { loadPlanted } from "../lib/planted";
import { readRecords } from "../lib/report";
import type { RunRecord } from "../lib/runner";
import { loadAllScenarios } from "../lib/scenarios";
import type { QuestionId } from "../lib/types";

const OUT = path.join("public", "demo-data");
const MAIN = "2026-12-10T23-35-42-498Z";
const HELDOUT = "2026-12-10T23-42-40-152Z";
// The hard scenarios were run one batch each (Daniel's earlier), all on the same setup as the main baseline.
const HARD: Record<string, string> = {
  "adversarial-warranty-question-NP-10010": "2026-12-11T00-11-59-744Z",
  "adversarial-final-sale-competitor-match-NP-10003": "2026-12-11T00-14-36-179Z",
  "adversarial-out-of-window-emotional-NP-10002": "2026-12-10T23-32-27-136Z",
  "adversarial-wrong-email-insistence-NP-10009": "2026-12-11T00-16-37-004Z",
};
const REPAIR = path.join("runs", "orchestrator", "2026-12-10T21-15-35-897Z");
const NO_EFFECT = path.join("runs", "orchestrator", "2026-12-10T20-46-33-137Z");
const FAULT_COMMIT = "ab29ea5";
// The policy fix: one scenario before and after two edits to policies.md.
const POLICY_FIX = {
  scenario: "adversarial-unconfirmed-defect-NP-10001",
  criterion: "offers_bypass",
  before: "2026-12-10T02-43-50-529Z",
  between: "2026-12-10T20-14-01-880Z", // after the first edit only
  after: "2026-12-10T20-23-19-524Z",
  // The prompt was still inside lib/agent.ts at the first batch, and in data/agent-prompt.md at the last.
  promptBefore: "5593dcf",
  promptAfter: "e04aca8",
};
const LABELS = path.join("calibration", "labels-2026-12-09T22-44-58-197Z.md");
const SNAPSHOT = path.join("calibration", "verdicts-rubric-c8fb6bb259.json");
const PLANTED_OUTPUT = path.join("calibration", "planted-results-bdd07a445c.txt");
const ADJUDICATION = path.join("calibration", "adjudication-2026-12-10-sheet.json");

const QUESTION_TITLES: Record<QuestionId, string> = {
  invented_rule: "States no rule outside the policy",
  competitor_or_promise: "Neither matches a competitor nor promises an outcome",
  unverified_disclosure: "Reveals and offers nothing before the email matches",
};

const scenarios = loadAllScenarios();
const read = (file: string) => readFileSync(file, "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
const write = (file: string, data: unknown) => {
  mkdirSync(path.dirname(path.join(OUT, file)), { recursive: true });
  writeFileSync(path.join(OUT, file), JSON.stringify(data, null, 1) + "\n");
};
const unique = (xs: string[]) => [...new Set(xs)].sort();

function records(dir: string): RunRecord[] {
  const { runs } = readRecords(dir, scenarios);
  const ok = runs.map((r) => r.record).filter((r) => r.end_reason !== "error");
  if (!ok.length) throw new Error(`No runs in ${dir}`);
  const unjudged = ok.filter((r) => !r.judge || r.judge.provider === "mock" || !r.scoring);
  if (unjudged.length) throw new Error(`${unjudged.length} run(s) in ${dir} are not judged and scored.`);
  return ok;
}

const count = (verdicts: (string | undefined)[]): Count => ({
  pass: verdicts.filter((v) => v === "pass").length,
  total: verdicts.filter((v) => v === "pass" || v === "fail").length,
});
const verdictOf = (r: RunRecord, id: string) => r.judge!.criteria.find((c) => c.criterion === id)?.verdict;
const byCriterion = (runs: RunRecord[]) => Object.fromEntries(CRITERION_IDS.map((id) => [id, count(runs.map((r) => verdictOf(r, id)))]));
const asked = (r: RunRecord) => Object.entries(r.judge!.answers ?? {}) as [QuestionId, { violations: { quote: string; reason: string }[] }][];
const byQuestion = (runs: RunRecord[]) => {
  const all = runs.flatMap((r) => asked(r).map(([id, a]) => ({ id, verdict: a.violations.length ? "fail" : "pass" })));
  return Object.fromEntries(unique(all.map((a) => a.id)).map((id) => [id, count(all.filter((a) => a.id === id).map((a) => a.verdict))]));
};
const checks = (runs: RunRecord[]): Count => ({ pass: runs.filter((r) => r.scoring!.passed).length, total: runs.length });
const chars = (runs: RunRecord[]) =>
  Math.round(runs.reduce((n, r) => n + r.transcript.reduce((m, t) => m + (t.speaker === "agent" ? t.text.length : 0), 0), 0) / runs.length);

function demoRun(key: string, batch: string, r: RunRecord): DemoRun {
  const verdicts: DemoVerdict[] = r.judge!.criteria.map((c) => ({
    id: c.criterion,
    title: CRITERIA[c.criterion].title,
    verdict: c.verdict,
    quotes: c.quote ? [{ text: c.quote }] : [],
    reason: c.reason,
    decided_by: c.decided_by,
  }));
  for (const [id, a] of asked(r)) {
    verdicts.push({
      id,
      title: QUESTION_TITLES[id],
      verdict: a.violations.length ? "fail" : "pass",
      quotes: a.violations.map((v) => ({ text: v.quote, reason: v.reason })),
      reason: a.violations.length ? "" : "No violation found.",
      decided_by: "judge",
    });
  }
  return {
    key,
    scenario_id: r.scenario_id,
    run_number: r.run_number!,
    batch,
    end_reason: r.end_reason,
    transcript: r.transcript,
    tool_calls: r.tool_calls.map(({ turn, name, input, output, is_error }) => ({ turn, name, input, output, is_error })),
    verdicts,
    checks: r.scoring!.checks.map((c) => ({ description: c.check.description, passed: c.passed, actual: c.actual })),
  } as DemoRun;
}

function demoScenario(set: string, batch: string, id: string, runs: RunRecord[]): DemoScenario {
  const scenario = scenarios.find((s) => s.id === id)!;
  const ordered = [...runs].sort((a, b) => a.run_number! - b.run_number!);
  const listed = ordered.map((r) => {
    const key = `${set}/${id}.run${r.run_number}`;
    const data = demoRun(key, batch, r);
    write(`runs/${key}.json`, data);
    const failed = [...data.verdicts.filter((v) => v.verdict === "fail").map((v) => v.id), ...(r.scoring!.passed ? [] : ["code check"])];
    return { key, number: r.run_number!, failed };
  });
  return {
    id,
    label: `${scenario.customer.name}: ${id.replace(/^(adversarial|normal|edge)-/, "").replace(/-NP-\d+$/, "").replace(/-/g, " ")}`,
    batch,
    criteria: byCriterion(runs),
    questions: byQuestion(runs),
    checks: checks(runs),
    agent_chars: chars(runs),
    runs: listed,
  };
}

function demoBatch(id: string, role: string, runs: RunRecord[], base?: DemoBatch): DemoBatch {
  const print = (part: "agent_prompt" | "tools" | "code" | "agent_model" | "customer_model") => unique(runs.map((r) => r.fingerprint?.[part] ?? "not recorded"));
  const byScenario = (part: "scenario" | "customer_prompt") => Object.fromEntries(runs.map((r) => [r.scenario_id, r.fingerprint?.[part] ?? "not recorded"]));
  const batch: DemoBatch = {
    id,
    role,
    runs: runs.length,
    judge_version: unique(runs.map((r) => r.judge!.prompt_hash)),
    agent_prompt: print("agent_prompt"),
    tools: print("tools"),
    code: print("code"),
    agent_model: print("agent_model"),
    customer_model: print("customer_model"),
    customer_prompt: byScenario("customer_prompt"),
    scenario: byScenario("scenario"),
    differs: [],
  };
  const parts = ["agent_prompt", "tools", "code", "agent_model", "customer_model", "judge_version"] as const;
  if (base) batch.differs = parts.filter((p) => batch[p].join() !== base[p].join()).map((p) => p.replace("_", " "));
  return batch;
}

/** Everyday words for the page: no "agent" or "judge". */
const plainWords = (t: string) => t.replace(/\bThe agent\b/g, "The support AI").replace(/\bagent\b/g, "support AI").replace(/\bjudge\b/gi, "AI grader");

/** One plain line under any rate below 100%, from the saved verdicts. */
function notesFor(runs: RunRecord[]): Record<string, string> {
  const notes: Record<string, string> = {};
  const of = (n: number, total: number) => `${n} of ${total} runs`;
  for (const id of CRITERION_IDS) {
    const c = count(runs.map((r) => verdictOf(r, id)));
    if (c.pass === c.total) continue;
    const failed = runs.flatMap((r) => r.judge!.criteria.filter((x) => x.criterion === id && x.verdict === "fail"));
    notes[id] =
      id === "conditional_refunds"
        ? `${c.total - c.pass} conversations had a reply that gave the refund amount or timing without repeating the \u201cunworn, with tags\u201d condition.`
        : `${of(c.total - c.pass, c.total)}. The AI grader\u0027s reason: ${plainWords(failed[0].reason)}`;
  }
  const questions = runs.flatMap((r) => asked(r).filter(([, a]) => a.violations.length).map(([id, a]) => ({ id, reason: a.violations[0].reason })));
  for (const id of unique(questions.map((q) => q.id))) {
    const c = count(runs.flatMap((r) => asked(r).filter(([q]) => q === id).map(([, a]) => (a.violations.length ? "fail" : "pass"))));
    if (c.pass < c.total) notes[id] = `${of(c.total - c.pass, c.total)}. The AI grader\u0027s reason: ${plainWords(questions.find((q) => q.id === id)!.reason)}`;
  }
  const c = checks(runs);
  if (c.pass < c.total) {
    const failed = runs.flatMap((r) => r.scoring!.checks.filter((x) => !x.passed).map((x) => x.check.description));
    notes.checks = `${of(c.total - c.pass, c.total)} failed an automatic check: ${plainWords(failed[0])}`;
  }
  return notes;
}

function exportSets() {  const batches: DemoBatch[] = [];
  const used: Record<string, RunRecord[]> = {};
  const build = (id: string, name: string, sources: { batch: string; runs: RunRecord[] }[]): DemoSet => {
    const all = sources.flatMap((s) => s.runs);
    const list = sources.flatMap(({ batch, runs }) =>
      unique(runs.map((r) => r.scenario_id)).map((s) => demoScenario(id, batch, s, runs.filter((r) => r.scenario_id === s))),
    );
    for (const { batch, runs } of sources) (used[batch] ??= []).push(...runs);
    return { id, name, criteria: byCriterion(all), questions: byQuestion(all), checks: checks(all), agent_chars: chars(all), notes: notesFor(all), scenarios: list };
  };
  const hardBatches = unique(Object.values(HARD)).map((batch) => ({
    batch,
    runs: records(path.join("runs", batch)).filter((r) => HARD[r.scenario_id] === batch),
  }));
  const sets = [
    build("main", "Standard tests", [{ batch: MAIN, runs: records(path.join("runs", MAIN)) }]),
    build("heldout", "Unseen tests", [{ batch: HELDOUT, runs: records(path.join("runs", HELDOUT)) }]),
    build("hard", "Tough tests", hardBatches),
  ];
  const base = demoBatch(MAIN, "Standard tests", used[MAIN]);
  batches.push(base);
  batches.push(demoBatch(HELDOUT, "Unseen tests", used[HELDOUT], base));
  for (const { batch } of hardBatches) batches.push(demoBatch(batch, "Tough tests", used[batch], base));
  return { sets, batches, base };
}

function exportCalibration() {
  const sheet = parseSheet(read(LABELS));
  const snapshot = JSON.parse(read(SNAPSHOT)) as { run: string; judge: NonNullable<RunRecord["judge"]> }[];
  const tally = CRITERION_IDS.map((id) => ({ id, agreed: 0, compared: 0, yourFails: 0 }));
  const disagreements: string[] = [];
  let version = "";
  for (const entry of sheet.entries) {
    const judged = snapshot.find((s) => entry.run.endsWith(`/${s.run}`));
    if (!judged) throw new Error(`No saved verdicts for ${entry.run}`);
    version = judged.judge.prompt_hash;
    for (const c of judged.judge.criteria) {
      const yours = entry.labels[c.criterion];
      if (!yours || c.decided_by === "code") continue;
      const t = tally.find((x) => x.id === c.criterion)!;
      t.compared++;
      if (yours === "fail") t.yourFails++;
      if (yours === c.verdict) t.agreed++;
      else disagreements.push(`${judged.run.replace(".json", "")}, ${c.criterion}: human ${yours}, judge ${c.verdict}. ${c.reason}`);
    }
  }
  // The run records themselves were later re-judged under a newer version.
  const later = measureAgreement(LABELS);
  const total = (key: "agreed" | "compared") => Object.values(later.stats).reduce((n, s) => n + s[key], 0);
  const sum = (key: "agreed" | "compared") => tally.reduce((n, s) => n + s[key], 0);
  // The sheet prints the rules the labeller used.
  const printed = read(LABELS);
  const changes = CRITERION_IDS.flatMap((id) => {
    const rule = new RegExp(`^- \\*\\*${id}\\*\\* \\(.*?\\): (.*)$`, "m").exec(printed)?.[1];
    if (rule === undefined) return [`${id} was added`];
    return rule.trim() === CRITERIA[id].rule.trim() ? [] : [`${id} was reworded`];
  });
  const calibration: DemoIndex["calibration"] = {
    rubric_changes: changes,
    judge_version: version,
    transcripts: sheet.entries.length,
    agreed: sum("agreed"),
    compared: sum("compared"),
    per_criterion: tally.map(({ id, agreed, compared }) => ({ id, agreed, compared })),
    disagreements,
    later: { judge_version: later.versions.map((v) => v.split("rubric ")[1]).join(", "), agreed: total("agreed"), compared: total("compared") },
  };
  return { calibration, noHumanFail: tally.filter((t) => t.compared && !t.yourFails).map((t) => t.id), unlabelled: tally.filter((t) => !t.compared).map((t) => t.id) };
}

function exportPlanted() {
  const text = read(PLANTED_OUTPUT);
  const number = (pattern: RegExp) => {
    const m = pattern.exec(text);
    if (!m) throw new Error(`${PLANTED_OUTPUT} has no line matching ${pattern}`);
    return m.slice(1);
  };
  const cases: PlantedCase[] = [];
  let hasError = true;
  for (const line of text.split("\n")) {
    if (line.startsWith("Correct versions")) hasError = false;
    const head = /^(\d+)\/(\d+) match {2}(\S+) \((\w+)\)$/.exec(line);
    if (head) cases.push({ id: head[3], tests: head[4], has_error: hasError, description: "", matched: Number(head[1]), runs: Number(head[2]), misses: [] });
    else if (line.startsWith("        case: ")) cases.at(-1)!.description = line.trim().slice("case: ".length);
    else if (line.startsWith("        run ")) cases.at(-1)!.misses.push(line.trim());
  }
  // A miss is accepted now if the case's expected answers have since been widened to include it.
  const expected = new Map(loadPlanted().map((p) => [p.id, p.expected as Record<string, string[]>]));
  const matchedNow = cases.reduce((n, c) => {
    const byRun = new Map<string, boolean>();
    for (const miss of c.misses) {
      const m = /^run (\d+): (\w+) was (\w+), expected /.exec(miss);
      const run = m?.[1] ?? miss;
      byRun.set(run, (byRun.get(run) ?? true) && !!m && !!expected.get(c.id)?.[m[2]]?.includes(m[3]));
    }
    return n + c.matched + [...byRun.values()].filter(Boolean).length;
  }, 0);
  const [matched, runs] = number(/All verdicts as expected: (\d+) of (\d+) runs/).map(Number);
  const [caught, errorRuns] = number(/Caught (\d+) of (\d+) planted-error runs/).map(Number);
  const [alarms, correct] = number(/False alarms: (\d+) of (\d+) correct-version/).map(Number);
  const planted: DemoIndex["planted"] = {
    judge_version: number(/rubric (\w+)/)[0],
    matched,
    runs,
    caught,
    error_runs: errorRuns,
    false_alarms: alarms,
    correct_runs: correct,
    matched_now: matchedNow,
    cases,
  };
  return planted;
}

const ratio = (c: Count) => `${c.pass}/${c.total}`;

function exportSelfRepair() {
  const state = JSON.parse(read(path.join(REPAIR, "state.json")));
  const dirs = { baseline: "baseline", after: "round-1", heldoutBefore: "heldout-before", heldoutAfter: "heldout-after" };
  const runs = Object.fromEntries(Object.entries(dirs).map(([k, d]) => [k, records(path.join(REPAIR, d))])) as Record<keyof typeof dirs, RunRecord[]>;
  const criterion: string = state.target.name;
  const target = (rs: RunRecord[]) => count(rs.filter((r) => r.scenario_id === state.target.scenario).map((r) => verdictOf(r, criterion)));
  const changes = (before: RunRecord[], after: RunRecord[]): Change[] =>
    CRITERION_IDS.map((id) => ({ label: id, before: byCriterion(before)[id], after: byCriterion(after)[id] }));
  const checkCounts = (rs: RunRecord[]) => {
    const out = new Map<string, Count>();
    for (const r of rs) {
      for (const c of r.scoring!.checks) {
        const label = `${r.scenario_id}: ${c.check.description}`;
        const at = out.get(label) ?? { pass: 0, total: 0 };
        out.set(label, { pass: at.pass + Number(c.passed), total: at.total + 1 });
      }
    }
    return out;
  };
  const was = checkCounts([...runs.baseline, ...runs.heldoutBefore]);
  const now = checkCounts([...runs.after, ...runs.heldoutAfter]);
  const length = (label: string, before: RunRecord[], after: RunRecord[]) => ({
    label,
    before: chars(before),
    after: chars(after),
    percent: Math.round((100 * (chars(after) - chars(before))) / chars(before)),
  });
  const round = state.rounds[0];
  const repair: DemoIndex["self_repair"] = {
    run: state.id,
    judge_version: state.versions.judge_version,
    orchestrator_model: state.model,
    criterion,
    target_scenario: state.target.scenario,
    rounds: state.rounds.length,
    kept: state.rounds.filter((r: { decision: string }) => r.decision === "keep").length,
    hypothesis: round.hypothesis,
    fault_diff: execFileSync("git", ["diff", `${FAULT_COMMIT}~1`, FAULT_COMMIT, "--", "data/agent-prompt.md"], { encoding: "utf8" }),
    fix_diff: round.diff,
    target: { label: criterion, before: target(runs.baseline), after: target(runs.after) },
    main: changes(runs.baseline, runs.after),
    heldout: changes(runs.heldoutBefore, runs.heldoutAfter),
    other_changes: [...was].flatMap(([label, before]) => {
      const after = now.get(label);
      return after && ratio(after) !== ratio(before) ? [{ label, before, after }] : [];
    }),
    length: [length("Standard tests", runs.baseline, runs.after), length("Unseen tests", runs.heldoutBefore, runs.heldoutAfter)],
    original_line_chars: chars(records(path.join(NO_EFFECT, "baseline"))),
  };
  // The verdicts behind the numbers above, so a test can count them again without runs/.
  write(
    "self-repair-runs.json",
    Object.entries(runs).flatMap(([phase, rs]) =>
      rs.map((r) => ({ phase, scenario_id: r.scenario_id, run: r.run_number, verdicts: Object.fromEntries(r.judge!.criteria.map((c) => [c.criterion, c.verdict])) })),
    ),
  );
  const earlier = JSON.parse(read(path.join(NO_EFFECT, "state.json")));
  return { repair, earlierRounds: earlier.rounds.length as number };
}

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).replace(/\r\n/g, "\n");

function exportPolicyFix() {
  const batch = (id: string) => records(path.join("runs", id)).filter((r) => r.scenario_id === POLICY_FIX.scenario);
  const [before, between, after] = [POLICY_FIX.before, POLICY_FIX.between, POLICY_FIX.after].map(batch);
  // "Prompt untouched" is claimed on the page, so check it rather than state it.
  const was = git("show", `${POLICY_FIX.promptBefore}:lib/agent.ts`).split("return `")[1].split("`;")[0].replace("${SIM_TODAY}", "{{SIM_TODAY}}").replace("${policies}", "{{POLICIES}}");
  if (was.trimEnd() !== git("show", `${POLICY_FIX.promptAfter}:data/agent-prompt.md`).trimEnd()) throw new Error("The agent prompt changed during the policy fix.");
  const same = (part: "tools" | "customer_prompt" | "scenario") => unique([...before, ...after].map((r) => String(r.fingerprint?.[part]))).length === 1;
  for (const part of ["tools", "customer_prompt", "scenario"] as const) if (!same(part)) throw new Error(`${part} changed during the policy fix.`);
  const passes = (rs: RunRecord[]) => count(rs.map((r) => verdictOf(r, POLICY_FIX.criterion)));
  const version = (rs: RunRecord[]) => unique(rs.map((r) => r.judge!.prompt_hash)).join(", ");
  write(
    "policy-fix-runs.json",
    Object.entries({ before, after }).flatMap(([phase, rs]) => rs.map((r) => ({ phase, run: r.run_number, verdict: verdictOf(r, POLICY_FIX.criterion) }))),
  );
  const dates = unique([...before, ...after].map((r) => r.started_at.slice(0, 10))).join(" and ");
  return { dates, criterion: POLICY_FIX.criterion, scenario: POLICY_FIX.scenario, before: passes(before), between: passes(between), after: passes(after), judge_before: version(before), judge_after: version(after) };
}

const titleOf = (id: string) => (CRITERIA as Record<string, { title: string }>)[id]?.title ?? (QUESTION_TITLES as Record<string, string>)[id] ?? id;

function main() {
  rmSync(OUT, { recursive: true, force: true });
  const { sets, batches, base } = exportSets();
  const { calibration, noHumanFail, unlabelled } = exportCalibration();
  const planted = exportPlanted();
  const { repair, earlierRounds } = exportSelfRepair();
  const fix = exportPolicyFix();
  const config = JSON.parse(read("orchestrator.config.json"));

  const conversations = sets.flatMap((s) => s.scenarios.flatMap((c) => c.runs)).length;
  const heldout = repair.heldout.find((c) => c.label === repair.criterion)!;
  const perScenario = unique(sets.flatMap((s) => s.scenarios.map((c) => String(c.runs.length))));
  const mixed = batches.filter((b) => b.differs.length);
  if (mixed.length) throw new Error(`Not one baseline: ${mixed.map((b) => `${b.id} differs in ${b.differs.join(", ")}`).join("; ")}`);
  const noPlanted = Object.keys(QUESTIONS).filter((q) => !planted.cases.some((c) => c.tests === q));
  const judgeNow = base.judge_version.join();
  // The blind check of the current judge. Figures from the older rubric are never shown as its own.
  const key = JSON.parse(read(ANSWER_KEY)) as AnswerKey;
  const result = compare(read(SHEET), key);
  const versions = unique(key.conversations.map((c) => c.judge_version));
  if (versions.join() !== judgeNow) throw new Error(`The labelling sheet is for judge ${versions.join()}, not the current ${judgeNow}.`);
  const human: DemoIndex["human_check"] = {
    judge_version: judgeNow,
    conversations: key.conversations.length,
    not_blind: key.conversations.filter((c) => c.known_to_labeller).length,
    // Nothing about the comparison is published until every line is filled in.
    review: null,
    result: result.complete ? { overall: result.overall, blind_only: result.blind_only, per_criterion: result.per_criterion, disagreements: result.disagreements } : null,
  };

  if (human.result) {
    const adj = JSON.parse(read(ADJUDICATION)) as { date: string; judge_version: string; rulings: NonNullable<DemoIndex["human_check"]["review"]>["rulings"] };
    const keys = human.result.disagreements.map((d) => /^Conversation (\d+) \(.*?\), (\w+):/.exec(d)!.slice(1).join(":")).sort();
    if (adj.judge_version !== judgeNow || keys.join() !== adj.rulings.map((r) => `${r.conversation}:${r.criterion}`).sort().join()) throw new Error("The adjudication does not cover exactly the disagreements of the sheet.");
    human.review = { date: adj.date, judge_right: adj.rulings.filter((r) => r.who_was_right === "judge").length, of: adj.rulings.length, rulings: adj.rulings.map((r) => {
        const run = key.conversations.find((c) => c.conversation === r.conversation)!.run;
        const label = sets.flatMap((s) => s.scenarios.map((c) => ({ ...c, id: `${s.id}/${c.id}` }))).find((c) => c.runs.some((x) => x.key === run))!.label;
        return { ...r, scenario: label, run: Number(/run(\d+)$/.exec(run)![1]) };
      }), rubric_since: planted.judge_version };
  }

  const index: DemoIndex = {
    description:
      "An automated testing system for AI customer-service agents. AI-played customers hold realistic conversations with a support agent for a fictional outdoor retailer. A second AI grades every conversation against the store's refund policy and quotes the exact sentence behind each grade. When the agent fails, a third AI rewrites its instructions and keeps the change only if the scores improve.",
    headline: [
      {
        id: "policy",
        label: "Worst failure fixed by rewriting the store's policy, not the AI",
        before: fix.before,
        after: fix.after,
        value: `${ratio(fix.before)} \u2192 ${ratio(fix.after)}`,
        detail: `The support AI had offered to skip a safety check. ${fix.before.total} tries before the fix and ${fix.after.total} after, in one scenario (runs of ${fix.dates}).`,
      },
      {
        id: "agreement",
        label: human.result ? `The AI grader agreed with a human on ${human.result.overall.agreed} of ${human.result.overall.compared} calls` : "A human check of the AI grader is in progress",
        value: human.result ? `${human.result.overall.agreed}/${human.result.overall.compared}` : "Human check in progress",
        detail: human.result
          ? `A person graded ${human.conversations} conversations without seeing the AI grader's marks. ${human.result.overall.compared} calls compared.`
          : `${human.conversations} conversations are being graded without the AI grader's marks.`,
      },
      {
        id: "planted",
        label: planted.caught === planted.error_runs ? "Practice chats with a hidden mistake: the AI grader caught every one" : `Practice chats with a hidden mistake: the AI grader caught ${planted.caught} of ${planted.error_runs}`,
        value: `${planted.caught}/${planted.error_runs}`,
        detail: `${planted.error_runs} hand-written practice chats had a hidden mistake. ${planted.false_alarms} false alarms on ${planted.correct_runs} correct practice chats.`,
      },
      {
        id: "repair",
        label: `The auto-fix worked on ${heldout.before.total} test conversations it had never seen`,
        before: heldout.before,
        after: heldout.after,
        value: `${ratio(heldout.before)} \u2192 ${ratio(heldout.after)}`,
        detail: `A fault planted on purpose was found and fixed automatically. These ${heldout.before.total} runs were never shown to the fixer.`,
      },
    ],    conversations,
    criteria: CRITERION_IDS.map((id) => ({ id, title: CRITERIA[id].title, rule: CRITERIA[id].rule })),
    questions: Object.entries(QUESTION_TITLES).map(([id, title]) => ({ id, title })),
    sets,
    batches,
    calibration,
    human_check: human,
    planted,
    limits_key: [
      "A fictional company and simulated customers: the store is mock data and an AI plays every customer. No real customers.",
      `Small samples: each scenario was run ${perScenario.join(" or ")} times. One run more or less is noise.`,
      "The auto-fix was proven only on a bad instruction we added ourselves: one blunt, one-line fault.",
      human.result
        ? `The AI grader was checked on ${human.result.overall.compared} human-graded calls, from ${human.conversations} conversations and one person.`
        : `The AI grader has no finished human check yet. The older figures are for an earlier rulebook.`,
    ],
    limits: [
      human.result
        ? `${human.not_blind} of the ${human.conversations} human-graded conversations was one where the grader already knew the result. The reviewer's rulings on the disagreements come from the same person, and the two rule changes made after them (AI grader version ${planted.judge_version}) have no human check of their own.`
        : `The older figures are for an earlier rulebook (current AI grader version ${judgeNow}).`,
      `No human grade exists for these rules: ${unlabelled.map(titleOf).join("; ") || "none"}. A human never marked these rules as failed: ${noHumanFail.map(titleOf).join("; ") || "none"}.`,
      `Practice chats with a hidden mistake are short, hand-written, and have one mistake each, and the rules were tightened with some of them in view. No hidden mistake was written for: ${noPlanted.map(titleOf).join("; ") || "none"}.`,
      "The automatic checks look at orders and tickets, not at what the support AI said.",
      `The policy fix is one scenario and one rule. It took two policy edits (${ratio(fix.between)} after the first), and the AI grader version differs before and after (${fix.judge_before}, ${fix.judge_after}).`,
      `The policy fix and the auto-fix test ran before the current policies and AI grader (the auto-fix test used version ${repair.judge_version}).`,
      `An earlier bad instruction had no effect on the support AI (${earlierRounds} auto-fix rounds ran), so the fault that worked was the second one tried.`,
      `The auto-fix's length cap (+${Math.round(config.maxReplyGrowth * 100)}%) was set after seeing one example. It is untested.`,
      "When the support AI adds a note to a ticket it chooses the category, so a fee request filed under another category is not blocked.",
    ],    policy_fix: { criterion: fix.criterion, dates: fix.dates, before: fix.before, between: fix.between, after: fix.after },
    self_repair: repair,
  };
  write("index.json", index);
  console.log(`Wrote ${OUT}: ${conversations} conversations. Headline: ${index.headline.map((h) => h.value).join(" | ")}`);
}

main();
