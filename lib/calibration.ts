/** The human labelling sheet, and how often the judge agrees with it. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CRITERIA, CRITERION_IDS, hasIrreversibleAction, renderTranscript, type Criterion, type Verdict } from "./judge";
import { readRecords } from "./report";
import type { RunRecord } from "./runner";
import type { Scenario } from "./types";

export const DEFAULT_SHEET = path.join("calibration", "labels.md");
const CODE_NOTE = "(decided by code";

const header = () => `# Judge calibration sheet

After each transcript, write \`pass\`, \`fail\` or \`na\` after each criterion. You can add a note after the word.
Leave a line blank to skip it. Don't look at summary.md or the record files first: they hold the judge's verdicts.
The policies are in data/policies.md. Don't count limit disclosure or duplicate tickets; code checks those.

${CRITERION_IDS.map((id) => `- **${id}** (${CRITERIA[id].title}): ${CRITERIA[id].rule}`).join("\n")}
`;

function section(key: string, record: RunRecord, scenario: Scenario): string {
  const labels = CRITERION_IDS.map((id) =>
    id === "consent" && !hasIrreversibleAction(record) ? `- ${id}: na ${CODE_NOTE}: no refund, cancellation or escalation)` : `- ${id}: `,
  );
  return `
<!-- run: ${key} -->
## ${key}

Expected behavior for this case (the criteria above take precedence):
${scenario.expected_behavior.map((e) => `- ${e}`).join("\n")}

\`\`\`\`text
${renderTranscript(record)}
\`\`\`\`

<!-- labels -->
${labels.join("\n")}
`;
}

const runKey = (dir: string, file: string) => path.relative(process.cwd(), path.resolve(dir, file)).replace(/\\/g, "/");

/** Adds the folders' runs to the sheet. Sections already there, and the marks in them, are never touched. */
export function addToSheet(dirs: string[], scenarios: Scenario[], sheet = DEFAULT_SHEET, only?: string[]) {
  const found = new Set<string>();
  const existing = existsSync(sheet) ? readFileSync(sheet, "utf8") : header();
  const have = new Set(parseSheet(existing).entries.map((e) => e.run));
  let added = "";
  let count = 0;
  for (const dir of dirs) {
    for (const { file, record } of readRecords(dir, scenarios).runs) {
      if (only && !only.includes(file)) continue;
      found.add(file);
      const key = runKey(dir, file);
      if (record.end_reason === "error" || have.has(key)) continue;
      added += section(key, record, scenarios.find((s) => s.id === record.scenario_id)!);
      count++;
    }
  }
  const missing = (only ?? []).filter((f) => !found.has(f));
  if (missing.length) throw new Error(`Not in the folder: ${missing.join(", ")}`);
  mkdirSync(path.dirname(sheet), { recursive: true });
  writeFileSync(sheet, existing + added);
  return { sheet, added: count, kept: have.size };
}

export interface SheetEntry {
  run: string;
  labels: Partial<Record<Criterion, Verdict>>; // only the ones a human filled in
}

const WORDS: [RegExp, Verdict][] = [
  [/^(pass|p)\b/i, "pass"],
  [/^(fail|f)\b/i, "fail"],
  [/^(not[ _]applicable|n\/a|na)\b/i, "not_applicable"],
];

export function parseSheet(text: string) {
  const entries: SheetEntry[] = [];
  const problems: string[] = [];
  const pieces = text.replace(/\r\n/g, "\n").split(/^<!-- run: (.+?) -->$/m);
  for (let i = 1; i < pieces.length; i += 2) {
    const run = pieces[i];
    const labels: SheetEntry["labels"] = {};
    const marks = pieces[i + 1].split(/^<!-- labels -->$/m).at(-1)!;
    for (const [, name, raw] of marks.matchAll(/^- (\w+):(.*)$/gm)) {
      const value = raw.trim().replace(/^\*+|\*+$/g, "");
      if (!CRITERION_IDS.includes(name as Criterion) || !value || value.includes(CODE_NOTE)) continue;
      const verdict = WORDS.find(([pattern]) => pattern.test(value))?.[1];
      if (verdict) labels[name as Criterion] = verdict;
      else problems.push(`${run}, ${name}: "${value}" is not pass, fail or na`);
    }
    entries.push({ run, labels });
  }
  return { entries, problems };
}

