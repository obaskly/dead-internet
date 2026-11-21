import { DAY, HOUR, MIN } from "../../lib/time";
import { seeded } from "../town/geometry";
import type { Character } from "../world/types";

/**
 * A resident's own day, as plain numbers. No database access, no clock, no global RNG: every answer is a function of the resident's sheet and
 * the UTC day number, so the same inputs always give the same windows (tests run at several faked hours, and so does a restart).
 *
 *  - `voiceFactor`: how much this person uses the network at all (a few loud residents, a broad middle, some who mostly read).
 *  - `phoneWindows`: the two or three stretches of a day in which they reach for the phone: a short one after waking, sometimes lunch,
 *    and the main one after work until bed (about half of the day's use).
 *  - `allowedByNow` / `nextOpening`: the day's turn allowance released along those windows, so the allowance is not burnt before the evening.
 *
 * Internal scheduling only: nothing here is shown to a visitor or put into a resident's prompt.
 */

export type RhythmChar = Pick<Character, "username" | "activityLevel" | "socialMode" | "traits" | "schedule">;

export interface PhoneWindow {
  kind: "morning" | "midday" | "evening";
  /** simulated ms (inclusive) */
  start: number;
  /** simulated ms (exclusive) */
  end: number;
  /** share of the day's use, summing to 1 over the windows of one UTC day */
  weight: number;
}

// --- deterministic randomness -------------------------------------------------------------------

/** A seeded stream with a few draws thrown away (the xorshift behind `seeded` starts out correlated for similar keys). */
function stream(key: string): () => number {
  const r = seeded(key);
  for (let i = 0; i < 6; i++) r();
  return r;
}

