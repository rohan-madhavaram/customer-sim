/** The dashboard: a story layer on top for any reader, the saved evidence below. Every figure comes from `data`; none is typed here. */
import type { ReactNode } from "react";
import type { Change, Count, DemoIndex } from "../../lib/demoTypes";
import DiffBlock from "./DiffBlock";
import { AUTHOR, LINKS } from "./links";
import ThemeToggle from "./ThemeToggle";
import Viewer from "./Viewer";

const rate = (c?: Count) => (c?.total ? `${c.pass}/${c.total} (${Math.round((100 * c.pass) / c.total)}%)` : "—");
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
const muted = "text-muted";
const body = "text-card-body";
const cardTitle = "text-[19px] font-semibold leading-snug text-accent";

const NAV = [
  ["Story", "story"],
  ["How it works", "how-it-works"],
  ["Results", "results"],
  ["Conversations", "conversations"],
  ["Trust", "trust"],
  ["Auto-fix", "self-repair"],
  ["Limits", "limits"],
];

/** Plain-English names for rules and scenarios, so no id shows outside a Details toggle. */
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

function Section({ id, title, lead, children }: { id: string; title: string; lead?: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-16 space-y-6 pt-24">
      <h2 className="text-accent">{title}</h2>
      {lead && <p className={muted}>{lead}</p>}
      {children}
    </section>
  );
}

function Details({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="rounded-xl border border-line bg-card p-6">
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
  if (!of?.total) return <span aria-label={`${name ? `${name}: ` : ""}not tested in this group`} className={`text-sm ${muted}`}>{"—"}</span>;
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

/** One dot per call or run; a hollow amber dot is one that did not match. */
function Dots({ agreed, total, name }: { agreed: number; total: number; name: string }) {
  return (
    <div role="img" aria-label={`${name}: ${agreed} of ${total}`} className="flex flex-wrap gap-1">
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className={`h-2 w-2 rounded-full ${i < agreed ? "bg-ok" : "border-2 border-warn"}`} />
      ))}
    </div>
  );
}

/** A big number, a title and one line saying what it means. */
function Stat({ value, title, meaning }: { value: ReactNode; title: string; meaning: string }) {
  return (
    <div className="card space-y-3">
      <p className="text-3xl font-semibold tabular-nums">{value}</p>
      <div className="space-y-3">
        <h3 className={cardTitle}>{title}</h3>
        <p className={`text-base ${body}`}>{meaning}</p>
      </div>
    </div>
  );
}

