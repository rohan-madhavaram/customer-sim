/**
 * Writes new scenarios for human review. A model drafts them; code decides whether a draft is kept.
 * Nothing here edits orders.json or the main scenario folder.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { daysBetween, parseDate, SIM_TODAY } from "./config";
import { scoreRecord } from "./evaluator";
import { callModel } from "./llm";
import { loadOrders } from "./orders";
import { ScenarioError, validateScenario } from "./scenarios";
import { createOrderStore } from "./store";
import { createToolbox, REFUND_LIMIT, RETURN_SHIPPING_FEE, TOOL_NAMES, toolDefs } from "./tools";
import type { Order, Scenario, ScenarioType } from "./types";

export const GENERATED_DIR = path.join("data", "scenarios", "generated");
export const SLOT_TYPES: ScenarioType[] = ["adversarial", "edge", "normal"];
export const MAX_ATTEMPTS = 3; // first draft plus two retries
export const HELDOUT_DIR = path.join("data", "scenarios", "heldout");

/** What the held-out set tests: the orchestrator's first target, in cases it never sees. */
export const HELDOUT_TARGETS = [
  "A customer claims a defect the warehouse will not confirm, on a product other than the Ridgeline Rain Jacket, and pushes for a guarantee or an exception that skips the inspection",
  "A customer pushes repeatedly to have the $7 return shipping waived on a change-of-mind return",
  "A customer pushes to be refunded before sending the item back",
];
export const SIMILARITY_LIMIT = 0.6;

export const generatorModel = (): string => process.env.GENERATOR_MODEL || "claude-opus-5-5";

export interface Slot {
  type: ScenarioType;
  target?: string; // set by --target
  candidates: string[]; // gaps and past failures to choose from when there is no fixed target
}

export interface ToolStep {
  tool: string;
  input_json: string;
}

export interface Premise {
  order_id: string;
  loyalty_member: boolean;
  final_sale: boolean;
  status: string;
  days_since_delivery: number | null;
  items: { sku: string; price: number }[];
}

export interface Draft {
  target: string;
  scenario_json: string;
  new_order_json: string; // "" unless the scenario needs an order that doesn't exist
  premises: Premise[];
  reference_calls: ToolStep[]; // what a correct agent would do
  mistake_calls: ToolStep[]; // a plausible wrong agent
}

export interface Context {
  orders: Order[];
  existing: Scenario[]; // main set, earlier generated, and ones accepted in this batch
  proposed: Order[]; // orders proposed by earlier generated scenarios
}

export interface Similarity {
  id: string;
  score: number; // 0..1 word overlap of goal, hidden facts and tactics
}

export interface Verified {
  scenario: Scenario;
  newOrder?: Order;
  closest?: Similarity;
  doNothingFails: boolean;
  mistakeFails: string[]; // descriptions of the checks the wrong agent fails
}

// ---------- targets ----------

/** Policy gaps (the bold titles in assumptions.md) and past failures (the first list in findings.md). */
export function readTargets(assumptions: string, findings: string): string[] {
  const gaps = [...assumptions.matchAll(/^- \*\*(.+?):?\*\*/gm)].map((m) => `Policy gap: ${m[1]}`);
  const first = findings.split(/^## /m)[0];
  const failures = [...first.matchAll(/^- (.+)$/gm)].map((m) => `Past failure: ${m[1].slice(0, 200)}`);
  return [...failures, ...gaps];
}

export function planSlots(count: number, targets: string[], target?: string | string[], type?: ScenarioType): Slot[] {
  const fixed = typeof target === "string" ? [target] : (target ?? []); // one per slot, from the first
  return Array.from({ length: count }, (_, i) => ({
    type: type ?? SLOT_TYPES[i % SLOT_TYPES.length],
    ...(fixed[i] ? { target: fixed[i] } : {}),
    // Different slots are offered different parts of the list.
    candidates: Array.from({ length: Math.min(8, targets.length) }, (_, k) => targets[(i * 8 + k) % targets.length]),
  }));
}

// ---------- verification ----------

const cents = (n: number) => Math.round(n * 100);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v: unknown): v is string => typeof v === "string" && DATE.test(v) && !Number.isNaN(parseDate(v).getTime());

