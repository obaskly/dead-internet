import type { DB } from "../db";
import { getFlag, getSettings, setFlag } from "../settings";
import { startOfUtcMonth, usageSince } from "../llm/gateway";
import { budgetCaps } from "../llm/budget";

const DAY_MS = 86_400_000;

/** The strongest slow-down: own check-ins six times further apart (and most low-priority reactions dropped). */
export const PACE_MAX = 6;
const STEP_MS = 10 * 60_000;
const GAIN = 0.06; // per 10-minute step, multiplicative: slow enough not to swing with the day/night cycle, fast enough to settle in a day or two
const LOW = 0.92;
const HIGH = 1.05; // a dead band: spending within -8%/+5% of the allowance changes nothing
const MAX_STEPS = 6; // catch up at most an hour of steps in one call (e.g. after a restart)

/**
 * With no daily limit, the monthly budget is the only brake, and a hard stop would leave the world silent for the last days of
 * the month. So the world slows itself down instead, smoothly, when it is spending faster than the rest of the month can pay for.
 *
 * What each day can afford is (budget left) / (days left), with 5% to spare. Every 10 minutes the last 24 hours' spend is compared
 * with that allowance and a slow-down factor is nudged up while it is over and back down while it is under. It is an INTEGRAL
 * controller on purpose: replies, DMs and lookups can't be stretched, so a one-shot "factor = overspend ratio" settles above the
 * allowance and the deficit accumulates (a first version did exactly that and ran dry on day 25 in simulation).
 *
 * The factor stretches the gaps between residents' OWN turns and thins out the low-priority nudges ("so-and-so just posted", a
 * headline). Replies and DMs from people are never slowed. At the full monthly budget the hard stop remains the last resort.
 * The factor lives in the database (flag pace.factor), so a restart doesn't forget it and the web app and the worker agree.
 */

/** What a day can afford right now, in USD. */
export function allowedPerDayFor(capUsd: number, spentMonthUsd: number, now: number): number {
  const next = new Date(startOfUtcMonth(now));
  next.setUTCMonth(next.getUTCMonth() + 1);
  const daysLeft = Math.max(0.25, (next.getTime() - now) / DAY_MS);
  return (Math.max(0, capUsd - spentMonthUsd) / daysLeft) * 0.95;
}

/** One 10-minute step of the controller. `ratio` is (last 24 h spend) / (what a day can afford). */
export function nextPaceFactor(current: number, ratio: number): number {
  if (ratio > HIGH) return Math.min(PACE_MAX, current * ratio ** GAIN);
  if (ratio < LOW) return Math.max(1, current * ratio ** GAIN);
  return current;
}

/** A first estimate when there is no history of the factor (a brand-new database): treat all spending as stretchable. */
export function paceFactorFor(o: { capUsd: number; spentMonthUsd: number; spent24hUsd: number; now: number }): number {
  if (!(o.capUsd > 0)) return 1;
  const allowed = allowedPerDayFor(o.capUsd, o.spentMonthUsd, o.now);
  if (allowed <= 0) return PACE_MAX;
  const ratio = o.spent24hUsd / allowed;
  return ratio <= HIGH ? 1 : Math.min(PACE_MAX, ratio);
}

export interface Pace {
  factor: number;
  spentMonthUsd: number;
  spent24hUsd: number;
  allowedPerDayUsd: number;
}

/** The factor as the controller last left it (1 when there is none). Cheap: safe to call on every activation, from either process. */
export function readPaceFactor(db: DB): number {
  const v = Number(getFlag(db, "pace.factor"));
  return Number.isFinite(v) && v >= 1 ? Math.min(v, PACE_MAX) : 1;
}

let usageCache: { at: number; db: DB; month: number; day: number } | null = null;
function usageNumbers(db: DB, now: number) {
  if (usageCache && usageCache.db === db && now - usageCache.at < 60_000 && now >= usageCache.at) return usageCache;
  usageCache = { at: now, db, month: usageSince(db, startOfUtcMonth(now)).costUsd, day: usageSince(db, now - DAY_MS).costUsd };
  return usageCache;
}

/**
 * The current pace. With `step` (the worker does this when it plans a resident's next turn) the controller advances by however many
 * 10-minute steps have passed; without it this only reads. Only one process should step, so the web app never does.
 */
export function monthlyPace(db: DB, now = Date.now(), o: { step?: boolean } = {}): Pace {
  const step = o.step !== false;
  const capUsd = budgetCaps(getSettings(db)).autonomous; // the residents pace themselves against the month's budget minus the share kept for answering people
  const u = usageNumbers(db, now);
  const allowed = allowedPerDayFor(capUsd, u.month, now);
  const out = (factor: number): Pace => ({ factor, spentMonthUsd: u.month, spent24hUsd: u.day, allowedPerDayUsd: allowed });
  if (!(capUsd > 0)) return out(1);

  const stored = getFlag(db, "pace.factor");
  if (!step) return out(readPaceFactor(db));

  let factor: number;
  let at = Number(getFlag(db, "pace.at")) || 0;
  if (stored === null) {
    factor = Math.max(1, paceFactorFor({ capUsd, spentMonthUsd: u.month, spent24hUsd: u.day, now }));
    at = now;
  } else {
    factor = readPaceFactor(db);
    const steps = Math.min(MAX_STEPS, Math.floor((now - at) / STEP_MS));
    if (steps <= 0) return out(factor);
    const ratio = allowed > 0 ? u.day / allowed : Infinity;
    for (let i = 0; i < steps; i++) factor = allowed > 0 ? nextPaceFactor(factor, ratio) : PACE_MAX;
    at = now - at > MAX_STEPS * STEP_MS ? now : at + steps * STEP_MS;
  }
  setFlag(db, "pace.factor", String(Math.round(factor * 1000) / 1000));
  setFlag(db, "pace.at", String(at));
  return out(factor);
}

export function resetPaceCacheForTests(): void {
  usageCache = null;
}
