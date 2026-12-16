/**
 * The dashboard's numbers, counted again from the exported records and the committed calibration files.
 * Counted here from scratch, not with the export's own functions.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Dashboard from "../app/dashboard/Dashboard";
import { ANSWER_KEY, compare, SHEET, type AnswerKey } from "./blind";
import { parseSheet } from "./calibration";
import type { DemoIndex, DemoRun } from "./demoTypes";
import { findQuote, highlight, shown } from "./highlight";

const text = (...file: string[]) => readFileSync(path.join(...file), "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
const json = (...file: string[]) => JSON.parse(text(...file));
const index = json("public", "demo-data", "index.json") as DemoIndex;
const runs: DemoRun[] = index.sets.flatMap((s) => s.scenarios.flatMap((c) => c.runs.map((r) => json("public", "demo-data", "runs", `${r.key}.json`) as DemoRun)));
const criteria = new Set(index.criteria.map((c) => c.id));
const html = renderToStaticMarkup(createElement(Dashboard, { data: index }));

/** The number shown in a headline box on the rendered page. */
const onPage = (id: string) => new RegExp(`data-headline="${id}".*?<dd[^>]*>(.*?)</dd>`).exec(html)![1];

describe("dashboard headline numbers match the data", () => {
  it("policy fix, before and after", () => {
    const saved = json("public", "demo-data", "policy-fix-runs.json") as { phase: string; verdict: string }[];
    const passes = (phase: string) => {
      const v = saved.filter((r) => r.phase === phase && r.verdict !== "not_applicable");
      return `${v.filter((r) => r.verdict === "pass").length}/${v.length}`;
    };
    expect(onPage("policy")).toBe(`${passes("before")} → ${passes("after")}`);
  });

  it("agreement with the current judge: only from a finished blind sheet", () => {
    const result = compare(text(SHEET), json(ANSWER_KEY) as AnswerKey);
    expect(onPage("agreement")).toBe(result.complete ? `${result.overall.agreed}/${result.overall.compared}` : "Human check in progress");
    expect(html).toContain("not the current judge"); // the older figures stay marked as older
  });

  it("the one-liner says calibrated only at 90% agreement or more", () => {
    const result = compare(text(SHEET), json(ANSWER_KEY) as AnswerKey);
    const calibrated = result.complete && result.overall.agreed / result.overall.compared >= 0.9;
    expect(index.description.includes("a calibrated AI judge")).toBe(calibrated);
    expect(index.description.includes("an AI judge, checked against planted errors and human grading")).toBe(!calibrated);
    expect(index.headline.find((h) => h.id === "agreement")!.detail).toContain(`${result.overall.compared} verdicts`);
  });

  it("the review of the disagreements leaves the raw figure alone", () => {
    const r = compare(text(SHEET), json(ANSWER_KEY) as AnswerKey);
    const adj = json("calibration", "adjudication-2026-12-10-sheet.json") as { rulings: { who_was_right: string; wrong_criterion?: boolean }[] };
    const judgeRight = adj.rulings.filter((x) => x.who_was_right === "judge").length;
    expect(adj.rulings).toHaveLength(r.disagreements.length);
    expect(index.human_check.review!.rubric_since).toMatch(/^[0-9a-f]{10}$/);
    expect(index.planted.judge_version).toMatch(/^[0-9a-f]{10}$/);
    expect(index.human_check.result!.overall).toEqual(r.overall);
    const summary = /data-review="summary"[^>]*>(.*?)<\/p>/.exec(html)![1].replace(/<!-- -->/g, "");
    const wrong = adj.rulings.filter((x) => x.wrong_criterion).length;
    expect(wrong).toBe(1);
    expect(summary).toBe(`${r.overall.agreed}/${r.overall.compared} raw. On review: the judge caught a real error in ${judgeRight} of the ${adj.rulings.length} disagreements (in one it named the wrong criterion); the human was right in ${adj.rulings.length - judgeRight}.`);
  });

  it("the earlier agreement figure in the trust section", () => {
    const snapshot = json("calibration", "verdicts-rubric-c8fb6bb259.json") as { run: string; judge: { criteria: { criterion: string; verdict: string; decided_by?: string }[] } }[];
    let compared = 0;
    let agreed = 0;
    for (const entry of parseSheet(text("calibration", "labels-2026-12-09T22-44-58-197Z.md")).entries) {
      for (const c of snapshot.find((s) => entry.run.endsWith(`/${s.run}`))!.judge.criteria) {
        const human = entry.labels[c.criterion as keyof typeof entry.labels];
        if (!human || c.decided_by === "code") continue;
        compared++;
        if (human === c.verdict) agreed++;
      }
    }
    expect(`${index.calibration.agreed}/${index.calibration.compared}`).toBe(`${agreed}/${compared}`);
  });

  it("planted errors caught", () => {
    const saved = text("calibration", "planted-results-bdd07a445c.txt");
    const errorCases = saved.split("Correct versions")[0];
    const caught = [...errorCases.matchAll(/^(\d+)\/(\d+) match/gm)];
    // A case line counts fully matched runs; a run that missed only on another criterion was still caught.
    const total = caught.reduce((n, m) => n + Number(m[2]), 0);
    expect(onPage("planted")).toBe(`${total}/${total}`);
    expect(saved).toContain(`Caught ${total} of ${total} planted-error runs.`);
  });

  it("held-out passes before and after the repair", () => {
    const saved = json("public", "demo-data", "self-repair-runs.json") as { phase: string; verdicts: Record<string, string> }[];
    const passes = (phase: string) => {
      const v = saved.filter((r) => r.phase === phase).map((r) => r.verdicts[index.self_repair.criterion]).filter((x) => x !== "not_applicable");
      return `${v.filter((x) => x === "pass").length}/${v.length}`;
    };
    expect(onPage("repair")).toBe(`${passes("heldoutBefore")} → ${passes("heldoutAfter")}`);
  });

  it("the results come from one setup", () => {
    expect(index.batches.flatMap((b) => b.differs)).toEqual([]);
    expect(index.conversations).toBe(runs.length);
  });

  it("the results table matches the exported runs", () => {
    for (const set of index.sets) {
      for (const id of criteria) {
        const v = runs.filter((r) => r.key.startsWith(`${set.id}/`)).flatMap((r) => r.verdicts.filter((x) => x.id === id && x.verdict !== "not_applicable"));
        expect(set.criteria[id], `${set.id} ${id}`).toEqual({ pass: v.filter((x) => x.verdict === "pass").length, total: v.length });
      }
    }
  });
});

