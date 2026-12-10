/**
 * Config fingerprint: what a run was made with, so runs with different setups aren't compared blindly.
 * The "code" part covers only SOURCE_FILES (source plus the mock orders): a change elsewhere, such as
 * scenarios.ts or evaluator.ts, leaves the fingerprint the same.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildSystemPrompt } from "./agent";
import { buildCustomerPrompt } from "./customer";
import type { RunRecord } from "./runner";
import { hashScenarioText as shortHash } from "./scenarios";
import { toolDefs } from "./tools";
import type { Scenario } from "./types";

export const FINGERPRINT_PARTS = ["scenario", "customer_prompt", "agent_prompt", "tools", "code", "agent_model", "customer_model"] as const;
export const HASH_PARTS = FINGERPRINT_PARTS.slice(0, 5);
export const SOURCE_FILES = ["lib/agent.ts", "lib/agentText.ts", "lib/tools.ts", "lib/runner.ts", "lib/store.ts", "lib/llm.ts", "lib/inventory.ts", "lib/orders.ts", "lib/config.ts", "data/orders.json"];
export type FingerprintPart = (typeof FINGERPRINT_PARTS)[number];
/** null = not recorded. */
export type Fingerprint = Record<FingerprintPart, string | null>;

type Model = RunRecord["models"]["agent"] | string; // older records stored a plain string

/** Exact ids the provider reported, else what was requested. */
const modelId = (model: Model): string =>
  typeof model === "string" ? model : [...model.used].sort().join(", ") || model.requested;

/** Hash of the source files' contents (line endings ignored). */
export const hashSources = (files: string[] = SOURCE_FILES): string =>
  shortHash(files.map((f) => readFileSync(path.resolve(process.cwd(), f), "utf8")).join("\0"));

/** Hashes of the prompts, tool definitions and source. Take this before a run, so it matches what the run saw. */
export function configHashes(scenario: Scenario) {
  return {
    scenario: scenario.file_hash ?? null,
    customer_prompt: shortHash(buildCustomerPrompt(scenario)),
    agent_prompt: shortHash(buildSystemPrompt()), // includes policies.md and SIM_TODAY
    tools: shortHash(JSON.stringify(toolDefs())),
    code: hashSources(),
  };
}

export function buildFingerprint(hashes: ReturnType<typeof configHashes>, models: RunRecord["models"]): Fingerprint {
  return { ...hashes, agent_model: modelId(models.agent), customer_model: modelId(models.customer) };
}

/** The record's fingerprint, or as much of one as an older record allows. */
export function fingerprintOf(record: RunRecord): Fingerprint {
  // Spread last: a part the record does have wins; parts added since it was written stay null.
  return {
    scenario: record.scenario_hash ?? null,
    customer_prompt: null,
    agent_prompt: null,
    tools: null,
    code: null,
    agent_model: modelId(record.models.agent),
    customer_model: modelId(record.models.customer),
    ...record.fingerprint,
  };
}

const values = (runs: RunRecord[], part: FingerprintPart) => [...new Set(runs.map((r) => fingerprintOf(r)[part]))].sort();

/** Parts that are known to differ between runs of the same set. */
export function mixedParts(runs: RunRecord[]): FingerprintPart[] {
  return FINGERPRINT_PARTS.filter((part) => values(runs, part).filter((v) => v !== null).length > 1);
}

/** Compares two sets of runs. `unknown` = some run didn't record that part, so it can't be told. */
export function compareFingerprints(a: RunRecord[], b: RunRecord[]) {
  const different: FingerprintPart[] = [];
  const unknown: FingerprintPart[] = [];
  for (const part of FINGERPRINT_PARTS) {
    const [x, y] = [values(a, part), values(b, part)];
    if (x.includes(null) || y.includes(null)) unknown.push(part);
    else if (x.join("\n") !== y.join("\n")) different.push(part);
  }
  return { different, unknown };
}
