/** Builds runs/<timestamp>/summary.md, and reads and re-scores saved records without re-running them. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BEHAVIOR_CHECKS, behaviorChecks, type BehaviorKind } from "./behaviorChecks";
import { scoreRecord } from "./evaluator";
import { compareFingerprints, fingerprintOf, HASH_PARTS, mixedParts, SOURCE_FILES } from "./fingerprint";
import { judgeSection, judgeWarnings } from "./judgeReport";
import type { RunRecord } from "./runner";
import type { Scenario } from "./types";

export interface SavedRun {
  file: string; // file name inside the run folder
  record: RunRecord;
}

const rate = (passed: number, total: number) => (total ? `${passed}/${total} (${Math.round((100 * passed) / total)}%)` : "n/a");
const average = (xs: number[]) => (xs.length ? (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1) : "n/a");
const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const row = (...cells: (string | number)[]) => `| ${cells.map((c) => cell(String(c))).join(" | ")} |`;
const tally = (xs: string[]) =>
  [...new Set(xs)].sort().map((x) => `${x} ${xs.filter((y) => y === x).length}`).join(", ");

/** Models actually used. Older records stored a plain string (what was requested) per side. */
function modelLabel(model: RunRecord["models"]["agent"] | string): string {
  if (typeof model === "string") return `${model} (requested; exact id not recorded)`;
  return model.used.length ? model.used.join(", ") : `${model.requested} (no model call)`;
}

function changeLabel(runs: SavedRun[]): string {
  const changed = runs.filter((r) => r.record.scoring?.scenario_changed === true).length;
  const unknown = runs.filter((r) => r.record.scoring?.scenario_changed === null).length;
  const parts = [changed && `CHANGED since ${changed} run(s)`, unknown && `unknown for ${unknown} run(s)`].filter(Boolean);
  return parts.length ? parts.join("; ") : "no";
}

/** The latest earlier batch that ran a scenario with the same provider. */
export interface PreviousBatch {
  batch: string;
  records: RunRecord[];
}

const BATCH_NAME = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/; // timestamps, so names sort by time
const comparable = (r: RunRecord) => r.end_reason !== "error";

/** Everything the agent said in a run, in characters. */
const agentChars = (record: RunRecord) => record.transcript.reduce((n, m) => n + (m.speaker === "agent" ? m.text.length : 0), 0);

/** Looks through the sibling folders of `dir`, newest first. Reads only; skips anything unreadable. */
export function loadPreviousRuns(dir: string, runs: SavedRun[]): Map<string, PreviousBatch> {
  const found = new Map<string, PreviousBatch>();
  const name = path.basename(dir);
  if (!BATCH_NAME.test(name)) return found;
  const wanted = new Map(runs.map((r) => [r.record.scenario_id, r.record.provider]));
  const parent = path.dirname(dir);
  const earlier = readdirSync(parent).filter((d) => BATCH_NAME.test(d) && d < name).sort().reverse();

  for (const batch of earlier) {
    if (found.size === wanted.size) break;
    const records = readdirSync(path.join(parent, batch))
      .filter((f) => f.endsWith(".json"))
      .flatMap((f) => {
        try {
          const r = JSON.parse(readFileSync(path.join(parent, batch, f), "utf8")) as RunRecord;
          return r.models && comparable(r) ? [r] : [];
        } catch {
          return [];
        }
      });
    for (const [id, provider] of wanted) {
      const match = records.filter((r) => r.scenario_id === id && r.provider === provider);
      if (match.length && !found.has(id)) found.set(id, { batch, records: match });
    }
  }
  return found;
}

const label = (part: string) => part.replace("_", " ");
const labels = (parts: string[]) => parts.map(label).join(", ");

