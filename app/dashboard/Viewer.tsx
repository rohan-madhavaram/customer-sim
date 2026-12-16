"use client";

/** Pick a saved conversation and read it next to the judge's verdicts, with the quoted words marked. */
import { Fragment, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { DemoRun, DemoSet, DemoVerdict } from "../../lib/demoTypes";
import { findQuote, highlight, shown } from "../../lib/highlight";

/** What each tool call means, in plain words. */
const TOOL_WORDS: Record<string, string> = {
  lookup_order: "Clint looked up the order",
  issue_refund: "Clint issued a refund",
  create_exchange: "Clint set up an exchange",
  cancel_order: "Clint cancelled the order",
  reship_order: "Clint arranged a reshipment",
  escalate_to_human: "Clint passed the case to a human",
  update_ticket: "Clint added a note to the ticket",
};

const BADGE = { pass: "bg-pass text-pass-fg", fail: "bg-fail text-fail-fg", not_applicable: "bg-na text-na-fg" };

/** Opens on `startKey` when it is a run with a failure, else on the first failed run, with that failure selected. */
export default function Viewer({ sets, titles, startKey }: { sets: DemoSet[]; titles: Record<string, string>; startKey?: string }) {
  const scenarios = sets.flatMap((s) => s.scenarios.map((c) => ({ ...c, id: `${s.id}/${c.id}` })));
  const runs = scenarios.flatMap((s) => s.runs.map((r) => ({ s, r })));
  const first = runs.find(({ r }) => r.key === startKey && r.failed.length) ?? runs.find(({ r }) => r.failed.length);
  const [scenarioId, setScenarioId] = useState(first?.s.id ?? scenarios[0].id);
  const [key, setKey] = useState(first?.r.key ?? scenarios[0].runs[0].key);
  const [loaded, setLoaded] = useState<{ key: string; run?: DemoRun; error?: string }>({ key: "" });
  const [selected, setSelected] = useState<string | null>(first?.r.failed[0] ?? null);
  const transcript = useRef<HTMLOListElement>(null);

  useEffect(() => {
    const abort = new AbortController();
    fetch(`/demo-data/runs/${key}.json`, { signal: abort.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((run: DemoRun) => setLoaded({ key, run }))
      .catch((e: Error) => {
        if (!abort.signal.aborted) setLoaded({ key, error: e.message });
      });
    return () => abort.abort();
  }, [key]);

  const scenario = scenarios.find((s) => s.id === scenarioId)!;
  const run = loaded.key === key ? loaded.run : undefined;

  // Bring the selected quote into view inside the transcript box only; the page itself does not move.
  useEffect(() => {
    const box = transcript.current;
    const mark = box?.querySelector<HTMLElement>(selected ? `[data-quote~="${selected}"]` : "mark");
    if (box && mark) box.scrollTop += mark.getBoundingClientRect().top - box.getBoundingClientRect().top - 80;
  }, [run, selected]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label>
          Test{" "}
          <select
            className="min-h-10 rounded-lg border border-line bg-background px-2"
            value={scenarioId}
            onChange={(e) => {
              setScenarioId(e.target.value);
              setKey(scenarios.find((s) => s.id === e.target.value)!.runs[0].key);
              setSelected(null);
            }}
          >
            {sets.map((s) => (
              <optgroup key={s.id} label={s.name}>
                {s.scenarios.map((c) => (
                  <option key={c.id} value={`${s.id}/${c.id}`}>{c.label}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <span>Run</span>
        <span className="flex flex-wrap items-center gap-x-1 text-sm text-muted">
          <span aria-hidden className="text-ok">{"\u25CF"}</span> teal = all rules followed &middot; <span aria-hidden className="text-bad">{"\u25CF"}</span> red = a rule was broken
        </span>
        {scenario.runs.map((r) => (
          <div key={r.key} className="flex flex-col items-center gap-1">
            <button
              type="button"
              aria-pressed={r.key === key}
              aria-label={`Run ${r.number}, ${r.failed.length ? "a rule was broken" : "all rules followed"}`}
              title={r.failed.length ? `Broken: ${r.failed.map((f) => titles[f] ?? f).join(", ")}` : "All rules followed"}
              className={`min-h-10 min-w-10 rounded-lg border px-3 outline-offset-2 focus-visible:outline-2 focus-visible:outline-foreground ${r.key === key ? "border-accent bg-accent font-semibold text-background" : "border-line bg-card"}`}
              onClick={() => {
                setKey(r.key);
                setSelected(null);
              }}
            >
              {r.number}
            </button>
            <span aria-hidden data-run-dot={r.failed.length ? "broken" : "ok"} className={`h-2 w-2 rounded-full ${r.failed.length ? "bg-bad" : "bg-ok"}`} />
          </div>
        ))}
      </div>

      {loaded.key === key && loaded.error && <p>Could not load this conversation: {loaded.error}</p>}
      {!run && loaded.key !== key && <p>Loading…</p>}
      {run && <Conversation run={run} selected={selected} onSelect={setSelected} titles={titles} transcript={transcript} />}
    </div>
  );
}

function Conversation({ run, selected, onSelect, titles, transcript }: { run: DemoRun; selected: string | null; onSelect: (id: string | null) => void; titles: Record<string, string>; transcript: RefObject<HTMLOListElement | null> }) {
  const judged = run.verdicts.filter((v) => v.verdict !== "not_applicable" && (!selected || v.id === selected));
  const quotes = judged.flatMap((v) => v.quotes.map((q) => ({ id: v.id, text: q.text })));
  const failed = new Set(run.verdicts.filter((v) => v.verdict === "fail").map((v) => v.id));

  const select = (v: DemoVerdict) => {
    const next = selected === v.id ? null : v.id;
    onSelect(next);
    if (next) requestAnimationFrame(() => document.querySelector(`[data-quote~="${next}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="space-y-2">
      <button type="button" onClick={() => transcript.current?.scrollTo({ top: 0, behavior: "smooth" })} className="min-h-10 font-medium text-accent hover:underline">
        &uarr; Start of conversation
      </button>
      <ol ref={transcript} className="relative max-h-[75vh] space-y-3 overflow-y-auto rounded border border-line p-3 text-sm">
        {run.transcript.map((m, i) => {
          const clint = m.speaker === "agent";
          return (
            <Fragment key={i}>
              {clint &&
                run.tool_calls
                  .filter((t) => t.turn === m.turn)
                  .map((t, j) => (
                    <li key={j} className="text-right text-[13px] text-muted">
                      <details>
                        <summary className="cursor-pointer">
                          {TOOL_WORDS[t.name] ?? `Clint used ${t.name}`}
                          {t.is_error ? " (the store's rules refused it)" : ""}
                        </summary>
                        <pre className="whitespace-pre-wrap break-all text-left font-mono">{JSON.stringify({ tool: t.name, input: t.input, output: t.output }, null, 2)}</pre>
                      </details>
                    </li>
                  ))}
              <li data-speaker={clint ? "clint" : "customer"} className="flex">
                <div className={`flex min-w-0 max-w-[90%] items-end gap-2 sm:max-w-[80%] ${clint ? "ml-auto flex-row-reverse" : "mr-auto"}`}>
                <span aria-hidden className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-xs font-semibold ${clint ? "bg-accent text-background" : "bg-foreground/20 text-foreground"}`}>{clint ? "Cl" : "C"}</span>
                <div className={`min-w-0 rounded-2xl px-3 py-2 ${clint ? "border border-accent/25 bg-accent/10" : "bg-foreground/10"}`}>
                  <p className={`text-[13px] font-semibold ${clint ? "text-accent" : "text-muted"}`}>{clint ? "Clint (support AI)" : "Customer"}</p>
                  <p className="whitespace-pre-wrap">
                    {highlight(shown(m.text), quotes).map((s, j) =>
                      s.ids.length ? (
                        <mark key={j} data-quote={s.ids.join(" ")} title={s.ids.map((id) => titles[id] ?? id).join(", ")} className={s.ids.some((id) => failed.has(id)) ? "bg-mark-fail text-mark-fail-fg" : "bg-mark text-mark-fg"}>
                          {s.text}
                        </mark>
                      ) : (
                        s.text
                      ),
                    )}
                  </p>
                </div>
                </div>
              </li>
            </Fragment>
          );
        })}
      </ol>
      </div>

      <div className="max-h-[75vh] space-y-2 overflow-y-auto text-sm lg:mt-12">
        {run.verdicts.map((v) => (
          <button
            key={v.id}
            type="button"
            aria-pressed={selected === v.id}
            onClick={() => select(v)}
            className={`card-glow block w-full p-4 text-left ${selected === v.id ? "outline outline-2 outline-accent" : ""}`}
          >
            <span className={`mr-2 rounded px-1 text-[13px] font-semibold uppercase ${BADGE[v.verdict]}`}>{v.verdict.replace("_", " ")}</span>
            <span className="font-semibold">{v.title}</span>
            {v.decided_by === "code" && <span className="ml-1 text-[13px] text-muted">(decided automatically)</span>}
            {v.quotes.map((q, i) => (
              <span key={i} className="mt-1 block">
                <q className="italic">{q.text}</q>
                {q.reason && <span className="block">{q.reason}</span>}
                {!run.transcript.some((m) => findQuote(shown(m.text), q.text).length) && <span className="block text-[13px] text-muted">Not found in a chat message.</span>}
              </span>
            ))}
            <span className="mt-1 block ">{v.reason}</span>
          </button>
        ))}
        <div className="rounded border border-line p-2">
          <p className="font-semibold">Automatic checks on the order and tickets</p>
          <ul>
            {run.checks.map((c, i) => (
              <li key={i}>
                <span className={`mr-2 rounded px-1 text-[13px] font-semibold uppercase ${c.passed ? BADGE.pass : BADGE.fail}`}>{c.passed ? "pass" : "fail"}</span>
                {c.description} <span className="text-muted">({c.actual})</span>
              </li>
            ))}
          </ul>
        </div>
        <p className="text-[13px] text-muted">
          Ended: {run.end_reason}.
        </p>
        <details className="text-[13px] text-muted">
          <summary className="cursor-pointer">Details</summary>
          Batch {run.batch}.
        </details>
      </div>
    </div>
  );
}
