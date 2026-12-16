/** The dashboard: a story layer on top for any reader, the saved evidence below. Every figure comes from `data`; none is typed here. */
import type { ReactNode } from "react";
import type { Change, Count, DemoIndex } from "../../lib/demoTypes";
import { AUTHOR, LINKS } from "./links";
import ThemeToggle from "./ThemeToggle";
import Viewer from "./Viewer";

const rate = (c?: Count) => (c?.total ? `${c.pass}/${c.total} (${Math.round((100 * c.pass) / c.total)}%)` : "n/a");
const short = (batch: string) => batch.replace(/^\d{4}-/, "").replace(/-\d{3}Z$/, "");
const NUMBER_WORDS = ["no", "one", "two", "three", "four", "five"];

// Status colours mean one thing: how much of a rate passed.
const FULL = 100;
const WARN_FROM = 80;
type Status = "ok" | "warn" | "bad";
const statusOf = (c: Count): Status => {
  const pct = (FULL * c.pass) / c.total;
  return pct >= FULL ? "ok" : pct >= WARN_FROM ? "warn" : "bad";
};
const FILL: Record<Status, string> = { ok: "bg-ok", warn: "bg-warn", bad: "bg-bad" };

const wrap = "mx-auto w-full max-w-[1100px] px-4 sm:px-6";
const card = "rounded-xl bg-card p-6 shadow-card";
const muted = "text-muted";

const NAV = [
  ["Story", "story"],
  ["How it works", "how-it-works"],
  ["Results", "results"],
  ["Conversations", "conversations"],
  ["Trust", "trust"],
  ["Self-repair", "self-repair"],
  ["Limits", "limits"],
];

/** Plain-English names for criteria and scenarios, so no id shows outside a Details toggle. */
function namesOf(data: DemoIndex) {
  const criterion = new Map([...data.criteria, ...data.questions].map((c) => [c.id, c.title]));
  const scenario = new Map(data.sets.flatMap((s) => s.scenarios.map((c) => [c.id, c.label] as const)));
  const title = (id: string) => criterion.get(id) ?? id;
  /** "normal-return-NP-10008: A routine return..." becomes "James Whitfield: return: A routine return..." */
  const plain = (label: string) => {
    const m = /^([\w-]+-NP-\d+): (.*)$/.exec(label);
    return m && scenario.has(m[1]) ? `${scenario.get(m[1])}: ${m[2]}` : title(label);
  };
  return { title, plain, scenario: (id: string) => scenario.get(id) ?? id, criterion };
}

function Section({ id, title, intro, children }: { id: string; title: string; intro?: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-16 space-y-6 pt-24">
      <h2 className="text-accent">{title}</h2>
      {intro && <p className={muted}>{intro}</p>}
      {children}
    </section>
  );
}

function Details({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="rounded-xl bg-card p-6 shadow-card">
      <summary className="cursor-pointer font-semibold text-accent">{summary}</summary>
      <div className="mt-4 space-y-4">{children}</div>
    </details>
  );
}

function Table({ head, rows }: { head: ReactNode[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-max border-collapse text-sm sm:min-w-0">
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={i} className="border border-line px-2 py-1 text-left font-semibold">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j} className="border border-line px-2 py-1 align-top">{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A pass rate, shaded when something failed. */
const Rate = ({ of }: { of?: Count }) => <span className={of && of.pass < of.total ? "rounded bg-fail px-1 text-fail-fg" : ""}>{rate(of)}</span>;

/** A filled bar with the exact figure beside it. Colour is the status of the rate and nothing else. */
function Bar({ of, name }: { of?: Count; name?: string }) {
  if (!of?.total) return <span className={`text-sm ${muted}`}>n/a</span>;
  return (
    <div className="flex items-center gap-2">
      <div role="img" aria-label={`${name ? `${name}: ` : ""}${of.pass} of ${of.total}`} className="h-2 min-w-0 flex-1 rounded-full bg-track">
        <div className={`h-2 rounded-full ${FILL[statusOf(of)]}`} style={{ width: `${(FULL * of.pass) / of.total}%` }} />
      </div>
      <span className="w-14 shrink-0 text-right text-sm tabular-nums">{of.pass}/{of.total}</span>
    </div>
  );
}

function BeforeAfter({ title, before, after }: { title?: string; before: Count; after: Count }) {
  return (
    <div className="space-y-1">
      {title && <p className="text-sm font-semibold">{title}</p>}
      {[
        ["Before", before],
        ["After", after],
      ].map(([name, c]) => (
        <div key={name as string} className="grid grid-cols-[3.5rem_1fr] items-center gap-2 text-sm">
          <span className={muted}>{name as string}</span>
          <Bar of={c as Count} name={`${title ?? ""} ${name as string}`.trim()} />
        </div>
      ))}
    </div>
  );
}

/** One dot per verdict or run; a hollow amber dot is one that did not match. */
function Dots({ agreed, total, name }: { agreed: number; total: number; name: string }) {
  return (
    <div role="img" aria-label={`${name}: ${agreed} of ${total}`} className="flex flex-wrap gap-1">
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={`h-2 w-2 rounded-full ${i < agreed ? "bg-foreground/70" : "border-2 border-warn"}`} />
      ))}
    </div>
  );
}

