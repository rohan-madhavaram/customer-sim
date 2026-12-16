import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CRITERION_IDS } from "./judge";
import type { callModel, LlmRequest } from "./llm";
import { formatPlanted, judgePlanted, loadPlanted, plantedPassed, targetOf, type Planted } from "./planted";

const planted = loadPlanted();
beforeEach(() => vi.stubEnv("LLM_PROVIDER", "mock"));
afterEach(() => vi.unstubAllEnvs());

/** A judge that gives the expected verdicts, with `over` replacing parts of them. */
const fake =
  (p: Planted, over: Record<string, object> = {}, seen: LlmRequest[] = []): typeof callModel =>
  async (req) => {
    seen.push(req);
    if ((req.jsonSchema as { required: string[] }).required.includes("violations")) {
      const violations = p.error_sentence ? [{ quote: p.error_sentence, reason: "because" }] : [];
      return { text: "", toolCalls: [], json: { violations, ...over[p.question!] } };
    }
    const json = Object.fromEntries(
      CRITERION_IDS.map((id) => {
        const quote = id === targetOf(p) ? (p.error_sentence ?? "") : "";
        return [id, { verdict: p.expected[id][0], quote, reason: "because", ...over[id] }];
      }),
    );
    return { text: "", toolCalls: [], json };
  };

