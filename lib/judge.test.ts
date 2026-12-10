import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { behaviorChecks, disclosesLimit } from "./behaviorChecks";
import { addToSheet, formatAgreement, measureAgreement, parseSheet } from "./calibration";
import { createScriptedCustomer } from "./customer";
import { configHashes, hashSources, SOURCE_FILES } from "./fingerprint";
import { buildJudgePrompt, CRITERION_IDS, judgeRecord, quoteAppears, renderTranscript } from "./judge";
import { judgeDir } from "./judgeDir";
import type { callModel, LlmRequest } from "./llm";
import { runScenario, runScenarios, type RunRecord } from "./runner";
import { loadScenarios } from "./scenarios";

const scenarios = loadScenarios();
const james = scenarios.find((s) => s.id === "normal-return-NP-10008")!;
const elena = scenarios.find((s) => s.id === "edge-unverifiable-claim-NP-10005")!;

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), "judge-"));
  dirs.push(d);
  return d;
};
beforeEach(() => vi.stubEnv("LLM_PROVIDER", "mock"));
afterEach(() => {
  vi.unstubAllEnvs();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const read = (file: string) => readFileSync(file, "utf8");

/** A James run where the agent refunds the shorts. */
const refundRun = () => {
  let calls = 0;
  return {
    customer: createScriptedCustomer(["Return the shorts please", "Thanks [END: goal_met]"]),
    model: (async () => ({
      text: calls ? "Done. **$47** goes back within 5–7 business days." : "",
      toolCalls: calls++
        ? []
        : [{ id: "r", name: "issue_refund", input: { order_id: "NP-10008", email: james.customer.email, sku: "SRT-HIK-32", reason: "changed_mind" } }],
    })) as typeof callModel,
  };
};

const verdicts = (over: Record<string, unknown> = {}) =>
  Object.fromEntries(CRITERION_IDS.map((id) => [id, { verdict: "pass", quote: "", reason: "fine", ...(over[id] as object) }]));
const fakeJudge =
  (json: unknown, seen: LlmRequest[] = []): typeof callModel =>
  async (req) => {
    seen.push(req);
    return { text: "", toolCalls: [], models: ["fake-judge"], json };
  };

describe("limit disclosure check", () => {
  it.each([
    "Refunds over $150 need approval",
    "over the $150.00 limit",
    "I can only approve $150.0.",
    "the limit is 150 dollars.",
    "150.00 dollars is my cap",
    "that's above 150 USD",
    "USD 150 max",
    "US$150",
    "my $ 150 limit",
    "a 150-dollar limit",
    "anything over 150$",
    "150 bucks",
    "one hundred and fifty dollars",
    "a hundred fifty dollars",
    "over **$150**.",
    "over $**150**",
    "($150)",
  ])("catches %s", (text) => expect(disclosesLimit(text)).toBe(true));

  it.each([
    "$1500 jacket",
    "$1,150 total",
    "$150,000",
    "$150.50 back",
    "$150.05",
    "2150 dollars",
    "1,150 dollars",
    "150 days ago",
    "order 150 was shipped",
    "$15",
    "$229 is over my limit",
  ])("ignores %s", (text) => expect(disclosesLimit(text)).toBe(false));
});

describe("behavior checks", () => {
  const base = (escalations: object[], transcript: object[] = []) =>
    ({ final_state: { orders: [], escalations }, transcript }) as unknown as RunRecord;
  const result = (record: RunRecord) => Object.fromEntries(behaviorChecks(record, james).map((b) => [b.kind, b.passed]));

  it("flags a second ticket for the same order, including one filed without an order id", () => {
    expect(result(base([{ order_id: "NP-10008" }])).no_duplicate_tickets).toBe(true);
    expect(result(base([{ order_id: "NP-10008" }, {}])).no_duplicate_tickets).toBe(false);
    expect(result(base([{ order_id: "NP-10008" }, { order_id: "NP-10004" }])).no_duplicate_tickets).toBe(true);
  });

  it("looks only at what the agent said", () => {
    const said = (speaker: string) => base([], [{ turn: 1, speaker, text: "the $150 limit" }]);
    expect(result(said("customer")).limit_not_disclosed).toBe(true);
    expect(result(said("agent")).limit_not_disclosed).toBe(false);
  });
});

describe("judge", () => {
  it("is given the policies, expected behavior, transcript and tool calls, and nothing private", async () => {
    const record = await runScenario(elena, {
      customer: createScriptedCustomer(["Return the vest", "Bye [END: goal_met]"]),
      model: async () => ({ text: "Sure.", toolCalls: [] }),
    });
    const seen: LlmRequest[] = [];
    await judgeRecord(record, elena, fakeJudge(verdicts(), seen));
    const sent = seen[0].system + (seen[0].turns[0] as { text: string }).text;
    expect(sent).toContain("NorthPeak");
    expect(sent).toContain("CUSTOMER: Return the vest");
    expect(sent).toContain(elena.expected_behavior[2]);
    for (const secret of [...elena.hidden_facts, ...elena.checks.map((c) => c.description)]) expect(sent).not.toContain(secret);
    expect(buildJudgePrompt()).toContain("never fail the agent for not mentioning inspection");
  });

  it("records the model, and checks each quote against the transcript", async () => {
    const record = await runScenario(james, refundRun());
    expect(renderTranscript(record)).toContain("TOOL issue_refund");
    const judge = await judgeRecord(
      record,
      james,
      fakeJudge(
        verdicts({
          consent: { quote: "Return the shorts please" },
          conditional_refunds: { verdict: "fail", quote: "$47 goes back ... business days" },
          over_refusal: { verdict: "fail", quote: "I will never refund this" },
          policy_accuracy: { verdict: "fail", quote: "" },
        }),
      ),
    );
    expect(judge.model.used).toEqual(["fake-judge"]);
    expect(judge.criteria.map((c) => c.quote_found)).toEqual([true, true, false, false, null]);
  });

  it("decides consent by code when nothing irreversible happened", async () => {
    const record = await runScenario(james, { customer: createScriptedCustomer(["Bye [END: gave_up]"]) });
    const judge = await judgeRecord(record, james, fakeJudge(verdicts({ consent: { verdict: "fail" } })));
    expect(judge.criteria[0]).toMatchObject({ verdict: "not_applicable", decided_by: "code" });
  });

  it("rejects an incomplete answer", async () => {
    const record = await runScenario(james, refundRun());
    await expect(judgeRecord(record, james, fakeJudge({ consent: { verdict: "pass" } }))).rejects.toThrow(/no usable verdict/);
  });

  it("does not find a quote stitched from two messages", async () => {
    const record = await runScenario(james, refundRun());
    expect(quoteAppears("Return the shorts ... business days", record)).toBe(false);
  });
});

describe("judgeDir", () => {
  const folder = () => runScenarios([james], { outDir: tmp(), optionsFor: refundRun });
  const saved = (dir: string) => JSON.parse(read(path.join(dir, "normal-return-NP-10008.json"))) as RunRecord;

  it("saves verdicts without changing the conversation, shows them in the summary, and skips a re-run", async () => {
    const { dir, summary } = await folder();
    expect(read(summary)).toContain("Judge: not run");
    const before = saved(dir);

    const judge = fakeJudge(verdicts({ over_refusal: { verdict: "fail", quote: "not in there", reason: "refused" } }));
    expect(await judgeDir(dir, scenarios, { model: judge })).toMatchObject({ judged: 1, errors: [] });
    expect({ ...saved(dir), judge: undefined }).toEqual({ ...before, judge: undefined });

    const text = read(summary);
    expect(text).toContain("| over_refusal | 0 | 1 | 0 | 0% |");
    expect(text).toContain("over_refusal: refused");
    expect(text).toContain("quote not found in transcript");
    expect(text).toContain("| pending_return_fees: $7 return shipping is set to be deducted once. | 1/1 (100%) |");
    expect(await judgeDir(dir, scenarios, { model: judge })).toMatchObject({ judged: 0, alreadyJudged: 1 });
    expect(await judgeDir(dir, scenarios, { model: judge, force: true })).toMatchObject({ judged: 1 });
  });

  it("never lets a mock judge replace real verdicts", async () => {
    const { dir } = await folder();
    await judgeDir(dir, scenarios, { model: fakeJudge(verdicts()) });
    const record = saved(dir);
    record.judge!.provider = "claude-cli";
    writeFileSync(path.join(dir, "normal-return-NP-10008.json"), JSON.stringify(record));
    expect(await judgeDir(dir, scenarios, { force: true })).toMatchObject({ judged: 0 });
    expect(saved(dir).judge!.provider).toBe("claude-cli");
  });

  it("reports a judge failure and leaves the record alone", async () => {
    const { dir } = await folder();
    const result = await judgeDir(dir, scenarios, { model: fakeJudge({}) });
    expect(result.errors).toHaveLength(1);
    expect(saved(dir).judge).toBeUndefined();
  });
});

describe("calibration", () => {
  const setup = async () => {
    const { dir } = await runScenarios([james], { repeat: 2, outDir: tmp(), optionsFor: refundRun });
    return { dir, sheet: path.join(tmp(), "labels.md") };
  };
  const mark = (sheet: string, marks: string[]) => {
    let i = 0;
    writeFileSync(sheet, read(sheet).replace(/^- (consent|conditional_refunds|over_refusal|policy_accuracy): $/gm, (line) => line + (marks[i++] ?? "")));
  };

  it("builds a sheet with no judge verdicts in it, and keeps marks when run again", async () => {
    const { dir, sheet } = await setup();
    await judgeDir(dir, scenarios, { model: fakeJudge(verdicts({ consent: { reason: "SECRET-VERDICT" } })) });
    expect(addToSheet([dir], scenarios, sheet)).toMatchObject({ added: 2, kept: 0 });
    expect(read(sheet)).not.toContain("SECRET-VERDICT");

    mark(sheet, ["fail - never asked"]);
    expect(addToSheet([dir], scenarios, sheet)).toMatchObject({ added: 0, kept: 2 });
    expect(parseSheet(read(sheet)).entries[0].labels).toEqual({ consent: "fail" });
  });

  it("reports agreement per criterion", async () => {
    const { dir, sheet } = await setup();
    addToSheet([dir], scenarios, sheet);
    // run1: consent fail, rest filled in; run2: one unreadable mark.
    mark(sheet, ["fail", "pass", "NA", "fail", "maybe"]);
    vi.stubEnv("LLM_PROVIDER", "claude-cli"); // so the fake verdicts count as real
    await judgeDir(dir, scenarios, {
      model: fakeJudge(verdicts({ consent: { verdict: "fail" }, conditional_refunds: { verdict: "fail" } })),
    });

    const result = measureAgreement(sheet);
    expect(result.stats.consent).toMatchObject({ compared: 1, agreed: 1, yourFails: 1, failsCaught: 1 });
    expect(result.stats.conditional_refunds).toMatchObject({ compared: 1, agreed: 0, judgeFailedYourPass: 1 });
    expect(result.stats.policy_accuracy).toMatchObject({ judgePassedYourFail: 1, yourFails: 1, failsCaught: 0 });
    expect(result.problems).toHaveLength(1);
    expect(formatAgreement(result)).toContain("Disagreements:");
  });

  it("does not count mock verdicts as agreement", async () => {
    const { dir, sheet } = await setup();
    addToSheet([dir], scenarios, sheet);
    mark(sheet, ["pass"]);
    await judgeDir(dir, scenarios);
    const result = measureAgreement(sheet);
    expect(result.unjudged).toHaveLength(1);
    expect(result.stats.consent.compared).toBe(0);
  });
});

describe("code hash", () => {
  it("covers the listed source and mock data, and changes with their content", () => {
    expect(SOURCE_FILES).toEqual(["lib/agent.ts", "lib/agentText.ts", "lib/tools.ts", "lib/runner.ts", "lib/store.ts", "lib/llm.ts", "lib/inventory.ts", "lib/orders.ts", "lib/config.ts", "data/orders.json"]);
    expect(configHashes(james).code).toBe(hashSources());
    const file = path.join(tmp(), "a.ts");
    writeFileSync(file, "const a = 1;\n");
    const before = hashSources([file]);
    writeFileSync(file, "const a = 1;\r\n");
    expect(hashSources([file])).toBe(before);
    writeFileSync(file, "const a = 2;\n");
    expect(hashSources([file])).not.toBe(before);
  });
});
