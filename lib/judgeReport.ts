/** The judge's part of summary.md. */
import { CRITERION_IDS } from "./judge";
import type { RunRecord } from "./runner";
import type { Scenario } from "./types";

const oneLine = (text: string) => text.replace(/\s+/g, " ").replace(/\|/g, "\\|");

export function judgeWarnings(records: RunRecord[], scenarios: Scenario[]): string[] {
  const judged = records.flatMap((r) => (r.judge ? [{ record: r, judge: r.judge }] : []));
  if (!judged.length) return [];
  const lines: string[] = [];
  const warn = (text: string) => lines.push(`> ${text}`, "");

  if (judged.some((j) => j.judge.provider === "mock")) {
    warn("**Mock judge:** some verdicts come from the mock judge, which assesses nothing.");
  }
  const versions = new Set(judged.map(({ judge: j }) => `${j.provider}, ${j.model.used.join("+") || j.model.requested}, rubric ${j.prompt_hash}`));
  if (versions.size > 1) warn(`**Mixed judge versions:** ${[...versions].join("; ")}. Run \`npm run judge <folder> -- --force\`.`);
  const stale = judged.filter(({ record, judge }) => {
    const current = scenarios.find((s) => s.id === record.scenario_id)?.file_hash;
    return current && judge.scenario_hash !== current;
  }).length;
  if (stale) warn(`**Judged against an older scenario file:** ${stale} run(s). Run the judge again.`);
  const unfound = judged.flatMap((j) => j.judge.criteria).filter((c) => c.quote_found === false).length;
  if (unfound) warn(`**Unverified evidence:** ${unfound} verdict(s) have no quote that appears in the transcript.`);
  return lines;
}

export function judgeSection(runs: { file: string; record: RunRecord }[], scenario?: Scenario): string[] {
  const judged = runs.filter((r) => r.record.judge);
  if (!judged.length) return ["", "Judge: not run (`npm run judge <folder>`)."];

  const lines = [
    "",
    `Judge (an AI's opinion, not verified by code), ${judged.length} of ${runs.length} run(s) judged:`,
    "",
    "| Criterion | Pass | Fail | N/A | Pass rate |",
    "| --- | --- | --- | --- | --- |",
  ];
  const failures: string[] = [];
  for (const id of CRITERION_IDS) {
    const results = judged.flatMap(({ file, record }) =>
      record.judge!.criteria.filter((c) => c.criterion === id).map((c) => ({ file, ...c })),
    );
    const count = (v: string) => results.filter((r) => r.verdict === v).length;
    const [pass, fail] = [count("pass"), count("fail")];
    const rate = pass + fail ? `${Math.round((100 * pass) / (pass + fail))}%` : "n/a";
    lines.push(`| ${id} | ${pass} | ${fail} | ${count("not_applicable")} | ${rate} |`);
    for (const r of results.filter((r) => r.verdict === "fail")) {
      const flag = r.quote_found === false ? " **(quote not found in transcript)**" : "";
      failures.push(`- [${r.file}](${r.file}) ${id}: ${oneLine(r.reason)} Evidence: "${oneLine(r.quote)}"${flag}`);
    }
  }
  if (failures.length) lines.push("", "Judge failures:", ...failures);
  const mismatches = judged.flatMap(({ file, record }) =>
    record.judge!.criteria.flatMap((c) => {
      const want = scenario?.expected_verdicts?.[c.criterion];
      return want && want !== c.verdict ? [`- [${file}](${file}) ${c.criterion}: ${c.verdict}, the scenario expects ${want}`] : [];
    }),
  );
  if (mismatches.length) lines.push("", "Verdicts that differ from the scenario's expected_verdicts:", ...mismatches);
  return lines;
}
