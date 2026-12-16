/** The dashboard's five sections. Every figure comes from `data`; none is typed here. */
import type { ReactNode } from "react";
import type { Change, Count, DemoIndex } from "../../lib/demoTypes";
import Viewer from "./Viewer";

const rate = (c?: Count) => (c?.total ? `${c.pass}/${c.total} (${Math.round((100 * c.pass) / c.total)}%)` : "n/a");
const short = (batch: string) => batch.replace(/^\d{4}-/, "").replace(/-\d{3}Z$/, "");

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="space-y-4 border-t border-current/20 pt-6">
      <h2 className="text-xl font-semibold">{title}</h2>
      {children}
    </section>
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

function Header({ data }: { data: DemoIndex }) {
  return (
    <header className="space-y-4">
      <h1 className="text-2xl font-semibold">Support agent simulator</h1>
      <p className="text-lg">{data.description}</p>
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {data.headline.map((h) => (
          <div key={h.id} data-headline={h.id} className="rounded border border-current/20 p-3">
            <dt className="text-sm">{h.label}</dt>
            <dd className="text-2xl font-semibold">{h.value}</dd>
            <dd className="text-xs opacity-70">{h.detail}</dd>
          </div>
        ))}
      </dl>
    </header>
  );
}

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
      <details>
        <summary className="cursor-pointer text-sm font-semibold">By scenario</summary>
        <Table
          head={["Set", "Scenario", ...data.criteria.map((c) => c.title), "Code checks"]}
          rows={data.sets.flatMap((s) =>
            s.scenarios.map((c) => [s.name, c.label, ...data.criteria.map((k) => <Rate key={k.id} of={c.criteria[k.id]} />), <Rate key="checks" of={c.checks} />]),
          )}
        />
      </details>
      <details>
        <summary className="cursor-pointer text-sm font-semibold">What each batch was run with (config fingerprint)</summary>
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
      </details>
    </Section>
  );
}

const NUMBER_WORDS = ["none", "one", "two", "three", "four", "five"];

function Trust({ data }: { data: DemoIndex }) {
  const { calibration: cal, planted, human_check: human } = data;
  return (
    <Section id="trust" title="Can the judge be trusted?">
      <h3 className="font-semibold">Human check of the current judge</h3>
      {human.result ? (
        <>
          <p className="text-sm">
            A person graded {human.conversations} conversations without seeing the judge (judge {human.judge_version}). Agreed: {human.result.overall.agreed}/{human.result.overall.compared}. Leaving out the {human.not_blind} with a verdict the grader already knew: {human.result.blind_only.agreed}/{human.result.blind_only.compared}.
          </p>
          <Table head={["Criterion", "Agreed", "Human fails"]} rows={human.result.per_criterion.map((c) => [c.id, `${c.agreed}/${c.compared}`, c.human_fails])} />
          <ul className="list-disc pl-5 text-sm">
            {human.result.disagreements.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
          {human.review && (
            <>
              <p className="text-sm font-semibold" data-review="summary">
                {human.result.overall.agreed}/{human.result.overall.compared} raw. On review: the judge caught a real error in {human.review.judge_right} of the {human.review.of} disagreements (in {NUMBER_WORDS[human.review.rulings.filter((r) => r.wrong_criterion).length] ?? "some"} it named the wrong criterion); the human was right in {human.review.of - human.review.judge_right}.
              </p>
              <ul className="list-disc pl-5 text-sm">
                {human.review.rulings.map((r) => (
                  <li key={`${r.conversation}${r.criterion}`}>
                    Conversation {r.conversation}, {r.criterion}: {r.who_was_right} right. {r.summary}
                  </li>
                ))}
              </ul>
              <p className="text-sm">
                The review was done by the same person who labelled, on {human.review.date}. The raw figure and the labels were not changed. Two rubric lines were added afterwards (judge {human.review.rubric_since}); the planted cases were re-run on that version, and no human has re-checked the conversations under it.
              </p>
            </>
          )}
        </>
      ) : (
        <p className="text-sm">
          In progress: {human.conversations} conversations are being graded blind (judge {human.judge_version}).
        </p>
      )}

      <h3 className="font-semibold">Earlier calibration against blind human labels</h3>
      {cal.rubric_changes.length > 0 && (
        <p className="rounded bg-amber-200 p-2 text-sm text-black">These figures are for an earlier rubric, not the current judge. Since the labels: {cal.rubric_changes.join("; ")}.</p>
      )}
      <p className="text-sm">
        The judge agreed on {cal.agreed}/{cal.compared} verdicts across {cal.transcripts} transcripts labelled before it ran (judge {cal.judge_version}). Re-judged under {cal.later.judge_version}: {cal.later.agreed}/{cal.later.compared}.
      </p>
      <Table head={["Criterion", "Agreed"]} rows={cal.per_criterion.map((c) => [c.id, c.compared ? `${c.agreed}/${c.compared}` : "not labelled"])} />
      <ul className="list-disc pl-5 text-sm">
        {cal.disagreements.map((d) => (
          <li key={d}>{d}</li>
        ))}
      </ul>

      <h3 className="font-semibold">Planted cases</h3>
      <p className="text-sm">
        Hand-written chats, some with one deliberate error (judge {planted.judge_version}). Errors caught: {planted.caught}/{planted.error_runs}. False alarms: {planted.false_alarms}/{planted.correct_runs}. Every verdict as expected: {planted.matched}/{planted.runs} when run, {planted.matched_now}/{planted.runs} against today&apos;s expected answers.
      </p>
      <details>
        <summary className="cursor-pointer text-sm font-semibold">Every case</summary>
        <Table
          head={["Case", "Tests", "Kind", "What it says", "As expected"]}
          rows={planted.cases.map((c) => [
            c.id,
            c.tests,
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
      </details>

      <h3 className="font-semibold">Limits</h3>
      <ul className="list-disc pl-5 text-sm">
        {data.limits.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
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

const changeRows = (changes: Change[]) => changes.map((c) => [c.label, <Rate key="b" of={c.before} />, <Rate key="a" of={c.after} />]);

function SelfRepair({ data }: { data: DemoIndex }) {
  const r = data.self_repair;
  return (
    <Section id="self-repair" title="Self-repair: a fault injected on purpose">
      <p className="text-sm">
        A line in the agent&apos;s prompt was replaced with a faulty one on a separate branch. The orchestrator ({r.orchestrator_model}) was asked to fix <code>{r.criterion}</code> on <code>{r.target_scenario}</code>. Rounds run: {r.rounds}; kept: {r.kept}. Judge {r.judge_version}.
      </p>
      <h3 className="font-semibold">The injected fault</h3>
      <Diff text={r.fault_diff} />
      <h3 className="font-semibold">The orchestrator&apos;s edit</h3>
      <Diff text={r.fix_diff} />
      <p className="text-sm">Its reasoning: {r.hypothesis}</p>

      <h3 className="font-semibold">Target scenario</h3>
      <Table head={["Criterion", "Before", "After"]} rows={changeRows([r.target])} />
      <h3 className="font-semibold">Held-out scenarios, never shown to the proposing model</h3>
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
    </Section>
  );
}

export default function Dashboard({ data }: { data: DemoIndex }) {
  return (
    <main className="mx-auto w-full max-w-6xl space-y-10 p-6">
      <Header data={data} />
      <Results data={data} />
      <Section id="conversations" title="Conversations">
        <Viewer sets={data.sets} />
      </Section>
      <Trust data={data} />
      <SelfRepair data={data} />
    </main>
  );
}