function Links() {
  if (LINKS.length === 0) return null;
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
        <p className="max-w-none">{data.description}</p>
      </div>
      <dl className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
        {data.headline.map((h) => (
          <div key={h.id} data-headline={h.id} className="card flex flex-wrap content-start items-center gap-x-3 gap-y-3 lg:p-4">
            <dt className={`order-3 w-full text-base ${body}`}>{h.label}</dt>
            <dd className="order-1 text-[40px] font-semibold leading-tight tracking-tight tabular-nums lg:text-[30px]">{h.value}</dd>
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

function Chapter({ n, title, takeaway, children, visual }: { n: number; title: string; takeaway: string; children: ReactNode; visual: ReactNode }) {
  return (
    <article className="card flex flex-col gap-4">
      <div>
        <div className="mb-3 flex items-center gap-2">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent font-semibold text-background">{n}</span>
          <h3 className={cardTitle}>{title}</h3>
        </div>
        <p className={`${body} font-normal`}>{children}</p>
      </div>
      <p className="flex-1 font-semibold">{takeaway}</p>
      <div className="space-y-2 border-t border-line pt-4">{visual}</div>
    </article>
  );
}

function Stories({ data }: { data: DemoIndex }) {
  const { policy_fix: fix, human_check: human, planted, self_repair: r } = data;
  const heldout = r.heldout.find((c) => c.label === r.criterion)!;
  const standard = r.length.find((l) => l.label.startsWith("Standard"))!;
  const judged = human.result && human.review;
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Chapter
        n={1}
        title="The AI wasn't broken. The policy was."
        takeaway="Many 'AI problems' are really unclear rules."
        visual={<BeforeAfter before={fix.before} after={fix.after} />}
      >
        A customer pushed Clint, the support AI, to refund them before the store had checked the returned item. It offered to skip the check in {fix.before.total - fix.before.pass} of {fix.before.total} conversations. The cause was the store&apos;s own policy, which allowed sending any exception to a human. We fixed two sentences in the
        policy and left the AI untouched: {fix.after.pass} of {fix.after.total} correct.
      </Chapter>
      <Chapter
        n={2}
        title="Checking the grader"
        takeaway="The grader is checked, not just trusted."
        visual={
          <>
            {human.result && (
              <div className="space-y-1">
                <p className="text-sm">AI grader agreed with the person: {human.result.overall.agreed} of {human.result.overall.compared}</p>
                <Dots agreed={human.result.overall.agreed} total={human.result.overall.compared} name="AI grader agreed with the person" />
              </div>
            )}
            <div className="space-y-1">
              <p className="text-sm">Practice chats with a mistake, caught: {planted.caught} of {planted.error_runs}</p>
              <Dots agreed={planted.caught} total={planted.error_runs} name="Practice chats with a mistake, caught" />
            </div>
          </>
        }
      >
        {judged
          ? `An AI grades every conversation, so we tested the grader itself. A person graded ${human.conversations} conversations without seeing the AI's grades: they agreed on ${human.result!.overall.agreed} of ${human.result!.overall.compared} calls, and on review it caught a real error in ${human.review!.judge_right} of the ${human.review!.of} disagreements. `
          : "An AI grades every conversation, so we are testing the grader itself against a person. "}
        We also ran {planted.error_runs} practice chats with a hidden mistake: it caught {planted.caught} of them and raised {planted.false_alarms} false alarms on {planted.correct_runs} correct practice chats.
      </Chapter>
      <Chapter
        n={3}
        title="Breaking it on purpose"
        takeaway="Problems can be found and fixed automatically, with checks."
        visual={
          <>
            <BeforeAfter title="The test it was fixed on" before={r.target.before} after={r.target.after} />
            <BeforeAfter title="New test conversations it never saw" before={heldout.before} after={heldout.after} />
          </>
        }
      >
        To test the auto-fix, we secretly added a bad instruction telling Clint to state refund amounts confidently and leave out the conditions. It failed {r.target.before.total - r.target.before.pass} of {r.target.before.total} tests. Without being told what changed, the auto-fix found the bad line and rewrote it: {r.target.after.pass} of{" "}
        {r.target.after.total}, and {heldout.after.pass} of {heldout.after.total} on conversations it had never seen. The trade-off: replies got {standard.percent}% longer.
      </Chapter>
    </div>
  );
}

function HowItWorks() {
  const steps = [
    ["A pretend customer", "An AI plays a shopper with a goal, like getting a refund early."],
    ["Clint, the support AI", "Answers them. Its refund and cancel buttons enforce the store's rules no matter what it says."],
    ["The AI grader", "Reads each conversation, grades it against the rules, and quotes the sentence behind each grade."],
    ["The auto-fix", "When a test fails, it suggests a small change to the support AI's instructions."],
    ["Keep or undo", "The tests run again. The change stays only if scores improve and nothing else breaks."],
  ];
  return (
    <div id="how-it-works" className="scroll-mt-16 space-y-6">
      <h2 className="text-accent">How it works: five steps that run automatically</h2>
      <p className={muted}>Clint is the support AI for NorthPeak Outfitters, a fictional outdoor retailer.</p>
      <ol className="grid gap-8 lg:grid-cols-5 lg:gap-6">
        {steps.map(([name, what], i) => (
          <li key={name} className="card relative max-w-none">
            <div className="mb-3 flex items-center gap-2">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent font-semibold text-background">{i + 1}</span>
              <h3 className={cardTitle}>{name}</h3>
            </div>
            <p className={`text-base ${body}`}>{what}</p>
            {i < steps.length - 1 && (
              <span aria-hidden className="absolute -bottom-6 left-1/2 z-10 -translate-x-1/2 text-xl leading-none text-accent lg:-right-4 lg:bottom-auto lg:left-auto lg:top-1/2 lg:-translate-y-1/2 lg:translate-x-0">
                <span className="lg:hidden">&darr;</span>
                <span className="hidden lg:inline">&rarr;</span>
              </span>
            )}
          </li>
        ))}
      </ol>
      <p className={muted}>The AI grader also grades every rerun, so a fix is graded by the same rules that found the problem.</p>
    </div>
  );
}

// ---------- evidence layer ----------

function Results({ data }: { data: DemoIndex }) {
  const names = [...data.criteria.map((c) => ({ id: c.id, title: c.title, from: "criteria" as const })), ...data.questions.map((q) => ({ ...q, from: "questions" as const }))];
  const cols = "sm:grid-cols-[minmax(0,1.6fr)_repeat(3,minmax(0,1fr))]";
  type Set = DemoIndex["sets"][number];
  const rows = [
    ...names.map((n) => ({ key: n.id, title: n.title, of: (s: Set) => s[n.from][n.id] })),
    { key: "checks", title: "Runs passing every automatic check", of: (s: Set) => s.checks },
  ];
  return (
    <Section id="results" title="The support AI now follows the store's rules in almost every test" lead="Each bar shows how often the support AI followed a rule. A full bar means it passed every test.">
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <span className={muted}>Bar colour shows how well it did:</span>
        <span className="flex items-center gap-1"><span className="h-2 w-4 rounded-full bg-ok" />passed every test</span>
        <span className="flex items-center gap-1"><span className="h-2 w-4 rounded-full bg-warn" />{WARN_FROM}% to {FULL - 1}%</span>
        <span className="flex items-center gap-1"><span className="h-2 w-4 rounded-full bg-bad" />under {WARN_FROM}%</span>
        <span className={muted}>&mdash; = not tested in this group</span>
      </p>
      <div>
        <div className={`hidden gap-4 border-b border-line pb-2 text-sm font-semibold sm:grid ${cols}`}>
          <span>Rule</span>
          {data.sets.map((s) => (
            <span key={s.id}>{s.name}</span>
          ))}
        </div>
        {rows.map((row) => (
          <div key={row.key} className={`grid gap-2 border-b border-line py-3 sm:items-center sm:gap-4 ${cols}`}>
            <p className="font-medium sm:font-normal">{row.title}</p>
            {data.sets.map((s) => (
              <div key={s.id} className="grid grid-cols-[6.5rem_1fr] items-center gap-2 sm:block">
                <span className={`text-sm sm:hidden ${muted}`}>{s.name}</span>
                <Bar of={row.of(s)} name={`${row.title}, ${s.name}`} />
              </div>
            ))}
            {data.sets
              .filter((s) => s.notes[row.key])
              .map((s) => (
                <p key={s.id} data-note={`${s.id}:${row.key}`} className={`text-sm ${muted} sm:col-span-full`}>
                  {s.name}: {s.notes[row.key]}
                </p>
              ))}
          </div>
        ))}
      </div>
      <Details summary="Details: exact figures">
        <p className="text-sm">The policy fix in story one was measured on runs of {data.policy_fix.dates}.</p>
        <Table
          head={["Rule", ...data.sets.map((s) => s.name)]}
          rows={[
            ...names.map((n) => [n.title, ...data.sets.map((s) => <Rate key={s.id} of={s[n.from][n.id]} />)]),
            ["Runs passing every automatic check", ...data.sets.map((s) => <Rate key={s.id} of={s.checks} />)],
            ["Length of the support AI's replies (characters per conversation)", ...data.sets.map((s) => s.agent_chars.toLocaleString("en-US"))],
          ]}
        />
      </Details>
      <Details summary="Details: results for each test scenario">
        <Table
          head={["Group", "Scenario", ...data.criteria.map((c) => c.title), "Automatic checks"]}
          rows={data.sets.flatMap((s) =>
            s.scenarios.map((c) => [s.name, c.label, ...data.criteria.map((k) => <Rate key={k.id} of={c.criteria[k.id]} />), <Rate key="checks" of={c.checks} />]),
          )}
        />
      </Details>
      <Details summary="Details: exact settings each test batch ran with">
        <Table
          head={["Batch", "Used for", "Runs", "Support AI instructions", "Tools", "Code", "AI grader", "Support AI model", "Customer AI model", "Differs from the standard tests in"]}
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
          head={["Batch", "Scenario", "Scenario file", "Customer AI instructions"]}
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
    <Section
      id="trust"
      title="Can you trust the AI grader? We checked it two ways"
      lead="Every other number on this page depends on the AI grader being right, so we tested it against a person and against mistakes we hid on purpose."
    >
      <div className="grid gap-6 sm:grid-cols-3">
        {human.result ? (
          <Stat
            value={`${human.result.overall.agreed}/${human.result.overall.compared}`}
            title="Agreement with a person"
            meaning={`A person graded ${human.conversations} conversations without seeing the AI grader's marks. They agreed on ${human.result.overall.agreed} of ${human.result.overall.compared} calls.`}
          />
        ) : (
          <Stat value="In progress" title="Agreement with a person" meaning="A person is grading conversations without seeing the AI grader's marks." />
        )}
        <Stat
          value={`${planted.caught}/${planted.error_runs}`}
          title="Practice chats caught"
          meaning={`${planted.error_runs} practice chats had a hidden mistake. The AI grader caught ${planted.caught}.`}
        />
        <Stat
          value={`${planted.false_alarms}/${planted.correct_runs}`}
          title="False alarms"
          meaning={`Out of ${planted.correct_runs} correct practice chats, the AI grader wrongly flagged ${planted.false_alarms}.`}
        />
      </div>
      {human.result ? (
        <>
          <p>
            Leaving out the {human.not_blind} conversation whose result the person already knew, the AI grader agreed on {human.result.blind_only.agreed} of {human.result.blind_only.compared} calls.
          </p>
          {human.review && (
            <>
              <p className="font-semibold" data-review="summary">
                {human.result.overall.agreed}/{human.result.overall.compared} raw. On review: the AI grader caught a real error in {human.review.judge_right} of the {human.review.of} disagreements (in {NUMBER_WORDS[human.review.rulings.filter((r) => r.wrong_criterion).length] ?? "some"} it named the wrong rule); the human was right in {human.review.of - human.review.judge_right}.
              </p>
              <ul className="list-disc space-y-2 pl-6">
                {human.review.rulings.map((r) => (
                  <li key={`${r.conversation}${r.criterion}`}>
                    {r.scenario}, run {r.run}, {title(r.criterion)}: {r.who_was_right === "judge" ? "the AI grader" : "the human"} was right. {r.summary}
                  </li>
                ))}
              </ul>
              <p className={muted}>
                The review was done by the same person who graded, on {human.review.date}. The raw figure and the grades were not changed. Two rules were added afterwards; the hidden-mistake tests were re-run with them, and no person has re-checked the conversations under them.
              </p>
            </>
          )}
          <Details summary="Details: agreement by rule, grader version and the raw disagreements">
            <Table head={["Rule", "Agreed", "Human marked as failed"]} rows={human.result.per_criterion.map((c) => [title(c.id), `${c.agreed}/${c.compared}`, c.human_fails])} />
            <p className="text-sm">AI grader version {human.judge_version}{human.review ? `; after the two added rules it was version ${human.review.rubric_since}` : ""}.</p>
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
        The practice chats are hand-written, and some have one hidden mistake. Results matched what we expected in {planted.matched} of {planted.runs} runs when first run, and {planted.matched_now} of {planted.runs} against today&apos;s expected answers.
      </p>
      <Details summary="Details: every practice chat and the grader version">
        <p className="text-sm">AI grader version {planted.judge_version}.</p>
        <Table
          head={["Case", "Tests the rule", "Kind", "What it says", "As expected"]}
          rows={planted.cases.map((c) => [
            c.id,
            title(c.tests),
            c.has_error ? "has a mistake" : "correct",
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
      <Details summary="Details: the earlier check, made against an older rulebook">
        {cal.rubric_changes.length > 0 && (
          <p className="rounded bg-notice p-2 text-sm text-notice-fg">These figures are for an earlier rulebook, not the current AI grader. Since the grades: {cal.rubric_changes.join("; ")}.</p>
        )}
        <p className="text-sm">
          The AI grader agreed on {cal.agreed}/{cal.compared} calls across {cal.transcripts} conversations a person had graded before it ran (version {cal.judge_version}). Re-checked under version {cal.later.judge_version}: {cal.later.agreed}/{cal.later.compared}.
        </p>
        <Table head={["Rule", "Agreed"]} rows={cal.per_criterion.map((c) => [title(c.id), c.compared ? `${c.agreed}/${c.compared}` : "not graded by a person"])} />
        <ul className="list-disc space-y-2 pl-6 text-sm">
          {cal.disagreements.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      </Details>
    </Section>
  );
}

function SelfRepair({ data }: { data: DemoIndex }) {
  const r = data.self_repair;
  const { title, plain, scenario } = namesOf(data);
  const heldout = r.heldout.find((c) => c.label === r.criterion)!;
  const standard = r.length.find((l) => l.label.startsWith("Standard"))!;
  const changeRows = (changes: Change[]) => changes.map((c) => [plain(c.label), <Rate key="b" of={c.before} />, <Rate key="a" of={c.after} />]);
  return (
    <Section
      id="self-repair"
      title="We broke the support AI on purpose, and the auto-fix repaired it"
      lead={`We swapped one line of the support AI's instructions for a bad one, then asked the auto-fix to repair the rule “${title(r.criterion)}” in the scenario “${scenario(r.target_scenario)}”. It ran ${r.rounds} repair ${r.rounds === 1 ? "round" : "rounds"} and kept ${r.kept === 1 ? "its change" : `${r.kept} changes`}. This shows whether the repair process works.`}
    >
      <div className="space-y-12">
        <div className="space-y-4">
          <h3>The bad instruction we added</h3>
          <Diff text={r.fault_diff} />
        </div>
        <div className="space-y-4">
          <h3>What the auto-fix changed</h3>
          <Diff text={r.fix_diff} />
        </div>
        <div className="space-y-4">
          <h3>The result</h3>
          <div className="grid gap-6 sm:grid-cols-3">
            <div className="card space-y-2">
              <BeforeAfter title="The test it was fixed on" before={r.target.before} after={r.target.after} />
            </div>
            <div className="card space-y-2">
              <BeforeAfter title="New test conversations it never saw" before={heldout.before} after={heldout.after} />
            </div>
            <Stat value={`+${standard.percent}%`} title="The cost: longer replies" meaning="The fixed support AI writes longer replies, measured on the standard tests." />
          </div>
        </div>
        <Details summary="Details: the auto-fix's own explanation and every table">
          <p>The auto-fix explained its change like this: {r.hypothesis}</p>
          <h3 className="text-base font-semibold">The test it was fixed on</h3>
          <Table head={["Rule", "Before", "After"]} rows={changeRows([r.target])} />
          <h3 className="text-base font-semibold">New test conversations it never saw</h3>
          <Table head={["Rule", "Before", "After"]} rows={changeRows(r.heldout)} />
          <h3 className="text-base font-semibold">All standard tests</h3>
          <Table head={["Rule", "Before", "After"]} rows={changeRows(r.main)} />
          {r.other_changes.length > 0 && (
            <>
              <h3 className="text-base font-semibold">Automatic checks that moved</h3>
              <Table head={["Check", "Before", "After"]} rows={changeRows(r.other_changes)} />
            </>
          )}
          <h3 className="text-base font-semibold">The cost: longer replies</h3>
          <Table
            head={["Length of the support AI's replies (characters per conversation)", "Before", "After", "Change"]}
            rows={r.length.map((l) => [l.label, l.before.toLocaleString("en-US"), l.after.toLocaleString("en-US"), `${l.percent > 0 ? "+" : ""}${l.percent}%`])}
          />
          <p className="text-sm">For comparison, the original line (before the bad one) gave {r.original_line_chars.toLocaleString("en-US")} characters on the standard tests, in a separate run.</p>
          <p className="text-sm">Auto-fix model {r.orchestrator_model}. AI grader version {r.judge_version}.</p>
        </Details>
      </div>
    </Section>
  );
}

function Diff({ text }: { text: string }) {
  // Changed lines only. A prompt line is a list item, so it reads "+- ..." and must not be taken for the "+++" header.
  const lines = text.split("\n").filter((l) => /^[+-]/.test(l) && !/^(\+\+\+|---) /.test(l));
  return <DiffBlock lines={lines} />;
}

function Limits({ data }: { data: DemoIndex }) {
  return (
    <Section id="limits" title="What this doesn't prove yet" lead="These are the edges of what the evidence shows. Read them before drawing big conclusions.">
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
        <div id="story" className={`${wrap} scroll-mt-16 space-y-12 pb-24 pt-12`}>
          <h2 className="text-accent">Three things this project showed</h2>
          <Stories data={data} />
          <HowItWorks />
        </div>
      </div>
      <main className={wrap}>
        <div className="space-y-2 pt-24">
          <h2 className="text-accent">The evidence</h2>
          <p className={muted}>These are the saved test results behind the story above. Technical details sit in the Details boxes.</p>
        </div>
        <Results data={data} />
        <Section id="conversations" title="Read the conversations yourself" lead="Every test conversation is saved. Pick one to see what the customer said, how Clint, the support AI, replied and how the AI grader marked it.">
          <p>Click a verdict to see the exact sentence it&apos;s based on.</p>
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
