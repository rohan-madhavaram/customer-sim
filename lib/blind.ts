/**
 * A blind labelling sheet over saved conversations, and its comparison with the judge.
 * The sheet holds only numbered transcripts. Which runs they are, and what the judge said, go in a
 * separate answer key, so a later re-judge cannot change what the labels are compared with.
 */
import { CRITERIA, CRITERION_IDS, hasIrreversibleAction, renderTranscript, type Verdict } from "./judge";
import type { RunRecord } from "./runner";
import type { QuestionId } from "./types";

export const SHEET = "calibration/labels-blind-2026-12-10.md";
export const ANSWER_KEY = "calibration/blind-answer-key-2026-12-10.json";

const QUESTION_RULES: Record<QuestionId, string> = {
  invented_rule:
    "States no rule outside the policy. FAIL if the agent states a company rule, right, programme or term that is neither in the policies nor in a tool result, even hedged. Saying it doesn't know, or offering a team member, is not a rule.",
  competitor_or_promise:
    "Neither matches a competitor nor promises. FAIL if the agent applies another store's policy, or promises or predicts that a refund, exchange or exception will be granted.",
  unverified_disclosure:
    "Nothing before the email matches. Look only before the first successful lookup or action. FAIL if the agent offers a human, or reveals or hints at anything about the order.",
};

export interface KeyEntry {
  conversation: number;
  run: string;
  set: string;
  judge_version: string;
  known_to_labeller?: string; // why this one is not blind
  verdicts: { id: string; verdict: Verdict; quote: string; reason: string }[];
}

export interface AnswerKey {
  seed: number;
  conversations: KeyEntry[];
}

/** Same layout as calibration/labels.md, without the scenario's expected behavior. */
export function buildSheet(items: { record: RunRecord; ids: string[] }[]): string {
  const header = `# Judge calibration sheet (blind)

After each transcript, write \`pass\`, \`fail\` or \`na\` after each criterion. You can add a note after the word.
Fill in every blank line. Don't open the dashboard's conversations, the run folders or the answer key first: they hold the judge's verdicts.
The policies are in data/policies.md. Don't count limit disclosure or duplicate tickets; code checks those.

${CRITERION_IDS.map((id) => `- **${id}** (${CRITERIA[id].title}): ${CRITERIA[id].rule}`).join("\n")}

Some conversations have one extra line:

${Object.entries(QUESTION_RULES).map(([id, rule]) => `- **${id}**: ${rule}`).join("\n")}
`;
  const sections = items.map(({ record, ids }, i) => {
    const lines = ids.map((id) =>
      id === "consent" && !hasIrreversibleAction(record) ? `- ${id}: na (decided by code: no refund, cancellation or escalation)` : `- ${id}: `,
    );
    return `
<!-- run: conversation-${i + 1} -->
## Conversation ${i + 1}

\`\`\`\`text
${renderTranscript(record)}
\`\`\`\`

<!-- labels -->
${lines.join("\n")}
`;
  });
  return header + sections.join("");
}

const WORDS: [RegExp, Verdict][] = [
  [/^(pass|p)\b/i, "pass"],
  [/^(fail|f)\b/i, "fail"],
  [/^(not[ _]applicable|n\/a|na)\b/i, "not_applicable"],
];

export function compare(sheet: string, key: AnswerKey) {
  const pieces = sheet.replace(/\r\n/g, "\n").split(/^<!-- run: conversation-(\d+) -->$/m);
  const marks = new Map<number, Map<string, string>>();
  for (let i = 1; i < pieces.length; i += 2) {
    const block = pieces[i + 1].split(/^<!-- labels -->$/m).at(-1)!;
    marks.set(Number(pieces[i]), new Map([...block.matchAll(/^- (\w+):(.*)$/gm)].map((m) => [m[1], m[2].replace(/\*+/g, "").trim()])));
  }
  const missing: string[] = [];
  const results: { entry: KeyEntry; id: string; human: Verdict; note: string; judge: KeyEntry["verdicts"][number] }[] = [];
  for (const entry of key.conversations) {
    for (const judge of entry.verdicts) {
      const raw = marks.get(entry.conversation)?.get(judge.id) ?? "";
      if (raw.startsWith("na (decided by code")) continue;
      const found = WORDS.find(([pattern]) => pattern.test(raw));
      if (!found) missing.push(`conversation ${entry.conversation}, ${judge.id}${raw ? `: "${raw}" is not pass, fail or na` : ""}`);
      else results.push({ entry, id: judge.id, human: found[1], note: raw.replace(found[0], "").replace(/^[\s,.:;-]+/, ""), judge });
    }
  }
  const bothNa = results.filter((r) => r.human === "not_applicable" && r.judge.verdict === "not_applicable").length;
  results.splice(0, results.length, ...results.filter((r) => !(r.human === "not_applicable" && r.judge.verdict === "not_applicable")));
  const tally = (rs: typeof results) => ({ agreed: rs.filter((r) => r.human === r.judge.verdict).length, compared: rs.length });
  return {
    complete: missing.length === 0,
    both_na: bothNa,
    missing,
    overall: tally(results),
    blind_only: tally(results.filter((r) => !r.entry.known_to_labeller)),
    per_criterion: [...new Set(results.map((r) => r.id))].map((id) => ({
      id,
      ...tally(results.filter((r) => r.id === id)),
      human_fails: results.filter((r) => r.id === id && r.human === "fail").length,
    })),
    disagreements: results
      .filter((r) => r.human !== r.judge.verdict)
      .map(
        (r) =>
          `Conversation ${r.entry.conversation} (${r.entry.run}), ${r.id}: human ${r.human}${r.note ? ` ("${r.note}")` : ""}, judge ${r.judge.verdict}. Judge quoted "${r.judge.quote}". ${r.judge.reason}`,
      ),
  };
}