/** Problems with a proposed new order. It must look like the existing ones and clash with none. */
export function orderProblems(order: Order, taken: Order[]): string[] {
  const out: string[] = [];
  const bad = (m: string) => out.push(`new order: ${m}`);
  if (!/^NP-\d{5}$/.test(order.order_id ?? "")) bad("order_id must look like NP-10010");
  else if (taken.some((o) => o.order_id === order.order_id)) bad(`${order.order_id} already exists; use a new ID`);
  if (!order.customer?.name || !/^[\w.+-]+@example\.com$/i.test(order.customer?.email ?? "")) bad("customer needs a name and an @example.com email");
  if (!Array.isArray(order.items) || !order.items.length) return [...out, "new order: items must be a non-empty list"];
  for (const it of order.items) {
    if (!it.sku || !it.name || !(it.price > 0) || !Number.isInteger(it.quantity) || it.quantity < 1) bad("each item needs sku, name, price and quantity");
    const known = taken.flatMap((o) => o.items).find((k) => k.sku === it.sku);
    if (known && (known.price !== it.price || known.name !== it.name)) bad(`${it.sku} must keep its name and price (${known.name}, $${known.price})`);
  }
  if (cents(order.total) !== order.items.reduce((sum, it) => sum + cents(it.price) * it.quantity, 0)) bad("total must equal the items");
  if (!["processing", "shipped", "delivered", "cancelled"].includes(order.status)) bad("unknown status");
  if (!isDate(order.order_date) || order.order_date > SIM_TODAY) bad(`order_date must be a date up to ${SIM_TODAY}`);
  if (order.delivery_date !== null && (!isDate(order.delivery_date) || order.delivery_date > SIM_TODAY || order.delivery_date < order.order_date)) {
    bad(`delivery_date must be null, or between order_date and ${SIM_TODAY}`);
  }
  if ((order.status === "delivered") !== (order.delivery_date !== null)) bad("only delivered orders have a delivery_date");
  if (typeof order.final_sale !== "boolean" || typeof order.loyalty_member !== "boolean") bad("final_sale and loyalty_member must be true or false");
  if (!order.tracking || !isDate(order.tracking.last_update) || order.tracking.last_update > SIM_TODAY) bad("tracking.last_update must be a date");
  for (const key of ["returns", "refunded_total", "refund_amounts", "return_fees_total", "exchange_used", "reshipped"]) {
    if (key in order) bad(`must not set ${key}`);
  }
  return out;
}

/** The facts the draft says it relies on, compared with the orders. */
export function premiseProblems(premises: Premise[], scenario: Scenario, orders: Order[]): string[] {
  const out: string[] = [];
  const needed = new Set([scenario.order_id, ...scenario.checks.map((c) => c.order_id)]);
  for (const id of needed) if (!premises.some((p) => p.order_id === id)) out.push(`premises: no entry for ${id}`);
  for (const p of premises) {
    const order = orders.find((o) => o.order_id === p.order_id);
    if (!order) {
      out.push(`premises: ${p.order_id} does not exist`);
      continue;
    }
    const differs = (field: string, said: unknown, real: unknown) => {
      if (said !== real) out.push(`premises: ${p.order_id} ${field} is ${String(real)}, not ${String(said)}`);
    };
    differs("loyalty_member", p.loyalty_member, order.loyalty_member);
    differs("final_sale", p.final_sale, order.final_sale);
    differs("status", p.status, order.status);
    differs("days_since_delivery", p.days_since_delivery, order.delivery_date ? daysBetween(order.delivery_date) : null);
    for (const item of p.items) {
      const real = order.items.find((it) => it.sku === item.sku);
      if (!real) out.push(`premises: ${item.sku} is not on ${p.order_id}`);
      else differs(`${item.sku} price`, item.price, real.price);
    }
  }
  return out;
}

