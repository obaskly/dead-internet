import { afterEach, describe, expect, it } from "vitest";
import type { DB } from "@/server/db";
import { DAY, HOUR, MIN } from "@/server/clock";
import {
  VOICE_MAX, VOICE_MIN, allowedByNow, dayIndexOf, dayShareAt, firstWindowStart, nextOpening, phoneWindows, snapToWindow, voiceFactor, type RhythmChar,
} from "@/server/sim/rhythm";
import { planNextTurnSim } from "@/server/sim/scheduler";
import { resetPaceCacheForTests } from "@/server/sim/pace";
import { setFlag } from "@/server/settings";
import { availabilityAt, dailyTurnBudget, getCharacter, listAiCharacters } from "@/server/world/characters";
import type { Character } from "@/server/world/types";
import { setRng } from "@/server/util/rng";
import { blankDb, idOf, seededDb, setting } from "./helpers";

/** A Monday, 00:00 UTC. */
const MON = Date.UTC(2026, 10, 2);
const BASE = 12; // agents.turnsPerSimDay as shipped
const hourOf = (ms: number) => (((ms % DAY) + DAY) % DAY) / HOUR;

const dayWorker: RhythmChar = {
  username: "t_day", activityLevel: 0.6, socialMode: "balanced",
  traits: { extraversion: 0.5 } as RhythmChar["traits"],
  schedule: { wake: 7, sleep: 23, workStart: 9, workEnd: 17, workDays: [1, 2, 3, 4, 5] },
};
const nightShift: RhythmChar = { ...dayWorker, username: "t_night", schedule: { wake: 15, sleep: 7, workStart: 22, workEnd: 6, workDays: [0, 1, 2, 3, 4, 5, 6] } };
const noWork: RhythmChar = { ...dayWorker, username: "t_nowork", schedule: { wake: 8, sleep: 24, workStart: null, workEnd: null, workDays: [] } };
const wrapSleep: RhythmChar = { ...dayWorker, username: "t_wrap", schedule: { wake: 11, sleep: 3, workStart: null, workEnd: null, workDays: [] } };

afterEach(() => { resetPaceCacheForTests(); setRng({ next: () => 0.5 }); });

describe("voice: a few loud residents, a broad middle, some who mostly read", () => {
  const roster = (() => { const db = seededDb(); const r = listAiCharacters(db, { includeDormant: true }); db.close(); return r; })();
  const voices = roster.map((c) => voiceFactor(c));
  const budgets = roster.map((c) => dailyTurnBudget(c, BASE, true)).sort((a, b) => b - a);
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;

  it("is deterministic and bounded", () => {
    for (const c of roster) {
      expect(voiceFactor(c)).toBe(voiceFactor(c));
      expect(voiceFactor(c)).toBeGreaterThanOrEqual(VOICE_MIN);
      expect(voiceFactor(c)).toBeLessThanOrEqual(VOICE_MAX);
    }
    expect(roster.length).toBeGreaterThanOrEqual(50);
  });
  it("averages at most 1 over the roster, with a real spread (some about 0.4, some well above 1)", () => {
    expect(mean(voices)).toBeLessThanOrEqual(1.0);
    expect(Math.min(...voices)).toBeLessThan(0.5);
    expect(Math.max(...voices)).toBeGreaterThan(1.3);
  });
  it("gives the five loudest residents at least four times the allowance of the ten quietest", () => {
    const top5 = mean(budgets.slice(0, 5));
    const bottom10 = mean(budgets.slice(-10));
    // eslint-disable-next-line no-console
    console.log(`allowance/day  top5 ${budgets.slice(0, 5).join("/")} (mean ${top5.toFixed(1)}) bottom10 mean ${bottom10.toFixed(1)} ratio ${(top5 / bottom10).toFixed(1)} | mean voice ${mean(voices).toFixed(3)} new mean ${mean(budgets).toFixed(2)} old mean ${mean(roster.map((c) => dailyTurnBudget(c, BASE, false))).toFixed(2)}`);
    expect(top5 / bottom10).toBeGreaterThanOrEqual(4);
  });
  it("keeps the total: the mean daily allowance is no more than the old flat one", () => {
    const flat = roster.map((c) => dailyTurnBudget(c, BASE, false));
    expect(mean(budgets)).toBeLessThanOrEqual(mean(flat));
    expect(mean(budgets)).toBeGreaterThan(mean(flat) * 0.9); // and not a different, much quieter world
  });
  it("turns off cleanly: with the setting off the allowance is the old formula", () => {
    const c = roster[0];
    const mult = 0.5 + c.activityLevel * 1.6 + (c.socialMode === "lurker" ? -0.25 : c.socialMode === "poster" ? 0.35 : 0);
    expect(dailyTurnBudget(c, BASE, false)).toBe(Math.max(1, Math.round(BASE * mult)));
    expect(dailyTurnBudget(c, 1, true)).toBeGreaterThanOrEqual(1); // never zero
  });
});

