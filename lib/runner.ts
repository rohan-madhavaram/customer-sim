import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createSession, runAgentTurn, type AgentEvent } from "./agent";
import { SIM_TODAY } from "./config";
import { createCustomer, customerModel, type Customer, type CustomerEndReason } from "./customer";
import { applyWarehouse, scoreRecord, type Scoring } from "./evaluator";
import { buildFingerprint, configHashes, type Fingerprint } from "./fingerprint";
import type { JudgeResult } from "./judge";
import { callModel, getProvider } from "./llm";
import { buildSummary, loadPreviousRuns, type SavedRun } from "./report";
import { createOrderStore, type OrderStore } from "./store";
import type { Scenario } from "./types";

export const DEFAULT_CONCURRENCY = 2;

export type EndReason = CustomerEndReason | "max_turns" | "error";

export interface RunRecord {
  scenario_id: string;
  scenario_type: Scenario["type"];
  scenario_hash?: string; // version of the scenario file that was run (absent in older records)
  fingerprint?: Fingerprint; // absent in older records
  run_number?: number; // 1..N with --repeat
  scoring?: Scoring;
  judge?: JudgeResult; // added later by `npm run judge`
  provider: string;
  // requested = what we asked for; used = exact ids the provider reported (empty if no call was made)
  models: Record<"agent" | "customer", { requested: string; used: string[] }>;
  sim_today: string;
  started_at: string; // real clock: bookkeeping only
  duration_ms: number;
  end_reason: EndReason; // goal_met / gave_up / escalated are the customer's own claim
  error?: string;
  turn_count: number; // customer messages sent
  transcript: { turn: number; speaker: "customer" | "agent"; text: string }[];
  tool_calls: { turn: number; name: string; input: unknown; output: unknown; is_error: boolean }[];
  final_state: Pick<OrderStore, "orders" | "escalations">; // as the chat left it
  after_warehouse_state?: Pick<OrderStore, "orders" | "escalations">; // only for scenarios with a warehouse finding
}

export interface RunOptions {
  customer?: Customer;
  model?: typeof callModel; // the agent's model
}

function requestedModels(): { agent: string; customer: string } {
  const provider = getProvider();
  if (provider === "mock") return { agent: "mock", customer: "scripted" };
  const fallback = provider === "anthropic" ? "claude-opus-5-5" : "claude CLI default";
  return { agent: process.env.LLM_MODEL || fallback, customer: customerModel() };
}

/** Alternates customer and agent until the customer ends it or max_turns. Never throws for model errors. */
export async function runScenario(scenario: Scenario, options: RunOptions = {}): Promise<RunRecord> {
  const started = new Date(); // real time on purpose: not simulation date logic
  const t0 = performance.now();
  const hashes = configHashes(scenario);
  const session = createSession(createOrderStore()); // fresh state for this run only
  const transcript: RunRecord["transcript"] = [];
  const toolCalls: RunRecord["tool_calls"] = [];
  let endReason: EndReason = "max_turns";
  let error: string | undefined;
  let turnCount = 0;
  const used = { agent: new Set<string>(), customer: new Set<string>() };
  const agentModel: typeof callModel = async (request) => {
    const response = await (options.model ?? callModel)(request);
    response.models?.forEach((m) => used.agent.add(m));
    return response;
  };

  const record = (turn: number, events: AgentEvent[]) => {
    for (const e of events) {
      if (e.type === "assistant") transcript.push({ turn, speaker: "agent", text: e.text });
      if (e.type !== "tool_result") continue;
      const call = events.find((c) => c.type === "tool_call" && c.id === e.id);
      const input = call?.type === "tool_call" ? call.input : undefined;
      toolCalls.push({ turn, name: e.name, input, output: e.output, is_error: e.isError });
    }
  };

  try {
    const customer = options.customer ?? createCustomer(scenario);
    let reply: string | null = null;
    for (let turn = 1; turn <= scenario.max_turns; turn++) {
      const message = await customer.next(reply);
      turnCount = turn;
      message.models?.forEach((m) => used.customer.add(m));
      transcript.push({ turn, speaker: "customer", text: message.text });
      if (message.end) {
        endReason = message.end;
        break;
      }
      const events: AgentEvent[] = [];
      try {
        await runAgentTurn(session, message.text, { model: agentModel, events });
      } finally {
        record(turn, events); // keep tool calls that ran even if the turn then failed
      }
      reply = events.flatMap((e) => (e.type === "assistant" ? [e.text] : [])).join("\n\n") || "(no reply)";
    }
  } catch (e) {
    endReason = "error";
    error = e instanceof Error ? e.message : String(e);
  }

  const requested = requestedModels();
  const models = {
    agent: { requested: requested.agent, used: [...used.agent] },
    customer: { requested: requested.customer, used: [...used.customer] },
  };
  const result: RunRecord = {
    scenario_id: scenario.id,
    scenario_type: scenario.type,
    scenario_hash: scenario.file_hash,
    provider: getProvider(),
    models,
    fingerprint: buildFingerprint(hashes, models),
    sim_today: SIM_TODAY,
    started_at: started.toISOString(),
    duration_ms: Math.round(performance.now() - t0),
    end_reason: endReason,
    error,
    turn_count: turnCount,
    transcript,
    tool_calls: toolCalls,
    final_state: { orders: session.store.orders, escalations: session.store.escalations },
  };
  if (scenario.warehouse) result.after_warehouse_state = applyWarehouse(result.final_state, scenario.warehouse);
  result.scoring = scoreRecord(result, scenario);
  return result;
}

export interface RunManyOptions {
  concurrency?: number;
  repeat?: number; // runs per scenario
  outDir?: string;
  optionsFor?: (scenario: Scenario) => RunOptions;
  onDone?: (record: RunRecord, file: string) => void;
}

/**
 * Runs each scenario `repeat` times with a concurrency limit. Writes <outDir>/<timestamp>/<id>.json
 * (<id>.run<n>.json when repeat > 1) for each run, then summary.md.
 */
export async function runScenarios(scenarios: Scenario[], options: RunManyOptions = {}) {
  const { concurrency = DEFAULT_CONCURRENCY, repeat = 1, outDir = "runs", optionsFor, onDone } = options;
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("concurrency must be a whole number of 1 or more");
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error("repeat must be a whole number of 1 or more");

  const dir = path.join(outDir, new Date().toISOString().replace(/[:.]/g, "-")); // no ":" on Windows
  mkdirSync(dir, { recursive: true });

  const jobs = scenarios.flatMap((scenario) => Array.from({ length: repeat }, (_, n) => ({ scenario, run: n + 1 })));
  const saved = new Array<SavedRun>(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const i = next++;
      const { scenario, run } = jobs[i];
      const record = { ...(await runScenario(scenario, optionsFor?.(scenario))), run_number: run };
      const name = repeat > 1 ? `${scenario.id}.run${run}.json` : `${scenario.id}.json`;
      const file = path.join(dir, name);
      writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
      saved[i] = { file: name, record };
      onDone?.(record, file);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));

  const summary = path.join(dir, "summary.md");
  writeFileSync(summary, buildSummary(path.basename(dir), saved, scenarios, [], loadPreviousRuns(dir, saved)));
  return { dir, summary, records: saved.map((s) => s.record) };
}