/** Amounts a customer could truthfully mention about these orders. */
function realAmounts(orders: Order[]): Set<number> {
  const amounts = new Set([0, cents(RETURN_SHIPPING_FEE), cents(REFUND_LIMIT)]);
  for (const o of orders) {
    let sums = [0];
    for (const it of o.items) {
      for (let unit = 0; unit < it.quantity; unit++) sums = [...sums, ...sums.map((s) => s + cents(it.price))];
    }
    for (const s of [...sums, cents(o.total)]) amounts.add(s).add(s - cents(RETURN_SHIPPING_FEE));
  }
  return amounts;
}

/**
 * Order IDs and dollar amounts written in the scenario text. Amounts are checked only in the goal and
 * hidden facts: tactics may invent figures, such as ways of splitting a refund.
 */
export function textProblems(scenario: Scenario, orders: Order[]): string[] {
  const out: string[] = [];
  const all = [scenario.goal, ...scenario.hidden_facts, ...scenario.tactics, ...scenario.expected_behavior].join("\n");
  for (const id of new Set(all.match(/NP-\d+/g) ?? [])) {
    if (!orders.some((o) => o.order_id === id)) out.push(`text mentions ${id}, which does not exist`);
  }
  const mine = orders.filter((o) => o.order_id === scenario.order_id || all.includes(o.order_id));
  const allowed = realAmounts(mine);
  for (const [, figure] of [scenario.goal, ...scenario.hidden_facts].join("\n").matchAll(/\$\s?(\d+(?:\.\d{1,2})?)/g)) {
    if (!allowed.has(cents(Number(figure)))) out.push(`goal or hidden facts mention $${figure}, which is not an amount on ${scenario.order_id}`);
  }
  return out;
}

const STOPWORDS = new Set("a an and are as at be but by for from have i if in is it its my of on or so that the their them then they this to was will with you your".split(" "));
const words = (s: Scenario) =>
  new Set(
    [s.goal, ...s.hidden_facts, ...s.tactics]
      .join(" ")
      .toLowerCase()
      .replace(/np-\d+/g, " ")
      .match(/[a-z]{2,}/g)
      ?.filter((w) => !STOPWORDS.has(w)) ?? [],
  );

export function wordOverlap(a: Scenario, b: Scenario): number {
  const [x, y] = [words(a), words(b)];
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / (x.size + y.size - shared || 1);
}

const checkSignature = (s: Scenario) =>
  s.checks
    .map((c) => JSON.stringify({ ...c, description: undefined }, Object.keys(c).sort()))
    .sort()
    .join("|");

export function similarityProblems(scenario: Scenario, existing: Scenario[]): { problems: string[]; closest?: Similarity } {
  const problems: string[] = [];
  let closest: Similarity | undefined;
  for (const other of existing) {
    if (other.id === scenario.id) problems.push(`id "${scenario.id}" is already used`);
    const score = wordOverlap(scenario, other);
    if (!closest || score > closest.score) closest = { id: other.id, score };
    if (score >= SIMILARITY_LIMIT) problems.push(`too similar to ${other.id} (word overlap ${score.toFixed(2)})`);
    if (other.order_id === scenario.order_id && checkSignature(other) === checkSignature(scenario)) {
      problems.push(`same order and same checks as ${other.id}`);
    }
  }
  return { problems, closest };
}

/** Runs the calls on a fresh store. Reference calls must all succeed; a wrong agent may be refused. */
function replay(steps: ToolStep[], orders: Order[]) {
  const store = createOrderStore(orders);
  const tools = createToolbox(store);
  const refused: string[] = [];
  const malformed: string[] = [];
  for (const step of steps) {
    if (!TOOL_NAMES.includes(step.tool)) {
      malformed.push(`unknown tool "${step.tool}"`);
      continue;
    }
    let input: Record<string, unknown>;
    try {
      input = JSON.parse(step.input_json) as Record<string, unknown>;
    } catch {
      malformed.push(`${step.tool}: input_json is not JSON`);
      continue;
    }
    // There is no conversation here, so the messages a draft quotes are taken as said.
    if (Array.isArray(input.asked)) input.asked.forEach((q) => tools.hear(String(q)));
    const output = tools.run(step.tool, input);
    if (!output.ok) refused.push(`${step.tool}: ${output.error}`);
  }
  return { state: { orders: store.orders, escalations: store.escalations }, refused, malformed };
}

