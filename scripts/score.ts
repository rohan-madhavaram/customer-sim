/**
 * npm run score              re-score every folder in runs/
 * npm run score <folder>     re-score one (a name inside runs/, or a path)
 * Makes no model calls.
 */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { rescoreDir } from "../lib/report";
import { loadAllScenarios } from "../lib/scenarios";

function main() {
  const args = process.argv.slice(2);
  const all = () =>
    existsSync("runs") ? readdirSync("runs", { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [];
  const dirs = (args.length ? args : all()).map((a) => (existsSync(a) ? a : path.join("runs", a)));
  if (!dirs.length) return console.log("No run folders found.");

  const missing = dirs.filter((d) => !existsSync(d));
  if (missing.length) throw new Error(`No such run folder: ${missing.join(", ")}`);

  const scenarios = loadAllScenarios();
  for (const dir of dirs) {
    const { summary, runs, skipped } = rescoreDir(dir, scenarios);
    const counted = runs.filter((r) => r.record.end_reason !== "error");
    const changed = runs.filter((r) => r.record.scoring?.scenario_changed === true).length;
    const unknown = runs.filter((r) => r.record.scoring?.scenario_changed === null).length;
    console.log(
      `${dir}: ${counted.filter((r) => r.record.scoring?.passed).length}/${counted.length} passed, ` +
        `${runs.length - counted.length} errored, scenario changed: ${changed}, unknown: ${unknown} -> ${summary}`,
    );
    skipped.forEach((s) => console.warn(`  skipped ${s}`));
  }
}

try {
  main();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
}