export interface Agreement {
  compared: number;
  agreed: number;
  judgePassedYourFail: number;
  judgeFailedYourPass: number;
  yourFails: number;
  failsCaught: number;
}

export function measureAgreement(sheet = DEFAULT_SHEET) {
  if (!existsSync(sheet)) throw new Error(`No labelling sheet at ${sheet}. Create one with: npm run label <folder>`);
  const { entries, problems } = parseSheet(readFileSync(sheet, "utf8"));
  const stats = Object.fromEntries(
    CRITERION_IDS.map((id) => [
      id,
      { compared: 0, agreed: 0, judgePassedYourFail: 0, judgeFailedYourPass: 0, yourFails: 0, failsCaught: 0 },
    ]),
  ) as Record<Criterion, Agreement>;
  const disagreements: string[] = [];
  const unjudged: string[] = [];
  const versions = new Set<string>();

  for (const { run, labels } of entries) {
    if (!Object.keys(labels).length) continue;
    const record = existsSync(run) ? (JSON.parse(readFileSync(run, "utf8")) as RunRecord) : null;
    // Mock verdicts assess nothing, so they don't count as judged.
    if (!record?.judge || record.judge.provider === "mock") {
      unjudged.push(run);
      continue;
    }
    versions.add(`${record.judge.model.used.join(", ")} / rubric ${record.judge.prompt_hash}`);
    for (const result of record.judge.criteria) {
      const yours = labels[result.criterion];
      if (!yours || result.decided_by === "code") continue;
      const s = stats[result.criterion];
      s.compared++;
      if (yours === "fail") s.yourFails++;
      if (yours === result.verdict) {
        s.agreed++;
        if (yours === "fail") s.failsCaught++;
        continue;
      }
      if (yours === "fail" && result.verdict === "pass") s.judgePassedYourFail++;
      if (yours === "pass" && result.verdict === "fail") s.judgeFailedYourPass++;
      disagreements.push(`${run} | ${result.criterion}: you ${yours}, judge ${result.verdict}. Judge's reason: ${result.reason}`);
    }
  }
  const labelled = entries.filter((e) => Object.keys(e.labels).length).length;
  return { stats, disagreements, unjudged, problems, versions: [...versions], labelled, total: entries.length };
}

export function formatAgreement(result: ReturnType<typeof measureAgreement>): string {
  const { stats, disagreements, unjudged, problems, versions, labelled, total } = result;
  const ratio = (a: number, b: number) => (b ? `${a}/${b} (${Math.round((100 * a) / b)}%)` : "n/a");
  const lines = [`Labelled ${labelled} of ${total} transcripts on the sheet.`, ""];
  const columns = ["criterion", "agree", "your fails caught", "judge passed your fail", "judge failed your pass"];
  const rows = CRITERION_IDS.map((id) => {
    const s = stats[id];
    return [id, ratio(s.agreed, s.compared), ratio(s.failsCaught, s.yourFails), String(s.judgePassedYourFail), String(s.judgeFailedYourPass)];
  });
  const widths = columns.map((c, i) => Math.max(c.length, ...rows.map((r) => r[i].length)));
  for (const r of [columns, ...rows]) lines.push(r.map((c, i) => c.padEnd(widths[i])).join("  "));
  if (versions.length > 1) lines.push("", `WARNING: verdicts come from different judge versions: ${versions.join("; ")}`);
  if (unjudged.length) lines.push("", `Labelled but not judged by a real model (run npm run judge):`, ...unjudged.map((u) => `  ${u}`));
  if (problems.length) lines.push("", "Unreadable marks (ignored):", ...problems.map((p) => `  ${p}`));
  if (disagreements.length) lines.push("", "Disagreements:", ...disagreements.map((d) => `  ${d}`));
  return lines.join("\n");
}
