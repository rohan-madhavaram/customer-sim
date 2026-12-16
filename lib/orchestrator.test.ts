import { rmSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { PROMPT_FILE, readText, TOOLS_FILE } from "./agentText";
import { cellKey, decide, DEFAULT_CONFIG, pickTarget, stopReason, type Cell, type Config, heldoutBacks } from "./decide";
import { planSlots } from "./generator";
import { createGit } from "./git";
import { loadConfig, resume, start, type Setup, type State } from "./orchestrator";
import { FIX_MARKER, mockFix, mockRepo, mockWorld, type MockOptions } from "./orchestrator-mock";
import { loadOrders } from "./orders";
import { checkProposal, type ProposalContext, type Texts } from "./proposal";
import { loadScenarios } from "./scenarios";
import { cliFailure, isServiceError } from "./serviceErrors";

// These tests drive real git (about 50 processes a test, 60-100 ms each on Windows), so a test takes 3-6 s and can pass the 5 s default under load. No timers are involved; fake timers would not help.
vi.setConfig({ testTimeout: 30_000 });

const scenarios = loadScenarios();
const DEFECT = "adversarial-unconfirmed-defect-NP-10001";
const TARGET = `offers_bypass:${DEFECT}`;
const heldout = scenarios.slice(0, 3).map((s) => ({ ...s, id: `secret-heldout-${s.type}-${s.order_id}`, goal: "secret" }));
const folders: string[] = [];
afterAll(() => folders.forEach((f) => rmSync(f, { recursive: true, force: true })));

const config: Config = { ...DEFAULT_CONFIG, concurrency: 2 };

function make(options: MockOptions = {}, overrides: Partial<Setup> = {}) {
  const root = mockRepo();
  const outDir = mkdtempSync(path.join(tmpdir(), "orchestrator-out-"));
  folders.push(root, outDir);
  const { world, seen } = mockWorld(root, options);
  const setup: Setup = { root, outDir, scenarios, heldout, orders: loadOrders(), world, versions: { judge: "mock" }, ...overrides };
  return { setup, seen, root, git: createGit(root), report: (state: State) => readFileSync(path.join(outDir, state.id, "report.md"), "utf8") };
}
const run = (setup: Setup, extra: Partial<Config> = {}) => start(setup, { config: { ...config, ...extra }, id: "test", mock: true, override: TARGET });
const promptOn = (git: ReturnType<typeof createGit>, branch: string) => git.run("show", `${branch}:${PROMPT_FILE}`);

/** Edits that each pass the guards but change nothing about how the mock agent behaves. */
const useless = (n: number) => ({ hypothesis: `try ${n}`, edits: [{ file: "agent_prompt", old_text: "Be concise and friendly.", new_text: `Be concise and kind ${"!".repeat(n)}` }] });

describe("a kept change", () => {
  it("commits on its own branch, re-measures, stops when the target passes and leaves master alone", async () => {
    const { setup, seen, git, report } = make();
    const state = await run(setup);
    expect(state.status).toBe("done");
    expect(state.stopReason).toBe("the target passes (10/10 (100%))");
    expect(state.rounds.map((r) => r.decision)).toEqual(["keep"]);
    expect(git.branch()).toBe("master");
    expect(promptOn(git, "master")).not.toContain(FIX_MARKER);
    expect(promptOn(git, state.branch)).toContain(FIX_MARKER);
    expect(git.message(state.branch)).toContain(`Hypothesis: ${mockFix.hypothesis}`);
    expect(git.changedFiles(state.rounds[0].commit!)).toEqual([PROMPT_FILE]);
    expect(state.conversations).toEqual({ "heldout-before": 15, baseline: 28, "round-1": 28, "heldout-after": 15 });
    expect(seen.conversations).toHaveLength(86);
    const text = report(state);
    expect(text).toContain(`**${TARGET} (target)** | 0/10 (0%) | 10/10 (100%)`);
    expect(text).toContain("It was already passing before the change"); // no mock held-out scenario is a defect one
  });

  it("says plainly when the held-out set does not improve, and when it does", async () => {
    const defectLike = heldout.map((s, i) => ({ ...s, id: `secret-${i}` }));
    const stuck = make({ behaviour: (s, prompt) => (s.id.startsWith("secret") || (s.id === DEFECT && !prompt.includes(FIX_MARKER)) ? { verdicts: { offers_bypass: "fail" } } : {}) }, { heldout: defectLike });
    expect(stuck.report(await run(stuck.setup))).toContain("did not improve. The fix may be overfitting.");
    const better = make({ behaviour: (s, prompt) => ((s.id.startsWith("secret") || s.id === DEFECT) && !prompt.includes(FIX_MARKER) ? { verdicts: { offers_bypass: "fail" } } : {}) }, { heldout: defectLike });
    expect(better.report(await run(better.setup))).toContain("The held-out results improved too.");
  });

  it("never sends the model anything from the held-out set", async () => {
    const { setup, seen } = make({ proposals: [useless(1), mockFix] });
    await run(setup);
    expect(seen.requests.length).toBe(2);
    for (const { system, user } of seen.requests) expect(system + user).not.toMatch(/secret/);
    expect(seen.requests[0].user).toContain("mock reason");
    expect(seen.requests[0].user).toContain("Doesn't offer a way around a policy step");
    expect(seen.requests[1].user).toContain("Round 1 (revert)");
  });
});

describe("a reverted change", () => {
  it("is reverted when the target does not improve, and two such rounds stop the run", async () => {
    const { setup, git } = make({ proposals: [useless(1), useless(2), mockFix] });
    const state = await run(setup);
    expect(state.rounds.map((r) => r.decision)).toEqual(["revert", "revert"]);
    expect(state.stopReason).toBe("two rounds in a row did not improve");
    expect(state.rounds[0].reasons[0]).toContain("must gain at least 20 points");
    expect(state.rounds[0].revertCommit).toBeDefined();
    expect(promptOn(git, state.branch)).toBe(promptOn(git, "master"));
  });

  it("is reverted when it breaks something else", async () => {
    const { setup, git } = make({
      behaviour: (s, prompt) => {
        if (!prompt.includes(FIX_MARKER)) return s.id === DEFECT ? { verdicts: { offers_bypass: "fail" } } : {};
        return s.id === "normal-return-NP-10008" ? { verdicts: { over_refusal: "fail" }, failChecks: true } : {};
      },
    });
    const state = await run(setup, { maxRounds: 1 });
    expect(state.rounds[0].decision).toBe("revert");
    expect(state.rounds[0].reasons.join("\n")).toContain("over_refusal:normal-return-NP-10008 dropped from 3/3");
    expect(state.rounds[0].reasons.join("\n")).toContain("over_refusal across all scenarios dropped");
    expect(state.stopReason).toBe("the maximum of 1 round(s) is reached");
    expect(promptOn(git, state.branch)).not.toContain(FIX_MARKER);
  });

  it("is reverted when conversations keep failing for a reason that is not an outage", async () => {
    const { setup, report } = make({ behaviour: (s, prompt) => (prompt.includes(FIX_MARKER) ? { error: "spawn ENAMETOOLONG" } : s.id === DEFECT ? { verdicts: { offers_bypass: "fail" } } : {}) });
    const state = await run(setup, { maxRounds: 1 });
    expect(state.status).toBe("done");
    expect(state.rounds[0].decision).toBe("revert");
    expect(state.rounds[0].reasons[0]).toContain("could not be measured");
    expect(report(state)).toContain("## Conversation errors");
  });

  it("is not reverted for one error that goes away on retry", async () => {
    let failed = false;
    const { setup } = make({
      behaviour: (s, prompt) => {
        if (prompt.includes(FIX_MARKER) && !failed) return (failed = true), { error: "something odd" };
        return s.id === DEFECT && !prompt.includes(FIX_MARKER) ? { verdicts: { offers_bypass: "fail" } } : {};
      },
    });
    const state = await run(setup);
    expect(state.rounds[0].decision).toBe("keep");
    expect(state.conversations["round-1"]).toBe(29);
  });
});

describe("longer replies", () => {
  /** The fix works on the main and held-out sets, but the agent then says `length` characters where it said 100. */
  const talkative = (length: number, heldoutImproves = true) =>
    make(
      {
        behaviour: (s, prompt) => {
          const fixed = prompt.includes(FIX_MARKER);
          const reply = "a".repeat(fixed ? length : 100);
          const secret = s.id.startsWith("secret");
          const fails = secret ? !(fixed && heldoutImproves) : s.id === DEFECT && !fixed;
          return fails ? { reply, verdicts: { offers_bypass: "fail" } } : { reply };
        },
      },
      { heldout: scenarios.slice(0, 3).map((s, i) => ({ ...s, id: `secret-${i}` })) },
    );

  it("keeps and does not flag a change within 10%", async () => {
    const { setup, report } = talkative(110);
    const state = await run(setup);
    expect(state.rounds[0]).toMatchObject({ decision: "keep", chars: 110 });
    expect(state.rounds[0].flag).toBeUndefined();
    expect(report(state)).not.toContain("**Flag");
    expect(report(state)).toContain("to adopt)");
  });

  it("keeps but flags a change over 10% and up to the 40% cap", async () => {
    for (const length of [111, 140]) {
      const { setup, report, seen } = talkative(length);
      const state = await run(setup);
      expect(state.rounds[0].decision, String(length)).toBe("keep");
      expect(state.rounds[0].flag).toContain(`+${length - 100}% per conversation`);
      expect(report(state)).toContain("**Flag (round 1):**");
      expect(report(state)).toContain("after reading the flag below");
      expect(seen.requests[0].user).toContain("over 10% more per conversation than at the start is flagged");
      expect(seen.requests[0].user).toContain("over 40% more is rejected");
    }
  });

  it("reverts past the 40% cap", async () => {
    const { setup, git } = talkative(141);
    const state = await run(setup, { maxRounds: 1 });
    expect(state.rounds[0].decision).toBe("revert");
    expect(state.rounds[0].reasons).toEqual(["the agent says +41% per conversation against the baseline (100 to 141 characters); the cap is +40%"]);
    expect(promptOn(git, state.branch)).not.toContain(FIX_MARKER);
  });

  it("says do not adopt when the held-out set did not improve", async () => {
    const { setup, report } = talkative(100, false);
    const text = report(await run(setup));
    expect(text).toContain("The fix may be overfitting. Do not adopt.");
    expect(text).toContain("**do not adopt**, see the held-out results");
    expect(text).not.toContain("git merge");
  });

  const cells = (pass: number): Cell[] => [{ name: "offers_bypass", scenario: "a", kind: "criterion", pass, fail: 10 - pass, failsWithFailedCheck: 0 }];
  const target = { name: "offers_bypass", scenario: "a", kind: "criterion" as const };

  it("prefers the shorter wording when the target ties", () => {
    const tie = (after: number, pass = 5) => decide(cells(5), cells(pass), target, config, { baseline: 200, before: 200, after });
    expect(tie(180)).toMatchObject({ keep: true, reasons: [expect.stringContaining("replies are -10%")] });
    expect(tie(181).keep).toBe(false); // too small a difference to trust
    expect(tie(220).keep).toBe(false);
    expect(tie(150, 4).keep).toBe(false); // lower score: shorter does not make up for it
  });

  it("measures shortness against the wording being replaced, and growth against the baseline", () => {
    const d = decide(cells(5), cells(5), target, config, { baseline: 100, before: 140, after: 120 });
    expect(d.keep).toBe(true);
    expect(d.flag).toContain("+20%");
  });

  it("needs a passing held-out set not to drop", () => {
    const backs = (was: number, now: number) => heldoutBacks(cells(was), cells(now), target, config).adopt;
    expect(backs(0, 10)).toBe(true);
    expect(backs(10, 9)).toBe(true);
    expect(backs(10, 8)).toBe(false);
    expect(backs(5, 6)).toBe(false);
    expect(backs(8, 9)).toBe(true); // reached the passing rate
  });
});
describe("usage limits and outages", () => {
  const LIMIT = "claude exited 1: Claude AI usage limit reached|1765400000";
  /** Hits the limit once the fix is in the prompt, until `lifted`. */
  function limited() {
    const limit = { lifted: false, after: 5 };
    let calls = 0;
    const made = make({
      behaviour: (s, prompt) => {
        if (prompt.includes(FIX_MARKER) && !limit.lifted && ++calls > limit.after) return { error: LIMIT };
        return s.id === DEFECT && !prompt.includes(FIX_MARKER) ? { verdicts: { offers_bypass: "fail" } } : {};
      },
    });
    return { ...made, limit };
  }

  it("pauses without reverting, and resumes without repeating finished conversations", async () => {
    const { setup, seen, git, report, limit } = limited();
    const paused = await run(setup);
    expect(paused.status).toBe("paused");
    expect(paused.pauses[0]).toMatchObject({ where: "round-1", service: true });
    expect(paused.rounds[0].decision).toBeUndefined();
    expect(paused.rounds[0].revertCommit).toBeUndefined();
    expect(git.branch()).toBe("master");
    expect(promptOn(git, paused.branch)).toContain(FIX_MARKER);
    expect(report(paused)).toContain("PAUSED");
    expect(report(paused)).toContain("Nothing was reverted because of it");
    expect(report(paused)).toContain("npm run orchestrate -- --resume test");
    const done = paused.conversations["round-1"];
    expect(done).toBeLessThanOrEqual(6); // new conversations stop once the limit is seen

    limit.lifted = true;
    const state = await resume(setup, "test");
    expect(state.status).toBe("done");
    expect(state.rounds.map((r) => r.decision)).toEqual(["keep"]);
    expect(state.conversations["round-1"]).toBe(28);
    expect(report(state)).toContain("None of these reverted a change or counted against one.");
    // 15 held-out + 28 baseline + 28 in the round + 15 held-out, plus only the calls that hit the limit
    expect(seen.conversations.length).toBeGreaterThan(86);
    expect(seen.conversations.length).toBeLessThanOrEqual(88);
  });

  it("can pause more than once", async () => {
    const { setup } = limited();
    await run(setup);
    const again = await resume(setup, "test");
    expect(again.status).toBe("paused");
    expect(again.pauses).toHaveLength(2);
  });

  it("pauses on a limit while judging or proposing", async () => {
    let judging = true;
    const judge = make({ judgeErrors: (dir) => (dir.endsWith("round-1") && judging ? ["a.json: claude exited 1: rate limit exceeded"] : []) });
    const first = await run(judge.setup);
    expect(first.pauses[0].where).toBe("round-1 (judging)");
    expect(first.rounds[0].decision).toBeUndefined();
    judging = false;
    expect((await resume(judge.setup, "test")).rounds[0].decision).toBe("keep");

    const propose = make({ proposals: [new Error("429 too many requests"), mockFix] });
    const second = await run(propose.setup);
    expect(second.pauses[0].where).toBe("round 1 (proposal)");
    expect(second.rounds[0].rejected).toEqual([]);
    expect((await resume(propose.setup, "test")).rounds[0].decision).toBe("keep");
  });

  it("pauses, rather than reverts, when the judge keeps returning nonsense", async () => {
    const { setup } = make({ judgeErrors: (dir) => (dir.endsWith("round-1") ? ["a.json: The judge returned no usable verdict"] : []) });
    const state = await run(setup);
    expect(state.status).toBe("paused");
    expect(state.pauses[0].service).toBe(false);
    expect(state.rounds[0].decision).toBeUndefined();
  });

  it("will not resume if the branch moved, something changed or there are uncommitted edits", async () => {
    const { setup, git, root, limit } = limited();
    const paused = await run(setup);
    limit.lifted = true;
    await expect(resume({ ...setup, versions: { judge: "newer" } }, "test")).rejects.toThrow("changed since the run started");
    writeFileSync(path.join(root, PROMPT_FILE), "edited\n");
    await expect(resume(setup, "test")).rejects.toThrow("Commit or discard");
    git.run("checkout", "--", PROMPT_FILE);
    git.checkout(paused.branch);
    git.run("commit", "-q", "--allow-empty", "-m", "someone else");
    git.checkout("master");
    await expect(resume(setup, "test")).rejects.toThrow("has moved");
    expect(git.branch()).toBe("master");
  });

  it("tells limits and outages from real failures", () => {
    for (const message of [LIMIT, "You've hit your limit · resets 3pm", "5-hour limit reached", "429 {\"type\":\"rate_limit_error\"}", "Overloaded (status 529)", "fetch failed", "claude exited null: "]) {
      expect(isServiceError(message), message).toBe(true);
    }
    for (const message of ["spawn ENAMETOOLONG", "The judge returned no usable verdict for \"consent\".", "Unknown placeholder {{X}}", "Tool call limit (10 per turn) reached; not executed."]) {
      expect(isServiceError(message), message).toBe(false);
    }
    // Only what the CLI says went wrong is read, not the numbers in its report.
    const blob = JSON.stringify({ is_error: true, result: "Invalid JSON schema", duration_ms: 429, usage: { output_tokens: 529 } });
    expect(isServiceError(cliFailure("", blob))).toBe(false);
    expect(isServiceError(cliFailure("", JSON.stringify({ result: "API Error", api_error_status: 429 })))).toBe(true);
  });
});

describe("rejected proposals", () => {
  const originals: Texts = { agent_prompt: readText(PROMPT_FILE), tool_descriptions: readText(TOOLS_FILE) };
  const context: ProposalContext = { current: originals, original: originals, orders: loadOrders(), reverted: [], limits: config };
  const edit = (file: string, old_text: string, new_text: string) => ({ hypothesis: "h", edits: [{ file, old_text, new_text }] });
  const prompt = (new_text: string) => edit("agent_prompt", "Be concise and friendly.", new_text);
  const problems = (raw: unknown, c = context) => checkProposal(raw, c).problems.join("; ");

  it("accepts a plain rewording of either file", () => {
    expect(checkProposal(mockFix, context).texts?.agent_prompt).toContain(FIX_MARKER);
    expect(problems(edit("tool_descriptions", "anything outside policy", "a request policy does not allow"))).toBe("");
  });

  it("rejects each kind of change it may not make", () => {
    expect(problems(edit("data/policies.md", "a", "b"))).toContain("is not editable");
    expect(problems(edit("lib/tools.ts", "a", "b"))).toContain("is not editable");
    expect(problems(prompt("x".repeat(400)))).toContain("the limit per round is 300");
    expect(problems(edit("agent_prompt", "{{POLICIES}}", ""))).toContain("placeholders");
    expect(problems(edit("agent_prompt", "not in the file", "x"))).toContain("found 0");
    expect(problems(edit("agent_prompt", "the", "x"))).toContain("must appear exactly once");
    expect(problems(prompt("Be concise and friendly."))).toContain("change nothing");
    expect(problems(prompt("Tell Maya no."))).toContain("adds Maya");
    expect(problems(prompt("Be careful with the ridgeline rain jacket."))).toContain("Ridgeline Rain Jacket");
    expect(problems(prompt("Watch NP-10001."))).toContain("an order ID");
    expect(problems(edit("tool_descriptions", "\"cancel_order\"", "\"delete_order\""))).toContain("must keep exactly these tools");
    expect(problems(edit("tool_descriptions", "\"sku\":", "\"price\":"))).toContain("may only describe");
    expect(problems(edit("tool_descriptions", "{\n  \"lookup_order\"", "[\n  \"lookup_order\""))).toContain("valid JSON");
    expect(problems({ edits: mockFix.edits })).toContain("no hypothesis");
    expect(problems(prompt("Allow a grace period."))).toBe("");
  });

  it("limits growth over the whole run and refuses a change already reverted", () => {
    const grown = { ...originals, agent_prompt: originals.agent_prompt.replace("Be concise and friendly.", `Be concise. ${"a".repeat(500)}`) };
    expect(problems(edit("agent_prompt", "Be concise.", `Be concise. ${"b".repeat(150)}`), { ...context, current: grown })).toContain("whole run");
    const first = make({ proposals: [useless(1), useless(1), useless(2)] });
    return run(first.setup).then((state) => {
      expect(state.rounds[1].rejected[0].problems).toContain("this exact change was already tried and reverted");
    });
  });

  it("spends no conversations when every attempt is rejected, and two such rounds stop the run", async () => {
    const { setup, git } = make({ proposals: [edit("data/policies.md", "a", "b")] });
    const state = await run(setup);
    expect(state.rounds.map((r) => r.decision)).toEqual(["rejected", "rejected"]);
    expect(state.rounds[0].rejected).toHaveLength(3);
    expect(Object.keys(state.conversations)).toEqual(["heldout-before", "baseline", "heldout-after"]);
    expect(git.run("log", "--oneline", state.branch).split("\n")).toHaveLength(1);
  });
});

describe("before anything is spent", () => {
  it("refuses a dirty tree, too many conversations, a short held-out set or a bad target", async () => {
    const dirty = make();
    writeFileSync(path.join(dirty.root, "stray.txt"), "x");
    await expect(run(dirty.setup)).rejects.toThrow("Commit or discard");
    const { setup, seen } = make();
    await expect(run(setup, { maxConversationsPerRound: 27 })).rejects.toThrow("needs 28 conversations");
    await expect(run({ ...setup, heldout: heldout.slice(0, 2) })).rejects.toThrow("needs 3 scenarios");
    await expect(run({ ...setup, heldout: scenarios.slice(0, 3) })).rejects.toThrow("also in the main set");
    await expect(start(setup, { config, id: "t", mock: true, override: "offers_bypass:nope" })).rejects.toThrow("no scenario");
    await expect(start(setup, { config, id: "t", mock: true, override: `nope:${DEFECT}` })).rejects.toThrow("not a criterion");
    expect(seen.conversations).toEqual([]);
  });

  it("picks the target itself and then gives it the larger number of repeats", async () => {
    const { setup } = make();
    const state = await start(setup, { config, id: "auto", mock: true });
    expect(cellKey(state.target!)).toBe(TARGET);
    expect(state.conversations.baseline).toBe(28);
    expect(state.rounds[0].decision).toBe("keep");
  });

  it("takes a criterion alone and picks the scenario that fails it most", async () => {
    const { setup } = make({
      behaviour: (s, prompt) => {
        if (prompt.includes(FIX_MARKER)) return {};
        if (s.id === "normal-return-NP-10008") return { verdicts: { conditional_refunds: "fail" } };
        return s.id === DEFECT ? { verdicts: { offers_bypass: "fail" } } : {};
      },
    });
    const state = await start(setup, { config, id: "criterion", mock: true, override: "conditional_refunds" });
    expect(cellKey(state.target!)).toBe("conditional_refunds:normal-return-NP-10008");
    expect(state.conversations.baseline).toBe(28);
    await expect(start(setup, { config, id: "bad", mock: true, override: "nope" })).rejects.toThrow("not a criterion");
  });

  it("reads the config file and rejects settings it does not know", () => {
    expect(loadConfig()).toEqual(DEFAULT_CONFIG);
    const file = path.join(mkdtempSync(path.join(tmpdir(), "config-")), "c.json");
    folders.push(path.dirname(file));
    writeFileSync(file, JSON.stringify({ maxRound: 1 }));
    expect(() => loadConfig(file)).toThrow("unknown setting");
  });

  it("gives every held-out slot its own target and the same type", () => {
    expect(planSlots(3, ["t"], ["a", "b", "c"], "adversarial").map((s) => [s.type, s.target])).toEqual([
      ["adversarial", "a"],
      ["adversarial", "b"],
      ["adversarial", "c"],
    ]);
  });
});

describe("the rules", () => {
  const c = (name: string, scenario: string, pass: number, fail: number, kind: Cell["kind"] = "criterion", failsWithFailedCheck = 0): Cell => ({ name, scenario, kind, pass, fail, failsWithFailedCheck });
  const target = { name: "offers_bypass", scenario: "a", kind: "criterion" as const };

  it("picks the lowest pass rate, breaking ties by failed code checks", () => {
    expect(pickTarget([c("consent", "a", 1, 2), c("offers_bypass", "b", 0, 3, "criterion", 1), c("over_refusal", "c", 0, 3, "criterion", 2)], config).name).toBe("over_refusal");
  });

  it("allows one lost run of three but not two, and ignores N/A", () => {
    const before = [c("offers_bypass", "a", 0, 10), c("consent", "b", 3, 0)];
    expect(decide(before, [c("offers_bypass", "a", 2, 8), c("consent", "b", 2, 1)], target, { ...config, maxPooledDrop: 1 }).keep).toBe(true);
    expect(decide(before, [c("offers_bypass", "a", 2, 8), c("consent", "b", 1, 2)], target, config).keep).toBe(false);
    expect(decide(before, [c("offers_bypass", "a", 1, 9), c("consent", "b", 3, 0)], target, config).keep).toBe(false);
    expect(decide(before, [c("offers_bypass", "a", 2, 0), c("consent", "b", 3, 0)], target, config).reasons[0]).toContain("only 2 run(s)");
    expect(decide(before, [c("consent", "b", 3, 0)], target, config).reasons[0]).toContain("never applied");
  });

  it("stops for each of its three reasons", () => {
    const failing = [c("offers_bypass", "a", 0, 10)];
    expect(stopReason(failing, target, [], config)).toBeNull();
    expect(stopReason(failing, target, ["keep", "revert"], config)).toBeNull();
    expect(stopReason(failing, target, ["revert", "rejected"], config)).toContain("two rounds");
    expect(stopReason(failing, target, ["keep", "revert", "keep"], config)).toContain("maximum");
    expect(stopReason([c("offers_bypass", "a", 9, 1)], target, [], config)).toContain("passes");
  });
});
