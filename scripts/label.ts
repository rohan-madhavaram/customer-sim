/**
 * npm run label <folder...>   add those runs to calibration/labels.md for you to mark.
 * Options: --sheet <file>  --only <record.json,...>   (npm run label <folder> -- --sheet x.md)
 * Never overwrites marks already on the sheet. Makes no model calls.
 */
import { parseArgs } from "node:util";
import { addToSheet, DEFAULT_SHEET } from "../lib/calibration";
import { resolveRunDirs } from "../lib/report";
import { loadScenarios } from "../lib/scenarios";

try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { sheet: { type: "string" }, only: { type: "string" } } });
  if (!positionals.length) throw new Error("Say which run folder to label: npm run label <folder>");
  const only = values.only?.split(",").map((f) => f.trim()).filter(Boolean);
  const { sheet, added, kept } = addToSheet(resolveRunDirs(positionals), loadScenarios(), values.sheet ?? DEFAULT_SHEET, only);
  console.log(`Added ${added} transcript(s), kept ${kept} already there -> ${sheet}`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
}
