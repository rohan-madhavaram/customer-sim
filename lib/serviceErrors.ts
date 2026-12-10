/**
 * Tells an outage from a failure. A limit, an overloaded service or a lost connection says nothing about
 * the change being tested, so the orchestrator pauses on these instead of counting them against it.
 */
const SERVICE_PATTERNS = [
  // usage and rate limits
  /usage[ _-]?limit/i,
  /rate[ _-]?limit/i,
  /too many requests/i,
  /\b(5-hour|session|weekly|daily|monthly|spend(ing)?) limit\b/i,
  /\b(hit|reached|exceeded) (your|the|its) [\w -]{0,20}limit\b/i,
  /\blimit (has been )?(reached|exceeded)\b/i,
  /quota/i,
  /credit balance/i,
  /\b(status|error)\W{0,3}(429|500|502|503|504|529)\b/i,
  /^429\b|^529\b/,
  // the service or the network
  /overloaded/i,
  /service unavailable|internal server error|bad gateway|gateway timeout/i,
  /ECONNRESET|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|connection error|network error/i,
  // our own CLI timeout kills the process, which then exits with no code
  /claude exited null|request timed out/i,
  // not signed in: nothing will work until the person fixes it
  /\b401\b|authentication|not logged in|please run \/login|invalid api key/i,
];

export const isServiceError = (message: string): boolean => SERVICE_PATTERNS.some((p) => p.test(message));

/**
 * The CLI reports failures as a JSON blob full of token counts and timings, where a stray "429" would
 * mislead. This keeps only what it says went wrong.
 */
export function cliFailure(stderr: string, stdout: string): string {
  try {
    const out = JSON.parse(stdout) as { result?: unknown; subtype?: unknown; api_error_status?: unknown };
    const status = typeof out.api_error_status === "number" ? ` (status ${out.api_error_status})` : "";
    const said = typeof out.result === "string" && out.result ? out.result : String(out.subtype ?? "unknown error");
    return `${said}${status}${stderr.trim() ? ` ${stderr.trim()}` : ""}`;
  } catch {
    return (stderr.trim() || stdout.trim()).slice(0, 1000);
  }
}
