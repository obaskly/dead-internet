import type { Settings } from "../settings";

/**
 * Work that a person is waiting on (a visitor's message, a reply or mention from a visitor, a whispered rumour, a challenge to the bot spotter)
 * is queued at this priority or higher. Everything below it is the world getting on with its own life.
 */
export const PERSON_PRIORITY = 60;

/**
 * The monthly budget has two edges. The residents' OWN activity (posting on their own, reacting to headlines, nudges) pauses, and paces itself
 * (sim/pace.ts), against the smaller one: the monthly budget minus a reserve. The reserve is only ever spent answering people, so a rush of
 * visitors can't leave the town unable to answer them for the rest of the month. The full budget is still the hard stop for everything.
 */
export function budgetCaps(s: Pick<Settings, "budget.monthlyUsd" | "budget.reservePct">): { monthly: number; autonomous: number } {
  const monthly = s["budget.monthlyUsd"];
  const reserve = Math.min(50, Math.max(0, s["budget.reservePct"] ?? 0)) / 100;
  return { monthly, autonomous: monthly * (1 - reserve) };
}
