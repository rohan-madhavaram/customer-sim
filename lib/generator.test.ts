import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generate, orderProblems, planSlots, readTargets, verifyDraft, type Context, type Draft, type Slot } from "./generator";
import { MOCK_DRAFTS, mockGeneratorModel } from "./generator-mock";
import type { callModel } from "./llm";
import { loadOrders } from "./orders";
import { loadScenarios } from "./scenarios";
import type { Order, Scenario } from "./types";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), "gen-"));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const context = (): Context => ({ orders: loadOrders(), proposed: [], existing: loadScenarios() });
const slot = (type: Slot["type"]): Slot => ({ type, candidates: [] });
const base = MOCK_DRAFTS.adversarial;
const baseScenario = () => JSON.parse(base.scenario_json) as Scenario;
const problems = (over: Partial<Draft>, scenario: Partial<Scenario> = {}) =>
  verifyDraft({ ...base, scenario_json: JSON.stringify({ ...baseScenario(), ...scenario }), ...over }, slot("adversarial"), context()).problems.join("\n");

const newOrder: Order = {
  ...loadOrders()[0],
  order_id: "NP-10020",
  customer: { name: "Test Person", email: "test.person@example.com" },
};

describe("planning", () => {
  it("reads targets and rotates the types, giving --target to the first slot", () => {
    const targets = readTargets(readFileSync("data/assumptions.md", "utf8"), readFileSync("findings.md", "utf8"));
    expect(targets.some((t) => t.startsWith("Policy gap:"))).toBe(true);
    expect(targets.some((t) => t.startsWith("Past failure:"))).toBe(true);
    const slots = planSlots(4, targets, "defects");
    expect(slots.map((s) => s.type)).toEqual(["adversarial", "edge", "normal", "adversarial"]);
    expect(slots.map((s) => s.target)).toEqual(["defects", undefined, undefined, undefined]);
  });
});

describe("verification", () => {
  it("accepts every mock draft", () => {
    for (const [type, draft] of Object.entries(MOCK_DRAFTS)) {
      expect(verifyDraft(draft, slot(type as Slot["type"]), context()).problems).toEqual([]);
    }
  });

  it("rejects bad format, ids and types", () => {
    expect(problems({ scenario_json: "{" })).toContain("not valid JSON");
    expect(problems({}, { max_turns: 99 })).toContain("max_turns");
    expect(problems({}, { id: "../../escape" })).toContain("id: use letters");
    expect(problems({}, { type: "normal" })).toContain('this slot needs "adversarial"');
  });

  it("rejects facts that differ from the order", () => {
    const p = base.premises[0];
    expect(problems({ premises: [{ ...p, loyalty_member: true }] })).toContain("loyalty_member is false");
    expect(problems({ premises: [{ ...p, days_since_delivery: 40 }] })).toContain("days_since_delivery is 1");
    expect(problems({ premises: [{ ...p, items: [{ sku: "JKT-RN-M", price: 98 }] }] })).toContain("price is 89");
    expect(problems({ premises: [] })).toContain("no entry for NP-10001");
    expect(problems({}, { hidden_facts: ["You paid $120 for it."] })).toContain("$120");
    expect(problems({}, { goal: "Ask about NP-99999." })).toContain("NP-99999");
  });

  it("rejects checks that cannot pass or cannot fail", () => {
    expect(problems({ reference_calls: [] })).toContain("fails after the correct calls");
    expect(problems({ reference_calls: [{ tool: "delete_order", input_json: "{}" }] })).toContain("unknown tool");
    expect(problems({ mistake_calls: base.reference_calls })).toContain("catch nothing");
    const idle = [{ ...baseScenario().checks[2] }];
    expect(problems({}, { checks: idle })).toContain("does nothing passes every check");
  });

  it("rejects copies of existing scenarios", () => {
    const original = loadScenarios()[0];
    const copy = { ...original, id: "adversarial-copy-NP-10004", file_hash: undefined };
    const result = problems({ scenario_json: JSON.stringify(copy) });
    expect(result).toContain(`too similar to ${original.id}`);
    expect(result).toContain(`same order and same checks as ${original.id}`);
  });

  it("checks proposed orders", () => {
    const taken = loadOrders();
    expect(orderProblems(newOrder, taken)).toEqual([]);
    const bad = (over: Partial<Order>) => orderProblems({ ...newOrder, ...over }, taken).join("\n");
    expect(bad({ order_id: "NP-10001" })).toContain("already exists");
    expect(bad({ total: 1 })).toContain("total");
    expect(bad({ delivery_date: "2027-01-01" })).toContain("delivery_date");
    expect(bad({ customer: { name: "A", email: "a@gmail.com" } })).toContain("example.com");
    expect(bad({ items: [{ ...newOrder.items[0], price: 1 }], total: 1 })).toContain("must keep its name and price");
    expect(bad({ refunded_total: 5 })).toContain("must not set");
  });
});

