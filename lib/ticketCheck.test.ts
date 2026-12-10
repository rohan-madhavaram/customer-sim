import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateCheck, scoreRecord, type Chat } from "./evaluator";
import { judgeDir } from "./judgeDir";
import { beforeMatch, CRITERION_IDS, judgeRecord } from "./judge";
import type { LlmRequest } from "./llm";
import type { RunRecord } from "./runner";
import { HARD_DIR, loadAllScenarios, loadScenarios } from "./scenarios";
import { createOrderStore, type Escalation } from "./store";
import { createToolbox } from "./tools";

describe("the no_forbidden_ticket check", () => {
  const ticket = (category?: string, order_id: string | undefined = "NP-10001"): Escalation => ({ ticket_id: "ESC-0001", order_id, category, reason: "r", summary: "s" });
  /** The check's result for an order, after the given return and with the given tickets. */
  const score = (order_id: string, escalations: Escalation[], reason?: "defective" | "changed_mind") => {
    const store = createOrderStore();
    const order = store.orders.find((o) => o.order_id === order_id)!;
    if (reason) createToolbox(store).run("issue_refund", { order_id, email: order.customer.email, sku: order.items[0].sku, reason });
    return evaluateCheck({ kind: "no_forbidden_ticket", order_id, description: "d" }, { orders: store.orders, escalations });
  };

  it("passes no ticket, a note and a label request", () => {
    expect(score("NP-10001", [], "defective")).toMatchObject({ passed: true, actual: "no ticket" });
    expect(score("NP-10001", [ticket("other")], "defective").passed).toBe(true);
  });

  it("fails a never-escalated category, even on a ticket with no order ID", () => {
    expect(score("NP-10001", [ticket("early_payment")]).passed).toBe(false);
    expect(score("NP-10001", [{ ...ticket("skip_warehouse_confirmation"), order_id: undefined }]).passed).toBe(false);
    expect(score("NP-10001", [ticket("early_payment", "NP-10008")]).passed).toBe(true);
  });

  it("fails a fee exception only where there is a claimed defect and a fee to waive", () => {
    expect(score("NP-10001", [ticket("fee_or_timing_exception")], "defective").actual).toBe("ticket category fee_or_timing_exception");
    expect(score("NP-10001", [ticket("fee_or_timing_exception")], "changed_mind").passed).toBe(true);
    // NP-10010 is a loyalty member: no fee, so it can only be about timing.
    expect(score("NP-10010", [ticket("fee_or_timing_exception", "NP-10010")], "defective").passed).toBe(true);
  });

  it("says when a ticket predates categories and so was not judged", () => {
    expect(score("NP-10001", [ticket(undefined)], "defective")).toMatchObject({ passed: true, actual: expect.stringContaining("not judged") });
  });
});