function gauss(r: () => number): number {
  const u = Math.max(1e-6, r());
  const v = r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// --- voice ------------------------------------------------------------------------------------------

/** Calibrated on the shipped roster so that the daily allowances still average out at what they were (see tests/rhythm.test.ts). */
const VOICE_CENTRE = 1.22;
export const VOICE_MIN = 0.35;
export const VOICE_MAX = 1.5;

/**
 * How much this resident uses the network, relative to a typical one: roughly 0.35 (mostly reads) to 1.5 (always there).
 * From activity level, extraversion and posting style, plus a fixed per-resident draw (seeded by username, which is the same in every world
 * built from the same cast, unlike a random resident id).
 */
export function voiceFactor(c: Pick<RhythmChar, "username" | "activityLevel" | "socialMode" | "traits">): number {
  const mode = c.socialMode === "lurker" ? -0.4 : c.socialMode === "poster" ? 0.3 : 0;
  const lv = 0.5 * (c.activityLevel - 0.6) + 0.4 * (c.traits.extraversion - 0.55) + mode + 0.4 * gauss(stream(`voice:${c.username}`));
  return Math.min(VOICE_MAX, Math.max(VOICE_MIN, Math.exp(lv) / VOICE_CENTRE));
}

// --- phone windows ------------------------------------------------------------------------------

interface RawWindow {
  kind: PhoneWindow["kind"];
  s: number; // absolute ms
  e: number;
  w: number;
}

export const dayIndexOf = (simMs: number): number => Math.floor(simMs / DAY);

/** The windows of the waking period that starts on UTC day `p` (it may run past midnight). Not clipped to a day. */
function periodWindows(c: RhythmChar, p: number): RawWindow[] {
  const sch = c.schedule;
  const r = stream(`rhythm:${c.username}:${p}`);
  const P0 = p * DAY;
  const W = sch.wake;
  let L = (((sch.sleep - sch.wake) % 24) + 24) % 24;
  if (L < 3) L = 14; // a malformed sheet: treat as an ordinary day rather than a window of nothing
  const B = W + L; // bedtime, in hours from the start of day p (may exceed 24)
  const dow = new Date(P0).getUTCDay();

  let works = sch.workStart !== null && sch.workEnd !== null && sch.workDays.includes(dow);
  let ws = sch.workStart ?? 0;
  let we = sch.workEnd ?? 0;
  if (works) {
    if (we <= ws) we += 24; // a shift across midnight
    if (ws < W - 0.01) { ws += 24; we += 24; } // starts before they wake: it is the next shift
    if (ws >= B) works = false;
  }

  // draws in a fixed order, whether or not the window exists, so that one window's presence never reshuffles the others
  const dMornSkip = r(), dMornA = r(), dMornB = r(), dMornW = r();
  const dMidPres = r(), dMidA = r(), dMidB = r(), dMidW = r();
  const dEveA = r(), dEveB = r(), dEveW = r();
  const dQuiet = r();

  const out: RawWindow[] = [];
  const push = (kind: PhoneWindow["kind"], s: number, e: number, w: number) => {
    if (e - s >= 0.25) out.push({ kind, s: P0 + s * HOUR, e: P0 + e * HOUR, w });
  };

  // morning: a short look after waking (and before work, when there is work)
  const quietDay = dQuiet < 0.06; // the odd day with nothing but the evening
  if (dMornSkip < 0.75 && !quietDay) {
    const s = W + 0.2 + dMornA * 0.3;
    const lim = works ? ws - 0.1 : W + 0.28 * L;
    push("morning", s, Math.min(s + 0.8 + dMornB * 0.8, lim), 0.19 * (0.8 + 0.4 * dMornW));
  }

  // midday: the lunch hour for someone at work, the middle of the day for someone who is not
  if (!quietDay) {
    if (works) {
      if (dMidPres < 0.55 && ws < 12 && we > 13 && W + 0.5 <= 12 && B > 13) push("midday", 12.05 + dMidA * 0.2, 12.95, 0.2 * (0.8 + 0.4 * dMidW));
    } else if (dMidPres < 0.8) {
      const s = W + (0.38 + dMidA * 0.1) * L;
      push("midday", s, s + 1 + dMidB, 0.2 * (0.8 + 0.4 * dMidW));
    }
  }

  // evening: after work until bed (on a day off: from the late afternoon)
  const ee = B - 0.3 - dEveB * 0.3;
  let es = works ? Math.max(we + 0.2 + dEveA * 0.6, W + 0.5 * L) : W + (0.6 + dEveA * 0.05) * L;
  if (ee - es < 1.2) es = Math.max(W + 0.4 * L, ee - 2); // a shift that ends right at bedtime still leaves an hour or two
  push("evening", es, ee, 0.45 * (0.85 + 0.3 * dEveW));

  // sorted and never overlapping: a later window gives way to an earlier one
  out.sort((a, b) => a.s - b.s);
  const clean: RawWindow[] = [];
  for (const x of out) {
    const prev = clean[clean.length - 1];
    const s = prev && x.s < prev.e ? prev.e : x.s;
    if (x.e - s >= 15 * MIN) clean.push({ ...x, s });
  }
  return clean;
}

/**
 * The windows that fall inside UTC day `dayIndex` (clipped to it: the end of last night's evening counts toward today), their weights
 * summing to 1. Always at least one window.
 */
export function phoneWindows(c: RhythmChar, dayIndex: number): PhoneWindow[] {
  const d0 = dayIndex * DAY;
  const d1 = d0 + DAY;
  const out: PhoneWindow[] = [];
  for (const p of [dayIndex - 1, dayIndex]) {
    for (const x of periodWindows(c, p)) {
      const s = Math.max(x.s, d0);
      const e = Math.min(x.e, d1);
      if (e - s < 10 * MIN) continue;
      out.push({ kind: x.kind, start: s, end: e, weight: x.w * ((e - s) / (x.e - x.s)) });
    }
  }
  out.sort((a, b) => a.start - b.start);
  const total = out.reduce((a, w) => a + w.weight, 0);
  if (!out.length || total <= 0) {
    // cannot happen for a sane sheet; still answer something usable (the evening of the day)
    return [{ kind: "evening", start: d0 + 17 * HOUR, end: d0 + 22 * HOUR, weight: 1 }];
  }
  return out.map((w) => ({ ...w, weight: w.weight / total }));
}

/** The share (0..1) of the day's use that is behind us at `tSim`: flat between windows, rising through each. */
export function dayShareAt(c: RhythmChar, tSim: number): number {
  let acc = 0;
  for (const w of phoneWindows(c, dayIndexOf(tSim))) {
    if (tSim >= w.end) acc += w.weight;
    else if (tSim > w.start) acc += w.weight * ((tSim - w.start) / (w.end - w.start));
  }
  return Math.min(1, acc);
}

/** One turn of slack so the day does not open with nothing allowed; a day with only one or two turns gets less of it (their turn belongs to the evening). */
const slackFor = (budget: number): number => Math.min(1, Math.max(0, budget) / 4);

/** How many of the day's turns may have been used by `tSim`: the allowance released along the day's windows, never more than the whole allowance. */
export function allowedByNow(c: RhythmChar, tSim: number, budget: number): number {
  if (budget <= 0) return 0;
  return Math.min(budget, Math.floor(dayShareAt(c, tSim) * budget + slackFor(budget) + 1e-9));
}

/** The first moment of a day's first window. */
export function firstWindowStart(c: RhythmChar, dayIndex: number): number {
  return phoneWindows(c, dayIndex)[0].start;
}

/** `tSim` itself when it is inside a window, otherwise the start of the next one (today's, or the following days'). */
export function snapToWindow(c: RhythmChar, tSim: number): { t: number; inside: boolean } {
  const d = dayIndexOf(tSim);
  for (let day = d; day <= d + 2; day++) {
    for (const w of phoneWindows(c, day)) {
      if (tSim >= w.start && tSim < w.end) return { t: tSim, inside: true };
      if (w.start > tSim) return { t: w.start, inside: false };
    }
  }
  return { t: tSim, inside: false };
}

/**
 * The earliest time at or after `tSim` (on the same UTC day) when one more turn is allowed, given `used` turns so far today. When the whole
 * allowance is used the answer is the start of tomorrow's first window.
 */
export function nextOpening(c: RhythmChar, tSim: number, used: number, budget: number): number {
  const d = dayIndexOf(tSim);
  if (used >= budget) return firstWindowStart(c, d + 1);
  const need = (used + 1 - slackFor(budget)) / budget; // the share of the day that must be behind us before one more turn is allowed
  if (need <= 0 || dayShareAt(c, tSim) >= need - 1e-9) return tSim;
  let acc = 0;
  let last = tSim;
  for (const w of phoneWindows(c, d)) {
    if (acc + w.weight >= need - 1e-9) {
      const t = w.start + ((need - acc) / w.weight) * (w.end - w.start);
      return Math.max(tSim, Math.min(w.end, t));
    }
    acc += w.weight;
    last = w.end;
  }
  return Math.max(tSim, last);
}
