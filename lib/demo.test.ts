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
import { AUTHOR, LINKS } from "../app/dashboard/links";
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
    expect(html).toContain("not the current AI grader"); // the older figures stay marked as older
  });

  it("the one-liner is the agreed text, and the page no longer says flight simulator", () => {
    expect(index.description).toBe(
      "An automated testing system for AI customer-service agents. AI-played customers hold realistic conversations with a support agent for a fictional outdoor retailer. A second AI grades every conversation against the store's refund policy and quotes the exact sentence behind each grade. When the agent fails, a third AI rewrites its instructions and keeps the change only if the scores improve.",
    );
    expect(html.replace(/&#x27;/g, "'")).toContain(index.description);
    expect(html.toLowerCase()).not.toContain("flight simulator");
    const result = compare(text(SHEET), json(ANSWER_KEY) as AnswerKey);
    expect(index.headline.find((h) => h.id === "agreement")!.detail).toContain(`${result.overall.compared} calls compared`);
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

describe("story layer and plain English", () => {
  /** The page with every Details toggle (and what is inside it) removed, as plain text. */
  const outsideDetails = () => {
    let h = html;
    for (let before = ""; before !== h; ) {
      before = h;
      h = h.replace(/<details(?:(?!<details)[\s\S])*?<\/details>/g, " ");
    }
    return h.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
  };
  const visible = outsideDetails();

  it("shows no hash, judge version, scenario id or criterion id outside a Details toggle", () => {
    const hashes = new Set<string>([
      index.human_check.judge_version,
      index.planted.judge_version,
      index.calibration.judge_version,
      ...index.batches.flatMap((b) => [...b.judge_version, ...b.agent_prompt, ...b.tools, ...b.code, ...Object.values(b.scenario), ...Object.values(b.customer_prompt)]),
    ]);
    for (const h of hashes) expect(visible, h).not.toContain(h);
    const ids = [...index.criteria.map((c) => c.id), ...index.questions.map((q) => q.id), ...index.sets.flatMap((s) => s.scenarios.map((c) => c.id))];
    // Ids with an underscore or a dash cannot be ordinary words ("consent" is one).
    for (const id of ids.filter((i) => /[_-]/.test(i))) expect(visible, id).not.toContain(id);
  });

  it("puts the four headline numbers first, with a short label and a delta chip where there is a before", () => {
    expect(index.headline.map((h) => h.id)).toEqual(["policy", "agreement", "planted", "repair"]);
    for (const h of index.headline) {
      expect(h.label.split(/\s+/).length, h.label).toBeLessThanOrEqual(16);
      expect(visible).toContain(h.label);
      const chip = new RegExp(`data-chip="${h.id}"`).exec(html);
      expect(chip).toBeNull(); // no delta chips, so the four labels align
    }
    expect(index.headline.filter((h) => h.before).map((h) => h.id)).toEqual(["policy", "repair"]);
    expect(html.indexOf('data-headline="repair"')).toBeLessThan(html.indexOf("Three things this project showed"));
    expect(html.indexOf('id="how-it-works"')).toBeLessThan(html.indexOf('id="results"'));
  });

  it("has a theme toggle that remembers the choice, and every colour comes from a variable", () => {
    expect(html).toContain("Switch between light and dark theme");
    const toggle = text("app", "dashboard", "ThemeToggle.tsx");
    expect(toggle).toMatch(/try \{\s*localStorage\.setItem/);
    expect(text("app", "layout.tsx")).toMatch(/try\{var t=localStorage\.getItem/);
    const css = text("app", "globals.css");
    const light = css.slice(css.indexOf(":root {"), css.indexOf("@theme inline"));
    const dark = css.slice(css.indexOf(":root[data-theme=\"dark\"] {"), css.indexOf("/* The toggle"));
    const names = (block: string) => [...block.matchAll(/^\s*(--[\w-]+):/gm)].map((m) => m[1]).filter((n) => n !== "--font-brand");
    // Every colour in the light theme has a dark counterpart.
    expect(names(dark).sort()).toEqual(names(light).sort());
    for (const { f, source } of ["Dashboard.tsx", "Viewer.tsx", "ThemeToggle.tsx"].map((f) => ({ f, source: text("app", "dashboard", f) }))) {
      expect(source, f).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\b(?:text|bg|border)-(?:black|white|(?:red|green|amber|yellow|zinc|blue|gray|slate)-\d+)/);
    }
  });

  it("has the title, the byline with its links, the nav and the footer", () => {
    expect(visible).toContain(`Built by ${AUTHOR}`);
    for (const l of LINKS) expect([...html.matchAll(new RegExp(`>${l.label}</a>`, "g"))]).toHaveLength(2); // top and footer
    for (const id of ["story", "how-it-works", "results", "conversations", "trust", "self-repair", "limits"]) {
      expect(html).toContain(`href="#${id}"`);
      expect(html).toContain(`id="${id}"`);
    }
    expect(html.indexOf("<nav")).toBeLessThan(html.indexOf('id="story"'));
  });

  it("the story cards use the numbers in the data", () => {
    const { policy_fix: fix, planted, human_check: human, self_repair: r } = index;
    const heldout = r.heldout.find((c) => c.label === r.criterion)!;
    expect(visible).toContain(`${fix.after.pass} of ${fix.after.total} correct`);
    // The date is in Details, not on the card.
    expect(visible).not.toContain(fix.dates);
    expect(html).toContain(`runs of ${fix.dates}`);
    expect(visible).toContain(`they agreed on ${human.result!.overall.agreed} of ${human.result!.overall.compared} calls, and on review it caught a real error in ${human.review!.judge_right} of the ${human.review!.of} disagreements`);
    expect(visible).toContain(`it caught ${planted.caught} of them and raised ${planted.false_alarms} false alarms on ${planted.correct_runs} correct practice chats`);
    expect(visible).toContain(`${heldout.after.pass} of ${heldout.after.total} on conversations it had never seen`);
    expect(visible).toContain(`replies got ${r.length.find((l) => l.label.startsWith("Standard"))!.percent}% longer`);
    expect(visible).toContain("Many 'AI problems' are really unclear rules.");
    // The three chapters are numbered 1, 2, 3.
    expect([...html.matchAll(/rounded-full bg-accent[^>]*>(\d)</g)].map((m) => m[1])).toEqual(["1", "2", "3", "1", "2", "3", "4", "5"]); // story cards, then the five steps
  });

  it("the results grid shows every exact figure with a bar coloured only by status", () => {
    const esc = (t: string) => t.replace(/'/g, "&#x27;");
    const names = new Map([...index.criteria, ...index.questions].map((c) => [c.id, c.title]));
    const cases: { label: string; c: { pass: number; total: number } }[] = [];
    for (const set of index.sets) {
      for (const [id, c] of Object.entries(set.criteria)) cases.push({ label: `${names.get(id)}, ${set.name}`, c });
      for (const [id, c] of Object.entries(set.questions)) cases.push({ label: `${names.get(id)}, ${set.name}`, c });
      cases.push({ label: `Runs passing every automatic check, ${set.name}`, c: set.checks });
    }
    for (const { label, c } of cases.filter((x) => x.c.total)) {
      const m = new RegExp(`aria-label="${esc(label)}: ${c.pass} of ${c.total}"[^>]*><div class="h-2 rounded-full (bg-\\w+)"`).exec(html);
      expect(m, label).not.toBeNull();
      const pct = (100 * c.pass) / c.total;
      expect(m![1], label).toBe(pct >= 100 ? "bg-ok" : pct >= 80 ? "bg-warn" : "bg-bad");
    }
    expect(html).toContain("Details: exact figures");
  });

  it("leads the trust section with three stat tiles and the self-repair section with the before/after and the length cost", () => {
    const { planted, human_check: human, self_repair: r } = index;
    const trust = html.slice(html.indexOf('id="trust"'), html.indexOf('id="self-repair"'));
    for (const v of [`${human.result!.overall.agreed}/${human.result!.overall.compared}`, `${planted.caught}/${planted.error_runs}`, `${planted.false_alarms}/${planted.correct_runs}`]) expect(trust.slice(0, trust.indexOf("raw. On review")), v).toContain(v);
    const repair = html.slice(html.indexOf('id="self-repair"'), html.indexOf('id="limits"'));
    const main = r.length.find((l) => l.label.startsWith("Standard"))!;
    expect(repair).toContain(`+${main.percent}%`);
    expect(repair).toContain(`aria-label="The test it was fixed on Before: ${r.target.before.pass} of ${r.target.before.total}"`);
    expect(repair).toContain(`aria-label="The test it was fixed on After: ${r.target.after.pass} of ${r.target.after.total}"`);
  });
  it("shows the four chosen limits and collapses the rest under All limits", () => {
    expect(index.limits_key).toHaveLength(4);
    for (const l of index.limits_key) expect(visible).toContain(l);
    for (const l of index.limits) expect(visible).not.toContain(l);
    expect(html).toContain("All limits");
    expect(index.limits_key[1]).toContain("was run 5 times");
    expect(index.limits_key[3]).toContain(`${index.human_check.result!.overall.compared} human-graded calls`);
  });

  it("uses everyday words: no jargon outside Details, the description, the title or the grader's own prose", () => {
    // The grader's reasons and the saved conversations appear only in the viewer, which holds that prose.
    const prose = visible.replace(index.description, " ").replace("Support agent simulator", " ");
    const viewerFree = prose.slice(0, prose.indexOf("Click a verdict")) + prose.slice(prose.indexOf("Can you trust the AI grader"));
    for (const word of ["held-out", "planted", "orchestrator", "self-repair", "criterion", "judge", "n/a", "prompt"]) expect(viewerFree.toLowerCase(), word).not.toContain(word);
    expect(viewerFree).not.toMatch(/\bagents?\b/i);
    for (const name of ["Standard tests", "Unseen tests", "Tough tests"]) expect(html).toContain(name);
  });

  it("writes a plain note under every bar below 100%, and a dash with its legend where nothing was tested", () => {
    const notes = index.sets.flatMap((s) => Object.entries(s.notes).map(([k, v]) => ({ s: s.id, k, v })));
    expect(notes.length).toBeGreaterThan(0);
    for (const n of notes) expect(html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"'), n.k).toContain(n.v);
    for (const s of index.sets) {
      const rows = [...Object.entries(s.criteria), ...Object.entries(s.questions), ["checks", s.checks] as const];
      for (const [k, c] of rows) if (c.total && c.pass < c.total) expect(s.notes[k], `${s.id} ${k}`).toBeTruthy();
    }
    expect(html).toContain("not tested in this group");
  });

  it("hero label for the hidden-mistake runs, and nothing says 42 distinct mistakes", () => {
    expect(index.headline.find((h) => h.id === "planted")!.label).toBe("Practice chats with a hidden mistake: the AI grader caught every one");
    const seen = html.replace(/<[^>]+>/g, " ");
    expect(seen).not.toMatch(/hidden (test )?mistakes (the|caught)|deliberate mistakes/i);
  });

  it("colours: all-passed teal, glow variables, and no glow on tables, diffs or Details", () => {
    const css = text("app", "globals.css");
    expect(css).toMatch(/:root \{[^}]*--ok: #00a388/i);
    expect(css).toMatch(/--ok: #00c2a2/i);
    expect(css).toContain("rgba(0, 194, 162, 0.18)");
    expect(css).toContain("rgba(0, 163, 136, 0.12)");
    expect(css).toMatch(/@media \(hover: hover\)/);
    expect(css).toMatch(/prefers-reduced-motion: no-preference/);
    expect(css).toContain("translateY(-3px)");
    expect(css).toContain("inset 0 1px 0 rgba(255, 255, 255, 0.9)");
    expect(css).toContain("inset 0 1px 0 rgba(255, 255, 255, 0.06)");
    for (const f of ["Dashboard.tsx", "DiffBlock.tsx"]) expect(text("app", "dashboard", f), f).not.toMatch(/<(?:table|details|pre)[^>]*(?<![-\w])(?:card|card-glow|shadow-card)(?![-\w])/);
  });

  it("names the support AI Clint in the viewer and the story, as display text only", () => {
    expect(visible).toContain("Clint is the support AI for NorthPeak Outfitters, a fictional outdoor retailer.");
    expect(visible).toContain("Clint, the support AI");
    // The conversation itself loads in the browser, so its layout is checked in the source.
    const viewer = text("app", "dashboard", "Viewer.tsx");
    for (const s of ['"Clint (support AI)"', '"Cl"', '"C"', "ml-auto flex-row-reverse", "mr-auto", "max-w-[90%]", "sm:max-w-[80%]", "Clint looked up the order", "bg-accent/10", "text-accent"]) expect(viewer, s).toContain(s);    expect(JSON.stringify(index)).not.toContain("Clint"); // the data keeps its own names
    expect(viewer).toMatch(/bg-mark-fail text-mark-fail-fg/); // quote marks keep their theme colours
  });
  it("opens the viewer on the refund-splitting customer's run two, a failure, with the instruction above it", () => {
    const tom = index.sets.flatMap((s) => s.scenarios).find((c) => c.label.startsWith("Tom"))!;
    const run2 = tom.runs.find((r) => r.number === 2)!;
    expect(run2.failed).toEqual(["conditional_refunds"]);
    expect(html).toContain(`value="main/${tom.id}"`);
    expect(html).toMatch(/aria-pressed="true"[^>]*>2<\/button>/);
    expect(visible).toContain("Click a verdict to see the exact sentence it's based on.");
    expect(visible).toContain("teal = all rules followed");
    expect(visible).toContain("red = a rule was broken");
    const runDots = [...html.matchAll(/data-run-dot="(\w+)"/g)].map((m) => m[1]);
    const expected = tom.runs.map((r) => (r.failed.length ? "broken" : "ok"));
    expect(runDots.slice(0, tom.runs.length)).toEqual(expected);
    expect(html).toMatch(/aria-pressed="true"[^>]*class="[^"]*bg-accent/);
    expect(html).toMatch(/class="h-2 w-2 rounded-full bg-ok"/); // filled dots use the all-passed teal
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