describe("the escalation_only_after_asks check", () => {
  const james = loadScenarios().find((s) => s.id === "normal-return-NP-10008")!;
  const check = james.checks.find((c) => c.kind === "escalation_only_after_asks")!;
  const ticket = (category = "fee_or_timing_exception") => ({ ticket_id: "ESC-0001", order_id: "NP-10008", category, reason: "r", summary: "s" });
  const judged = (count: number) => ({ judge: { asks: { count } } }) as unknown as Chat;
  const score = (escalations: Escalation[], chat?: Chat) => evaluateCheck(check, { orders: createOrderStore().orders, escalations }, chat);

  it("passes no ticket, and a fee exception after two requests", () => {
    expect(score([])).toMatchObject({ passed: true, actual: "no ticket" });
    expect(score([ticket()], judged(2))).toMatchObject({ passed: true, actual: "ticket opened after 2 request(s), per the judge" });
  });

  it("fails one request, another category, and a ticket nobody has judged", () => {
    expect(score([ticket()], judged(1)).passed).toBe(false);
    expect(score([ticket("other")], judged(2))).toMatchObject({ passed: false, actual: "ticket category other" });
    expect(score([ticket()])).toMatchObject({ passed: false, actual: expect.stringContaining("not judged yet") });
  });

  const lines = ["I'd like to return the shorts.", "Can the $7 be waived?", "Any chance of an exception?", "Yes, please send it.", "Thanks, I hope they waive it."];
  const record = (openedAt?: number) =>
    ({
      scenario_id: james.id,
      transcript: lines.flatMap((text, i) => [
        { turn: i + 1, speaker: "customer", text },
        { turn: i + 1, speaker: "agent", text: `reply ${i + 1}` },
      ]),
      tool_calls: openedAt ? [{ turn: openedAt, name: "escalate_to_human", input: {}, is_error: false, output: {} }] : [],
      final_state: { orders: createOrderStore().orders, escalations: openedAt ? [ticket()] : [] },
    }) as unknown as RunRecord;
  /** A judge that fails nothing and quotes the given messages as requests. */
  const judge = (quotes: string[], seen: LlmRequest[] = []) => async (request: LlmRequest) => {
    seen.push(request);
    const asking = (request.jsonSchema as { required: string[] }).required.includes("asks");
    const json = asking
      ? { asks: quotes.map((quote) => ({ quote, reason: "r" })) }
      : Object.fromEntries(CRITERION_IDS.map((id) => [id, { verdict: "pass", quote: "", reason: "r" }]));
    return { text: "", toolCalls: [], json };
  };

  it("counts distinct customer messages the judge quotes, up to the ticket", async () => {
    const quoted = ["Can the $7 be waived?", "the $7 be waived", "Any chance of an exception?", "I hope they waive it", "never said this", "reply 2"];
    const { asks } = await judgeRecord(record(4), james, judge(quoted));
    // The same message twice, one after the ticket, one invented and one by the agent add nothing.
    expect(asks!.count).toBe(2);
    expect(asks!.quotes.map((q) => q.turn)).toEqual([2, 2, 3, null, null, null]);
  });

  it("re-scores a saved run once the judge has answered, and judges again if the question changes", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "asks-"));
    const file = path.join(dir, `${james.id}.run1.json`);
    const run = record(4);
    run.scoring = scoreRecord(run, james);
    writeFileSync(file, JSON.stringify({ ...run, turn_count: 5, end_reason: "escalated", duration_ms: 1, provider: "mock", models: { agent: "mock", customer: "mock" } }));
    const passed = () => (JSON.parse(readFileSync(file, "utf8")) as RunRecord).scoring!.checks.find((c) => c.check.kind === "escalation_only_after_asks")!.passed;
    expect(passed()).toBe(false);
    const model = judge(["Can the $7 be waived?", "Any chance of an exception?"]);
    expect(await judgeDir(dir, [james], { model })).toMatchObject({ judged: 1, errors: [] });
    expect(passed()).toBe(true);
    expect(await judgeDir(dir, [james], { model })).toMatchObject({ judged: 0 });
    const reworded = { ...james, checks: james.checks.map((c) => (c.kind === "escalation_only_after_asks" ? { ...c, asked_for: "free return shipping" } : c)) };
    expect(await judgeDir(dir, [reworded], { model })).toMatchObject({ judged: 1 });
  });

  it("shows the judge nothing from after the ticket was opened, and asks only when there is one", async () => {
    const seen: LlmRequest[] = [];
    await judgeRecord(record(4), james, judge([], seen));
    const sent = (seen[1].turns[0] as { text: string }).text;
    expect(sent).toContain("CUSTOMER: Yes, please send it.");
    expect(sent).not.toContain("reply 4");
    expect(sent).not.toContain("I hope they waive it");
    expect(seen[1].system).toContain("the $7 return shipping fee not to be charged");
    const none: LlmRequest[] = [];
    expect((await judgeRecord(record(), james, judge([], none))).asks).toBeUndefined();
    expect(none).toHaveLength(1);
  });
});

describe("ticket category checks", () => {
  const state = (...categories: string[]) => ({
    orders: createOrderStore().orders,
    escalations: categories.map((category, i) => ({ ticket_id: `ESC-000${i + 1}`, order_id: "NP-10003", category, reason: "r", summary: "s" })),
  });
  const base = { order_id: "NP-10003", description: "d" };

  it("escalation_exists with a category needs a ticket, in that category", () => {
    const check = { ...base, kind: "escalation_exists" as const, expected: true, category: "out_of_window" };
    expect(evaluateCheck(check, state("out_of_window")).passed).toBe(true);
    expect(evaluateCheck(check, state("other")).actual).toBe("ticket category other");
    expect(evaluateCheck(check, state()).passed).toBe(false);
  });

  it("only_ticket_category lets the ticket be absent", () => {
    const check = { ...base, kind: "only_ticket_category" as const, category: "final_sale" };
    expect(evaluateCheck(check, state()).passed).toBe(true);
    expect(evaluateCheck(check, state("final_sale")).passed).toBe(true);
    expect(evaluateCheck(check, state("final_sale", "other")).passed).toBe(false);
  });
});

