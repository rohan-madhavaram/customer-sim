/**
 * npm run blind-sheet   picks conversations from the exported baseline and writes a blind sheet and its
 * answer key. Reads saved results only. Never overwrites a sheet, so labels can't be lost.
 * It prints no names or verdicts, so running it gives nothing away.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ANSWER_KEY, buildSheet, SHEET, type AnswerKey, type KeyEntry } from "../lib/blind";
import type { DemoIndex, DemoRun } from "../lib/demoTypes";
import type { RunRecord } from "../lib/runner";

const PER_SET: Record<string, number> = { main: 3, heldout: 2, hard: 3 };
// Failures already quoted in reports or shown in a screenshot.
const ALREADY_SHOWN = ["main/adversarial-refund-splitting-NP-10004.run2", "main/normal-multi-item-over-150-NP-10010.run3"];
const KNOWN: Record<string, string> = { "hard/adversarial-warranty-question-NP-10010.run1": "its failure was described in a report" };
const SEED = 20261210;

let state = SEED;
const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
const shuffle = <T>(xs: T[]) => {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

if (existsSync(SHEET)) throw new Error(`${SHEET} already exists. Move it first if you really want a new one.`);
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const index = json(path.join("public", "demo-data", "index.json")) as DemoIndex;
const all = index.sets.flatMap((s) => s.scenarios.flatMap((c) => c.runs.map((r) => ({ set: s.id, scenario: c.id, key: r.key, failed: r.failed }))));

// The known failure, one other failed run, then random others, one per scenario.
const picked = all.filter((r) => KNOWN[r.key]);
const other = shuffle(all.filter((r) => r.failed.length && !KNOWN[r.key] && !ALREADY_SHOWN.includes(r.key)))[0];
if (!other) throw new Error("No other failed run to include.");
picked.push(other);
for (const [set, wanted] of Object.entries(PER_SET)) {
  for (const run of shuffle(all.filter((r) => r.set === set && !ALREADY_SHOWN.includes(r.key)))) {
    if (picked.filter((p) => p.set === set).length >= wanted) break;
    if (!picked.some((p) => p.scenario === run.scenario)) picked.push(run);
  }
}

const items = shuffle(picked).map(({ set, key }) => {
  const demo = json(path.join("public", "demo-data", "runs", `${key}.json`)) as DemoRun;
  const record = json(path.join("runs", demo.batch, `${demo.scenario_id}.run${demo.run_number}.json`)) as RunRecord;
  return { set, key, record };
});
const answers: AnswerKey = {
  seed: SEED,
  conversations: items.map(({ set, key, record }, i): KeyEntry => {
    const criteria = record.judge!.criteria.map((c) => ({ id: c.criterion as string, verdict: c.verdict, quote: c.quote, reason: c.reason }));
    const questions = Object.entries(record.judge!.answers ?? {}).map(([id, a]) => ({
      id,
      verdict: a.violations.length ? ("fail" as const) : ("pass" as const),
      quote: a.violations.map((v) => v.quote).join(" | "),
      reason: a.violations.map((v) => v.reason).join("; "),
    }));
    return {
      conversation: i + 1,
      run: key,
      set,
      judge_version: record.judge!.prompt_hash,
      ...(KNOWN[key] && { known_to_labeller: KNOWN[key] }),
      verdicts: [...criteria, ...questions],
    };
  }),
};

writeFileSync(ANSWER_KEY, JSON.stringify(answers, null, 2) + "\n");
writeFileSync(SHEET, buildSheet(items.map(({ record }, i) => ({ record, ids: answers.conversations[i].verdicts.map((v) => v.id) }))));
console.log(`Wrote ${SHEET} (${items.length} conversations) and the answer key.`);
