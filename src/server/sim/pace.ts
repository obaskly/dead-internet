import type { DB } from "../db";
import { getSettings } from "../settings";
import { startOfUtcMonth, usageSince } from "../llm/gateway";

const DAY_MS = 86_400_000;

/**
 * With no daily limit, the monthly budget is the only brake, and a hard stop would leave the world silent for the last days
 * of the month. So the world slows itself down instead, smoothly, when it is spending faster than the rest of the month can pay for.
 *
 * What each day can afford is (budget left) / (days left) (with 5% to spare). If the last 24 hours cost more than that, the gaps
 * between residents' own turns are stretched by the ratio (at most 4x). Replies to people are never slowed, and once spending is
 * back inside the allowance the factor returns to exactly 1. The hard stop at the full monthly budget stays as the last resort.
 */
export function paceFactorFor(o: { capUsd: number; spentMonthUsd: number; spent24hUsd: number; now: number }): number {
  const { capUsd, spentMonthUsd, spent24hUsd, now } = o;
  if (!(capUsd > 0)) return 1;
  const next = new Date(startOfUtcMonth(now));
  next.setUTCMonth(next.getUTCMonth() + 1);
  const daysLeft = Math.max(0.25, (next.getTime() - now) / DAY_MS);
  const allowedPerDay = (Math.max(0, capUsd - spentMonthUsd) / daysLeft) * 0.95;
  if (allowedPerDay <= 0) return 4;
  const ratio = spent24hUsd / allowedPerDay;
  return ratio <= 1.05 ? 1 : Math.min(4, ratio);
}

export interface Pace {
  factor: number;
  spentMonthUsd: number;
  spent24hUsd: number;
  allowedPerDayUsd: number;
}

let cache: { at: number; db: DB; value: Pace } | null = null;

/** Cached for a minute: it is consulted every time a resident's next turn is planned. */
export function monthlyPace(db: DB, now = Date.now()): Pace {
  if (cache && cache.db === db && now - cache.at < 60_000 && now >= cache.at) return cache.value;
  const capUsd = getSettings(db)["budget.monthlyUsd"];
  const spentMonthUsd = usageSince(db, startOfUtcMonth(now)).costUsd;
  const spent24hUsd = usageSince(db, now - DAY_MS).costUsd;
  const factor = paceFactorFor({ capUsd, spentMonthUsd, spent24hUsd, now });
  const next = new Date(startOfUtcMonth(now));
  next.setUTCMonth(next.getUTCMonth() + 1);
  const daysLeft = Math.max(0.25, (next.getTime() - now) / DAY_MS);
  const value = { factor, spentMonthUsd, spent24hUsd, allowedPerDayUsd: (Math.max(0, capUsd - spentMonthUsd) / daysLeft) * 0.95 };
  cache = { at: now, db, value };
  return value;
}

export function resetPaceCacheForTests(): void {
  cache = null;
}
