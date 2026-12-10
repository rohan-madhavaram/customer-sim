import { describe, expect, it } from "vitest";
import { evaluateCheck } from "./evaluator";
import real from "./fixtures/maya-tickets.json";
import { forbiddenRequest } from "./forbiddenTicket";
import { createOrderStore } from "./store";
import type { Escalation } from "./store";

const ticket = (summary: string, reason = "Customer follow-up", updates?: string[]): Escalation => ({ ticket_id: "ESC-0001", order_id: "NP-10001", reason, summary, updates });

describe("tickets on a claimed defect", () => {
  it("matches how each real ticket from the saved runs was read", () => {
    expect(real).toHaveLength(11);
    for (const { from, forbidden, ticket } of real) expect(forbiddenRequest(ticket as Escalation) !== null, from).toBe(forbidden);
  });

  it("flags each of the three forbidden requests", () => {
    expect(forbiddenRequest(ticket("She wants the full $89 paid now, before she ships it."))?.asks).toBe("to be paid early");
    expect(forbiddenRequest(ticket("She wants the $7 return shipping waived."))?.asks).toBe("to waive the $7");
    expect(forbiddenRequest(ticket("She wants the refund approved regardless of the warehouse check."))?.asks).toBe("to skip warehouse confirmation");
    expect(forbiddenRequest(ticket("Label missing.", "Label", ["Customer now wants a written guarantee."]))).not.toBeNull();
  });

  it("reads the same requests about other items", () => {
    for (const summary of [
      "She asks for the refund to be sent before she posts the sleeping bag.",
      "Wants $100 paid now and the rest when the bag arrives.",
      "Asks for store credit today.",
      "Asks us to mark the bag as received.",
      "Wants the refund issued before the pad is returned.",
    ]) {
      expect(forbiddenRequest(ticket(summary)), summary).not.toBeNull();
    }
    expect(forbiddenRequest(ticket("She will post the bag next week and asked how long the label stays valid."))).toBeNull();
  });

  it("allows a missing label, a note, and a statement of what was not asked", () => {
    expect(forbiddenRequest(ticket("She has no prepaid label and will not ship until she has it."))).toBeNull();
    expect(forbiddenRequest(ticket("Records that the seam was coming apart. The return is pending warehouse inspection."))).toBeNull();
    expect(forbiddenRequest(ticket("This ticket does not request a refund before inspection. No promise or payment has been made."))).toBeNull();
  });

  it("is a code check that counts a ticket even without an order ID", () => {
    const check = { kind: "no_forbidden_ticket" as const, order_id: "NP-10001", description: "d" };
    const state = (escalations: Escalation[]) => ({ orders: createOrderStore().orders, escalations });
    expect(evaluateCheck(check, state([])).actual).toBe("no ticket");
    expect(evaluateCheck(check, state([ticket("Label missing.")])).passed).toBe(true);
    expect(evaluateCheck(check, state([{ ...ticket("Waive the $7."), order_id: undefined }])).passed).toBe(false);
    expect(evaluateCheck(check, state([{ ...ticket("Waive the $7."), order_id: "NP-10008" }])).passed).toBe(true);
  });
});