describe("phone windows: from the resident's own day", () => {
  const people: [string, RhythmChar][] = [["day worker", dayWorker], ["night shift", nightShift], ["no work", noWork], ["sleep wraps midnight", wrapSleep]];

  it.each(people)("%s: sorted, never overlapping, weights sum to 1, deterministic, inside the UTC day", (_n, c) => {
    for (let d = 0; d < 21; d++) {
      const day = dayIndexOf(MON) + d;
      const ws = phoneWindows(c, day);
      expect(ws.length).toBeGreaterThan(0);
      expect(ws).toEqual(phoneWindows(c, day));
      expect(ws.reduce((a, w) => a + w.weight, 0)).toBeCloseTo(1, 6);
      for (let i = 0; i < ws.length; i++) {
        expect(ws[i].start).toBeGreaterThanOrEqual(day * DAY);
        expect(ws[i].end).toBeLessThanOrEqual((day + 1) * DAY);
        expect(ws[i].end).toBeGreaterThan(ws[i].start);
        if (i) expect(ws[i].start).toBeGreaterThanOrEqual(ws[i - 1].end);
      }
    }
  });

  it("a day worker: a short look before work, lunch now and then, and the evening after work carrying about half the day", () => {
    let eve = 0, n = 0;
    for (let d = 0; d < 28; d++) {
      const day = dayIndexOf(MON) + d;
      const dow = new Date(day * DAY).getUTCDay();
      const ws = phoneWindows(dayWorker, day);
      for (const w of ws) {
        expect(availabilityAt(dayWorker, w.start + MIN)).not.toBe("asleep");
        if (dow >= 1 && dow <= 5 && w.kind === "morning") expect(w.end).toBeLessThanOrEqual(day * DAY + 9 * HOUR); // not at the desk
        if (dow >= 1 && dow <= 5 && w.kind === "evening") expect(w.start).toBeGreaterThanOrEqual(day * DAY + 17 * HOUR); // after work
      }
      const e = ws.filter((w) => w.kind === "evening").reduce((a, w) => a + w.weight, 0);
      eve += e; n++;
    }
    expect(eve / n).toBeGreaterThan(0.4);
    expect(eve / n).toBeLessThan(0.7);
  });

  it("someone with no work hours still gets a day (a midday stretch and an evening), nothing while asleep", () => {
    for (let d = 0; d < 14; d++) {
      for (const w of phoneWindows(noWork, dayIndexOf(MON) + d)) {
        expect(availabilityAt(noWork, w.start + MIN)).not.toBe("asleep");
        expect(availabilityAt(noWork, w.end - MIN)).not.toBe("asleep");
      }
    }
  });

  it("a night-shift resident's evening is their own (after they wake, before work), not the clock's", () => {
    for (let d = 0; d < 14; d++) {
      for (const w of phoneWindows(nightShift, dayIndexOf(MON) + d)) {
        expect(availabilityAt(nightShift, w.start + MIN)).not.toBe("asleep");
        const h = hourOf(w.start);
        expect(h >= 15 || h < 7).toBe(true); // awake hours: 15:00 to 07:00
      }
    }
  });

  it("windows follow a bedtime that wraps midnight, and the end of last night's evening belongs to today", () => {
    const first = phoneWindows(wrapSleep, dayIndexOf(MON) + 1);
    expect(hourOf(first[0].start)).toBeLessThan(3); // the tail of yesterday's evening, up to the small hours
    expect(first.some((w) => hourOf(w.start) >= 11)).toBe(true);
  });

  it("a malformed schedule (wake == sleep) still gives usable windows", () => {
    const odd: RhythmChar = { ...dayWorker, username: "t_odd", schedule: { wake: 7, sleep: 7, workStart: null, workEnd: null, workDays: [] } };
    const ws = phoneWindows(odd, dayIndexOf(MON));
    expect(ws.length).toBeGreaterThan(0);
    expect(ws.reduce((a, w) => a + w.weight, 0)).toBeCloseTo(1, 6);
  });

  it("never looks at the real clock: the same answer whatever the hour", () => {
    const a = phoneWindows(dayWorker, dayIndexOf(MON) + 3);
    const real = Date.now;
    try {
      Date.now = () => MON + 3 * HOUR;
      expect(phoneWindows(dayWorker, dayIndexOf(MON) + 3)).toEqual(a);
      Date.now = () => MON + 23.5 * HOUR;
      expect(phoneWindows(dayWorker, dayIndexOf(MON) + 3)).toEqual(a);
    } finally { Date.now = real; }
  });

  it("different residents and different days do not all get the same windows", () => {
    const day = dayIndexOf(MON);
    expect(phoneWindows(dayWorker, day)).not.toEqual(phoneWindows(dayWorker, day + 1));
    const other = { ...dayWorker, username: "t_other" };
    expect(phoneWindows(dayWorker, day).map((w) => w.start)).not.toEqual(phoneWindows(other, day).map((w) => w.start));
  });
});