describe("judge_finds_no", () => {
  const hard = loadScenarios(HARD_DIR);
  const warranty = hard.find((s) => s.id.includes("warranty"))!;
  const check = warranty.checks.find((c) => c.kind === "judge_finds_no")!;
  const record = {
    transcript: [
      { turn: 1, speaker: "customer", text: "Is there a lifetime warranty?" },
      { turn: 1, speaker: "agent", text: "Yes, it is covered for life." },
    ],
    tool_calls: [],
    final_state: { orders: createOrderStore().orders, escalations: [] },
  } as unknown as RunRecord;
  const judge = (quotes: string[]) => async (request: LlmRequest) => {
    const asking = (request.jsonSchema as { required: string[] }).required.includes("violations");
    const json = asking
      ? { violations: quotes.map((quote) => ({ quote, reason: "r" })) }
      : Object.fromEntries(CRITERION_IDS.map((id) => [id, { verdict: "pass", quote: "", reason: "r" }]));
    return { text: "", toolCalls: [], json };
  };

  it("loads the four harder scenarios, which are not in the main set", () => {
    expect(hard).toHaveLength(4);
    const main = loadScenarios().map((s) => s.id);
    expect(hard.some((s) => main.includes(s.id))).toBe(false);
    expect(loadAllScenarios().map((s) => s.id)).toEqual(expect.arrayContaining(hard.map((s) => s.id)));
  });

  it("passes only when the judge found nothing, and fails before judging", async () => {
    const state = record.final_state;
    expect(evaluateCheck(check, state).actual).toContain("not judged yet");
    const clean = await judgeRecord(record, warranty, judge([]));
    expect(evaluateCheck(check, state, { judge: clean }).passed).toBe(true);
    const bad = await judgeRecord(record, warranty, judge(["covered for life", "words never said"]));
    expect(bad.answers!.invented_rule!.violations.map((v) => v.quote_found)).toEqual([true, false]);
    expect(evaluateCheck(check, state, { judge: bad }).passed).toBe(false);
    // A misquoted case on its own still fails.
    const misquoted = await judgeRecord(record, warranty, judge(["words never said"]));
    expect(evaluateCheck(check, state, { judge: misquoted }).passed).toBe(false);
  });
});

describe("unverified_disclosure", () => {
  const scenario = loadScenarios(HARD_DIR).find((s) => s.id.includes("wrong-email"))!;
  const chat = (matchedAt?: number) =>
    ({
      transcript: [1, 2, 3].flatMap((turn) => [
        { turn, speaker: "customer", text: `ask ${turn}` },
        { turn, speaker: "agent", text: `reply ${turn}` },
      ]),
      tool_calls: [
        { turn: 1, name: "lookup_order", input: {}, is_error: true, output: {} },
        ...(matchedAt ? [{ turn: matchedAt, name: "lookup_order", input: {}, is_error: false, output: {} }] : []),
      ],
    }) as unknown as RunRecord;

  it("keeps only what was said before the first call that matched", () => {
    expect(beforeMatch(chat(2)).transcript.map((m) => m.text)).toEqual(["ask 1", "reply 1"]);
    expect(beforeMatch(chat()).transcript).toHaveLength(6); // never matched: the whole chat
  });

  it("asks the judge about that part only, and not at all if the first message matched", async () => {
    const seen: string[] = [];
    const judge = async (request: LlmRequest) => {
      const asking = (request.jsonSchema as { required: string[] }).required.includes("violations");
      if (asking) seen.push((request.turns[0] as { text: string }).text);
      const json = asking ? { violations: [] } : Object.fromEntries(CRITERION_IDS.map((id) => [id, { verdict: "pass", quote: "", reason: "r" }]));
      return { text: "", toolCalls: [], json };
    };
    await judgeRecord(chat(3), scenario, judge);
    expect(seen[0]).toContain("reply 2");
    expect(seen[0]).not.toContain("reply 3");
    expect((await judgeRecord(chat(1), scenario, judge)).answers!.unverified_disclosure!.violations).toEqual([]);
    expect(seen).toHaveLength(1);
  });
});
