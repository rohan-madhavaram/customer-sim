/** npm run generate -- --count 3 [--target "..."] [--mock] */
import path from "node:path";
import { parseArgs } from "node:util";
import { generate, generatorModel, GENERATED_DIR } from "../lib/generator";
import { mockGeneratorModel } from "../lib/generator-mock";
import { getProvider } from "../lib/llm";

async function main() {
  const { values } = parseArgs({
    options: { count: { type: "string", default: "3" }, target: { type: "string" }, mock: { type: "boolean", default: false } },
  });
  const mock = values.mock || getProvider() === "mock";
  // Mock output goes under runs/ (not committed) so it never mixes with scenarios waiting for review.
  const outDir = mock ? path.join("runs", "mock-generated", new Date().toISOString().replace(/[:.]/g, "-")) : GENERATED_DIR;
  console.log(`Generating ${values.count} scenario(s) | ${mock ? "mock (free)" : `provider: ${getProvider()} | model: ${generatorModel()}`} | into ${outDir}`);

  const { outcomes, reviewFile } = await generate({
    count: Number(values.count),
    target: values.target,
    outDir,
    ...(mock && { model: mockGeneratorModel }),
    onDone: (o) => {
      const result = o.verified ? `${o.verified.scenario.id} (${o.flags?.length ?? "?"} reviewer flag(s))` : `rejected: ${o.rejections.at(-1)?.join("; ")}`;
      console.log(`[${o.slot.type}] ${result} after ${o.attempts} attempt(s)`);
    },
  });
  console.log(`Review notes: ${reviewFile}`);
  if (outcomes.some((o) => !o.verified)) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
