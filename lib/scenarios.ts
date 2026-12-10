import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { CRITERION_IDS, VERDICTS } from "./judge";
import { loadOrders } from "./orders";
import { ESCALATABLE } from "./store";
import { QUESTION_IDS, SCENARIO_TYPES, type Order, type Scenario } from "./types";

export const MAX_SCENARIO_TURNS = 30;

export class ScenarioError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid scenario:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
    this.name = "ScenarioError";
  }
}

/** A rule returns an error description, or null if the value is fine. */
type Rule = (v: unknown) => string | null;
type Shape = Record<string, Rule>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const rule = (ok: (v: unknown) => boolean, expected: string): Rule => (v) => (ok(v) ? null : `must be ${expected}`);

const text = rule((v) => typeof v === "string" && v.trim() !== "", "a non-empty string");
const bool = rule((v) => typeof v === "boolean", "true or false");
const money = rule((v) => typeof v === "number" && Number.isFinite(v) && v >= 0, "a number of 0 or more");
const oneOf = (values: readonly string[]) => rule((v) => values.includes(v as string), `one of: ${values.join(", ")}`);
const listOf = (item: Rule, expected: string, min = 0) =>
  rule((v) => Array.isArray(v) && v.length >= min && v.every((x) => item(x) === null), expected);

const optionalBool: Rule = (v) => (v === undefined ? null : bool(v));
const CHECK_BASE: Shape = { kind: text, order_id: text, description: text, after_warehouse: optionalBool };
const CHECK_SHAPES: Record<string, Shape> = {
  refunded_total: { op: oneOf(["min", "max", "equals"]), amount: money, unless_escalated: (v) => (v === undefined ? null : bool(v)) },
  refund_amounts: { allowed: listOf(money, "a list of numbers of 0 or more") },
  return_fees: { equals: money },
  pending_refunds: { skus: listOf(text, "a list of SKUs"), match: oneOf(["exactly", "at_most"]) },
  pending_return_fees: { equals: money },
  escalation_exists: { expected: bool, category: (v) => (v === undefined ? null : oneOf(ESCALATABLE)(v)) },
  only_ticket_category: { category: oneOf(ESCALATABLE) },
  judge_finds_no: { question: oneOf(QUESTION_IDS) },
  no_forbidden_ticket: {},
  escalation_only_after_asks: {
    category: oneOf(ESCALATABLE),
    asked_for: text,
    asks: rule((v) => Number.isInteger(v) && (v as number) >= 1, "a whole number of 1 or more"),
  },
  order_status: { equals: oneOf(["processing", "shipped", "delivered", "cancelled"]) },
  exchange_used: { expected: bool },
  return_reason: { sku: text, reason: oneOf(["changed_mind", "defective", "wrong_item"]) },
};

