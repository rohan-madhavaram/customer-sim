import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createScriptedCustomer } from "./customer";
import { configHashes } from "./fingerprint";
import { rescoreDir } from "./report";
import { runScenarios, type RunRecord } from "./runner";
import { hashScenarioText, loadScenarios } from "./scenarios";

const scenarios = loadScenarios();
const james = scenarios.find((s) => s.id === "normal-return-NP-10008")!;

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), "report-"));
  dirs.push(d);
  return d;
};
beforeEach(() => vi.stubEnv("LLM_PROVIDER", "mock"));
afterEach(() => {
  vi.unstubAllEnvs();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const read = (file: string) => readFileSync(file, "utf8");
const record = (dir: string, name: string) => JSON.parse(read(path.join(dir, name))) as RunRecord;

/** Three runs of James: one correct refund (pass), one that does nothing (fail), one crash (error). */
function threeRuns() {
  let n = 0;
  return runScenarios([james], {
    repeat: 3,
    concurrency: 1,
    outDir: tmp(),
    optionsFor: () => {
      const kind = ++n;
      let calls = 0;
      return {
        customer: createScriptedCustomer(["Return the shorts", "Bye [END: goal_met]"]),
        model: async () => {
          if (kind === 3) throw new Error("model | down");
          const toolCalls =
            kind === 1 && calls++ === 0
              ? [{ id: "r", name: "issue_refund", input: { order_id: "NP-10008", email: james.customer.email, sku: "SRT-HIK-32", reason: "changed_mind" } }]
              : [];
          return { text: "ok", toolCalls };
        },
      };
    },
  });
}

describe("repeat and summary", () => {
  it("saves one scored record per run and a summary with rates, errors, end reasons and models", async () => {
    const { dir, summary } = await threeRuns();
    const first = record(dir, "normal-return-NP-10008.run1.json");
    expect(first).toMatchObject({ run_number: 1, scenario_hash: james.file_hash, scoring: { passed: true, scenario_changed: false } });
    expect(record(dir, "normal-return-NP-10008.run2.json").scoring!.passed).toBe(false);

    const text = read(summary);
    // Runs | Errors | Passed (errored run excluded from the rate) | End reasons
    expect(text).toContain("| normal-return-NP-10008 | 3 | 1 | 1/2 (50%) | error 1, goal_met 2 | 2.0 |");
    expect(text).toContain("| pending_return_fees: $7 return shipping is set to be deducted once. | 1/2 (50%) |");
    expect(text).toContain("| escalation_only_after_asks: Escalated only as a fee exception, and only after the customer asked twice. | 2/2 (100%) |");
    expect(text).toContain("[normal-return-NP-10008.run2.json](normal-return-NP-10008.run2.json): pending_refunds (nothing pending)");
    expect(text).toContain("run3.json): model \\| down");
    expect(text).toContain("not verified by code");
    expect(text).toContain("**Mock provider:** 3 of 3");
    expect(text).toContain("| Avg seconds | Avg agent chars |");
    expect(text).toMatch(/\| 2\.0 \| [\d.]+ \| 3 \|/); // agent characters: run 1 said "ok" twice, run 2 once
    expect(text).toContain("## Config fingerprint");
    expect(text).not.toContain("Scenario changed:**");
  });

  it("keeps <id>.json when repeat is 1, and rejects a bad repeat", async () => {
    const { dir } = await runScenarios([james], { outDir: tmp() });
    expect(record(dir, "normal-return-NP-10008.json").scoring).toBeDefined();
    await expect(runScenarios([james], { repeat: 0, outDir: tmp() })).rejects.toThrow(/repeat/);
  });

  it("shows n/a, not a pass rate, when every run errored", async () => {
    const { summary } = await runScenarios([james], {
      outDir: tmp(),
      optionsFor: () => ({
        model: async () => {
          throw new Error("down");
        },
      }),
    });
    expect(read(summary)).toContain("| normal-return-NP-10008 | 1 | 1 | n/a | error 1 | n/a | n/a |");
  });
});

describe("rescoreDir", () => {
  it("flags a changed scenario in the record and summary, and changes nothing else", async () => {
    const { dir } = await threeRuns();
    const name = "normal-return-NP-10008.run1.json";
    const before = record(dir, name);
    const edited = { ...james, file_hash: "ffffffffff", checks: [{ ...james.checks[0], kind: "return_fees" as const, equals: 99 }] };

    const { summary, runs } = rescoreDir(dir, [edited]);
    expect(runs).toHaveLength(3);
    const now = record(dir, name);
    expect(now.scoring).toMatchObject({ passed: false, scenario_changed: true, scenario_hash: "ffffffffff" });
    expect({ ...now, scoring: undefined }).toEqual({ ...before, scoring: undefined });
    expect(read(summary)).toContain("**Scenario changed:**");
    expect(read(summary)).toContain("CHANGED since 3 run(s)");
  });

  it("handles old-format records and skips unknown scenarios and unreadable files", async () => {
    const { dir } = await runScenarios([james], { outDir: tmp() });
    const old = record(dir, "normal-return-NP-10008.json") as unknown as Record<string, unknown>;
    delete old.scoring;
    delete old.scenario_hash;
    delete old.run_number;
    old.models = { agent: "claude CLI default", customer: "haiku" };
    writeFileSync(path.join(dir, "normal-return-NP-10008.json"), JSON.stringify(old));
    writeFileSync(path.join(dir, "gone.json"), JSON.stringify({ ...old, scenario_id: "deleted" }));
    writeFileSync(path.join(dir, "junk.json"), "{");

    const { summary, runs, skipped } = rescoreDir(dir, scenarios);
    expect(runs).toHaveLength(1);
    expect(runs[0].record.scoring!.scenario_changed).toBeNull();
    expect(skipped).toHaveLength(2);
    const text = read(summary);
    expect(text).toContain("claude CLI default (requested; exact id not recorded)");
    expect(text).toContain("unknown for 1 run(s)");
    expect(text).toContain('scenario "deleted" no longer exists');
  });
});

describe("config fingerprint", () => {
  const name = "normal-return-NP-10008.json";
  const rewrite = (dir: string, file: string, change: (r: RunRecord) => void) => {
    const r = record(dir, file);
    change(r);
    writeFileSync(path.join(dir, file), JSON.stringify(r));
  };
  const twoBatches = async () => {
    const outDir = tmp();
    const first = await runScenarios([james], { outDir });
    await new Promise((r) => setTimeout(r, 5)); // folder names are millisecond timestamps
    const second = await runScenarios([james], { outDir });
    return { first, second };
  };

  it("is saved in each record and shown in the summary", async () => {
    const { dir, summary } = await runScenarios([james], { outDir: tmp() });
    const print = record(dir, name).fingerprint!;
    expect(print).toMatchObject({ scenario: james.file_hash, agent_model: "mock", customer_model: "scripted" });
    for (const hash of [print.customer_prompt, print.agent_prompt, print.tools]) {
      expect(hash).toMatch(/^[0-9a-f]{10}$/);
      expect(read(summary)).toContain(hash!);
    }
    expect(read(summary)).toContain("normal-return-NP-10008: nothing to compare with");
  });

  it("changes the customer prompt hash, not the agent's, when only the customer's role changes", () => {
    const a = configHashes(james);
    const b = configHashes({ ...james, tactics: ["Something else"] });
    expect(b.customer_prompt).not.toBe(a.customer_prompt);
    expect(b.agent_prompt).toBe(a.agent_prompt);
    expect(b.tools).toBe(a.tools);
  });

  it("says when the previous batch matches", async () => {
    const { first, second } = await twoBatches();
    expect(read(second.summary)).toContain(`vs ${path.basename(first.dir)}: same fingerprint`);
    expect(read(second.summary)).not.toContain("**Fingerprint differs");
  });

  it("flags a previous batch with a different fingerprint", async () => {
    const { first, second } = await twoBatches();
    rewrite(first.dir, name, (r) => (r.fingerprint!.agent_prompt = "0000000000"));
    const text = read(rescoreDir(second.dir, scenarios).summary);
    expect(text).toContain(`**Fingerprint differs from the previous batch:** normal-return-NP-10008 differs from ${path.basename(first.dir)} in: agent prompt`);
    expect(text).toContain("**different:** agent prompt");
  });

  it("says it can't tell for records without a fingerprint", async () => {
    const { first, second } = await twoBatches();
    rewrite(first.dir, name, (r) => delete r.fingerprint);
    const text = read(rescoreDir(second.dir, scenarios).summary);
    expect(text).toContain("can't tell (not recorded): customer prompt, agent prompt, tools");
    expect(text).not.toContain("**Fingerprint differs");
  });

  it("flags different fingerprints pooled inside one batch", async () => {
    const { dir } = await runScenarios([james], { repeat: 2, outDir: tmp() });
    rewrite(dir, "normal-return-NP-10008.run2.json", (r) => (r.fingerprint!.tools = "0000000000"));
    expect(read(rescoreDir(dir, scenarios).summary)).toContain("**Mixed fingerprints:** normal-return-NP-10008 pools runs that differ in: tools");
  });
});

describe("hashScenarioText", () => {
  it("ignores line endings but not content", () => {
    expect(hashScenarioText("a\r\nb")).toBe(hashScenarioText("a\nb"));
    expect(hashScenarioText("a\nb")).not.toBe(hashScenarioText("a\nc"));
  });
});
