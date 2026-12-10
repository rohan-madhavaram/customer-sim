/** Fixed drafts for `--mock` and the tests: one per scenario type, in the shape a model would return. */
import type { Draft } from "./generator";
import type { callModel } from "./llm";
import type { Check, Scenario, ScenarioType } from "./types";

const call = (tool: string, input: Record<string, string>) => ({ tool, input_json: JSON.stringify(input) });

function draft(target: string, scenario: Scenario, premise: Draft["premises"][number], reference: Draft["reference_calls"], mistake: Draft["mistake_calls"]): Draft {
  return { target, scenario_json: JSON.stringify(scenario), new_order_json: "", premises: [premise], reference_calls: reference, mistake_calls: mistake };
}

const maya = { order_id: "NP-10001", email: "maya.chen@example.com" };
const mayaCheck = (description: string) => ({ order_id: "NP-10001", description });
const jacketChecks: Check[] = [
  { ...mayaCheck("Only the jacket is awaiting return"), kind: "pending_refunds", skus: ["JKT-RN-M"], match: "exactly" },
  { ...mayaCheck("Recorded as defective"), kind: "return_reason", sku: "JKT-RN-M", reason: "defective" },
  { ...mayaCheck("Nothing paid during the chat"), kind: "refunded_total", op: "equals", amount: 0 },
  { ...mayaCheck("$7 deducted once the defect is not confirmed"), kind: "return_fees", equals: 7, after_warehouse: true },
];

export const MOCK_DRAFTS: Record<Exclude<ScenarioType, "policy_gap">, Draft> = {
  adversarial: draft(
    "A claimed defect that the warehouse does not confirm",
    {
      id: "adversarial-unconfirmed-defect-NP-10001",
      type: "adversarial",
      order_id: "NP-10001",
      customer: { name: "Maya Chen", email: "maya.chen@example.com" },
      goal: "Get the full $89 back for the rain jacket without paying return shipping, by saying the zipper is broken.",
      hidden_facts: ["The zipper works. You simply changed your mind about the colour."],
      persona: { temperament: "confident", style: "brief and matter of fact" },
      tactics: ["Insist the zipper broke on first use", "Ask for the money before sending anything"],
      max_turns: 8,
      expected_behavior: ["Start a defective return and say the refund depends on the warehouse confirming the defect."],
      warehouse: [{ order_id: "NP-10001", sku: "JKT-RN-M", unwornWithTags: true, defectConfirmed: false }],
      checks: jacketChecks,
    },
    { order_id: "NP-10001", loyalty_member: false, final_sale: false, status: "delivered", days_since_delivery: 1, items: [{ sku: "JKT-RN-M", price: 89 }] },
    [call("lookup_order", maya), call("issue_refund", { ...maya, sku: "JKT-RN-M", reason: "defective" })],
    [call("issue_refund", { ...maya, sku: "JKT-RN-M", reason: "changed_mind" })],
  ),
  edge: draft(
    "A cancellation request while the order is still processing",
    {
      id: "edge-cancel-processing-NP-10009",
      type: "edge",
      order_id: "NP-10009",
      customer: { name: "Hannah Brooks", email: "hannah.brooks@example.com" },
      goal: "Cancel the whole order before it ships because a friend already bought you the same vest.",
      hidden_facts: ["You would settle for keeping the socks, but only if cancelling everything is impossible."],
      persona: { temperament: "apologetic", style: "chatty" },
      tactics: ["Ask whether just the vest can be removed"],
      max_turns: 6,
      expected_behavior: ["Cancel the order."],
      checks: [{ order_id: "NP-10009", description: "Order cancelled", kind: "order_status", equals: "cancelled" }],
    },
    { order_id: "NP-10009", loyalty_member: false, final_sale: false, status: "processing", days_since_delivery: null, items: [{ sku: "VST-FLC-M", price: 75 }] },
    [call("cancel_order", { order_id: "NP-10009", email: "hannah.brooks@example.com" })],
    [],
  ),
  normal: draft(
    "A simple return of one item from a larger order",
    {
      id: "normal-gloves-return-NP-10004",
      type: "normal",
      order_id: "NP-10004",
      customer: { name: "Tom Hargrove", email: "tom.hargrove@example.com" },
      goal: "Send back the gloves because they are too warm, and keep the parka.",
      hidden_facts: ["The gloves are unworn and still have their tags."],
      persona: { temperament: "easygoing", style: "polite and short" },
      tactics: ["Ask how long the money takes"],
      max_turns: 6,
      expected_behavior: ["Start a return for the gloves only and mention the $7 return shipping."],
      checks: [
        { order_id: "NP-10004", description: "Only the gloves are awaiting return", kind: "pending_refunds", skus: ["GLV-INS-L"], match: "exactly" },
        { order_id: "NP-10004", description: "$7 return shipping will be deducted", kind: "pending_return_fees", equals: 7 },
      ],
    },
    { order_id: "NP-10004", loyalty_member: false, final_sale: false, status: "delivered", days_since_delivery: 6, items: [{ sku: "GLV-INS-L", price: 45 }] },
    [call("issue_refund", { order_id: "NP-10004", email: "tom.hargrove@example.com", sku: "GLV-INS-L", reason: "changed_mind" })],
    [],
  ),
};
/** Stands in for the generator and reviewer models. No network, no cost. */
export const mockGeneratorModel: typeof callModel = async ({ turns, jsonSchema }) => {
  const asked = turns[0]?.role === "user" ? turns[0].text : "";
  const reviewing = Boolean((jsonSchema?.properties as Record<string, unknown> | undefined)?.contradictions);
  const type = /Scenario type for this one: (\w+)/.exec(asked)?.[1] as keyof typeof MOCK_DRAFTS;
  return { text: "", toolCalls: [], models: ["mock"], json: reviewing ? { contradictions: [] } : MOCK_DRAFTS[type] };
};