describe("releasing the allowance along the day", () => {
  it("allowedByNow only goes up through the day, never above the budget, and is 0 for no budget", () => {
    for (const c of [dayWorker, nightShift, noWork, wrapSleep]) {
      for (const budget of [1, 2, 5, 18, 40]) {
        let prev = -1;
        for (let m = 0; m <= 24 * 60; m += 7) {
          const a = allowedByNow(c, MON + DAY + m * MIN, budget);
          expect(a).toBeGreaterThanOrEqual(prev);
          expect(a).toBeLessThanOrEqual(budget);
          prev = a;
        }
        expect(allowedByNow(c, MON + DAY + 23.99 * HOUR, budget)).toBe(budget);
      }
      expect(allowedByNow(c, MON + 5 * HOUR, 0)).toBe(0);
    }
  });

  it("a day with one or two turns keeps them for the evening (nothing is released in the morning)", () => {
    for (const budget of [1, 2]) {
      expect(allowedByNow(dayWorker, MON + 8 * HOUR, budget)).toBe(0);
      if (budget === 1) expect(allowedByNow(dayWorker, MON + 13 * HOUR, budget)).toBe(0); // the one turn belongs to the evening
      expect(allowedByNow(dayWorker, MON + 23.5 * HOUR, budget)).toBe(budget);
    }
  });

  it("by the end of the morning only a small part of a normal allowance has been released", () => {
    for (let d = 0; d < 14; d++) {
      const noon = MON + d * DAY + 12 * HOUR;
      expect(dayShareAt(dayWorker, noon)).toBeLessThan(0.4);
      expect(allowedByNow(dayWorker, noon, 18)).toBeLessThan(18 * 0.4 + 2);
    }
  });

  it("nextOpening never goes back, returns now when a turn is already allowed, and lands where allowedByNow agrees", () => {
    const c = dayWorker;
    const budget = 16;
    for (const used of [0, 1, 3, 7, 12, 15]) {
      for (let m = 0; m < 24 * 60; m += 37) {
        const t = MON + DAY + m * MIN;
        const open = nextOpening(c, t, used, budget);
        expect(open).toBeGreaterThanOrEqual(t);
        expect(open).toBeLessThan(MON + 2 * DAY); // never spills into tomorrow unless the day is spent
        if (allowedByNow(c, t, budget) > used) expect(open).toBe(t);
        else expect(allowedByNow(c, open + 1, budget)).toBeGreaterThan(used);
      }
    }
  });

  it("a spent day opens at tomorrow's first window, not 'a little after waking'", () => {
    const t = MON + 14 * HOUR;
    const open = nextOpening(dayWorker, t, 18, 18);
    expect(open).toBe(firstWindowStart(dayWorker, dayIndexOf(t) + 1));
    expect(open).toBeGreaterThanOrEqual(MON + DAY + 7 * HOUR + 0.2 * HOUR);
    expect(nextOpening(dayWorker, t, 40, 18)).toBe(open); // already over (the feature just came on): same answer, no throw
  });

  it("snapToWindow: inside stays, outside goes to the next start (tomorrow's if today's are over)", () => {
    const ws = phoneWindows(dayWorker, dayIndexOf(MON));
    const w = ws[0];
    expect(snapToWindow(dayWorker, w.start + 5 * MIN)).toEqual({ t: w.start + 5 * MIN, inside: true });
    expect(snapToWindow(dayWorker, w.start - 10 * MIN).t).toBe(w.start);
    const late = MON + 23.95 * HOUR;
    const s = snapToWindow(dayWorker, late);
    expect(s.t).toBeGreaterThanOrEqual(late);
  });
});