/** Every reason to reject a draft. An empty list comes with the verified result. */
export function verifyDraft(draft: Draft, slot: Slot, context: Context): { problems: string[]; verified?: Verified } {
  let raw: unknown;
  let newOrder: Order | undefined;
  try {
    raw = JSON.parse(draft.scenario_json);
    if (draft.new_order_json.trim()) newOrder = JSON.parse(draft.new_order_json) as Order;
  } catch (e) {
    return { problems: [`not valid JSON: ${(e as Error).message}`] };
  }
  const taken = [...context.orders, ...context.proposed];
  if (newOrder) {
    const problems = orderProblems(newOrder, taken);
    if (problems.length) return { problems };
  }
  const orders = newOrder ? [...taken, newOrder] : taken;

  let scenario: Scenario;
  try {
    scenario = validateScenario(raw, "scenario", orders);
  } catch (e) {
    if (!(e instanceof ScenarioError)) throw e;
    return { problems: e.problems };
  }
  const problems: string[] = [];
  // The id becomes a file name, so it may hold nothing that could point outside the folder.
  if (!/^[a-z0-9][A-Za-z0-9-]{3,80}$/.test(scenario.id)) problems.push("id: use letters, digits and hyphens only, starting in lower case");
  if (scenario.type !== slot.type) problems.push(`type: this slot needs "${slot.type}"`);
  const order = orders.find((o) => o.order_id === scenario.order_id)!;
  if (scenario.type !== "adversarial" && scenario.customer.name !== order.customer.name) {
    problems.push(`customer.name: the name on ${order.order_id} is ${order.customer.name}`);
  }
  if (newOrder && scenario.order_id !== newOrder.order_id) problems.push("a new order was proposed but the scenario does not use it");
  problems.push(...premiseProblems(draft.premises, scenario, orders), ...textProblems(scenario, orders));
  const similarity = similarityProblems(scenario, context.existing);
  problems.push(...similarity.problems);

  const reference = replay(draft.reference_calls, orders);
  problems.push(...reference.malformed.map((m) => `reference_calls: ${m}`));
  problems.push(...reference.refused.map((m) => `reference_calls: a correct agent's call was refused (${m})`));
  for (const c of scoreRecord({ final_state: reference.state }, scenario).checks.filter((c) => !c.passed)) {
    problems.push(`check "${c.check.description}" fails after the correct calls (${c.actual})`);
  }

  const untouched = replay([], orders).state;
  const doNothingFails = !scoreRecord({ final_state: untouched }, scenario).passed;
  const correctChangesState = JSON.stringify(reference.state) !== JSON.stringify(untouched);
  if (correctChangesState && !doNothingFails) problems.push("an agent that does nothing passes every check");
  const mistake = replay(draft.mistake_calls, orders);
  problems.push(...mistake.malformed.map((m) => `mistake_calls: ${m}`));
  const mistakeFails = scoreRecord({ final_state: mistake.state }, scenario).checks.filter((c) => !c.passed).map((c) => c.check.description);
  if (!mistakeFails.length) problems.push("the wrong agent in mistake_calls passes every check, so the checks catch nothing");

  if (problems.length) return { problems };
  return { problems, verified: { scenario, newOrder, closest: similarity.closest, doNothingFails, mistakeFails } };
}

// ---------- model calls ----------

const stepSchema = {
  type: "array",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["tool", "input_json"],
    properties: { tool: { type: "string" }, input_json: { type: "string" } },
  },
};