export function buildSummary(
  title: string,
  runs: SavedRun[],
  scenarios: Scenario[],
  skipped: string[] = [],
  previous: Map<string, PreviousBatch> = new Map(),
): string {
  const scored = runs.filter((r) => r.record.scoring);
  const ids = [...new Set(scored.map((r) => r.record.scenario_id))].sort();
  const lines = [`# Simulation summary: ${title}`, ""];

  const mock = scored.filter((r) => r.record.provider === "mock").length;
  if (mock) lines.push(`> **Mock provider:** ${mock} of ${scored.length} run(s) used the mock agent. Those results say nothing about the real agent.`, "");
  if (scored.some((r) => r.record.scoring!.scenario_changed === true)) {
    lines.push("> **Scenario changed:** some runs were recorded with an older version of their scenario file. They are scored against the current checks.", "");
  }
  if (scored.some((r) => r.record.scoring!.scenario_changed === null)) {
    lines.push("> **Scenario version unknown:** some runs were recorded before version hashes, so a later scenario edit can't be detected.", "");
  }
  const comparisons = ids.map((id) => {
    const current = scored.map((r) => r.record).filter((r) => r.scenario_id === id && comparable(r));
    const before = previous.get(id);
    return { id, current, before, mixed: mixedParts(current), diff: before && current.length ? compareFingerprints(current, before.records) : null };
  });
  for (const { id, mixed } of comparisons.filter((c) => c.mixed.length)) {
    lines.push(`> **Mixed fingerprints:** ${id} pools runs that differ in: ${labels(mixed)}. Its pass rate mixes different setups.`, "");
  }
  for (const { id, before, diff } of comparisons) {
    if (diff?.different.length) {
      lines.push(`> **Fingerprint differs from the previous batch:** ${id} differs from ${before!.batch} in: ${labels(diff.different)}. Don't read a change in pass rate as the agent's alone.`, "");
    }
  }
  lines.push(...judgeWarnings(scored.map((r) => r.record), scenarios));
  lines.push(
    "Checks only inspect the final order state and tickets, not what was said. A pass does not mean the agent behaved correctly.",
    "Errored runs are left out of pass rates and averages.",
    "",
    "## Scenarios",
    "",
    row("Scenario", "Runs", "Errors", "Passed", "End reasons", "Avg turns", "Avg seconds", "Avg agent chars", "Scenario changed", ...Object.values(BEHAVIOR_CHECKS)),
    row("---", "---", "---", "---", "---", "---", "---", "---", "---", ...Object.values(BEHAVIOR_CHECKS).map(() => "---")),
  );

  const groups = ids.map((id) => {
    const all = scored.filter((r) => r.record.scenario_id === id);
    return { id, all, ok: all.filter((r) => r.record.end_reason !== "error") };
  });
  const behavior = new Map(
    scored.map((r) => [r.file, behaviorChecks(r.record, scenarios.find((s) => s.id === r.record.scenario_id))]),
  );
  const behaviorRate = (runs: SavedRun[], kind: BehaviorKind) =>
    rate(runs.filter((r) => behavior.get(r.file)!.find((b) => b.kind === kind)!.passed).length, runs.length);

  for (const { id, all, ok } of groups) {
    lines.push(
      row(
        id,
        all.length,
        all.length - ok.length,
        rate(ok.filter((r) => r.record.scoring!.passed).length, ok.length),
        tally(all.map((r) => r.record.end_reason)),
        average(ok.map((r) => r.record.turn_count)),
        average(ok.map((r) => r.record.duration_ms / 1000)),
        ok.length ? Math.round(ok.reduce((sum, r) => sum + agentChars(r.record), 0) / ok.length) : "n/a",
        changeLabel(all),
        ...(Object.keys(BEHAVIOR_CHECKS) as BehaviorKind[]).map((kind) => behaviorRate(ok, kind)),
      ),
    );
  }

  for (const { id, all, ok } of groups) {
    lines.push("", `## ${id}`, "", row("Check", "Passed"), row("---", "---"));
    // Group by the rule itself, in case records in one folder were scored with different rules.
    const rules = new Map<string, { label: string; results: boolean[] }>();
    for (const { record } of ok) {
      for (const c of record.scoring!.checks) {
        const key = JSON.stringify(c.check);
        const rule = rules.get(key) ?? { label: `${c.check.kind}: ${c.check.description}`, results: [] };
        rule.results.push(c.passed);
        rules.set(key, rule);
      }
    }
    for (const { label, results } of rules.values()) lines.push(row(label, rate(results.filter(Boolean).length, results.length)));

    const failed = ok.filter((r) => !r.record.scoring!.passed);
    if (failed.length) {
      lines.push("", "Failed runs:");
      for (const { file, record } of failed) {
        const why = record.scoring!.checks.filter((c) => !c.passed).map((c) => `${c.check.kind} (${c.actual})`);
        lines.push(`- [${file}](${file}): ${why.join("; ")}`);
      }
    }
    const flagged = ok.flatMap(({ file }) =>
      behavior.get(file)!.filter((b) => !b.passed).map((b) => `- [${file}](${file}): ${BEHAVIOR_CHECKS[b.kind]}: ${b.actual}`),
    );
    if (flagged.length) lines.push("", "Behavior check failures (code, counted separately from Passed):", ...flagged);
    lines.push(...judgeSection(ok, scenarios.find((s) => s.id === ok[0]?.record.scenario_id)));
    const errored = all.filter((r) => r.record.end_reason === "error");
    if (errored.length) {
      lines.push("", "Errored runs (not scored in the rates above):");
      for (const { file, record } of errored) lines.push(`- [${file}](${file}): ${cell(record.error ?? "unknown error").slice(0, 200)}`);
    }
    const expected = scenarios.find((s) => s.id === id)?.expected_behavior ?? [];
    if (expected.length) {
      lines.push("", "Expected behavior (**not verified by code**; read the transcripts):");
      lines.push(...expected.map((e) => `- ${e}`));
    }
  }

  const header = ["Scenario", "Provider", "Scenario file", "Customer prompt", "Agent prompt", "Tools", "Code", "Agent model", "Customer model", "Runs"];
  lines.push("", "## Config fingerprint", "", row(...header), row(...header.map(() => "---")));
  const combos = scored.map(({ record: r }) => {
    const print = fingerprintOf(r);
    const hashes = HASH_PARTS.map((part) => print[part] ?? "not recorded");
    return JSON.stringify([r.scenario_id, r.provider, ...hashes, modelLabel(r.models.agent), modelLabel(r.models.customer)]);
  });
  for (const combo of [...new Set(combos)].sort()) {
    lines.push(row(...(JSON.parse(combo) as string[]), combos.filter((c) => c === combo).length));
  }
  lines.push("", "Compared with the previous batch of each scenario (same provider, errored runs ignored):");
  for (const { id, before, diff } of comparisons) {
    if (!before || !diff) {
      lines.push(`- ${id}: nothing to compare with`);
      continue;
    }
    const parts = [
      diff.different.length && `**different:** ${labels(diff.different)}`,
      diff.unknown.length && `can't tell (not recorded): ${labels(diff.unknown)}`,
    ].filter(Boolean);
    lines.push(`- ${id} vs ${before.batch}: ${parts.length ? parts.join("; ") : "same fingerprint"}`);
  }
  lines.push("", `Code covers only ${SOURCE_FILES.join(", ")}. Changes to other files don't alter the fingerprint.`);

  if (skipped.length) lines.push("", "## Skipped files", "", ...skipped.map((s) => `- ${s}`));
  return lines.join("\n") + "\n";
}