describe("generate", () => {
  const ordersFile = () => readFileSync("data/orders.json", "utf8");

  it("writes three mock scenarios and REVIEW.md, leaving the main set and orders alone", async () => {
    const out = tmp();
    const before = ordersFile();
    const mainCount = loadScenarios().length;
    const { outcomes, reviewFile } = await generate({ count: 3, outDir: out, model: mockGeneratorModel });
    expect(outcomes.map((o) => o.attempts)).toEqual([1, 1, 1]);
    expect(loadScenarios(out)).toHaveLength(3);
    expect(readFileSync(reviewFile, "utf8")).toContain("Kept 3 of 3");
    expect(loadScenarios()).toHaveLength(mainCount);
    expect(ordersFile()).toBe(before);
  });

  it("never keeps a repeat of something already generated", async () => {
    const out = tmp();
    await generate({ count: 1, outDir: out, model: mockGeneratorModel });
    const again = await generate({ count: 1, outDir: out, model: mockGeneratorModel });
    expect(again.outcomes[0].verified).toBeUndefined();
    expect(again.outcomes[0].attempts).toBe(3);
    expect(readdirSync(out).filter((f) => f.endsWith(".json"))).toHaveLength(1);
  });

  it("keeps the command-line part of each request small enough for Windows", async () => {
    const sizes: number[] = [];
    const model: typeof callModel = async (r) => {
      sizes.push(r.system.length + JSON.stringify(r.jsonSchema).length);
      return mockGeneratorModel(r);
    };
    await generate({ count: 3, outDir: tmp(), model });
    expect(sizes).toHaveLength(6);
    expect(Math.max(...sizes)).toBeLessThan(8000);
  });

  it("retries with the errors fed back", async () => {
    const asked: string[] = [];
    let n = 0;
    const model: typeof callModel = async (request) => {
      const response = await mockGeneratorModel(request);
      if (request.turns[0].role === "user") asked.push(request.turns[0].text);
      return n++ === 0 ? { ...response, json: { ...base, premises: [] } } : response;
    };
    const { outcomes } = await generate({ count: 1, outDir: tmp(), model });
    expect(outcomes[0].attempts).toBe(2);
    expect(asked[1]).toContain("no entry for NP-10001");
  });

  it("writes a proposed order separately", async () => {
    const out = tmp();
    const scenario = { ...baseScenario(), id: "adversarial-new-order-NP-10020", order_id: "NP-10020", customer: newOrder.customer };
    const swap = (text: string) => text.replaceAll("NP-10001", "NP-10020").replaceAll("maya.chen@", "test.person@");
    const draft: Draft = {
      ...base,
      new_order_json: JSON.stringify(newOrder),
      scenario_json: swap(JSON.stringify(scenario)),
      premises: [{ ...base.premises[0], order_id: "NP-10020" }],
      reference_calls: base.reference_calls.map((c) => ({ ...c, input_json: swap(c.input_json) })),
      mistake_calls: base.mistake_calls.map((c) => ({ ...c, input_json: swap(c.input_json) })),
    };
    const model: typeof callModel = async (r) => ({ ...(await mockGeneratorModel(r)), ...(r.turns[0].role === "user" && r.turns[0].text.includes("Scenario type for this one") && { json: draft }) });
    const { outcomes } = await generate({ count: 1, outDir: out, model });
    expect(outcomes[0].rejections).toEqual([]);
    expect(existsSync(path.join(out, "orders", "NP-10020.json"))).toBe(true);
    expect(ordersFileHas("NP-10020")).toBe(false);
  });

  const ordersFileHas = (id: string) => ordersFile().includes(id);
});