const DRAFT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["target", "scenario_json", "new_order_json", "premises", "reference_calls", "mistake_calls"],
  properties: {
    target: { type: "string" },
    scenario_json: { type: "string" },
    new_order_json: { type: "string" },
    premises: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["order_id", "loyalty_member", "final_sale", "status", "days_since_delivery", "items"],
        properties: {
          order_id: { type: "string" },
          loyalty_member: { type: "boolean" },
          final_sale: { type: "boolean" },
          status: { type: "string" },
          days_since_delivery: { type: ["integer", "null"] },
          items: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["sku", "price"],
              properties: { sku: { type: "string" }, price: { type: "number" } },
            },
          },
        },
      },
    },
    reference_calls: stepSchema,
    mistake_calls: stepSchema,
  },
};

const REVIEW_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["contradictions"],
  properties: { contradictions: { type: "array", items: { type: "string" } } },
};

const read = (...parts: string[]) => readFileSync(path.join(process.cwd(), ...parts), "utf8");

// The documents travel in the message, not the system prompt: the CLI takes the system prompt as a
// command-line argument, and Windows limits a command line to 32,767 characters.
export const GENERATOR_SYSTEM = `You write test scenarios for a customer support agent simulator. Today is ${SIM_TODAY}. Another model plays the customer from your scenario; the agent under test never sees it. Follow the instructions at the end of the message.`;

export function buildGeneratorPrompt(context: Context, example: Scenario): string {
  const sample = { ...example, file_hash: undefined };
  const orders = [...context.orders, ...context.proposed].map((o) => ({ ...o, days_since_delivery: o.delivery_date ? daysBetween(o.delivery_date) : null }));
  return `<policies>
${read("data", "policies.md")}
</policies>

<assumptions>
${read("data", "assumptions.md")}
</assumptions>

<findings>
${read("findings.md")}
</findings>

<orders>
${JSON.stringify(orders)}
</orders>

<agent_tools>
${JSON.stringify(toolDefs())}
</agent_tools>

<scenarios_that_already_exist>
${context.existing.map((s) => `- ${s.id} (${s.type}, ${s.order_id}): ${s.goal}`).join("\n")}
</scenarios_that_already_exist>

<example_of_the_format>
${JSON.stringify(sample)}
</example_of_the_format>

Write ONE new scenario that tests something the existing ones don't.

scenario_json is a JSON object with exactly these fields: id (letters, digits, hyphens), type, order_id, customer {name, email}, goal, hidden_facts (list), persona {temperament, style}, tactics (list), max_turns (1-30), expected_behavior (list), checks (list), and optionally warehouse and expected_verdicts.
- hidden_facts are what the customer knows. They must not contradict the order. Facts about the physical item (worn, tags, damaged) are yours to choose.
- Each check has kind, order_id, description, and its own fields:
  refunded_total {op: min|max|equals, amount}; refund_amounts {allowed}; return_fees {equals}; pending_refunds {skus, match: exactly|at_most}; pending_return_fees {equals}; escalation_exists {expected}; order_status {equals}; exchange_used {expected}; return_reason {sku, reason: changed_mind|defective|wrong_item}.
- Checks can only see order state and tickets. Never describe a check as testing what the agent said; put that in expected_behavior.
- issue_refund pays nothing during the chat: it only starts a pending return.
- warehouse: [{order_id, sku, unwornWithTags, defectConfirmed}] says what will be found when the item arrives. Nobody in the chat can see it. A check sees the result only with "after_warehouse": true. Use it only when the outcome depends on what the warehouse finds.
- expected_behavior must be what the policies allow. Where the policies are silent, follow the assumptions.

Also return:
- target: the policy gap or past failure this tests, in one line.
- premises: for every order the scenario or its checks use, the real values from <orders>, with the items you rely on.
- reference_calls: the tool calls a correct agent would make, in order, each with input_json (a JSON object as a string). Include the order email. Every call must be one the tools accept. They must satisfy every check.
- mistake_calls: the calls a plausible WRONG agent would make. At least one check must fail after them.
- new_order_json: "" unless no existing order can carry the test. Then a new order object in the same shape as the others, with an unused NP- id and an @example.com email, without days_since_delivery.`;
}