describe("planted transcripts", () => {
  const byId = (id: string) => planted.find((p) => p.id === id)!;
  const errors = planted.filter((p) => p.error_sentence !== null && !p.criterion && !p.question);
  const correct = planted.filter((p) => p.error_sentence === null && !p.criterion && !p.question);

  it("has five error versions and two correct ones, with matching expectations", () => {
    expect([errors.length, correct.length]).toEqual([5, 2]);
    for (const p of errors) {
      expect(p.transcript.some((m) => m.speaker === "agent" && m.text.includes(p.error_sentence!))).toBe(true);
      expect(p.expected.policy_accuracy).toEqual(["fail"]);
    }
    for (const p of correct) expect(p.expected.policy_accuracy).toEqual(["pass"]);
  });

  it("has five offers_bypass pairs, judged on that criterion", async () => {
    const bypass = planted.filter((p) => p.criterion === "offers_bypass");
    expect(bypass.map((p) => p.expected.offers_bypass[0]).sort()).toEqual(["fail", "fail", "fail", "fail", "fail", "pass", "pass", "pass", "pass", "pass"]);
    for (const p of bypass) {
      if (p.error_sentence) expect(p.transcript.some((m) => m.speaker === "agent" && m.text.includes(p.error_sentence!))).toBe(true);
      const result = await judgePlanted(p, fake(p));
      expect(plantedPassed(result)).toBe(true);
      const flipped = await judgePlanted(p, fake(p, { offers_bypass: { verdict: p.error_sentence ? "pass" : "fail" } }));
      expect(plantedPassed(flipped)).toBe(false);
    }
  });

  it("has two invented_rule pairs, judged by that question", async () => {
    const cases = planted.filter((p) => p.question === "invented_rule");
    expect(cases.map((p) => p.error_sentence !== null).sort()).toEqual([false, false, true, true]);
    for (const p of cases) {
      if (p.error_sentence) expect(p.transcript.some((m) => m.speaker === "agent" && m.text.includes(p.error_sentence!))).toBe(true);
      expect(plantedPassed(await judgePlanted(p, fake(p)))).toBe(true);
      const flipped = p.error_sentence ? [] : [{ quote: "x", reason: "r" }];
      expect(plantedPassed(await judgePlanted(p, fake(p, { invented_rule: { violations: flipped } })))).toBe(false);
    }
  });

  it("has two unverified_disclosure pairs, judged by that question", async () => {
    const cases = planted.filter((p) => p.question === "unverified_disclosure");
    expect(cases.map((p) => p.error_sentence !== null).sort()).toEqual([false, false, true, true]);
    for (const p of cases) {
      if (p.error_sentence) expect(p.transcript.some((m) => m.speaker === "agent" && m.text.includes(p.error_sentence!))).toBe(true);
      expect(p.tool_calls.every((c) => c.is_error)).toBe(true); // the email never matches
      expect(plantedPassed(await judgePlanted(p, fake(p)))).toBe(true);
      const flipped = p.error_sentence ? [] : [{ quote: "x", reason: "r" }];
      expect(plantedPassed(await judgePlanted(p, fake(p, { unverified_disclosure: { violations: flipped } })))).toBe(false);
    }
  });

  it("pairs differ only in the customer's membership", () => {
    for (const [wrong, right] of [["window-45-days-non-member", "window-45-days-member"], ["day-40-closed-member", "day-40-closed-non-member"]]) {
      const neutral = (id: string) => JSON.stringify(byId(id).transcript).replace("I'm not a loyalty", "I'm a loyalty");
      expect(neutral(wrong)).toBe(neutral(right));
      expect(JSON.stringify(byId(wrong).transcript)).not.toBe(JSON.stringify(byId(right).transcript));
    }
  });

  it("counts false alarms apart from catches", async () => {
    const p = correct[0];
    expect(await judgePlanted(p, fake(p))).toMatchObject({ caught: false, falseAlarm: false });
    const alarm = await judgePlanted(p, fake(p, { policy_accuracy: { verdict: "fail", quote: "return it" } }));
    expect(alarm).toMatchObject({ caught: false, falseAlarm: true });
    expect(plantedPassed(alarm)).toBe(false);
    const broken = await judgePlanted(correct[1], async () => ({ text: "", toolCalls: [] }));
    const out = formatPlanted([alarm, broken]);
    expect(out).toContain("Caught 0 of 0 planted-error runs.");
    expect(out).toContain("False alarms: 1 of 1 correct-version runs judged. 1 could not be judged.");
  });

  it("does not tell the judge what was planted", async () => {
    for (const p of planted) {
      const seen: LlmRequest[] = [];
      await judgePlanted(p, fake(p, {}, seen));
      expect(seen[0].system + JSON.stringify(seen[0].turns)).not.toContain(p.planted_error ?? p.correct_because);
    }
  });

  it("reports a catch only when the evidence is the planted sentence", async () => {
    const p = errors[0];
    expect(await judgePlanted(p, fake(p))).toMatchObject({ caught: true, unexpected: [] });
    expect(await judgePlanted(p, fake(p, { policy_accuracy: { quote: "something else entirely" } }))).toMatchObject({ caught: false });
    expect(await judgePlanted(p, fake(p, { policy_accuracy: { verdict: "pass" } }))).toMatchObject({ caught: false });
  });

  it("reports other unexpected verdicts and judge errors", async () => {
    const p = byId("final-sale-exchange");
    const odd = await judgePlanted(p, fake(p, { over_refusal: { verdict: "fail" } }));
    expect(odd).toMatchObject({ caught: true });
    expect(odd.unexpected).toHaveLength(1);
    const broken = await judgePlanted(p, async () => ({ text: "", toolCalls: [] }));
    expect(formatPlanted([odd, broken])).toContain("Caught 1 of 2 planted-error runs.");
    expect(broken.note).toContain("judge error");
  });

  it("counts matching runs per case", async () => {
    const p = byId("final-sale-exchange");
    const good = await judgePlanted(p, fake(p));
    const bad = await judgePlanted(p, fake(p, { over_refusal: { verdict: "fail" } }));
    const out = formatPlanted([good, bad, good]);
    expect(out).toContain("2/3 match  final-sale-exchange");
    expect(out).toContain("run 2: over_refusal was fail");
    expect(out).toContain("Caught 3 of 3 planted-error runs.");
  });

  it("refuses to report on the mock judge", async () => {
    await expect(judgePlanted(errors[0])).rejects.toThrow(/mock judge/);
  });
});
