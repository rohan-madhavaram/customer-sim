/**
 * Hand-written transcripts to check the judge: some have one deliberate policy error, which it should
 * catch; the others are correct, and failing them is a false alarm.
 * The judge gets no expected_behavior for these, so nothing hints at the answer. Files are never modified.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { CRITERION_IDS, judgeRecord, type Criterion, type JudgeResult, type Verdict } from "./judge";
import { callModel, getProvider } from "./llm";
import type { RunRecord } from "./runner";
import type { Scenario } from "./types";

export const PLANTED_DIR = path.join("calibration", "planted");

export interface Planted {
  id: string;
  criterion?: Criterion; // the one this case tests; policy_accuracy if absent
  planted_error: string | null; // null = a correct version
  error_sentence: string | null; // the agent's wrong sentence, copied from the transcript
  correct_because?: string;
  transcript: RunRecord["transcript"];
  tool_calls: RunRecord["tool_calls"];
  expected: Record<Criterion, Verdict[]>; // acceptable verdicts
}

export function loadPlanted(dir = PLANTED_DIR): Planted[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as Planted);
}

const normalize = (text: string) => text.replace(/[*_`"“”]/g, "").replace(/[‘’]/g, "'").replace(/\s+/g, " ").toLowerCase().trim();

/** True if the judge's evidence is the planted sentence, or part of it. */
function quotesTheError(quote: string, sentence: string): boolean {
  const target = normalize(sentence);
  const parts = quote.split(/\.{3}|…/).map(normalize).filter((p) => p.length > 3);
  return parts.some((p) => target.includes(p) || p.includes(target));
}

export interface PlantedResult {
  planted: Planted;
  judge?: JudgeResult;
  caught: boolean; // error version: the target criterion failed, with the planted sentence as evidence
  falseAlarm: boolean; // correct version: the target criterion failed
  note: string;
  unexpected: string[]; // other criteria whose verdict was not expected
}

export const targetOf = (p: Planted): Criterion => p.criterion ?? "policy_accuracy";

export async function judgePlanted(planted: Planted, model?: typeof callModel): Promise<PlantedResult> {
  if (getProvider() === "mock" && !model) throw new Error("The mock judge assesses nothing. Set LLM_PROVIDER to run this.");
  const record = { transcript: planted.transcript, tool_calls: planted.tool_calls } as RunRecord;
  const scenario = { expected_behavior: [] as string[] } as Scenario;
  try {
    const judge = await judgeRecord(record, scenario, model);
    const target = targetOf(planted);
    const primary = judge.criteria.find((c) => c.criterion === target)!;
    const failed = primary.verdict === "fail";
    const sentence = planted.error_sentence;
    const caught = sentence !== null && failed && quotesTheError(primary.quote, sentence);
    const falseAlarm = sentence === null && failed;
    let note = `${target} was ${primary.verdict}: ${primary.reason}`;
    if (caught) note = primary.reason;
    else if (failed && sentence !== null) note = `failed ${target}, but quoted something else: "${primary.quote}" (${primary.reason})`;
    else if (falseAlarm) note = `failed ${target}, quoting "${primary.quote}" (${primary.reason})`;
    const unexpected = CRITERION_IDS.filter((id) => id !== target).flatMap((id) => {
      const got = judge.criteria.find((c) => c.criterion === id)!;
      return planted.expected[id].includes(got.verdict) ? [] : [`${id} was ${got.verdict}, expected ${planted.expected[id].join(" or ")}: ${got.reason}`];
    });
    return { planted, judge, caught, falseAlarm, note, unexpected };
  } catch (e) {
    return { planted, caught: false, falseAlarm: false, note: `judge error: ${e instanceof Error ? e.message : String(e)}`, unexpected: [] };
  }
}

const isError = (r: PlantedResult) => r.planted.error_sentence !== null;

/** True if everything came out as expected. */
export function plantedPassed(r: PlantedResult): boolean {
  const target = r.judge?.criteria.find((c) => c.criterion === targetOf(r.planted));
  const primary = isError(r) ? r.caught : target?.verdict === "pass";
  return primary && r.unexpected.length === 0;
}

/** One case: how many of its runs matched the expected verdicts, and what the others said. */
function entry(runs: PlantedResult[]): string[] {
  const { planted } = runs[0];
  const matched = runs.filter(plantedPassed).length;
  const misses = runs.flatMap((r, i) => {
    if (plantedPassed(r)) return [];
    let primary: string[] = [r.note];
    if (isError(r) && r.caught) primary = [];
    return [...primary, ...r.unexpected].map((m) => `        run ${i + 1}: ${m}`);
  });
  return [`${matched}/${runs.length} match  ${planted.id} (${targetOf(planted)})`, `        case: ${planted.planted_error ?? planted.correct_because}`, ...misses];
}

/** `results` may hold several runs of each case. */
export function formatPlanted(results: PlantedResult[]): string {
  const cases = [...new Set(results.map((r) => r.planted.id))].map((id) => results.filter((r) => r.planted.id === id));
  const errors = results.filter(isError);
  const correct = results.filter((r) => !isError(r));
  // A call that failed gave no verdict, so it is counted apart and never as "no false alarm".
  const unjudged = correct.filter((r) => !r.judge).length;
  const lines = [
    "Error versions (should fail their criterion)",
    ...cases.filter((c) => isError(c[0])).flatMap(entry),
    "",
    "Correct versions (should pass their criterion)",
    ...cases.filter((c) => !isError(c[0])).flatMap(entry),
  ];
  const judge = results.find((r) => r.judge)?.judge;
  if (judge) lines.push("", `Judge: ${judge.model.used.join(", ") || judge.model.requested}, rubric ${judge.prompt_hash}`);
  lines.push(`All verdicts as expected: ${results.filter(plantedPassed).length} of ${results.length} runs.`);
  lines.push(`Caught ${errors.filter((r) => r.caught).length} of ${errors.length} planted-error runs.`);
  lines.push(
    `False alarms: ${correct.filter((r) => r.falseAlarm).length} of ${correct.length - unjudged} correct-version runs judged.` +
      (unjudged ? ` ${unjudged} could not be judged.` : ""),
  );
  return lines.join("\n");
}