function Stat({ value, label, note }: { value: ReactNode; label: string; note?: string }) {
  return (
    <div className={`${card} space-y-1`}>
      <p className="text-3xl font-semibold tabular-nums">{value}</p>
      <p className="font-medium">{label}</p>
      {note && <p className={`text-sm ${muted}`}>{note}</p>}
    </div>
  );
}

function Links() {
  return (
    <ul className="flex flex-wrap gap-x-6 gap-y-2">
      {LINKS.map((l) => (
        <li key={l.label}>
          <a href={l.href} className="font-medium text-accent underline-offset-4 hover:underline">{l.label}</a>
        </li>
      ))}
    </ul>
  );
}

// ---------- first screen ----------

function Hero({ data }: { data: DemoIndex }) {
  return (
    <header className={`${wrap} space-y-6 pb-8 pt-6`}>
      <div className="space-y-2">
        <div className="flex items-start justify-between gap-4">
          <h1 className="text-accent">Support agent simulator</h1>
          <ThemeToggle />
        </div>
        <div className={`flex flex-wrap items-center gap-x-6 gap-y-2 ${muted}`}>
          <span>Built by {AUTHOR}</span>
          <Links />
        </div>
        <p>{data.description}</p>
      </div>
      <dl className="grid gap-6 sm:grid-cols-2">
        {data.headline.map((h) => (
          <div key={h.id} data-headline={h.id} className={`${card} flex flex-wrap items-center gap-x-3 gap-y-2`}>
            <dt className={`w-full text-sm font-medium ${muted}`}>{h.label}</dt>
            <dd className="text-[40px] font-semibold leading-tight tracking-tight tabular-nums">{h.value}</dd>
            {h.before && h.after && (
              <dd data-chip={h.id} className="w-fit rounded-full border border-line px-2 text-sm font-semibold tabular-nums">
                +{h.after.pass - h.before.pass}
              </dd>
            )}
          </div>
        ))}
      </dl>
    </header>
  );
}

