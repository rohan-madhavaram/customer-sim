import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The orchestrator tests build real git repos and take 5-6 s each when files run in parallel; the 5 s default made `npm test` fail about one run in five.
    testTimeout: 30_000,
  },
});
