/**
 * npm run judge <folder>     judge a run folder (a name inside runs/, or a path)
 * Options: --force (judge again)  --concurrency <n>  --mock (free, assesses nothing)
 * One model call per record. Conversations are not re-run.
 */
import { parseArgs } from "node:util";
import { judgeModel } from "../lib/judge";
import { judgeDir } from "../lib/judgeDir";
import { getProvider } from "../lib/llm";
import { resolveRunDirs } from "../lib/report";
import { loadAllScenarios } from "../lib/scenarios";

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { force: { type: "boolean" }, concurrency: { type: "string" }, mock: { type: "boolean" } },
  });
  if (values.mock) process.env.LLM_PROVIDER = "mock";
  if (!positionals.length) throw new Error("Say which run folder to judge: npm run judge <folder>");

  const scenarios = loadAllScenarios();
  for (const dir of resolveRunDirs(positionals)) {
    console.log(`Judging ${dir} | provider: ${getProvider()} | judge model: ${getProvider() === "mock" ? "mock" : judgeModel()}`);
    const { summary, judged, alreadyJudged, errors, skipped } = await judgeDir(dir, scenarios, {
      force: values.force,
      concurrency: values.concurrency ? Number(values.concurrency) : undefined,
      onDone: ({ file, record }, error) => {
        if (error) return console.error(`ERROR ${file}: ${error}`);
        console.log(`${file}: ${record.judge!.criteria.map((c) => `${c.criterion}=${c.verdict}`).join(" ")}`);
      },
    });
    console.log(`Judged ${judged}, already judged ${alreadyJudged}, errors ${errors.length} -> ${summary}`);
    skipped.forEach((s) => console.warn(`  skipped ${s}`));
    if (errors.length) process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
