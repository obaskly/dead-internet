import type { DB } from "./db";
import { DEFAULT_SIM_SPEED, STATIC } from "./config";
import { tx } from "./db";

import { MIN, HOUR, DAY } from "../lib/time";
export { MIN, HOUR, DAY, formatSim, simAgo } from "../lib/time";

export interface ClockRow {
  sim_ms: number;
  real_ms: number;
  speed: number;
  running: number;
}

export function defaultWorldStart(realNow = Date.now(), speed = DEFAULT_SIM_SPEED): number {
  if (STATIC.worldStartIso) {
    const t = Date.parse(STATIC.worldStartIso);
    if (Number.isFinite(t)) return t;
  }
  if (speed === 1) return realNow; // a real-time world starts at the real time: its date and clock are the real UTC ones
  const d = new Date(realNow);
  d.setUTCHours(10, 30, 0, 0); // late morning: not the "everyone has just woken up" moment that made the first posts all alike
  return d.getTime();
}

export function initClock(db: DB, opts: { speed: number; realNow?: number; simStart?: number }): void {
  const realNow = opts.realNow ?? Date.now();
  db.prepare(
    `INSERT INTO sim_clock (id, sim_ms, real_ms, speed, running) VALUES (1, ?, ?, ?, 1)
     ON CONFLICT(id) DO NOTHING`
  ).run(opts.simStart ?? defaultWorldStart(realNow), realNow, opts.speed);
}

export function readClock(db: DB): ClockRow {
  const row = db.prepare(`SELECT sim_ms, real_ms, speed, running FROM sim_clock WHERE id = 1`).get() as ClockRow | undefined;
  if (!row) {
    initClock(db, { speed: DEFAULT_SIM_SPEED });
    return readClock(db);
  }
  return row;
}

/** Current simulated time (ms since epoch). Frozen while paused. */
export function simNow(db: DB, realNow = Date.now()): number {
  const c = readClock(db);
  if (!c.running) return c.sim_ms;
  return Math.floor(c.sim_ms + (realNow - c.real_ms) * c.speed);
}

/** Re-anchor the clock so speed / running changes never cause a jump. */
export function updateClock(db: DB, patch: { speed?: number; running?: boolean }, realNow = Date.now()): void {
  tx(db, () => {
    const c = readClock(db);
    const speed = patch.speed ?? c.speed;
    let nowSim = c.running ? Math.floor(c.sim_ms + (realNow - c.real_ms) * c.speed) : c.sim_ms;
    // A real-time clock IS the real time: when it was paused, the time that passed meanwhile still passed, so it resumes at the real "now" (a compressed clock resumes where it stopped)
    if (speed === 1 && !c.running && patch.running === true) nowSim = realNow;
    db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = ?, running = ? WHERE id = 1`).run(
      nowSim,
      realNow,
      speed,
      patch.running === undefined ? c.running : patch.running ? 1 : 0
    );
  });
}

/** Skip the sim clock forward (used by offline catch-up). */
export function advanceClock(db: DB, simDeltaMs: number, realNow = Date.now()): void {
  tx(db, () => {
    const c = readClock(db);
    const nowSim = c.running ? Math.floor(c.sim_ms + (realNow - c.real_ms) * c.speed) : c.sim_ms;
    db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ? WHERE id = 1`).run(nowSim + simDeltaMs, realNow);
  });
}

/** Real-time duration (ms) a simulated duration takes at the current speed. */
export function simToRealMs(db: DB, simMs: number): number {
  return simMs / Math.max(0.0001, readClock(db).speed);
}

export function hourOfDay(simMs: number): number {
  const d = new Date(simMs);
  return d.getUTCHours() + d.getUTCMinutes() / 60;
}
export function dayOfWeek(simMs: number): number {
  return new Date(simMs).getUTCDay();
}
export function simDayKey(simMs: number): number {
  return Math.floor(simMs / DAY);
}
export function startOfSimDay(simMs: number): number {
  return simDayKey(simMs) * DAY;
}
