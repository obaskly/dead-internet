/**
 * The sea off Port Vesper. Like the weather it is a pure function of the date, so every visitor sees the same water at the same moment:
 * the tide comes in and goes out about every six hours (twice a day, a little later each day, with bigger and smaller tides over a
 * fortnight), and the waves are not always there: whole stretches of hours are flat, some are rough, and even on a rough day the surf comes
 * in sets with lulls between them.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number, a: number, b: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Height of the water, in metres against the town's datum, at the bottom and the top of an ordinary tide. */
export const TIDE_LOW = -1.0;
export const TIDE_HIGH = -0.42;

/** The main twice-daily lunar tide, the twice-daily solar one, and the once-daily one that makes the two highs of a day unequal. */
const M2 = 12.4206 * HOUR;
const S2 = 12 * HOUR;
const K1 = 23.9345 * HOUR;

export interface Tide {
  /** 0 = lowest water, 1 = highest */
  frac: number;
  /** metres */
  level: number;
  rising: boolean;
  /** a few words for the corner of the screen */
  label: string;
}

function raw(now: number): number {
  const m = Math.cos(((now - 3.1 * HOUR) / M2) * Math.PI * 2);
  const s = 0.33 * Math.cos(((now - 3.1 * HOUR) / S2) * Math.PI * 2);
  const k = 0.2 * Math.cos(((now - 7.5 * HOUR) / K1) * Math.PI * 2);
  return 0.5 + (0.5 * (m + s + k)) / 1.53;
}

export function tideFor(now: number): Tide {
  const frac = clamp01(raw(now));
  const rising = raw(now + 5 * MIN) > raw(now - 5 * MIN);
  const label = frac > 0.86 ? "high tide" : frac < 0.14 ? "low tide" : rising ? "tide coming in" : "tide going out";
  return { frac, level: TIDE_LOW + (TIDE_HIGH - TIDE_LOW) * frac, rising, label };
}

export interface Surf {
  /** how much sea there is today: 0 = flat, 1 = big (changes over many hours) */
  sea: number;
  /** where we are in the sets, 0 = a lull, 1 = the biggest waves of a set (changes over a minute or two) */
  set: number;
  /** the two together: how much surf is on the beach right now */
  now: number;
}

/** A smooth wobble that comes round every `period` and never quite repeats, 0..1. */
function wobble(now: number, period: number, phase: number): number {
  return 0.5 + 0.5 * Math.sin((now / period) * Math.PI * 2 + phase);
}

export function surfFor(now: number): Surf {
  // the sea state: three slow swings that do not line up, pushed through a threshold so that a good share of the hours are simply flat
  const slow = 0.5 * wobble(now, 41 * HOUR, 0.7) + 0.3 * wobble(now, 26.3 * HOUR, 2.9) + 0.2 * wobble(now, 15.7 * HOUR, 5.1);
  const sea = smooth(slow, 0.28, 0.62);
  // sets: the waves arrive in groups, with a few minutes of nothing between them
  const g = 0.55 * wobble(now, 3.4 * MIN, 1.3) + 0.45 * wobble(now, 5.9 * MIN, 4.2);
  const set = smooth(g, 0.5, 0.82);
  return { sea, set, now: sea * (0.1 + 0.9 * set) };
}
