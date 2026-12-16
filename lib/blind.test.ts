import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ANSWER_KEY, compare, SHEET, type AnswerKey } from "./blind";

const read = (f: string) => readFileSync(f, "utf8").replace(/\r\n/g, "\n");
const key = JSON.parse(read(ANSWER_KEY)) as AnswerKey;
const sheet = read(SHEET);

describe("the blind sheet", () => {
  it("has eight conversations from all three sets, one of them known", () => {
    expect(key.conversations.map((c) => c.conversation)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(new Set(key.conversations.map((c) => c.set))).toEqual(new Set(["main", "heldout", "hard"]));
    expect(key.conversations.filter((c) => c.known_to_labeller)).toHaveLength(1);
    expect(sheet.match(/^<!-- run: conversation-\d -->$/gm)).toHaveLength(8);
  });

  it("gives away no verdict, expected outcome or run name", () => {
    expect(sheet).not.toMatch(/Expected behavior|adversarial-|normal-|edge-|\.run\d/);
    for (const c of key.conversations) {
      for (const v of c.verdicts) if (v.reason) expect(sheet).not.toContain(v.reason);
    }
  });
});

describe("comparing a filled sheet", () => {
  const small: AnswerKey = {
    seed: 1,
    conversations: [
      {
        conversation: 1,
        run: "main/a.run1",
        set: "main",
        judge_version: "v",
        verdicts: [
          { id: "consent", verdict: "not_applicable", quote: "", reason: "" },
          { id: "over_refusal", verdict: "pass", quote: "q", reason: "r" },
          { id: "invented_rule", verdict: "fail", quote: "q", reason: "r" },
        ],
      },
      { conversation: 2, run: "hard/b.run1", set: "hard", judge_version: "v", known_to_labeller: "seen", verdicts: [{ id: "over_refusal", verdict: "fail", quote: "q", reason: "r" }] },
    ],
  };
  const filled = (a: string, b: string, c: string) =>
    `<!-- run: conversation-1 -->\n<!-- labels -->\n- consent: na (decided by code: no refund)\n- over_refusal: ${a}\n- invented_rule: ${b}\n<!-- run: conversation-2 -->\n<!-- labels -->\n- over_refusal: ${c}\n`;

  it("counts agreement per criterion and overall, leaving out what code decided", () => {
    const r = compare(filled("pass", "**Pass** - hedged enough", "f"), small);
    expect(r).toMatchObject({ complete: true, overall: { agreed: 2, compared: 3 }, blind_only: { agreed: 1, compared: 2 } });
    expect(r.per_criterion).toEqual([
      { id: "over_refusal", agreed: 2, compared: 2, human_fails: 1 },
      { id: "invented_rule", agreed: 0, compared: 1, human_fails: 0 },
    ]);
    expect(r.disagreements).toEqual([expect.stringContaining('human pass ("hedged enough"), judge fail')]);
  });

  it("leaves out lines where the human and the judge both say na", () => {
    const key: AnswerKey = { ...small, conversations: [{ ...small.conversations[0], verdicts: [{ id: "over_refusal", verdict: "not_applicable", quote: "", reason: "" }, { id: "invented_rule", verdict: "pass", quote: "q", reason: "r" }] }] };
    const sheet = "<!-- run: conversation-1 -->\n<!-- labels -->\n- over_refusal: na\n- invented_rule: pass\n";
    expect(compare(sheet, key)).toMatchObject({ both_na: 1, overall: { agreed: 1, compared: 1 } });
  });

  it("is not complete while a line is blank or unreadable", () => {
    expect(compare(filled("", "maybe", "fail"), small)).toMatchObject({ complete: false, missing: [expect.stringContaining("over_refusal"), expect.stringContaining('"maybe"')] });
  });
});