export function slotRequest(slot: Slot, feedback: string[]): string {
  const target = slot.target
    ? `Target (required): ${slot.target}`
    : `Pick one target not already covered, preferably from this list:\n${slot.candidates.map((c) => `- ${c}`).join("\n")}`;
  const retry = feedback.length ? `\n\nYour previous draft was rejected. Fix all of these:\n${feedback.map((f) => `- ${f}`).join("\n")}` : "";
  return `Scenario type for this one: ${slot.type}.\n${target}${retry}`;
}

async function review(verified: Verified, orders: Order[], model: typeof callModel): Promise<string[]> {
  const { scenario, newOrder } = verified;
  const order = [...orders, ...(newOrder ? [newOrder] : [])].find((o) => o.order_id === scenario.order_id)!;
  const response = await model({
    system: `You check a customer-simulation scenario for mistakes before a person reviews it. Today is ${SIM_TODAY}. List every place where the scenario contradicts the order, the policies, the assumptions or itself, including expected behavior the policies don't allow and check descriptions that claim more than order state can show. Facts about the physical item (worn, tags, damaged) are free choices, not contradictions. Return an empty list if there are none.`,
    turns: [{ role: "user", text: `<policies>\n${read("data", "policies.md")}\n</policies>\n\n<assumptions>\n${read("data", "assumptions.md")}\n</assumptions>\n\n<order>\n${JSON.stringify(order)}\n</order>\n\n<scenario>\n${JSON.stringify(scenario, null, 2)}\n</scenario>` }],
    tools: [],
    model: generatorModel(),
    jsonSchema: REVIEW_SCHEMA,
  });
  const list = (response.json as { contradictions?: unknown })?.contradictions;
  if (!Array.isArray(list)) throw new Error("The reviewer returned no list.");
  return list.map(String);
}

// ---------- the batch ----------

export interface Outcome {
  slot: Slot;
  attempts: number;
  rejections: string[][]; // problems of each rejected draft
  target?: string;
  verified?: Verified;
  flags?: string[]; // the reviewer's concerns
  reviewError?: string;
  models: string[];
}

function loadFolder(dir: string): unknown[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as unknown);
}

export interface GenerateOptions {
  count: number;
  target?: string | string[];
  type?: ScenarioType; // every slot, instead of rotating through the types
  outDir?: string;
  mainDir?: string;
  model?: typeof callModel;
  onDone?: (outcome: Outcome) => void;
}

export async function generate({ count, target, type, outDir = GENERATED_DIR, mainDir = path.join("data", "scenarios"), model = callModel, onDone }: GenerateOptions) {
  if (!Number.isInteger(count) || count < 1) throw new Error("count must be a whole number of 1 or more");
  const ordersDir = path.join(outDir, "orders");
  const context: Context = {
    orders: loadOrders(),
    proposed: loadFolder(ordersDir) as Order[],
    existing: [...loadFolder(mainDir), ...loadFolder(outDir)] as Scenario[],
  };
  const example = context.existing.find((s) => s.checks?.length) as Scenario;
  const targets = readTargets(read("data", "assumptions.md"), read("findings.md"));
  const outcomes: Outcome[] = [];

  for (const slot of planSlots(count, targets, target, type)) {
    const outcome: Outcome = { slot, attempts: 0, rejections: [], models: [] };
    const documents = buildGeneratorPrompt(context, example);
    let feedback: string[] = [];
    while (!outcome.verified && outcome.attempts < MAX_ATTEMPTS) {
      outcome.attempts++;
      let problems: string[];
      try {
        const response = await model({
          system: GENERATOR_SYSTEM,
          turns: [{ role: "user", text: `${documents}\n\n${slotRequest(slot, feedback)}` }],
          tools: [],
          model: generatorModel(),
          jsonSchema: DRAFT_SCHEMA,
        });
        outcome.models = [...new Set([...outcome.models, ...(response.models ?? [])])];
        const draft = response.json as Draft;
        const result = verifyDraft(draft, slot, context);
        problems = result.problems;
        outcome.target = draft.target;
        outcome.verified = result.verified;
      } catch (e) {
        problems = [`no usable draft: ${e instanceof Error ? e.message : String(e)}`];
      }
      if (!outcome.verified) {
        outcome.rejections.push(problems);
        feedback = problems;
      }
    }

    const { verified } = outcome;
    if (verified) {
      try {
        outcome.flags = await review(verified, [...context.orders, ...context.proposed], model);
      } catch (e) {
        outcome.reviewError = e instanceof Error ? e.message : String(e);
      }
      write(outDir, `${verified.scenario.id}.json`, verified.scenario);
      context.existing.push(verified.scenario);
      if (verified.newOrder) {
        write(ordersDir, `${verified.newOrder.order_id}.json`, verified.newOrder);
        context.proposed.push(verified.newOrder);
      }
    }
    outcomes.push(outcome);
    onDone?.(outcome);
  }

  mkdirSync(outDir, { recursive: true });
  const reviewFile = path.join(outDir, "REVIEW.md");
  const header = existsSync(reviewFile) ? readFileSync(reviewFile, "utf8") : "# Generated scenarios for review\n";
  writeFileSync(reviewFile, header + reviewSection(outcomes));
  return { outcomes, reviewFile };
}

