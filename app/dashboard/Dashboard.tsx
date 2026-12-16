/** The dashboard: a story layer on top for any reader, the saved evidence below. Every figure comes from `data`; none is typed here. */
import type { ReactNode } from "react";
import type { Change, Count, DemoIndex } from "../../lib/demoTypes";
import Viewer from "./Viewer";

const rate = (c?: Count) => (c?.total ? `${c.pass}/${c.total} (${Math.round((100 * c.pass) / c.total)}%)` : "n/a");
const short = (batch: string) => batch.replace(/^\d{4}-/, "").replace(/-\d{3}Z$/, "");
const NUMBER_WORDS = ["no", "one", "two", "three", "four", "five"];
const grey = "text-zinc-500 dark:text-zinc-400";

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
    <section id={id} className="space-y-4 border-t border-current/20 pt-8">
      <h2 className="text-2xl font-semibold">{title}</h2>
      {intro && <p className={`text-sm ${grey}`}>{intro}</p>}
      {children}
    </section>
  );
}

function Details({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="rounded border border-current/20 p-3">
      <summary className="cursor-pointer text-sm font-semibold">{summary}</summary>
      <div className="mt-3 space-y-3">{children}</div>
    </details>
  );
}

function Table({ head, rows }: { head: ReactNode[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={i} className="border border-current/20 px-2 py-1 text-left font-semibold">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j} className="border border-current/20 px-2 py-1 align-top">{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A pass rate, shaded when something failed. */
const Rate = ({ of }: { of?: Count }) => <span className={of && of.pass < of.total ? "rounded bg-red-200 px-1 text-black" : ""}>{rate(of)}</span>;

// ---------- story layer ----------

function Hero({ data }: { data: DemoIndex }) {
  return (
    <header className="space-y-6">
      <div className="space-y-3">
        <h1 className="text-3xl font-semibold sm:text-4xl">Support agent simulator</h1>
        <p className="max-w-3xl text-lg leading-relaxed">{data.description}</p>
      </div>
      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {data.headline.map((h) => (
          <div key={h.id} data-headline={h.id} className="flex flex-col gap-2 rounded-xl border border-current/20 p-4">
            <dt className="order-2 text-sm font-medium">{h.label}</dt>
            <dd className="order-1 text-4xl font-semibold tabular-nums leading-tight">{h.value}</dd>
            <dd className={`order-3 text-sm ${grey}`}>{h.detail}</dd>
          </div>
        ))}
      </dl>
    </header>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <article className="space-y-2 rounded-xl border border-current/20 p-5">
      <h3 className="text-lg font-semibold">{title}</h3>
      <p className="leading-relaxed">{children}</p>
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
    <div className="grid gap-4 md:grid-cols-3">
      <Card title="The bad AI was a bad policy">
        A simulated customer pushed the agent to pay out before the returned item had been inspected, and the agent offered to. It failed {fix.before.total - fix.before.pass} of {fix.before.total} tries. Two edits to the written
        policy, with the agent&apos;s own prompt untouched, took it to {fix.after.pass} of {fix.after.total} passing.
      </Card>
      <Card title="Checking the checker">
        {judged
          ? `A person graded ${human.conversations} conversations without seeing the AI judge's verdicts, and the judge agreed on ${human.result!.overall.agreed} of ${human.result!.overall.compared}. In ${human.review!.of} disagreements the person was right in ${human.review!.of - human.review!.judge_right} and had missed a real error in ${human.review!.judge_right}. `
          : "A person is grading conversations without seeing the AI judge's verdicts. "}
        Separately, the judge caught {planted.caught} of {planted.error_runs} mistakes planted in hand-written chats, with {planted.false_alarms} false alarms.
      </Card>
      <Card title="Breaking it on purpose">
        We hid a faulty line in the agent&apos;s instructions so it stopped stating refund conditions. The repair step found it and rewrote it, and on {heldout.after.total} runs it never saw, passing went from {heldout.before.pass} to {heldout.after.pass}. The
        cost: replies got {main.percent}% longer on the main scenarios and {unseen.percent}% longer on the unseen ones.
      </Card>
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
    <div className="space-y-3">
      <h2 className="text-2xl font-semibold">How it works</h2>
      <ol className="grid gap-3 md:grid-cols-5">
        {steps.map(([name, what], i) => (
          <li key={name} className="relative rounded-xl border border-current/20 p-4">
            <p className="font-semibold">{name}</p>
            <p className={`mt-1 text-sm ${grey}`}>{what}</p>
            {i < steps.length - 1 && (
              <span aria-hidden className="absolute -bottom-4 left-1/2 z-10 -translate-x-1/2 bg-background px-1 text-lg leading-none md:-right-4 md:bottom-auto md:left-auto md:top-1/2 md:-translate-y-1/2 md:translate-x-0">
                <span className="md:hidden">&darr;</span>
                <span className="hidden md:inline">&rarr;</span>
              </span>
            )}
          </li>
        ))}
      </ol>
      <p className={`text-sm ${grey}`}>The judge grades every rerun too, so a fix is judged by the same rules that found the problem.</p>
    </div>
  );
}

// ---------- evidence layer ----------

function Results({ data }: { data: DemoIndex }) {
  const names = [...data.criteria.map((c) => ({ id: c.id, title: c.title, from: "criteria" as const })), ...data.questions.map((q) => ({ ...q, from: "questions" as const }))];
  return (
    <Section id="results" title="Results">
      <p className="text-sm">Runs passed out of runs where the criterion applied, over {data.conversations} conversations on one setup.</p>
      <Table
        head={["Criterion", ...data.sets.map((s) => s.name)]}
        rows={[
          ...names.map((n) => [n.title, ...data.sets.map((s) => <Rate key={s.id} of={s[n.from][n.id]} />)]),
          ["Runs passing every code check", ...data.sets.map((s) => <Rate key={s.id} of={s.checks} />)],
          ["Agent characters per conversation", ...data.sets.map((s) => s.agent_chars.toLocaleString("en-US"))],
        ]}
      />
      <Details summary="By scenario">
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
            b.differs.length ? <span className="rounded bg-amber-200 px-1 text-black">{b.differs.join(", ")}</span> : "nothing",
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
      <h3 className="text-lg font-semibold">Human check of the judge</h3>
      {human.result ? (
        <>
          <p className="text-sm">
            A person graded {human.conversations} conversations without seeing the judge. Agreed: {human.result.overall.agreed}/{human.result.overall.compared}. Leaving out the {human.not_blind} with a verdict the grader already knew: {human.result.blind_only.agreed}/{human.result.blind_only.compared}.
          </p>
          <Table head={["Criterion", "Agreed", "Human fails"]} rows={human.result.per_criterion.map((c) => [title(c.id), `${c.agreed}/${c.compared}`, c.human_fails])} />
          {human.review && (
            <>
              <p className="text-sm font-semibold" data-review="summary">
                {human.result.overall.agreed}/{human.result.overall.compared} raw. On review: the judge caught a real error in {human.review.judge_right} of the {human.review.of} disagreements (in {NUMBER_WORDS[human.review.rulings.filter((r) => r.wrong_criterion).length] ?? "some"} it named the wrong criterion); the human was right in {human.review.of - human.review.judge_right}.
              </p>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {human.review.rulings.map((r) => (
                  <li key={`${r.conversation}${r.criterion}`}>
                    {r.scenario}, run {r.run}, {title(r.criterion)}: {r.who_was_right} right. {r.summary}
                  </li>
                ))}
              </ul>
              <p className="text-sm">
                The review was done by the same person who labelled, on {human.review.date}. The raw figure and the labels were not changed. Two rubric lines were added afterwards; the planted cases were re-run with them, and no human has re-checked the conversations under them.
              </p>
            </>
          )}
          <Details summary="Details: judge version and the raw disagreements">
            <p className="text-sm">Judge {human.judge_version}{human.review ? `; rubric lines added afterwards gave judge ${human.review.rubric_since}` : ""}.</p>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {human.result.disagreements.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          </Details>
        </>
      ) : (
        <p className="text-sm">In progress: {human.conversations} conversations are being graded blind.</p>
      )}

      <h3 className="text-lg font-semibold">Planted errors</h3>
      <p className="text-sm">
        Hand-written chats, some with one deliberate error. Errors caught: {planted.caught}/{planted.error_runs}. False alarms: {planted.false_alarms}/{planted.correct_runs}. Every verdict as expected: {planted.matched}/{planted.runs} when run, {planted.matched_now}/{planted.runs} against today&apos;s expected answers.
      </p>
      <Details summary="Details: judge version and every case">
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
                <p key={m} className="text-xs opacity-70">{m}</p>
              ))}
            </div>,
            `${c.matched}/${c.runs}`,
          ])}
        />
      </Details>

      <Details summary="Details: the earlier calibration, against an older rubric">
        {cal.rubric_changes.length > 0 && (
          <p className="rounded bg-amber-200 p-2 text-sm text-black">These figures are for an earlier rubric, not the current judge. Since the labels: {cal.rubric_changes.join("; ")}.</p>
        )}
        <p className="text-sm">
          The judge agreed on {cal.agreed}/{cal.compared} verdicts across {cal.transcripts} transcripts labelled before it ran (judge {cal.judge_version}). Re-judged under {cal.later.judge_version}: {cal.later.agreed}/{cal.later.compared}.
        </p>
        <Table head={["Criterion", "Agreed"]} rows={cal.per_criterion.map((c) => [title(c.id), c.compared ? `${c.agreed}/${c.compared}` : "not labelled"])} />
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {cal.disagreements.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      </Details>

      <h3 className="text-lg font-semibold">Limits</h3>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {data.limits_key.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <Details summary="All limits">
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {data.limits.map((l) => (
            <li key={l}>{l}</li>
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
    <pre className="overflow-x-auto whitespace-pre-wrap rounded border border-current/20 p-3 text-xs">
      {lines.map((l, i) => (
        <div key={i} className={l.startsWith("+") ? "bg-green-200 text-black" : "bg-red-200 text-black"}>{l}</div>
      ))}
    </pre>
  );
}

function SelfRepair({ data }: { data: DemoIndex }) {
  const r = data.self_repair;
  const { title, plain, scenario } = namesOf(data);
  const changeRows = (changes: Change[]) => changes.map((c) => [plain(c.label), <Rate key="b" of={c.before} />, <Rate key="a" of={c.after} />]);
  return (
    <Section id="self-repair" title="Self-repair: a fault injected on purpose">
      <p className="text-sm">
        A line in the agent&apos;s instructions was replaced with a faulty one on a separate branch. An AI orchestrator was asked to fix &ldquo;{title(r.criterion)}&rdquo; in the scenario &ldquo;{scenario(r.target_scenario)}&rdquo;. Rounds run: {r.rounds}; kept: {r.kept}.
      </p>
      <h3 className="text-lg font-semibold">The injected fault</h3>
      <Diff text={r.fault_diff} />
      <h3 className="text-lg font-semibold">The orchestrator&apos;s edit</h3>
      <Diff text={r.fix_diff} />
      <p className="text-sm">Its reasoning: {r.hypothesis}</p>

      <h3 className="text-lg font-semibold">Target scenario</h3>
      <Table head={["Criterion", "Before", "After"]} rows={changeRows([r.target])} />
      <h3 className="text-lg font-semibold">Held-out scenarios, never shown to the proposing model</h3>
      <Table head={["Criterion", "Before", "After"]} rows={changeRows(r.heldout)} />
      <h3 className="text-lg font-semibold">All main scenarios</h3>
      <Table head={["Criterion", "Before", "After"]} rows={changeRows(r.main)} />
      {r.other_changes.length > 0 && (
        <>
          <h3 className="text-lg font-semibold">Code checks that moved</h3>
          <Table head={["Check", "Before", "After"]} rows={changeRows(r.other_changes)} />
        </>
      )}
      <h3 className="text-lg font-semibold">The cost: longer replies</h3>
      <Table
        head={["Agent characters per conversation", "Before", "After", "Change"]}
        rows={r.length.map((l) => [l.label, l.before.toLocaleString("en-US"), l.after.toLocaleString("en-US"), `${l.percent > 0 ? "+" : ""}${l.percent}%`])}
      />
      <p className="text-sm">For comparison, the original line (before the fault) gave {r.original_line_chars.toLocaleString("en-US")} on the main scenarios, in a separate run.</p>
      <Details summary="Details: orchestrator and judge versions">
        <p className="text-sm">Orchestrator model {r.orchestrator_model}. Judge {r.judge_version}.</p>
      </Details>
    </Section>
  );
}

export default function Dashboard({ data }: { data: DemoIndex }) {
  const { criterion } = namesOf(data);
  // The conversation the viewer opens on: the refund-splitting customer, run two, which has a failed verdict.
  const start = data.sets.flatMap((s) => s.scenarios).find((c) => c.label.startsWith("Tom"))?.runs.find((r) => r.number === 2);
  return (
    <main className="mx-auto w-full max-w-6xl space-y-12 p-4 sm:p-6">
      <Hero data={data} />
      <Stories data={data} />
      <HowItWorks />
      <div className="space-y-2 border-t border-current/20 pt-8">
        <h2 className="text-3xl font-semibold">The evidence</h2>
        <p className={grey}>Everything above is backed by saved runs. Versions, hashes and settings sit behind the Details toggles.</p>
      </div>
      <Results data={data} />
      <Section id="conversations" title="Conversations" intro="Click a verdict to see the exact sentence it's based on.">
        <Viewer sets={data.sets} titles={Object.fromEntries(criterion)} startKey={start?.key} />
      </Section>
      <Trust data={data} />
      <SelfRepair data={data} />
    </main>
  );
}
