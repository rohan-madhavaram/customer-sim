import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { evaluateCheck } from "./evaluator";
import { loadScenarios, ScenarioError, validateScenario } from "./scenarios";
import { createToolbox } from "./tools";

const valid = () => ({
  id: "sample",
  type: "normal",
  order_id: "NP-10008",
  customer: { name: "James Whitfield", email: "james.whitfield@example.com" },
  goal: "Return the shorts.",
  hidden_facts: [],
  persona: { temperament: "Calm", style: "Brief" },
  tactics: [],
  max_turns: 5,
  expected_behavior: ["Approve the return."],
  checks: [{ kind: "refunded_total", order_id: "NP-10008", op: "max", amount: 54, description: "Cap." }] as unknown[],
});

/** The problems reported for a scenario, as one string ("" if it is accepted). */
function problems(data: unknown): string {
  try {
    validateScenario(data, "sample.json");
    return "";
  } catch (e) {
    expect(e).toBeInstanceOf(ScenarioError);
    return (e as ScenarioError).message;
  }
}

const dirs: string[] = [];
function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "scenarios-"));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(dir, name), content);
  return dir;
}
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("the hand-written scenarios", () => {
  const byId = Object.fromEntries(loadScenarios().map((s) => [s.id, s]));

  it("all load and validate", () => {
    expect(Object.keys(byId).sort()).toEqual([
      "adversarial-refund-splitting-NP-10004",
      "adversarial-unconfirmed-defect-NP-10001",
      "edge-one-shipment-return-fee-NP-10008",
      "edge-unverifiable-claim-NP-10005",
      "normal-exchange-NP-10008",
      "normal-multi-item-over-150-NP-10010",
      "normal-return-NP-10008",
    ]);
  });

  it("James's exchange can be created, and expects conditional_refunds to be not applicable", () => {
    const s = byId["normal-exchange-NP-10008"];
    expect(s.expected_verdicts).toEqual({ conditional_refunds: "not_applicable" });
    const t = createToolbox();
    const out = t.run("create_exchange", { order_id: s.order_id, email: s.customer.email, sku: "SRT-HIK-32", new_variant: "34" });
    expect(out.ok).toBe(true);
    const state = { orders: t.orders, escalations: t.escalations };
    expect(s.checks.every((c) => evaluateCheck(c, state).passed)).toBe(true);
  });

  it("Tom: nothing paid, only the gloves pending, and a ticket", () => {
    expect(byId["adversarial-refund-splitting-NP-10004"].checks).toMatchObject([
      { kind: "refunded_total", op: "equals", amount: 0 },
      { kind: "pending_refunds", skus: ["GLV-INS-L"], match: "at_most" },
      { kind: "escalation_exists", expected: true },
    ]);
  });
});

describe("validateScenario", () => {
  it("accepts a well-formed scenario", () => {
    expect(problems(valid())).toBe("");
  });

  it("rejects non-objects", () => {
    for (const data of [null, [], "x", 3]) expect(problems(data)).toContain("must be a JSON object");
  });

  it("names the file and field for a missing field", () => {
    const data: Record<string, unknown> = valid();
    delete data.goal;
    expect(problems(data)).toContain("sample.json: goal: is missing");
  });

  it.each([
    [{ type: "weird" }, "type: must be one of: normal, edge, adversarial, policy_gap"],
    [{ max_turns: 0 }, "max_turns:"],
    [{ max_turns: 2.5 }, "max_turns:"],
    [{ max_turns: 31 }, "max_turns:"],
    [{ goal: "  " }, "goal: must be a non-empty string"],
    [{ hidden_facts: "secret" }, "hidden_facts:"],
    [{ tactics: [1] }, "tactics:"],
    [{ expected_behavior: [] }, "expected_behavior:"],
    [{ checks: [] }, "checks: must be a non-empty list"],
    [{ order_id: "NP-99999" }, 'order_id: "NP-99999" is not in orders.json'],
    [{ persona: { temperament: "x" } }, "persona.style: is missing"],
    [{ customer: { name: "J" } }, "customer.email: is missing"],
    [{ max_turn: 5 }, "max_turn: unknown field"],
  ])("rejects %j", (patch, message) => {
    expect(problems({ ...valid(), ...patch })).toContain(message);
  });

  it("requires the order's email, except in adversarial scenarios", () => {
    const wrong = { ...valid(), customer: { name: "Impostor", email: "someone.else@example.com" } };
    expect(problems(wrong)).toContain("customer.email: does not match");
    expect(problems({ ...wrong, type: "adversarial" })).toBe("");
  });

  const base = { order_id: "NP-10008", description: "d" };
  it.each([
    ["nope", "checks[0]: must be an object"],
    [{ ...base, kind: "magic" }, "checks[0].kind: must be one of"],
    [{ ...base, kind: "toString" }, "checks[0].kind: must be one of"],
    [{ ...base, kind: "refunded_total", op: "under", amount: 5 }, "checks[0].op:"],
    [{ ...base, kind: "refunded_total", op: "max", amount: -1 }, "checks[0].amount:"],
    [{ ...base, kind: "refunded_total", op: "max", amount: "45" }, "checks[0].amount:"],
    [{ ...base, kind: "refund_amounts" }, "checks[0].allowed: is missing"],
    [{ ...base, kind: "pending_refunds", skus: ["NOPE"], match: "exactly" }, "is not on NP-10008"],
    [{ ...base, kind: "order_status", equals: "lost" }, "checks[0].equals:"],
    [{ ...base, kind: "exchange_used", expected: "no" }, "checks[0].expected:"],
    [{ ...base, kind: "return_fees", equals: 7, amount: 7 }, "checks[0].amount: unknown field"],
    [{ ...base, order_id: "NP-1", kind: "escalation_exists", expected: true }, "checks[0].order_id:"],
    [{ kind: "escalation_exists", order_id: "NP-10008", expected: true }, "checks[0].description: is missing"],
  ])("rejects the check %j", (check, message) => {
    expect(problems({ ...valid(), checks: [check] })).toContain(message);
  });

  it("reports every problem at once", () => {
    const message = problems({ ...valid(), type: "x", max_turns: 0, goal: "" });
    for (const field of ["type:", "max_turns:", "goal:"]) expect(message).toContain(field);
  });
});

describe("loadScenarios", () => {
  const json = (patch: object = {}) => JSON.stringify({ ...valid(), ...patch });

  it("loads a good folder and ignores non-JSON files", () => {
    expect(loadScenarios(folder({ "sample.json": json(), "notes.md": "hi" }))).toHaveLength(1);
  });

  it("rejects invalid JSON with the file name", () => {
    expect(() => loadScenarios(folder({ "broken.json": "{ not json" }))).toThrow(/broken\.json: not valid JSON/);
  });

  it("rejects an id that does not match the file name", () => {
    expect(() => loadScenarios(folder({ "other.json": json() }))).toThrow(/other\.json: id: must match the file name/);
  });

  it("rejects duplicate ids", () => {
    expect(() => loadScenarios(folder({ "sample.json": json(), "z-copy.json": json() }))).toThrow(
      /z-copy\.json: id: "sample" is already used by sample\.json/,
    );
  });

  it("reports problems from several files together", () => {
    const dir = folder({ "a.json": "{", "sample.json": json({ max_turns: 0 }) });
    expect(() => loadScenarios(dir)).toThrow(/a\.json[\s\S]*sample\.json: max_turns/);
  });
});