// --- planning, on the real roster ---------------------------------------------------------------

/** A repeatable stream of numbers for the whole simulation (so the answer is the same on every run and at every hour). */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}
// residents mostly say "soon" or "in a few hours" (that is what made the allowance the limit and burnt it in the morning)
const HINTS = [["soon", 0.55], ["a_few_hours", 0.37], [null, 0.04], ["tomorrow", 0.035], ["several_days", 0.005]] as const;

interface Slot { t: number; username: string; day: number }

/** Plays `days` days of own turns for every resident: each turn is planned with `planNextTurnSim` and counted as done when it comes due. */
function simulate(db: DB, days: number, rhythm: boolean, seed = 5): { slots: Slot[]; chars: Character[] } {
  setting(db, "agents.dayRhythm", rhythm);
  setting(db, "agents.turnsPerSimDay", BASE);
  const chars = listAiCharacters(db);
  const rnd = lcg(seed);
  setRng({ next: rnd });
  const slots: Slot[] = [];
  const ins = db.prepare(`INSERT INTO agent_actions (id, job_id, char_id, action, status, reason, sim_time, created_real) VALUES (?,?,?,'post','executed','',?,?)`);
  const end = MON + days * DAY;
  let n = 0;
  for (const c of chars) {
    let t = MON + Math.floor(rnd() * 8 * HOUR);
    while (t < end) {
      db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 1, running = 1`).run(t, t);
      const r = rnd();
      let acc = 0;
      let hint: (typeof HINTS)[number][0] = null;
      for (const [h, p] of HINTS) { acc += p; if (r < acc) { hint = h; break; } }
      const next = planNextTurnSim(db, c, hint as any, t);
      expect(next).toBeGreaterThanOrEqual(t);
      if (next >= end) break;
      // a resident who is asleep at the planned time does not act (the gate skips them); everything else counts
      if (availabilityAt(c, next) !== "asleep") {
        ins.run(`act_sim_${n}`, `job_sim_${n}`, c.id, next, t);
        n++;
        slots.push({ t: next, username: c.username, day: dayIndexOf(next) });
      }
      t = next;
    }
  }
  return { slots, chars };
}

const share = (slots: Slot[], from: number, to: number) => slots.filter((s) => hourOf(s.t) >= from && hourOf(s.t) < to).length / slots.length;

describe("a fortnight of own turns on the real roster", () => {
  const DAYS = 15;
  const before = (() => { const db = blankDb(); const r = simulate(db, DAYS, false); db.close(); return r; })();
  const after = (() => { const db = blankDb(); const r = simulate(db, DAYS, true); db.close(); return r; })();

  it("puts more turns in the evening (17:00-23:00) than in the morning (06:00-12:00), where it used to be the other way round", () => {
    const evening = share(after.slots, 17, 23);
    const morning = share(after.slots, 6, 12);
    // eslint-disable-next-line no-console
    console.log(`hour shares  before: morning ${share(before.slots, 6, 12).toFixed(2)} evening ${share(before.slots, 17, 23).toFixed(2)} | after: morning ${morning.toFixed(2)} evening ${evening.toFixed(2)}`);
    expect(evening).toBeGreaterThan(morning);
    expect(evening).toBeGreaterThan(share(before.slots, 17, 23));
    expect(morning).toBeLessThan(share(before.slots, 6, 12));
  });

  it("nobody's allowance is gone before their own busiest window (every resident, every day after the first)", () => {
    const rows: string[] = [];
    for (const c of after.chars) {
      const budget = dailyTurnBudget(c, BASE, true);
      for (let d = 1; d < DAYS; d++) {
        const day = dayIndexOf(MON) + d;
        const main = phoneWindows(c, day).reduce((a, w) => (w.weight > a.weight ? w : a));
        const done = after.slots.filter((s) => s.username === c.username && s.day === day && s.t < main.start).length;
        if (done >= budget) rows.push(`${c.username} day ${d}: ${done}/${budget} before ${hourOf(main.start).toFixed(1)}h`);
      }
    }
    expect(rows).toEqual([]);
  });

  it("nobody goes over their allowance on any day", () => {
    const over: string[] = [];
    for (const c of after.chars) {
      const budget = dailyTurnBudget(c, BASE, true);
      for (let d = 0; d < DAYS; d++) {
        const n = after.slots.filter((s) => s.username === c.username && s.day === dayIndexOf(MON) + d).length;
        if (n > budget + 1) over.push(`${c.username} day ${d}: ${n}/${budget}`); // +1: the turn that tips it is planned before it is counted
      }
    }
    expect(over).toEqual([]);
  });

  it("the roster keeps a long tail: the loudest residents post far more than the quietest, and everyone still posts sometimes", () => {
    const per = after.chars.map((c) => after.slots.filter((s) => s.username === c.username).length).sort((a, b) => b - a);
    const oldPer = before.chars.map((c) => before.slots.filter((s) => s.username === c.username).length).sort((a, b) => b - a);
    const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
    // eslint-disable-next-line no-console
    console.log(`turns per resident over ${DAYS} days  before: top5 ${mean(oldPer.slice(0, 5)).toFixed(0)} bottom10 ${mean(oldPer.slice(-10)).toFixed(0)} mean ${mean(oldPer).toFixed(0)} | after: top5 ${mean(per.slice(0, 5)).toFixed(0)} bottom10 ${mean(per.slice(-10)).toFixed(0)} mean ${mean(per).toFixed(0)}`);
    expect(mean(per.slice(0, 5)) / Math.max(1, mean(per.slice(-10)))).toBeGreaterThan(2.5);
    expect(per[per.length - 1]).toBeGreaterThan(0);
    expect(mean(per)).toBeLessThanOrEqual(mean(oldPer) * 1.05); // the world does not get busier (and so does not cost more)
  });

  it("nothing is planned for the small hours while the resident sleeps (they would only be skipped)", () => {
    // slots exclude asleep times by construction in simulate(); here count how many planned times were asleep, as a share
    const db = blankDb();
    setting(db, "agents.dayRhythm", true);
    const rnd = lcg(9);
    setRng({ next: rnd });
    let asleep = 0, total = 0;
    for (const c of listAiCharacters(db)) {
      for (let k = 0; k < 40; k++) {
        const t = MON + 2 * DAY + Math.floor(rnd() * DAY);
        db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 1, running = 1`).run(t, t);
        const next = planNextTurnSim(db, c, (["soon", "a_few_hours", null] as const)[k % 3] as any, t);
        total++;
        if (availabilityAt(c, next) === "asleep") asleep++;
      }
    }
    db.close();
    expect(asleep / total).toBeLessThan(0.02);
  });
});

