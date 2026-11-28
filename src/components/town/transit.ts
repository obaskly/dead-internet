import type { BusStop, Schedule } from "./route";
import { BUS_TIMING } from "./route";
import { SERVICE } from "./traffic";

/**
 * Taking the bus. Pure maths, no THREE: which stops a journey could use, when the next bus is standing at the first stop, and when that same
 * bus is standing at the second. It reads the SAME timetable the buses are drawn from (route.ts), so a person waiting at a shelter gets on
 * the bus that is really there, and gets off where it really stops.
 */

export interface Pt {
  x: number;
  z: number;
}

export interface TransitPlan {
  stops: BusStop[];
  schedule: Schedule;
  /** each bus's offset into the cycle, in seconds */
  offsets: number[];
}

/** Below this a journey is walked: nobody waits for a bus to go round the corner. */
export const BUS_MIN_WALK = 110;
/** Nobody waits longer than this at a shelter (seconds of the town's clock); they walk instead. */
export const BUS_MAX_WAIT = 150;
/** The longest ride anyone sits through: a bus that goes nearly all the way round the town is not worth it. */
export const BUS_MAX_RIDE = 170;

/** Where somebody waiting for the bus stands: in front of the shelter, on the kerb side. */
export function waitSpot(stop: BusStop): Pt {
  const r = stop.shelter.rot;
  return { x: stop.shelter.x + Math.sin(r) * 0.9, z: stop.shelter.z + Math.cos(r) * 0.9 };
}

const starts = new WeakMap<Schedule, number[]>();

/** Seconds into the cycle at which the bus pulls up at each stop (worked out once per timetable by stepping through it). */
export function stopStarts(schedule: Schedule, count: number): number[] {
  const hit = starts.get(schedule);
  if (hit && hit.length === count) return hit;
  const out = new Array<number>(count).fill(-1);
  const step = 0.05;
  let was = -1;
  for (let t = 0; t < schedule.cycle; t += step) {
    const m = schedule.at(t);
    const at = m.stopped ? m.stop : -1;
    if (at >= 0 && at !== was && out[at] < 0) out[at] = t;
    was = at;
  }
  // the first stop's wait begins the cycle
  if (count > 0 && out[0] < 0) out[0] = 0;
  starts.set(schedule, out);
  return out;
}

/** Is the bus service running at this moment (ms since 1970)? */
export function running(nowMs: number): boolean {
  const d = new Date(nowMs);
  const h = d.getUTCHours() + d.getUTCMinutes() / 60;
  return h >= SERVICE.from && h < SERVICE.to;
}

export interface BusTrip {
  /** index of the stop they get on at, and off at */
  from: number;
  to: number;
  bus: number;
  /** when they step on and step off (ms since 1970, the town's clock) */
  board: number;
  alight: number;
}

/**
 * The next bus from stop `from` to stop `to` for somebody who can be at the shelter at `ready` (ms): the earliest one standing at the stop
 * with at least two seconds of its wait left, then the moment the same bus stands at `to`. Null when the service is not running then.
 */
export function nextTrip(plan: TransitPlan, from: number, to: number, ready: number): BusTrip | null {
  const n = plan.stops.length;
  if (from === to || from < 0 || to < 0 || from >= n || to >= n) return null;
  const T = stopStarts(plan.schedule, n);
  if (T[from] < 0 || T[to] < 0) return null;
  const cycle = plan.schedule.cycle;
  const dwell = BUS_TIMING.dwell;
  const t = ready / 1000;
  let best: BusTrip | null = null;
  plan.offsets.forEach((off, bus) => {
    // the bus is at `from` when (t + off) mod cycle is in [T, T + dwell)
    const base = T[from] - off;
    const k = Math.ceil((t - base - (dwell - 2)) / cycle);
    const arrive = base + k * cycle;
    // a moment after it has pulled up (exactly at the stop the clock can still read the end of the last leg)
    const board = Math.max(t, arrive + 0.3);
    // then on round the loop to `to`
    let gap = T[to] - T[from];
    if (gap <= 0) gap += cycle;
    const alight = arrive + gap + 1.5;
    const trip: BusTrip = { from, to, bus, board: board * 1000, alight: alight * 1000 };
    if (!best || trip.board < best.board) best = trip;
  });
  const b = best as BusTrip | null;
  if (!b || !running(b.board) || !running(b.alight)) return null;
  return b;
}

/** The stop nearest a point, by straight line (index into `stops`). */
export function nearestStop(stops: BusStop[], p: Pt): number {
  let best = -1;
  let bd = Infinity;
  stops.forEach((s, i) => {
    const w = waitSpot(s);
    const d = Math.hypot(w.x - p.x, w.z - p.z);
    if (d < bd) {
      bd = d;
      best = i;
    }
  });
  return best;
}

/**
 * Should a journey from `from` to `to` (walked, it is `walk` long) be made by bus? Only when the walk is long, the two stops are different and
 * between them save at least half of it on foot, the wait is short and the ride is not most of the way round town. `speed` is how fast
 * this person walks; `now` the town's clock (ms).
 */
export function busFor(plan: TransitPlan, from: Pt, to: Pt, walk: number, speed: number, now: number): BusTrip | null {
  if (walk < BUS_MIN_WALK || plan.stops.length < 2) return null;
  const a = nearestStop(plan.stops, from);
  const b = nearestStop(plan.stops, to);
  if (a < 0 || b < 0 || a === b) return null;
  const wa = waitSpot(plan.stops[a]);
  const wb = waitSpot(plan.stops[b]);
  // the walks at each end, a little longer than a straight line (the pavement goes round corners)
  const toStop = Math.hypot(wa.x - from.x, wa.z - from.z) * 1.3;
  const fromStop = Math.hypot(wb.x - to.x, wb.z - to.z) * 1.3;
  if (toStop + fromStop > walk * 0.5) return null;
  const trip = nextTrip(plan, a, b, now + (toStop / Math.max(0.5, speed) + 2) * 1000);
  if (!trip) return null;
  if (trip.board - now > (toStop / Math.max(0.5, speed)) * 1000 + BUS_MAX_WAIT * 1000) return null;
  if (trip.alight - trip.board > BUS_MAX_RIDE * 1000) return null;
  return trip;
}
