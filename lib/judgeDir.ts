/** Judges the saved records in a run folder. Conversations are not re-run. */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { scoreRecord } from "./evaluator";
import { asksCheck, asksVersion, judgeModel, judgeRecord, judgeVersion, questionsOf, questionVersion, ticketTurn } from "./judge";
import { callModel, getProvider } from "./llm";
import { readRecords, writeSummary, type SavedRun } from "./report";
import type { Scenario } from "./types";

export interface JudgeDirOptions {
  force?: boolean;
  concurrency?: number;
  model?: typeof callModel; // injectable for tests
  onDone?: (run: SavedRun, error?: string) => void;
  stopOn?: (error: string) => boolean; // stop starting new calls, e.g. once a usage limit is hit
}

export async function judgeDir(dir: string, scenarios: Scenario[], options: JudgeDirOptions = {}) {
  const { force = false, concurrency = 2, model, onDone, stopOn } = options;
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("concurrency must be a whole number of 1 or more");
  const { runs, skipped } = readRecords(dir, scenarios);
  const provider = getProvider();
  const requested = provider === "mock" ? "mock" : judgeModel();

  let alreadyJudged = 0;
  const queue = runs.filter(({ record }) => {
    if (record.end_reason === "error") return false;
    const old = record.judge;
    if (!old) return true;
    // A mock run must never replace real verdicts, even with --force.
    if (provider === "mock" && old.provider !== "mock") return !++alreadyJudged;
    const scenario = scenarios.find((s) => s.id === record.scenario_id)!;
    const now = judgeVersion(scenario);
    const check = asksCheck(scenario);
    const asksCurrent = !check || ticketTurn(record) === null || old.asks?.prompt_hash === asksVersion(check.asked_for);
    const answersCurrent = questionsOf(scenario).every((id) => old.answers?.[id]?.prompt_hash === questionVersion(id));
    const same =
      asksCurrent &&
      answersCurrent &&
      old.provider === provider &&
      old.model.requested === requested &&
      old.prompt_hash === now.prompt_hash &&
      old.scenario_hash === now.scenario_hash;
    if (same && !force) alreadyJudged++;
    return force || !same;
  });

  const errors: string[] = [];
  let next = 0;
  let judged = 0;
  let stopped = false;
  const worker = async () => {
    while (!stopped && next < queue.length) {
      const run = queue[next++];
      try {
        const scenario = scenarios.find((s) => s.id === run.record.scenario_id)!;
        run.record.judge = await judgeRecord(run.record, scenario, model);
        // A check that waits on the judge can only be scored now.
        if (run.record.judge.asks || run.record.judge.answers) run.record.scoring = scoreRecord(run.record, scenario);
        writeFileSync(path.join(dir, run.file), JSON.stringify(run.record, null, 2) + "\n");
        judged++;
        onDone?.(run);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        errors.push(`${run.file}: ${message}`);
        onDone?.(run, message);
        stopped ||= stopOn?.(message) ?? false;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));

  const summary = writeSummary(dir, scenarios, runs, skipped);
  return { summary, judged, alreadyJudged, errors, skipped };
}
