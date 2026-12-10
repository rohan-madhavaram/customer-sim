/**
 * npm run orchestrate -- [--target <criterion>:<scenario id>]    start a run (real models)
 * npm run orchestrate -- --target <criterion>                    the scenario that fails it most
 * npm run orchestrate -- --resume <run id>                       continue a paused or interrupted run
 * npm run orchestrate -- --mock                                  free: scripted results, throwaway repository
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { customerModel } from "../lib/customer";
import { configHashes, hashSources } from "../lib/fingerprint";
import { judgeModel, judgeVersion } from "../lib/judge";
import { judgeDir } from "../lib/judgeDir";
import { callModel, getProvider } from "../lib/llm";
import { loadConfig, loadState, orchestratorModel, PROPOSAL_SCHEMA, resume, start, type Setup, type State, type World } from "../lib/orchestrator";
import { mockRepo, mockWorld } from "../lib/orchestrator-mock";
import { loadOrders } from "../lib/orders";
import { runScenario } from "../lib/runner";
import { hashScenarioText, loadScenarios } from "../lib/scenarios";
import { isServiceError } from "../lib/serviceErrors";
import type { Scenario } from "../lib/types";

const HELDOUT_DIR = path.join("data", "scenarios", "heldout");
const OUT_DIR = path.resolve("runs", "orchestrator");

const hashAll = (scenarios: Scenario[]) => hashScenarioText(scenarios.map((s) => `${s.id}:${s.file_hash}`).join("\n"));

function realWorld(scenarios: Scenario[], concurrency: number): World {
  return {
    runConversation: (scenario) => runScenario(scenario),
    judge: async (dir) => (await judgeDir(dir, scenarios, { concurrency, stopOn: isServiceError })).errors,
    async propose({ system, user, model }) {
      const response = await callModel({ system, turns: [{ role: "user", text: user }], tools: [], model, jsonSchema: PROPOSAL_SCHEMA });
      return { proposal: response.json, models: response.models ?? [] };
    },
    fingerprint: () => {
      const { agent_prompt, tools } = configHashes(scenarios[0]);
      return { agent_prompt, tools };
    },
  };
}

async function main() {
  const { values } = parseArgs({ options: { target: { type: "string" }, resume: { type: "string" }, mock: { type: "boolean", default: false } } });
  const saved = values.resume ? loadState(OUT_DIR, values.resume) : null;
  const mock = saved ? saved.mock : values.mock;
  if (mock) process.env.LLM_PROVIDER = "mock";
  else if (getProvider() === "mock") throw new Error("LLM_PROVIDER is mock. Set a real provider in .env.local, or pass --mock.");

  const config = saved?.config ?? loadConfig();
  const scenarios = loadScenarios();
  // A mock run borrows three real scenarios as stand-ins when there is no held-out set yet.
  const heldout = existsSync(HELDOUT_DIR) ? loadScenarios(HELDOUT_DIR) : mock ? scenarios.slice(0, 3).map((s) => ({ ...s, id: `heldout-${s.id}` })) : [];
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const setup: Setup = {
    root: saved?.root ?? (mock ? mockRepo() : process.cwd()),
    outDir: OUT_DIR,
    scenarios,
    heldout,
    orders: loadOrders(),
    world: undefined as unknown as World,
    versions: mock
      ? { agent_model: "mock", judge: "mock" }
      : {
          provider: getProvider(),
          agent_model: process.env.LLM_MODEL || "provider default",
          customer_model: customerModel(),
          judge_model: judgeModel(),
          judge_version: judgeVersion(scenarios[0]).prompt_hash,
          code: hashSources(),
          scenarios: hashAll(scenarios),
          heldout_scenarios: hashAll(heldout),
          orchestrator_model: orchestratorModel(),
        },
    log: (message) => console.log(message),
  };
  setup.world = mock ? mockWorld(setup.root).world : realWorld([...scenarios, ...heldout], config.concurrency);

  console.log(`${mock ? "Mock (free)" : `Provider: ${getProvider()} | orchestrator: ${orchestratorModel()}`} | repository: ${setup.root}`);
  const state: State = values.resume
    ? await resume(setup, values.resume)
    : await start(setup, { config, id: mock ? `${stamp}-mock` : stamp, mock, override: values.target });

  console.log(`Report: ${path.join(OUT_DIR, state.id, "report.md")}`);
  if (state.status === "paused") {
    console.log(`Paused: ${state.pauses.at(-1)!.message}\nResume with: npm run orchestrate -- --resume ${state.id}`);
    process.exitCode = 2;
  } else console.log(`Finished: ${state.stopReason}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
