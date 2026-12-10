/**
 * npm run sim                      run every scenario
 * npm run sim <id>                 run one scenario
 * npm run sim:mock [<id>]          free: mock agent + scripted customer
 * Options: --repeat <n>  --scenario <id>  --concurrency <n>  --mock  --dir <scenario folder>
 * Each batch is scored and summarised in runs/<timestamp>/summary.md.
 */
import { parseArgs } from "node:util";
import { getProvider } from "../lib/llm";
import { DEFAULT_CONCURRENCY, runScenarios } from "../lib/runner";
import { loadScenarios } from "../lib/scenarios";

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { scenario: { type: "string" }, concurrency: { type: "string" }, repeat: { type: "string" }, mock: { type: "boolean" }, dir: { type: "string" } },
  });
  if (values.mock) process.env.LLM_PROVIDER = "mock";

  const all = values.dir ? loadScenarios(values.dir) : loadScenarios();
  const wanted = values.scenario ? [values.scenario, ...positionals] : positionals;
  const unknown = wanted.filter((id) => !all.some((s) => s.id === id));
  if (unknown.length) {
    throw new Error(`Unknown scenario: ${unknown.join(", ")}\nAvailable:\n${all.map((s) => `  ${s.id}`).join("\n")}`);
  }
  const selected = wanted.length ? all.filter((s) => wanted.includes(s.id)) : all;
  const concurrency = values.concurrency ? Number(values.concurrency) : DEFAULT_CONCURRENCY;

  const repeat = values.repeat ? Number(values.repeat) : 1;

  console.log(`Provider: ${getProvider()} | scenarios: ${selected.length} x ${repeat} | concurrency: ${concurrency}`);
  const { records, summary } = await runScenarios(selected, {
    concurrency,
    repeat,
    onDone: (r, file) => {
      const verdict = r.end_reason === "error" ? "ERROR" : r.scoring?.passed ? "PASS" : "FAIL";
      console.log(`${verdict} ${r.scenario_id}${repeat > 1 ? ` #${r.run_number}` : ""}: ${r.end_reason}, ${r.turn_count} turns, ${r.tool_calls.length} tool calls, ${(r.duration_ms / 1000).toFixed(1)}s -> ${file}`);
      if (r.error) console.error(`  ${r.error}`);
    },
  });
  console.log(`Summary: ${summary}`);
  // Errors fail the command; failed checks are results, not command failures.
  if (records.some((r) => r.end_reason === "error")) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
