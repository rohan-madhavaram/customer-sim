/** The few Git operations the orchestrator needs, run in one repository folder. */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

/** GIT_PATH, else Git for Windows' usual place (often missing from PATH), else whatever "git" finds. */
function executable(): string {
  const usual = path.join(process.env.ProgramFiles ?? "", "Git", "cmd", "git.exe");
  return process.env.GIT_PATH || (existsSync(usual) ? usual : "git");
}

export function createGit(root: string) {
  const run = (...args: string[]): string =>
    execFileSync(executable(), args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
  return {
    run,
    head: () => run("rev-parse", "HEAD"),
    branch: () => run("rev-parse", "--abbrev-ref", "HEAD"),
    dirty: () => run("status", "--porcelain").split("\n").filter(Boolean),
    message: (ref = "HEAD") => run("log", "-1", "--format=%B", ref),
    parent: (ref = "HEAD") => run("rev-parse", `${ref}~1`),
    checkout: (branch: string) => run("checkout", "-q", branch),
    createBranch: (name: string) => run("checkout", "-q", "-b", name),
    /** Commits exactly these files, whatever else is lying around. */
    commit(files: string[], message: string): string {
      run("add", "--", ...files);
      run("commit", "-q", "-m", message, "--", ...files);
      return run("rev-parse", "HEAD");
    },
    changedFiles: (ref: string) => run("diff-tree", "--no-commit-id", "--name-only", "-r", ref).split("\n").filter(Boolean),
    diff: (ref: string) => run("show", "--format=", "--no-color", ref),
    revert(ref: string, message: string): string {
      run("revert", "--no-commit", ref);
      run("commit", "-q", "-m", message);
      return run("rev-parse", "HEAD");
    },
  };
}
