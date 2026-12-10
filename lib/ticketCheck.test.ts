import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateCheck, scoreRecord, type Chat } from "./evaluator";
import { judgeDir } from "./judgeDir";
import { CRITERION_IDS, judgeRecord } from "./judge";
import type { LlmRequest } from "./llm";
import type { RunRecord } from "./runner";
import { loadScenarios } from "./scenarios";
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
