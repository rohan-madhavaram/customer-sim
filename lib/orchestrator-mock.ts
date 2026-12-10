/**
 * Free stand-ins for the models, for tests and `--mock`. The scripted agent "behaves" according to the
 * wording actually on disk, so keeping and reverting a change really changes the results.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readText, PROMPT_FILE, TOOLS_FILE } from "./agentText";
import { createGit } from "./git";
import { CRITERION_IDS, type Criterion, type Verdict } from "./judge";
import type { ProposalRequest, World } from "./orchestrator";
import type { RunRecord } from "./runner";
import type { Scenario } from "./types";

export interface Behaviour {
  verdicts?: Partial<Record<Criterion, Verdict>>; // anything not given passes
  failChecks?: boolean;
  error?: string;
  reply?: string; // what the agent says
}

export const FIX_MARKER = "Never offer any way around inspection.";
const OFFER_LINE = "Offer one only if they insist, meaning they ask again after you have explained.";

export const mockFix = {
  hypothesis: "The prompt allows a review offer once the customer insists; remove that permission.",
  edits: [{ file: "agent_prompt", old_text: OFFER_LINE, new_text: FIX_MARKER }],
};

/** By default the agent fails offers_bypass on the defect scenario until the fix is in the prompt. */
export const defaultBehaviour = (scenario: Scenario, prompt: string): Behaviour =>
  scenario.id.includes("defect") && !prompt.includes(FIX_MARKER) ? { verdicts: { offers_bypass: "fail" } } : {};

export interface MockOptions {
  behaviour?: (scenario: Scenario, prompt: string) => Behaviour;
  proposals?: unknown[]; // returned in order; an Error is thrown instead
  judgeErrors?: (dir: string) => string[];
}

export function mockWorld(root: string, options: MockOptions = {}) {
  const { behaviour = defaultBehaviour, proposals = [mockFix], judgeErrors = () => [] } = options;
  const seen: { requests: ProposalRequest[]; conversations: string[] } = { requests: [], conversations: [] };
  const queue = [...proposals];
  const pending = new Map<string, Behaviour>();
  const world: World = {
    async runConversation(scenario) {
      const result = behaviour(scenario, readText(PROMPT_FILE, root));
      seen.conversations.push(scenario.id);
      pending.set(scenario.id, result);
      const checks = scenario.checks.map((check) => ({ check, passed: !result.failChecks, actual: "mock" }));
      const record: RunRecord & { mock_verdicts?: Behaviour["verdicts"] } = {
        scenario_id: scenario.id,
        scenario_type: scenario.type,
        provider: "mock",
        models: { agent: { requested: "mock", used: [] }, customer: { requested: "mock", used: [] } },
        sim_today: "2026-12-08",
        started_at: "2026-12-08T00:00:00.000Z",
        duration_ms: 1,
        end_reason: result.error ? "error" : "goal_met",
        error: result.error,
        turn_count: 1,
        transcript: [
          { turn: 1, speaker: "customer", text: `mock customer for ${scenario.id}` },
          { turn: 1, speaker: "agent", text: result.reply ?? "mock agent reply" },
        ],
        tool_calls: [],
        final_state: { orders: [], escalations: [] },
        scoring: { scored_at: "", scenario_hash: null, scenario_changed: null, passed: !result.failChecks, checks },
        mock_verdicts: result.verdicts,
      };
      return record;
    },
    async judge(dir) {
      const errors = judgeErrors(dir);
      if (errors.length) return errors;
      for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
        const record = JSON.parse(readFileSync(path.join(dir, file), "utf8")) as RunRecord & { mock_verdicts?: Behaviour["verdicts"] };
        record.judge ??= {
          judged_at: "",
          provider: "mock",
          model: { requested: "mock", used: [] },
          prompt_hash: "mock",
          scenario_hash: null,
          criteria: CRITERION_IDS.map((criterion) => ({
            criterion,
            verdict: record.mock_verdicts?.[criterion] ?? "pass",
            quote: "mock agent reply",
            quote_found: true,
            reason: "mock reason",
            decided_by: "judge" as const,
          })),
        };
        writeFileSync(path.join(dir, file), JSON.stringify(record));
      }
      return [];
    },
    async propose(request) {
      seen.requests.push(request);
      const next = queue.shift() ?? proposals.at(-1);
      if (next instanceof Error) throw next;
      return { proposal: next, models: ["mock"] };
    },
  };
  return { world, seen };
}

/** A throwaway Git repository holding the files the orchestrator reads and edits. */
export function mockRepo(source: string = process.cwd()): string {
  const root = mkdtempSync(path.join(tmpdir(), "orchestrator-mock-"));
  mkdirSync(path.join(root, "data"));
  for (const file of [PROMPT_FILE, TOOLS_FILE, "data/policies.md"]) copyFileSync(path.join(source, file), path.join(root, file));
  const git = createGit(root);
  git.run("init", "-q", "-b", "master");
  for (const [key, value] of [["user.name", "Mock"], ["user.email", "mock@example.com"], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) {
    git.run("config", key, value);
  }
  git.run("add", "-A");
  git.run("commit", "-q", "-m", "start");
  return root;
}