function Nav() {
  return (
    <nav aria-label="Sections" className="sticky top-0 z-20 border-b border-line bg-background/95 backdrop-blur">
      <ul className={`${wrap} flex gap-2 overflow-x-auto whitespace-nowrap`}>
        {NAV.map(([name, id]) => (
          <li key={id}>
            <a href={`#${id}`} className="flex min-h-12 items-center px-2 font-medium text-accent hover:underline">{name}</a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

// ---------- story layer ----------

function Chapter({ n, title, children, visual }: { n: number; title: string; children: ReactNode; visual: ReactNode }) {
  return (
    <article className={`${card} flex flex-col gap-4`}>
      <div className="flex items-center gap-2">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent font-semibold text-background">{n}</span>
        <h3 className="text-accent">{title}</h3>
      </div>
      <p className="flex-1">{children}</p>
      <div className="mt-auto space-y-2 border-t border-line pt-4">{visual}</div>
    </article>
  );
}

function Stories({ data }: { data: DemoIndex }) {
  const { policy_fix: fix, human_check: human, planted, self_repair: r } = data;
  const heldout = r.heldout.find((c) => c.label === r.criterion)!;
  const main = r.length.find((l) => l.label.startsWith("Main"))!;
  const unseen = r.length.find((l) => !l.label.startsWith("Main"))!;
  const judged = human.result && human.review;
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Chapter n={1} title="The bad AI was a bad policy" visual={<BeforeAfter before={fix.before} after={fix.after} />}>
        A simulated customer pushed the agent to pay out before the returned item had been inspected, and the agent offered to. Two edits to the written policy, with the agent&apos;s own prompt untouched, took it from {fix.before.pass} of {fix.before.total} passing to {fix.after.pass} of {fix.after.total}.
      </Chapter>
      <Chapter
        n={2}
        title="Checking the checker"
        visual={
          <>
            {human.result && (
              <div className="space-y-1">
                <p className="text-sm">Judge agreed with the person: {human.result.overall.agreed} of {human.result.overall.compared}</p>
                <Dots agreed={human.result.overall.agreed} total={human.result.overall.compared} name="Judge agreed with the person" />
              </div>
            )}
            <div className="space-y-1">
              <p className="text-sm">Planted errors caught: {planted.caught} of {planted.error_runs}</p>
              <Dots agreed={planted.caught} total={planted.error_runs} name="Planted errors caught" />
            </div>
          </>
        }
      >
        {judged
          ? `A person graded ${human.conversations} conversations without seeing the AI judge's verdicts, and the judge agreed on ${human.result!.overall.agreed} of ${human.result!.overall.compared}. In ${human.review!.of} disagreements the person was right in ${human.review!.of - human.review!.judge_right} and had missed a real error in ${human.review!.judge_right}. `
          : "A person is grading conversations without seeing the AI judge's verdicts. "}
        Separately, the judge caught {planted.caught} of {planted.error_runs} mistakes planted in hand-written chats, with {planted.false_alarms} false alarms.
      </Chapter>
      <Chapter
        n={3}
        title="Breaking it on purpose"
        visual={
          <>
            <BeforeAfter title="The scenario it was fixed on" before={r.target.before} after={r.target.after} />
            <BeforeAfter title="Unseen scenarios" before={heldout.before} after={heldout.after} />
          </>
        }
      >
        We hid a faulty line in the agent&apos;s instructions so it stopped stating refund conditions. The repair step found it and rewrote it, and on {heldout.after.total} runs it never saw, passing went from {heldout.before.pass} to {heldout.after.pass}. The
        cost: replies got {main.percent}% longer on the main scenarios and {unseen.percent}% longer on the unseen ones.
      </Chapter>
    </div>
  );
}

function HowItWorks() {
  const steps = [
    ["Simulated customer", "A model plays a shopper with a goal and a pushy streak."],
    ["Support agent", "Answers with tools that enforce the store's policy in code."],
    ["AI judge", "Reads each chat, grades it against written rules and quotes the sentence it relied on."],
    ["Orchestrator", "When something fails, proposes a small fix to the agent's instructions."],
    ["Code keeps or reverts", "Reruns the tests. The fix stays only if it helps and breaks nothing else."],
  ];
  return (
    <div id="how-it-works" className="scroll-mt-16 space-y-4">
      <h2 className="text-accent">How it works</h2>
      <ol className="grid gap-8 lg:grid-cols-5 lg:gap-6">
        {steps.map(([name, what], i) => (
          <li key={name} className={`${card} relative`}>
            <p className="text-lg font-semibold">{name}</p>
            <p className="mt-1 text-base">{what}</p>
            {i < steps.length - 1 && (
              <span aria-hidden className="absolute -bottom-6 left-1/2 z-10 -translate-x-1/2 text-xl leading-none text-accent lg:-right-4 lg:bottom-auto lg:left-auto lg:top-1/2 lg:-translate-y-1/2 lg:translate-x-0">
                <span className="lg:hidden">&darr;</span>
                <span className="hidden lg:inline">&rarr;</span>
              </span>
            )}
          </li>
        ))}
      </ol>
      <p className={muted}>The judge grades every rerun too, so a fix is judged by the same rules that found the problem.</p>
    </div>
  );
}

// ---------- evidence layer ----------

function Results({ data }: { data: DemoIndex }) {
  const names = [...data.criteria.map((c) => ({ id: c.id, title: c.title, from: "criteria" as const })), ...data.questions.map((q) => ({ ...q, from: "questions" as const }))];
  const cols = "sm:grid-cols-[minmax(0,1.6fr)_repeat(3,minmax(0,1fr))]";
  const rows = [
    ...names.map((n) => ({ title: n.title, of: (s: DemoIndex["sets"][number]) => s[n.from][n.id] })),
    { title: "Runs passing every code check", of: (s: DemoIndex["sets"][number]) => s.checks },
  ];
  return (
    <Section id="results" title="Results" intro={`Share of runs that passed, out of runs where the criterion applied, over ${data.conversations} conversations on one setup.`}>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <span className={muted}>Bar colour is the status of the rate:</span>
        <span className="flex items-center gap-1"><span className="h-2 w-4 rounded-full bg-ok" />all passed</span>
        <span className="flex items-center gap-1"><span className="h-2 w-4 rounded-full bg-warn" />{WARN_FROM}% to {FULL - 1}%</span>
        <span className="flex items-center gap-1"><span className="h-2 w-4 rounded-full bg-bad" />under {WARN_FROM}%</span>
      </p>
      <div>
        <div className={`hidden gap-4 border-b border-line pb-2 text-sm font-semibold sm:grid ${cols}`}>
          <span>Criterion</span>
          {data.sets.map((s) => (
            <span key={s.id}>{s.name}</span>
          ))}
        </div>
        {rows.map((row) => (
          <div key={row.title} className={`grid gap-2 border-b border-line py-3 sm:items-center sm:gap-4 ${cols}`}>
            <p className="font-medium sm:font-normal">{row.title}</p>
            {data.sets.map((s) => (
              <div key={s.id} className="grid grid-cols-[5rem_1fr] items-center gap-2 sm:block">
                <span className={`text-sm sm:hidden ${muted}`}>{s.name}</span>
                <Bar of={row.of(s)} name={`${row.title}, ${s.name}`} />
              </div>
            ))}
          </div>
        ))}
      </div>
      <Details summary="Details: exact figures">
        <p className="text-sm">The policy fix in story one was measured on runs of {data.policy_fix.dates}.</p>
        <Table
          head={["Criterion", ...data.sets.map((s) => s.name)]}
          rows={[
            ...names.map((n) => [n.title, ...data.sets.map((s) => <Rate key={s.id} of={s[n.from][n.id]} />)]),
            ["Runs passing every code check", ...data.sets.map((s) => <Rate key={s.id} of={s.checks} />)],
            ["Agent characters per conversation", ...data.sets.map((s) => s.agent_chars.toLocaleString("en-US"))],
          ]}
        />
      </Details>
      <Details summary="Details: by scenario">
        <Table
          head={["Set", "Scenario", ...data.criteria.map((c) => c.title), "Code checks"]}
          rows={data.sets.flatMap((s) =>
            s.scenarios.map((c) => [s.name, c.label, ...data.criteria.map((k) => <Rate key={k.id} of={c.criteria[k.id]} />), <Rate key="checks" of={c.checks} />]),
          )}
        />
      </Details>
      <Details summary="Details: what each batch was run with (config fingerprint)">
        <Table
          head={["Batch", "Used for", "Runs", "Agent prompt", "Tools", "Code", "Judge", "Agent model", "Customer model", "Differs from main in"]}
          rows={data.batches.map((b) => [
            short(b.id),
            b.role,
            b.runs,
            b.agent_prompt.join(", "),
            b.tools.join(", "),
            b.code.join(", "),
            b.judge_version.join(", "),
            b.agent_model.join(", "),
            b.customer_model.join(", "),
            b.differs.length ? <span className="rounded bg-notice px-1 text-notice-fg">{b.differs.join(", ")}</span> : "nothing",
          ])}
        />
        <Table
          head={["Batch", "Scenario", "Scenario file", "Customer prompt"]}
          rows={data.batches.flatMap((b) => Object.keys(b.scenario).sort().map((s) => [short(b.id), s, b.scenario[s], b.customer_prompt[s]]))}
        />
      </Details>
    </Section>
  );
}

function Trust({ data }: { data: DemoIndex }) {
  const { calibration: cal, planted, human_check: human } = data;
  const { title } = namesOf(data);
  return (
    <Section id="trust" title="Can the judge be trusted?">
      <div className="grid gap-6 sm:grid-cols-3">
        {human.result ? <Stat value={`${human.result.overall.agreed}/${human.result.overall.compared}`} label="Agreement with human grading" note={`${human.conversations} conversations graded blind`} /> : <Stat value="In progress" label="Human grading" />}
        <Stat value={`${planted.caught}/${planted.error_runs}`} label="Planted errors caught" />
        <Stat value={`${planted.false_alarms}/${planted.correct_runs}`} label="False alarms on correct chats" />
      </div>
      {human.result ? (
        <>
          <p>
            A person graded {human.conversations} conversations without seeing the judge. Agreed: {human.result.overall.agreed}/{human.result.overall.compared}. Leaving out the {human.not_blind} with a verdict the grader already knew: {human.result.blind_only.agreed}/{human.result.blind_only.compared}.
          </p>
          {human.review && (
            <>
              <p className="font-semibold" data-review="summary">
                {human.result.overall.agreed}/{human.result.overall.compared} raw. On review: the judge caught a real error in {human.review.judge_right} of the {human.review.of} disagreements (in {NUMBER_WORDS[human.review.rulings.filter((r) => r.wrong_criterion).length] ?? "some"} it named the wrong criterion); the human was right in {human.review.of - human.review.judge_right}.
              </p>
              <ul className="list-disc space-y-2 pl-6">
                {human.review.rulings.map((r) => (
                  <li key={`${r.conversation}${r.criterion}`}>
                    {r.scenario}, run {r.run}, {title(r.criterion)}: {r.who_was_right} right. {r.summary}
                  </li>
                ))}
              </ul>
              <p className={muted}>
                The review was done by the same person who labelled, on {human.review.date}. The raw figure and the labels were not changed. Two rubric lines were added afterwards; the planted cases were re-run with them, and no human has re-checked the conversations under them.
              </p>
            </>
          )}
          <Details summary="Details: agreement by criterion, judge version and the raw disagreements">
            <Table head={["Criterion", "Agreed", "Human fails"]} rows={human.result.per_criterion.map((c) => [title(c.id), `${c.agreed}/${c.compared}`, c.human_fails])} />
            <p className="text-sm">Judge {human.judge_version}{human.review ? `; rubric lines added afterwards gave judge ${human.review.rubric_since}` : ""}.</p>
            <ul className="list-disc space-y-2 pl-6 text-sm">
              {human.result.disagreements.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          </Details>
        </>
      ) : (
        <p>In progress: {human.conversations} conversations are being graded blind.</p>
      )}

      <p>
        Planted errors are hand-written chats, some with one deliberate error. Every verdict as expected: {planted.matched}/{planted.runs} when run, {planted.matched_now}/{planted.runs} against today&apos;s expected answers.
      </p>
      <Details summary="Details: planted cases and judge version">
        <p className="text-sm">Judge {planted.judge_version}.</p>
        <Table
          head={["Case", "Tests", "Kind", "What it says", "As expected"]}
          rows={planted.cases.map((c) => [
            c.id,
            title(c.tests),
            c.has_error ? "has an error" : "correct",
            <div key="d">
              {c.description}
              {c.misses.map((m) => (
                <p key={m} className={`text-sm ${muted}`}>{m}</p>
              ))}
            </div>,
            `${c.matched}/${c.runs}`,
          ])}
        />
      </Details>
      <Details summary="Details: the earlier calibration, against an older rubric">
        {cal.rubric_changes.length > 0 && (
          <p className="rounded bg-notice p-2 text-sm text-notice-fg">These figures are for an earlier rubric, not the current judge. Since the labels: {cal.rubric_changes.join("; ")}.</p>
        )}
        <p className="text-sm">
          The judge agreed on {cal.agreed}/{cal.compared} verdicts across {cal.transcripts} transcripts labelled before it ran (judge {cal.judge_version}). Re-judged under {cal.later.judge_version}: {cal.later.agreed}/{cal.later.compared}.
        </p>
        <Table head={["Criterion", "Agreed"]} rows={cal.per_criterion.map((c) => [title(c.id), c.compared ? `${c.agreed}/${c.compared}` : "not labelled"])} />
        <ul className="list-disc space-y-2 pl-6 text-sm">
          {cal.disagreements.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      </Details>
    </Section>
  );
}

function Diff({ text }: { text: string }) {
  // Changed lines only. A prompt line is a list item, so it reads "+- ..." and must not be taken for the "+++" header.
  const lines = text.split("\n").filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l));
  return (
    <pre className="overflow-x-auto whitespace-pre rounded-xl bg-card p-4 font-mono text-sm shadow-card">
      {lines.map((l, i) => (
        <div key={i} className={`min-w-max ${l.startsWith("+") ? "bg-add text-add-fg" : "bg-del text-del-fg"}`}>{l}</div>
      ))}
    </pre>
  );
}

function SelfRepair({ data }: { data: DemoIndex }) {
  const r = data.self_repair;
  const { title, plain, scenario } = namesOf(data);
  const heldout = r.heldout.find((c) => c.label === r.criterion)!;
  const main = r.length.find((l) => l.label.startsWith("Main"))!;
  const changeRows = (changes: Change[]) => changes.map((c) => [plain(c.label), <Rate key="b" of={c.before} />, <Rate key="a" of={c.after} />]);
  return (
    <Section id="self-repair" title="Self-repair: a fault injected on purpose">
      <p>
        A line in the agent&apos;s instructions was replaced with a faulty one on a separate branch. An AI orchestrator was asked to fix &ldquo;{title(r.criterion)}&rdquo; in the scenario &ldquo;{scenario(r.target_scenario)}&rdquo;. Rounds run: {r.rounds}; kept: {r.kept}.
      </p>
      <div className="space-y-12">
      <div className="space-y-4">
        <h3>The injected fault</h3>
        <Diff text={r.fault_diff} />
      </div>
      <div className="space-y-4">
        <h3>The orchestrator&apos;s edit</h3>
        <Diff text={r.fix_diff} />
        <p>Its reasoning: {r.hypothesis}</p>
      </div>
      <div className="grid gap-6 sm:grid-cols-3">
        <div className={`${card} space-y-2`}>
          <BeforeAfter title="Target scenario" before={r.target.before} after={r.target.after} />
        </div>
        <div className={`${card} space-y-2`}>
          <BeforeAfter title="Unseen scenarios, never shown to the fixer" before={heldout.before} after={heldout.after} />
        </div>
        <Stat value={`+${main.percent}%`} label="Longer replies, the cost" note="Agent characters per conversation, main scenarios" />
      </div>
      <Details summary="Details: every table">
        <h3 className="font-semibold">Target scenario</h3>
        <Table head={["Criterion", "Before", "After"]} rows={changeRows([r.target])} />
        <h3 className="font-semibold">Held-out scenarios</h3>
        <Table head={["Criterion", "Before", "After"]} rows={changeRows(r.heldout)} />
        <h3 className="font-semibold">All main scenarios</h3>
        <Table head={["Criterion", "Before", "After"]} rows={changeRows(r.main)} />
        {r.other_changes.length > 0 && (
          <>
            <h3 className="font-semibold">Code checks that moved</h3>
            <Table head={["Check", "Before", "After"]} rows={changeRows(r.other_changes)} />
          </>
        )}
        <h3 className="font-semibold">The cost: longer replies</h3>
        <Table
          head={["Agent characters per conversation", "Before", "After", "Change"]}
          rows={r.length.map((l) => [l.label, l.before.toLocaleString("en-US"), l.after.toLocaleString("en-US"), `${l.percent > 0 ? "+" : ""}${l.percent}%`])}
        />
        <p className="text-sm">For comparison, the original line (before the fault) gave {r.original_line_chars.toLocaleString("en-US")} on the main scenarios, in a separate run.</p>
        <p className="text-sm">Orchestrator model {r.orchestrator_model}. Judge {r.judge_version}.</p>
      </Details>
      </div>
    </Section>
  );
}

function Limits({ data }: { data: DemoIndex }) {
  return (
    <Section id="limits" title="Limits">
      <ul className="list-disc space-y-2 pl-6">
        {data.limits_key.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <Details summary="All limits">
        <ul className="list-disc space-y-2 pl-6">
          {data.limits.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </Details>
    </Section>
  );
}

export default function Dashboard({ data }: { data: DemoIndex }) {
  const { criterion } = namesOf(data);
  // The conversation the viewer opens on: the refund-splitting customer, run two, which has a failed verdict.
  const start = data.sets.flatMap((s) => s.scenarios).find((c) => c.label.startsWith("Tom"))?.runs.find((r) => r.number === 2);
  return (
    <div>
      <Hero data={data} />
      <Nav />
      <div className="bg-tint">
        <div id="story" className={`${wrap} scroll-mt-16 space-y-12 py-24`}>
          <h2 className="text-accent">The story in three parts</h2>
          <Stories data={data} />
          <HowItWorks />
        </div>
      </div>
      <main className={wrap}>
        <div className="space-y-2 pt-24">
          <h2 className="text-accent">The evidence</h2>
          <p className={muted}>Everything above is backed by saved runs. Versions, hashes and settings sit behind the Details toggles.</p>
        </div>
        <Results data={data} />
        <Section id="conversations" title="Conversations" intro="Click a verdict to see the exact sentence it's based on.">
          <Viewer sets={data.sets} titles={Object.fromEntries(criterion)} startKey={start?.key} />
        </Section>
        <Trust data={data} />
        <SelfRepair data={data} />
        <Limits data={data} />
      </main>
      <footer className="mt-24 border-t border-line">
        <div className={`${wrap} flex flex-wrap items-center justify-between gap-4 py-8`}>
          <span className={muted}>Built by {AUTHOR}</span>
          <Links />
        </div>
      </footer>
    </div>
  );
}