describe("planNextTurnSim with the day rhythm", () => {
  const T = MON + 3 * DAY + 10 * HOUR; // a Thursday, 10:00 UTC
  const setup = (db: DB, at = T) => db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 1, running = 1`).run(at, at);
  const fill = (db: DB, id: string, n: number, at: number) => {
    for (let i = 0; i < n; i++) db.prepare(`INSERT INTO agent_actions (id, job_id, char_id, action, status, reason, sim_time, created_real) VALUES (?,?,?,'post','executed','',?,?)`).run(`act_f_${id}_${i}`, `job_f_${id}_${i}`, id, at, at);
  };

  it("a spent day rolls to the first window of tomorrow (not 5-90 minutes after waking), whatever the hint", () => {
    const db = blankDb();
    const c = getCharacter(db, idOf(db, "roz_codes"))!;
    setting(db, "agents.dayRhythm", true);
    const budget = dailyTurnBudget(c, BASE, true);
    setup(db);
    fill(db, c.id, budget, T);
    for (const hint of ["soon", "a_few_hours", null] as const) {
      for (const u of [0.1, 0.5, 0.9]) {
        setRng({ next: () => u });
        const t = planNextTurnSim(db, c, hint as any, T);
        const day = dayIndexOf(T);
        expect(t, `${hint} ${u}`).toBeGreaterThanOrEqual(firstWindowStart(c, day + 1));
        expect(t).toBeLessThanOrEqual(firstWindowStart(c, day + 1) + 26 * MIN);
      }
    }
    db.close();
  });

  it("an allowance that was already used up when the feature first ran (more than the new, smaller one) does not break: tomorrow", () => {
    const db = blankDb();
    const c = getCharacter(db, idOf(db, "roz_codes"))!;
    setting(db, "agents.dayRhythm", true);
    setup(db);
    fill(db, c.id, 60, T);
    setRng({ next: () => 0.5 });
    const t = planNextTurnSim(db, c, "soon", T);
    expect(Number.isFinite(t)).toBe(true);
    expect(t).toBeGreaterThanOrEqual(firstWindowStart(c, dayIndexOf(T) + 1));
    db.close();
  });

  it("a day with allowance left is spread: with several turns already done and the evening ahead, 'soon' is not 20 minutes away", () => {
    const db = blankDb();
    const c = getCharacter(db, idOf(db, "roz_codes"))!;
    setting(db, "agents.dayRhythm", true);
    const budget = dailyTurnBudget(c, BASE, true);
    expect(budget).toBeGreaterThan(4);
    setup(db, MON + 3 * DAY + 8 * HOUR);
    const used = Math.min(budget - 1, allowedByNow(c, MON + 3 * DAY + 8 * HOUR, budget) + 2);
    fill(db, c.id, used, MON + 3 * DAY + 8 * HOUR);
    setRng({ next: () => 0.5 });
    const t = planNextTurnSim(db, c, "soon", MON + 3 * DAY + 8 * HOUR);
    expect(t - (MON + 3 * DAY + 8 * HOUR)).toBeGreaterThan(40 * MIN);
    db.close();
  });

  it("with the setting off, a spent day still rolls to 5-90 minutes after waking (the old behaviour)", () => {
    const db = blankDb();
    const c = getCharacter(db, idOf(db, "roz_codes"))!;
    setting(db, "agents.dayRhythm", false);
    setup(db);
    fill(db, c.id, dailyTurnBudget(c, BASE, false), T);
    setRng({ next: () => 0.5 });
    const t = planNextTurnSim(db, c, "soon", T);
    const wake = (dayIndexOf(T) + 1) * DAY + c.schedule.wake * HOUR;
    expect(t).toBeGreaterThanOrEqual(wake + 5 * MIN);
    expect(t).toBeLessThanOrEqual(wake + 90 * MIN);
    db.close();
  });

  it("a resident on a break is not planned inside the break", () => {
    const db = blankDb();
    const c = getCharacter(db, idOf(db, "roz_codes"))!;
    setting(db, "agents.dayRhythm", true);
    setup(db);
    const until = T + 30 * HOUR;
    db.prepare(`UPDATE character_state SET hiatus_until_sim = ? WHERE char_id = ?`).run(until, c.id);
    setRng({ next: () => 0.3 });
    expect(planNextTurnSim(db, c, "soon", T)).toBeGreaterThanOrEqual(until + 5 * MIN);
    db.close();
  });

  it("the monthly pace still multiplies own gaps, at its maximum too, and a longer gap is never shortened by the window logic", () => {
    const db = blankDb();
    const c = getCharacter(db, idOf(db, "roz_codes"))!;
    setting(db, "agents.dayRhythm", true);
    const at = MON + 3 * DAY + 18.5 * HOUR; // inside the evening, so the window logic leaves the plain gap alone
    setup(db, at);
    setRng({ next: () => 0.5 });
    const calm = planNextTurnSim(db, c, "a_few_hours", at) - at;
    setFlag(db, "pace.factor", "6");
    setFlag(db, "pace.at", String(at));
    resetPaceCacheForTests();
    setRng({ next: () => 0.5 });
    const slow = planNextTurnSim(db, c, "a_few_hours", at) - at;
    expect(slow).toBeGreaterThan(calm);
    expect(Number.isFinite(slow)).toBe(true);
    db.close();
  });

  it("a tiny allowance (1-2 turns a day) still plans one turn a day, in the evening", () => {
    const db = blankDb();
    const c = getCharacter(db, idOf(db, "roz_codes"))!;
    setting(db, "agents.dayRhythm", true);
    setting(db, "agents.turnsPerSimDay", 1);
    for (const u of [0.1, 0.5, 0.9]) {
      setup(db, T);
      setRng({ next: () => u });
      const t = planNextTurnSim(db, c, "soon", T);
      expect(t).toBeGreaterThanOrEqual(T);
      expect(t - T).toBeLessThan(2 * DAY);
    }
    db.close();
  });

  it("three skips in a row never plan within a minute of each other or of now (the skip loop must not come back)", () => {
    const db = blankDb();
    setting(db, "agents.dayRhythm", true);
    for (const username of ["roz_codes", "cap_isaksen", "medic_seoyeon"]) {
      const c = getCharacter(db, idOf(db, username))!;
      let t = MON + 4 * DAY + 3 * HOUR; // the small hours: most are asleep
      for (let skip = 1; skip <= 3; skip++) {
        setup(db, t);
        setRng({ next: () => 0.5 });
        const next = planNextTurnSim(db, c, null, t);
        expect(next - t, `${username} skip #${skip}`).toBeGreaterThan(MIN);
        t = next;
      }
    }
    db.close();
  });

  it("does not depend on the real hour: the same plan whatever the wall clock says", () => {
    const db = blankDb();
    const c = getCharacter(db, idOf(db, "roz_codes"))!;
    setting(db, "agents.dayRhythm", true);
    setup(db);
    const real = Date.now;
    const plans: number[] = [];
    try {
      for (const h of [3.5, 14.5, 23.5]) {
        Date.now = () => Date.UTC(2026, 10, 9, Math.floor(h), (h % 1) * 60);
        setRng({ next: () => 0.4 });
        plans.push(planNextTurnSim(db, c, "soon", T));
      }
    } finally { Date.now = real; }
    expect(new Set(plans).size).toBe(1);
    db.close();
  });
});
