/**
 * npm run planted   judge the transcripts in calibration/planted/ and report, per case, how many runs
 * matched the expected verdicts, with caught errors and false alarms counted separately.
 * Options: --repeat <n>  --concurrency <n>   (npm run planted -- --repeat 3)
 * One real model call per transcript per repeat. Exits 1 if anything was not as expected.
 */
import { parseArgs } from "node:util";
import { formatPlanted, judgePlanted, loadPlanted, plantedPassed, type PlantedResult } from "../lib/planted";

async function main() {
  const { values } = parseArgs({ options: { repeat: { type: "string" }, concurrency: { type: "string" } } });
  const count = (name: string, text: string | undefined, fallback: number) => {
    const n = text === undefined ? fallback : Number(text);
    if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a whole number of 1 or more.`);
    return n;
  };
  const repeat = count("repeat", values.repeat, 1);
  const concurrency = count("concurrency", values.concurrency, 3);

  const jobs = loadPlanted().flatMap((planted) => Array.from({ length: repeat }, () => planted));
  const results = new Array<PlantedResult>(jobs.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < jobs.length; i = next++) results[i] = await judgePlanted(jobs[i]);
  };
  await Promise.all(Array.from({ length: concurrency }, worker));

  console.log(formatPlanted(results));
  if (!results.every(plantedPassed)) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
