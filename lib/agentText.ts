/**
 * The agent's editable wording: its system prompt and its tool descriptions. These two data files are
 * the only things the orchestrator may change. Tool names, schemas and behaviour stay in code.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

export const PROMPT_FILE = "data/agent-prompt.md";
export const TOOLS_FILE = "data/tool-descriptions.json";

export interface ToolText {
  description: string;
  parameters?: Record<string, string>; // parameter name -> description
}
export type ToolTexts = Record<string, ToolText>;

/** Line endings are normalised so a Windows checkout does not change what the agent reads. */
export const readText = (file: string, root: string = process.cwd()): string =>
  readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");

/** Replaces {{NAME}} with its value. An unknown name is an error rather than text left in the prompt. */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    if (!(name in values)) throw new Error(`Unknown placeholder {{${name}}}`);
    return String(values[name]);
  });
}
