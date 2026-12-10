/** runs/orchestrator/<id>/report.md, rebuilt from the saved state after every step. */
import { cellKey, find, heldoutBacks, heldoutMeasure, percent, pooled, replyGrowth, signedPercent, type Cell, type Target } from "./decide";
import { CRITERION_IDS } from "./judge";
import type { Round, State } from "./orchestrator";

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const table = (header: string[], rows: string[][]) => [header, header.map(() => "---"), ...rows].map((r) => `| ${r.map(cell).join(" | ")} |`);

function compare(before: Cell[], after: Cell[] | undefined, target?: Target): string[] {
  const keys = [...new Set([...before, ...(after ?? [])].map(cellKey))].sort();
  const get = (cells: Cell[] | undefined, key: string) => cells?.find((c) => cellKey(c) === key);
  return table(
    ["Criterion or check : scenario", "Before", "After"],
    keys.map((key) => [target && key === cellKey(target) ? `**${key} (target)**` : key, percent(get(before, key)), after ? percent(get(after, key)) : "not run"]),
  );
}

export function heldoutVerdict(state: State): string {
  const { heldoutBefore, heldoutAfter, target, config } = state;
  if (!heldoutBefore || !heldoutAfter || !target) return "The held-out comparison has not been made yet.";
  const what = target.kind === "criterion" ? target.name : "all code checks";
  const numbers = `${what} on the held-out set: ${percent(heldoutMeasure(heldoutBefore, target))} before, ${percent(heldoutMeasure(heldoutAfter, target))} after.`;
  if (!state.rounds.some((r) => r.decision === "keep")) return `${numbers} No change was kept, so any difference is run-to-run noise.`;
  const { adopt, why } = heldoutBacks(heldoutBefore, heldoutAfter, target, config);
  return `${numbers} **${why}${adopt ? "" : " Do not adopt."}**`;
}

/** What to do with the branch, once the run is done and something was kept. */
function adoption(state: State): string {
  const { heldoutBefore, heldoutAfter, target, config } = state;
  if (state.status !== "done" || !state.rounds.some((r) => r.decision === "keep")) return "";
  if (!heldoutBacks(heldoutBefore!, heldoutAfter!, target!, config).adopt) return "; **do not adopt**, see the held-out results";
  const flagged = state.rounds.some((r) => r.flag);
  return `; \`git merge ${state.branch}\` to adopt${flagged ? ", **after reading the flag below**" : ""}`;
}
function roundSection(round: Round, target: Target, baselineChars?: number): string[] {
  const lines = ["", `## Round ${round.n}: ${round.decision ?? "unfinished"}`, "", `Target: ${cellKey(target)}`];
  if (round.models.length) lines.push(`Proposed by: ${round.models.join(", ")}`);
  round.rejected.forEach((r, i) => lines.push("", `Rejected proposal ${i + 1}${r.hypothesis ? ` ("${cell(r.hypothesis)}")` : ""}:`, ...r.problems.map((p) => `- ${p}`)));
  if (round.hypothesis) lines.push("", `**Hypothesis:** ${round.hypothesis}`);
  if (round.diff) lines.push("", "```diff", round.diff, "```");
  if (round.commit) lines.push("", `Commit ${round.commit.slice(0, 7)}${round.revertCommit ? `, reverted by ${round.revertCommit.slice(0, 7)}` : ""}.`);
  if (round.chars !== undefined) lines.push("", `Agent characters per conversation: ${Math.round(round.chars)}${baselineChars ? ` (${signedPercent(replyGrowth(baselineChars, round.chars))} against the baseline)` : ""}.`);
  if (round.flag) lines.push("", `> **Flag:** ${round.flag}.`);
  if (round.after) lines.push("", ...compare(round.before, round.after, target));
  if (round.reasons.length) lines.push("", `**Decision: ${round.decision}.**`, ...round.reasons.map((r) => `- ${r}`));
  return lines;
}

export function buildReport(state: State): string {
  const lines = [`# Orchestrator run ${state.id}`, ""];
  if (state.mock) lines.push("> **Mock run:** scripted results. It says nothing about the real agent.", "");

  const last = state.pauses.at(-1);
  if (state.status === "paused" && last) {
    lines.push(
      `> **PAUSED** at ${last.where}: ${cell(last.message).slice(0, 300)}`,
      `> ${last.service ? "This is a usage limit or outage" : "This needs a look"}. Nothing was reverted because of it. Finished work is saved.`,
      `> Resume with: \`npm run orchestrate -- --resume ${state.id}\``,
      "",
    );
  } else if (state.status === "done") {
    lines.push(`Finished: ${state.stopReason}.`, "");
  }

  const kept = state.rounds.filter((r) => r.decision === "keep").length;
  lines.push(
    `- Orchestrator model: ${state.model}`,
    ...Object.entries(state.versions).map(([k, v]) => `- ${k.replace(/_/g, " ")}: ${v}`),
    `- Target: ${state.target ? cellKey(state.target) : "not picked yet"}`,
    `- Rounds: ${state.rounds.length}, kept: ${kept}`,
    `- Conversations: ${Object.values(state.conversations).reduce((a, b) => a + b, 0)}`,
    `- Agent characters per conversation at the baseline: ${state.baselineChars === undefined ? "not measured yet" : Math.round(state.baselineChars)}`,
    `- Branch: ${state.branch} (${state.baseBranch} is unchanged${adoption(state)})`,
  );
  for (const round of state.rounds.filter((r) => r.flag)) lines.push("", `> **Flag (round ${round.n}):** ${round.flag}.`);

  if (state.baseline) {
    lines.push("", "## Before and after", "");
    if (!kept) lines.push("No change has been kept, so the wording now is the wording at the start.", "");
    lines.push(...compare(state.baseline, state.current, state.target));
  }

  lines.push("", "## Held-out scenarios", "", "Never shown to the orchestrator's model. Run before the first round and after the last.", "");
  lines.push(heldoutVerdict(state));
  if (state.heldoutBefore) {
    lines.push("", ...compare(state.heldoutBefore, state.heldoutAfter));
    lines.push(
      "",
      ...table(
        ["Criterion, all held-out scenarios", "Before", "After"],
        CRITERION_IDS.map((id) => [id, percent(pooled(state.heldoutBefore!, id)), state.heldoutAfter ? percent(pooled(state.heldoutAfter, id)) : "not run"]),
      ),
    );
  }

  for (const round of state.rounds) lines.push(...roundSection(round, state.target!, state.baselineChars));

  if (state.pauses.length) {
    lines.push("", "## Pauses", "", "None of these reverted a change or counted against one.", "");
    lines.push(...state.pauses.map((p) => `- ${p.at}, ${p.where}${p.service ? " (limit or outage)" : ""}: ${cell(p.message).slice(0, 300)}`));
  }
  const errors = Object.entries(state.errors).flatMap(([batch, list]) => list.map((e) => `- ${batch}: ${cell(e).slice(0, 300)}`));
  if (errors.length) lines.push("", "## Conversation errors (not limits or outages)", "", ...errors);
  if (state.target && state.baseline && !find(state.baseline, state.target)) lines.push("", "Warning: the target is missing from the baseline.");
  return lines.join("\n") + "\n";
}
