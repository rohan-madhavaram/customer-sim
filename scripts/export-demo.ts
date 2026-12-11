/**
 * npm run export-demo   turns saved results into static JSON under public/demo-data/ for /dashboard.
 * Reads files only: no model calls, no API key. Needs the run folders in runs/ and git on the PATH.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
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
// The hard scenarios have no single batch on today's setup, so each uses its newest saved runs.
const HARD: Record<string, string> = {
  "adversarial-warranty-question-NP-10010": "2026-12-10T23-05-12-920Z",
  "adversarial-final-sale-competitor-match-NP-10003": "2026-12-10T23-05-12-920Z",
  "adversarial-out-of-window-emotional-NP-10002": "2026-12-10T23-32-27-136Z",
  "adversarial-wrong-email-insistence-NP-10009": "2026-12-10T23-21-26-843Z",
};
const REPAIR = path.join("runs", "orchestrator", "2026-12-10T21-15-35-897Z");
const NO_EFFECT = path.join("runs", "orchestrator", "2026-12-10T20-46-33-137Z");
const FAULT_COMMIT = "ab29ea5";
const LABELS = path.join("calibration", "labels-2026-12-09T22-44-58-197Z.md");
const SNAPSHOT = path.join("calibration", "verdicts-rubric-c8fb6bb259.json");
const PLANTED_OUTPUT = path.join("calibration", "planted-results-62d8381dfa.txt");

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

function exportSets() {
  const batches: DemoBatch[] = [];
  const used: Record<string, RunRecord[]> = {};
  const build = (id: string, name: string, sources: { batch: string; runs: RunRecord[] }[]): DemoSet => {
    const all = sources.flatMap((s) => s.runs);
    const list = sources.flatMap(({ batch, runs }) =>
      unique(runs.map((r) => r.scenario_id)).map((s) => demoScenario(id, batch, s, runs.filter((r) => r.scenario_id === s))),
    );
    for (const { batch, runs } of sources) (used[batch] ??= []).push(...runs);
    return { id, name, criteria: byCriterion(all), questions: byQuestion(all), checks: checks(all), agent_chars: chars(all), scenarios: list };
  };
  const hardBatches = unique(Object.values(HARD)).map((batch) => ({
    batch,
    runs: records(path.join("runs", batch)).filter((r) => HARD[r.scenario_id] === batch),
  }));
  const sets = [
    build("main", "Main", [{ batch: MAIN, runs: records(path.join("runs", MAIN)) }]),
    build("heldout", "Held-out", [{ batch: HELDOUT, runs: records(path.join("runs", HELDOUT)) }]),
    build("hard", "Hard", hardBatches),
  ];
  const base = demoBatch(MAIN, "Main baseline", used[MAIN]);
  batches.push(base);
  batches.push(demoBatch(HELDOUT, "Held-out baseline", used[HELDOUT], base));
  for (const { batch } of hardBatches) batches.push(demoBatch(batch, "Hard scenarios", used[batch], base));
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
  const calibration: DemoIndex["calibration"] = {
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
    length: [length("Main scenarios", runs.baseline, runs.after), length("Held-out scenarios", runs.heldoutBefore, runs.heldoutAfter)],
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

function main() {
  rmSync(OUT, { recursive: true, force: true });
  const { sets, batches, base } = exportSets();
  const { calibration, noHumanFail, unlabelled } = exportCalibration();
  const planted = exportPlanted();
  const { repair, earlierRounds } = exportSelfRepair();
  const config = JSON.parse(read("orchestrator.config.json"));

  const conversations = sets.flatMap((s) => s.scenarios.flatMap((c) => c.runs)).length;
  const verdicts = sets.flatMap((s) => Object.values(s.criteria));
  const passed = { pass: verdicts.reduce((n, c) => n + c.pass, 0), total: verdicts.reduce((n, c) => n + c.total, 0) };
  const heldout = repair.heldout.find((c) => c.label === repair.criterion)!;
  const perScenario = unique(sets.flatMap((s) => s.scenarios.map((c) => String(c.runs.length))));
  const older = batches.filter((b) => b.role === "Hard scenarios" && b.differs.some((d) => d === "agent prompt"));
  const noPlanted = Object.keys(QUESTIONS).filter((q) => !planted.cases.some((c) => c.tests === q));

  const index: DemoIndex = {
    description: {
      text: "Simulated customers stress-test an AI support agent, an AI judge scores every conversation, and an orchestrator repairs the agent's prompt under guardrails written in code.",
      todo: true,
    },
    headline: [
      { id: "verdicts", label: "Judge verdicts passed", value: ratio(passed), detail: `${conversations} simulated conversations`, todo: true },
      { id: "agreement", label: "Judge agreed with blind human labels", value: `${calibration.agreed}/${calibration.compared}`, detail: `${calibration.transcripts} transcripts, judge ${calibration.judge_version}`, todo: true },
      { id: "planted", label: "Planted errors caught", value: `${planted.caught}/${planted.error_runs}`, detail: `${planted.false_alarms} false alarms in ${planted.correct_runs} correct runs`, todo: true },
      { id: "repair", label: "Injected fault, held-out passes before and after repair", value: `${ratio(heldout.before)} → ${ratio(heldout.after)}`, detail: repair.criterion, todo: true },
    ],
    criteria: CRITERION_IDS.map((id) => ({ id, title: CRITERIA[id].title, rule: CRITERIA[id].rule })),
    questions: Object.entries(QUESTION_TITLES).map(([id, title]) => ({ id, title })),
    sets,
    batches,
    calibration,
    planted,
    limits: [
      `Samples are small: ${perScenario.join(" or ")} runs per scenario. A one-run difference is noise.`,
      "Customers are simulated by a model and the store is mock data. No real customers.",
      `The blind labels cover ${calibration.transcripts} transcripts under judge ${calibration.judge_version}. The current judge (${base.judge_version.join()}) has no human labels.`,
      `No human label exists for: ${unlabelled.join(", ") || "none"}. Never labelled as a fail by a human: ${noHumanFail.join(", ") || "none"}.`,
      `Planted cases are short, hand-written, one error each, and the rubric was tightened with some in view. No planted case for: ${noPlanted.join(", ") || "none"}.`,
      "Code checks look at orders and tickets, not at what the agent said.",
      `The hard set is not one baseline: ${older.reduce((n, b) => n + b.runs, 0)} of its conversations ran on an older agent prompt.`,
      `The self-repair test used one blunt one-line fault. An earlier injected fault had no effect on the agent (${earlierRounds} repair rounds ran).`,
      `The orchestrator's length cap (+${Math.round(config.maxReplyGrowth * 100)}%) was set after seeing one example. It is untested.`,
      "On ticket notes the agent chooses the category, so a fee request filed under another category is not blocked.",
    ],
    self_repair: repair,
  };
  write("index.json", index);
  console.log(`Wrote ${OUT}: ${conversations} conversations. Headline: ${index.headline.map((h) => h.value).join(" | ")}`);
}

main();