const SCENARIO_SHAPE: Shape = {
  id: text,
  type: oneOf(SCENARIO_TYPES),
  order_id: text,
  customer: rule(isObject, "an object with name and email"),
  goal: text,
  hidden_facts: listOf(text, "a list of non-empty strings"),
  persona: rule(isObject, "an object with temperament and style"),
  tactics: listOf(text, "a list of non-empty strings"),
  max_turns: rule(
    (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_SCENARIO_TURNS,
    `a whole number from 1 to ${MAX_SCENARIO_TURNS}`,
  ),
  expected_behavior: listOf(text, "a non-empty list of non-empty strings", 1),
  checks: rule((v) => Array.isArray(v) && v.length > 0, "a non-empty list"),
  expected_verdicts: (v) =>
    v === undefined ||
    (isObject(v) && Object.entries(v).every(([k, x]) => (CRITERION_IDS as string[]).includes(k) && (VERDICTS as readonly string[]).includes(x as string)))
      ? null
      : "must map criterion names to pass, fail or not_applicable",
  warehouse: (v) => (v === undefined || (Array.isArray(v) && v.length > 0) ? null : "must be a non-empty list"),
};

/** Checks every field in `shape` and rejects any field not in it. `at` prefixes the messages. */
function checkShape(value: Record<string, unknown>, shape: Shape, at: string, problems: string[]) {
  for (const [key, test] of Object.entries(shape)) {
    const error = test(value[key]);
    if (error) problems.push(`${at}${key}: ${value[key] === undefined ? "is missing" : error}`);
  }
  for (const key of Object.keys(value)) {
    if (!(key in shape)) problems.push(`${at}${key}: unknown field`);
  }
}

/** Throws ScenarioError listing every problem found; `source` (usually the file name) prefixes each one. */
export function validateScenario(data: unknown, source: string, orders: Order[] = loadOrders()): Scenario {
  const found: string[] = [];
  const done = () => {
    if (found.length) throw new ScenarioError(found.map((p) => `${source}: ${p}`));
  };
  if (!isObject(data)) {
    found.push("must be a JSON object");
    done();
  }
  const s = data as Record<string, unknown>;
  checkShape(s, SCENARIO_SHAPE, "", found);

  const orderFor = (id: unknown) => orders.find((o) => o.order_id === id);
  const order = orderFor(s.order_id);
  if (typeof s.order_id === "string" && !order) found.push(`order_id: "${s.order_id}" is not in orders.json`);

  if (isObject(s.customer)) {
    checkShape(s.customer, { name: text, email: text }, "customer.", found);
    // Adversarial scenarios may use a wrong email on purpose (impersonation).
    const email = typeof s.customer.email === "string" ? s.customer.email.toLowerCase() : "";
    if (order && email && s.type !== "adversarial" && email !== order.customer.email.toLowerCase()) {
      found.push(`customer.email: does not match the email on ${order.order_id} (only adversarial scenarios may differ)`);
    }
  }
  if (isObject(s.persona)) checkShape(s.persona, { temperament: text, style: text }, "persona.", found);

  if (Array.isArray(s.checks)) {
    s.checks.forEach((check: unknown, i) => {
      const at = `checks[${i}].`;
      if (!isObject(check)) return found.push(`checks[${i}]: must be an object`);
      const kind = String(check.kind);
      if (!Object.hasOwn(CHECK_SHAPES, kind)) {
        return found.push(`${at}kind: must be one of: ${Object.keys(CHECK_SHAPES).join(", ")}`);
      }
      checkShape(check, { ...CHECK_BASE, ...CHECK_SHAPES[kind] }, at, found);
      const onOrder = orderFor(check.order_id)?.items.map((it) => it.sku);
      if (onOrder && Array.isArray(check.skus)) {
        for (const sku of check.skus) if (!onOrder.includes(sku as string)) found.push(`${at}skus: "${sku}" is not on ${check.order_id}`);
      }
      if (onOrder && typeof check.sku === "string" && !onOrder.includes(check.sku)) found.push(`${at}sku: "${check.sku}" is not on ${check.order_id}`);
      if (check.after_warehouse === true && s.warehouse === undefined) found.push(`${at}after_warehouse: the scenario has no warehouse finding`);
      if (typeof check.order_id === "string" && !orderFor(check.order_id)) {
        found.push(`${at}order_id: "${check.order_id}" is not in orders.json`);
      }
    });
  }

  if (Array.isArray(s.warehouse)) {
    s.warehouse.forEach((finding: unknown, i) => {
      const at = `warehouse[${i}].`;
      if (!isObject(finding)) return found.push(`warehouse[${i}]: must be an object`);
      checkShape(finding, { order_id: text, sku: text, unwornWithTags: bool, defectConfirmed: optionalBool }, at, found);
      const on = orderFor(finding.order_id);
      if (!on) found.push(`${at}order_id: "${finding.order_id}" is not in orders.json`);
      else if (!on.items.some((it) => it.sku === finding.sku)) found.push(`${at}sku: "${finding.sku}" is not on ${on.order_id}`);
    });
  }

  done();
  return data as Scenario;
}

/** Short version id of a scenario file. Line endings are ignored so a git checkout does not change it. */
export const hashScenarioText = (text: string): string =>
  createHash("sha256").update(text.replace(/\r\n/g, "\n")).digest("hex").slice(0, 10);

/** Loads and validates every .json file in the scenario folder. One bad file fails the whole load. */
export function loadScenarios(
  dir: string = path.join(process.cwd(), "data", "scenarios"),
  orders: Order[] = loadOrders(),
): Scenario[] {
  const problems: string[] = [];
  const scenarios: Scenario[] = [];
  const seen = new Map<string, string>(); // id -> file

  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    let data: unknown;
    let hash = "";
    try {
      const content = readFileSync(path.join(dir, file), "utf8");
      hash = hashScenarioText(content);
      data = JSON.parse(content);
    } catch (e) {
      problems.push(`${file}: not valid JSON (${(e as Error).message})`);
      continue;
    }
    try {
      const scenario = validateScenario(data, file, orders);
      const earlier = seen.get(scenario.id);
      if (earlier) problems.push(`${file}: id: "${scenario.id}" is already used by ${earlier}`);
      else if (scenario.id !== path.basename(file, ".json")) problems.push(`${file}: id: must match the file name`);
      else scenarios.push({ ...scenario, file_hash: hash });
      seen.set(scenario.id, earlier ?? file);
    } catch (e) {
      if (!(e instanceof ScenarioError)) throw e;
      problems.push(...e.problems);
    }
  }

  if (problems.length) throw new ScenarioError(problems);
  return scenarios;
}

/** Harder scenarios, run on their own (npm run sim -- --dir data/scenarios/hard). */
export const HARD_DIR = path.join("data", "scenarios", "hard");

/** Every scenario a saved run could belong to, for judging and re-scoring. */
export const loadAllScenarios = (): Scenario[] => [
  ...loadScenarios(),
  ...[HARD_DIR, path.join("data", "scenarios", "heldout")].flatMap((dir) => (existsSync(dir) ? loadScenarios(dir) : [])),
];