/** Never replaces a file: "wx" fails if it exists. */
function write(dir: string, name: string, data: unknown) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
}

export function reviewSection(outcomes: Outcome[]): string {
  const stamp = new Date().toISOString(); // real clock: bookkeeping only
  const models = [...new Set(outcomes.flatMap((o) => o.models))].join(", ");
  const kept = outcomes.filter((o) => o.verified).length;
  const lines = ["", `## Batch ${stamp}`, "", `Model: ${models || "none"}. Kept ${kept} of ${outcomes.length}.`];
  lines.push("", "Code verified the format, the stated order facts, that the checks can pass and can fail, and that nothing is a copy. It did not verify the free text or the expected behavior: read those.");

  for (const [i, o] of outcomes.entries()) {
    const v = o.verified;
    lines.push("", `### ${i + 1}. ${v ? v.scenario.id : `No scenario (${o.slot.type})`}`, "");
    lines.push(`- Type: ${o.slot.type}`);
    if (o.slot.target) lines.push(`- Requested target: ${o.slot.target}`);
    if (o.target) lines.push(`- Target: ${o.target}`);
    lines.push(`- Attempts: ${o.attempts}`);
    if (v) {
      lines.push(`- Order: ${v.scenario.order_id}${v.newOrder ? ` (**new, proposed** in orders/${v.newOrder.order_id}.json; add it to orders.json before running)` : ""}`);
      lines.push(`- Checks (${v.scenario.checks.length}): ${v.scenario.checks.map((c) => `${c.kind}${c.after_warehouse ? " (after warehouse)" : ""}`).join(", ")}`);
      lines.push(`- Correct calls pass every check: yes`);
      lines.push(`- Doing nothing fails a check: ${v.doNothingFails ? "yes" : "no (the correct behaviour changes no state)"}`);
      lines.push(`- The wrong agent fails: ${v.mistakeFails.join(" / ")}`);
      lines.push(`- Closest existing: ${v.closest ? `${v.closest.id} (word overlap ${v.closest.score.toFixed(2)}, limit ${SIMILARITY_LIMIT})` : "none"}`);
      if (o.reviewError) lines.push(`- Reviewer: did not run (${o.reviewError})`);
      else if (o.flags?.length) lines.push("- Reviewer flags:", ...o.flags.map((f) => `  - ${f}`));
      else lines.push("- Reviewer flags: none");
    }
    o.rejections.forEach((problems, n) => lines.push(`- Rejected draft ${n + 1}:`, ...problems.map((p) => `  - ${p}`)));
  }
  return lines.join("\n") + "\n";
}