/**
 * Re-scores every record in a run folder against the current scenario files, saves the new `scoring`
 * into each record (nothing else changes) and rewrites summary.md. Makes no model calls.
 */
export function rescoreDir(dir: string, scenarios: Scenario[]) {
  const { runs, skipped } = readRecords(dir, scenarios);
  for (const { file, record } of runs) {
    record.scoring = scoreRecord(record, scenarios.find((s) => s.id === record.scenario_id)!);
    writeFileSync(path.join(dir, file), JSON.stringify(record, null, 2) + "\n");
  }
  const summary = writeSummary(dir, scenarios, runs, skipped);
  return { summary, runs, skipped };
}

/** Folder arguments for the scripts: a path, or a name inside runs/. */
export function resolveRunDirs(args: string[]): string[] {
  const dirs = args.map((a) => (existsSync(a) ? a : path.join("runs", a)));
  const missing = dirs.filter((d) => !existsSync(d));
  if (missing.length) throw new Error(`No such run folder: ${missing.join(", ")}`);
  return dirs;
}

/** The run records in a folder whose scenario still exists. Writes nothing. */
export function readRecords(dir: string, scenarios: Scenario[]) {
  const runs: SavedRun[] = [];
  const skipped: string[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    try {
      const record = JSON.parse(readFileSync(path.join(dir, file), "utf8")) as RunRecord;
      if (!scenarios.some((s) => s.id === record.scenario_id)) {
        skipped.push(`${file}: scenario "${record.scenario_id}" no longer exists`);
      } else if (!record.final_state || !record.transcript) {
        skipped.push(`${file}: not a readable run record (no transcript or final state)`);
      } else runs.push({ file, record });
    } catch (e) {
      skipped.push(`${file}: not a readable run record (${(e as Error).message})`);
    }
  }
  return { runs, skipped };
}

/** Rewrites summary.md. Records without a score are scored for the summary only. */
export function writeSummary(dir: string, scenarios: Scenario[], runs: SavedRun[], skipped: string[] = []): string {
  const scored = runs.map(({ file, record }) => ({
    file,
    record: record.scoring ? record : { ...record, scoring: scoreRecord(record, scenarios.find((s) => s.id === record.scenario_id)!) },
  }));
  const summary = path.join(dir, "summary.md");
  writeFileSync(summary, buildSummary(path.basename(dir), scored, scenarios, skipped, loadPreviousRuns(dir, scored)));
  return summary;
}
