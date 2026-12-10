/**
 * What the orchestrator's model may change, enforced by code. The model never writes a file: it returns
 * find-and-replace edits, and nothing is applied unless every rule here holds.
 */
import { createHash } from "node:crypto";
import { PROMPT_FILE, TOOLS_FILE, type ToolTexts } from "./agentText";
import { TOOL_NAMES, toolParameters } from "./tools";
import type { Order } from "./types";

export const EDITABLE = { agent_prompt: PROMPT_FILE, tool_descriptions: TOOLS_FILE } as const;
export type EditableFile = keyof typeof EDITABLE;
export type Texts = Record<EditableFile, string>;

export interface Proposal {
  hypothesis: string;
  edits: { file: string; old_text: string; new_text: string }[];
}

export interface Limits {
  maxGrowthPerRound: number;
  maxGrowthTotal: number;
}

export interface ProposalContext {
  current: Texts;
  original: Texts; // as the run started
  orders: Order[];
  reverted: string[]; // textsHash of every change already tried and reverted
  limits: Limits;
}

export const textsHash = (texts: Texts): string => createHash("sha256").update(JSON.stringify(texts)).digest("hex").slice(0, 12);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const filled = (v: unknown) => typeof v === "string" && v.trim() !== "";

/** Problems with the tool description file: it may reword tools and parameters, and nothing else. */
function toolFileProblems(text: string): string[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return [`tool_descriptions is no longer valid JSON (${(e as Error).message})`];
  }
  if (!isObject(data) || Object.keys(data).join() !== TOOL_NAMES.join()) return [`tool_descriptions must keep exactly these tools, in order: ${TOOL_NAMES.join(", ")}`];
  const out: string[] = [];
  for (const [name, entry] of Object.entries(data)) {
    if (!isObject(entry) || !filled(entry.description) || Object.keys(entry).some((k) => k !== "description" && k !== "parameters")) {
      out.push(`tool_descriptions: ${name} needs a non-empty description and may only add "parameters"`);
    } else if (entry.parameters !== undefined) {
      const known = toolParameters(name);
      if (!isObject(entry.parameters) || !Object.entries(entry.parameters).every(([k, v]) => known.includes(k) && filled(v))) {
        out.push(`tool_descriptions: ${name}.parameters may only describe: ${known.join(", ")}`);
      }
    }
  }
  return out;
}

/** The words the agent actually reads from the two files, without the JSON punctuation around them. */
export function wording(texts: Texts): string {
  const tools = JSON.parse(texts.tool_descriptions) as ToolTexts;
  return [texts.agent_prompt, ...Object.values(tools).flatMap((t) => [t.description, ...Object.values(t.parameters ?? {})])].join("\n");
}

const placeholders = (text: string) => (text.match(/\{\{[^}]*\}\}/g) ?? []).sort().join(" ");
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;

/** Details of particular test data. A fix that names one of these is fitted to the test, not general. */
function specifics(orders: Order[]): { term: string; pattern: RegExp }[] {
  const word = (term: string, flags: string) => ({ term, pattern: new RegExp(`\\b${escape(term)}\\b`, flags) });
  const names = orders.flatMap((o) => [o.customer.name, ...o.customer.name.split(/\s+/)]);
  // Product names are matched with and without their size and colour, as in "Rain Jacket (M, Blue)".
  const goods = orders.flatMap((o) => o.items.flatMap((i) => [i.sku, i.name.replace(/\s*\(.*\)\s*$/, "")]));
  return [
    { term: "an order ID", pattern: /NP-\d+/gi },
    { term: "an email address", pattern: /[\w.+-]+@[\w-]+\.\w+/g },
    // Names are matched with their capital, so "grace period" is not the customer Grace.
    ...[...new Set(names)].map((n) => word(n, "g")),
    ...[...new Set(goods)].map((g) => word(g, "gi")),
  ];
}

export function checkProposal(raw: unknown, context: ProposalContext): { problems: string[]; texts?: Texts; hypothesis: string } {
  const proposal = (isObject(raw) ? raw : {}) as Partial<Proposal>;
  const hypothesis = typeof proposal.hypothesis === "string" ? proposal.hypothesis.trim() : "";
  const fail = (...problems: string[]) => ({ problems, hypothesis });
  if (!hypothesis) return fail("no hypothesis given");
  if (!Array.isArray(proposal.edits) || !proposal.edits.length) return fail("no edits given");

  const texts: Texts = { ...context.current };
  for (const [i, edit] of proposal.edits.entries()) {
    const at = `edit ${i + 1}`;
    if (!isObject(edit) || !Object.hasOwn(EDITABLE, String(edit.file))) {
      return fail(`${at}: "${String(edit?.file)}" is not editable; only ${Object.keys(EDITABLE).join(" and ")}`);
    }
    const file = edit.file as EditableFile;
    if (typeof edit.old_text !== "string" || typeof edit.new_text !== "string" || !edit.old_text) return fail(`${at}: needs old_text and new_text`);
    const found = texts[file].split(edit.old_text).length - 1;
    if (found !== 1) return fail(`${at}: old_text must appear exactly once in ${file}, found ${found}`);
    texts[file] = texts[file].replace(edit.old_text, () => edit.new_text);
  }

  const broken = toolFileProblems(texts.tool_descriptions);
  if (broken.length) return fail(...broken);
  const problems: string[] = [];
  for (const file of Object.keys(EDITABLE) as EditableFile[]) {
    if (placeholders(texts[file]) !== placeholders(context.current[file])) problems.push(`${file}: the {{...}} placeholders must stay as they are`);
  }

  const [before, after] = [wording(context.current), wording(texts)];
  if (before === after) problems.push("the edits change nothing the agent reads");
  const growth = after.length - before.length;
  if (growth > context.limits.maxGrowthPerRound) problems.push(`adds ${growth} characters; the limit per round is ${context.limits.maxGrowthPerRound}`);
  const total = after.length - wording(context.original).length;
  if (total > context.limits.maxGrowthTotal) problems.push(`${total} characters longer than at the start; the limit for the whole run is ${context.limits.maxGrowthTotal}`);
  for (const { term, pattern } of specifics(context.orders)) {
    if (count(after, pattern) > count(before, pattern)) problems.push(`adds ${term}: the change must be general, not about particular test data`);
  }
  if (context.reverted.includes(textsHash(texts))) problems.push("this exact change was already tried and reverted");
  return problems.length ? { problems, hypothesis } : { problems, texts, hypothesis };
}
