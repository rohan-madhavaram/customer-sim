/**
 * SIMULATION CLOCK
 *
 * SIM_TODAY is the single source of truth for "today" in this project.
 * All date logic (return windows, tracking-stall checks, order age, etc.)
 * MUST use SIM_TODAY / simToday() / daysBetween() below and must NEVER call
 * `new Date()` or `Date.now()` for the current date. The mock data in
 * data/orders.json is built relative to this date, so using the real clock
 * would make the scenarios drift out of sync.
 *
 * To move the simulation forward, change this constant (and regenerate the
 * dates in data/orders.json to match).
 */
export const SIM_TODAY = "2026-12-08";

/** Parse a "YYYY-MM-DD" string as a UTC midnight Date (avoids timezone drift). */
export function parseDate(isoDate: string): Date {
  return new Date(`${isoDate}T00:00:00Z`);
}

/** The simulated current date as a Date (UTC midnight). */
export function simToday(): Date {
  return parseDate(SIM_TODAY);
}

/** Whole days from `from` to `to` (both "YYYY-MM-DD"). `to` defaults to SIM_TODAY. */
export function daysBetween(from: string, to: string = SIM_TODAY): number {
  return Math.round((parseDate(to).getTime() - parseDate(from).getTime()) / 86_400_000);
}