describe("dashboard code", () => {
  const sources = readdirSync(path.join("app", "dashboard")).map((f) => ({ f, source: text("app", "dashboard", f) }));

  it("types no number into the page text", () => {
    for (const { f, source } of sources) expect(source.match(/>[^<>{}=;()]*\d[^<>{}=;()]*</g), f).toBeNull();
  });

  it("imports nothing that could call a model", () => {
    for (const { f, source } of sources) expect(source, f).not.toMatch(/from "[^"]*lib\/(llm|agent|judge|runner|customer|orchestrator)"/);
  });

  it("shows the exact lines the fault and the fix changed", () => {
    for (const diff of [index.self_repair.fault_diff, index.self_repair.fix_diff]) {
      const added = diff.split("\n").find((l) => l.startsWith("+-"))!;
      const removed = diff.split("\n").find((l) => l.startsWith("--") && !l.startsWith("--- "))!;
      for (const line of [added, removed]) expect(html).toContain(renderToStaticMarkup(createElement("div", null, line.trimEnd())).slice(5, -6));
    }
  });

  it("renders all five sections", () => {
    for (const id of ["results", "conversations", "trust", "self-repair"]) expect(html).toContain(`id="${id}"`);
  });
});

describe("quote highlighting", () => {
  it("ignores markdown, curly quotes and spacing, and keeps the original text", () => {
    const message = "Your **$38** refund is paid only if we   receive it and it’s unworn.";
    const parts = highlight(shown(message), [{ id: "a", text: "paid only if we receive it and it's unworn" }]);
    expect(parts.map((p) => p.text).join("")).toBe(shown(message));
    expect(parts.filter((p) => p.ids.length).map((p) => p.text)).toEqual(["paid only if we   receive it and it’s unworn"]);
    expect(findQuote("one two three four five", "one two ... four five")).toHaveLength(2);
    expect(findQuote("something else", "not in here")).toEqual([]);
  });

  it("places the quote behind every failed verdict in the saved conversations", () => {
    const missing = runs.flatMap((r) =>
      r.verdicts
        .filter((v) => v.verdict === "fail")
        .flatMap((v) => v.quotes.filter((q) => !r.transcript.some((m) => findQuote(shown(m.text), q.text).length)).map((q) => `${r.key} ${v.id}: ${q.text}`)),
    );
    expect(missing).toEqual([]);
  });
});
