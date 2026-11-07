import type { DB } from "../db";
import { tx } from "../db";
import { DAY, HOUR, dayOfWeek, startOfSimDay } from "../clock";
import { getSettings } from "../settings";
import { seeded } from "../town/layout";
import { listAiCharacters } from "../world/characters";
import { addMemory } from "../world/memory";
import type { Character } from "../world/types";
import { arcsNow } from "./arcs";
import { bodyFacts, lingeringFacts } from "./body";
import { calendarFacts } from "./calendar";
import { eventOnDay } from "./events";
import { resolveHappeningMemories } from "./happenings";
import { rainExposure, weatherFacts } from "./weather";
import { hasBoss, hasParents, isAdult, isEmployed, parentWord, siblingWord } from "./profile";

/**
 * Turns what happens to a resident into memory and into how they feel, once. The facts themselves are pure functions of the date
 * (events.ts, arcs.ts, body.ts, calendar.ts); this is where each one is written down ONCE: `life_log` has UNIQUE(char_id, key), so running
 * the resolver again, or from two places, writes nothing twice. No model calls.
 */

export interface LifeItem {
  key: string;
  kind: "event" | "arc" | "body" | "calendar" | "work" | "trip";
  startSim: number;
  memory?: string;
  importance?: number;
  valence?: number;
  mood?: number;
  energy?: number;
  stress?: number;
}

/** Deltas only count while they are fresh; an old incident just becomes a memory. */
const FRESH_MS = 12 * HOUR;

// ---------------------------------------------------------------------------------------------------------------------------------
// trips: now and then somebody is simply away for a day or three (uses the same break the residents' own turns can start)

interface Trip {
  startSim: number;
  endSim: number;
  going: string;
  back: string;
  day: number;
}

export function tripOnDay(c: Character, day: number): Trip | null {
  if (!isAdult(c) || c.age < 20) return null;
  const rnd = seeded(`life-trip:${c.id}:${day}`);
  if (rnd() >= 0.006) return null;
  const nights = 1 + Math.floor(rnd() * 3);
  const startHour = 6 + rnd() * 4;
  const reasons: { going: string; back: string }[] = [];
  if (hasParents(c)) reasons.push({ going: `visiting ${parentWord(c)}`, back: `your time with ${parentWord(c)}` });
  const sib = siblingWord(c);
  if (sib) reasons.push({ going: `staying with your ${sib}`, back: `your stay with your ${sib}` });
  if (isEmployed(c)) reasons.push({ going: "a work trip to another city", back: "the work trip" });
  reasons.push({ going: "a friend's wedding in another city", back: "the wedding" });
  reasons.push({ going: "a short break somewhere quiet", back: "your short break" });
  const r = reasons[Math.floor(rnd() * reasons.length) % reasons.length];
  const startSim = day * DAY + Math.floor(startHour * 4) * (DAY / 96);
  return { startSim, endSim: startSim + nights * DAY, going: r.going, back: r.back, day };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// skipped work: online all through the working day

function workWindow(c: Character, day: number): [number, number] | null {
  const s = c.schedule;
  if (s.workStart === null || s.workEnd === null || s.workEnd <= s.workStart) return null;
  if (!s.workDays.includes(dayOfWeek(day * DAY))) return null;
  return [day * DAY + s.workStart * HOUR, day * DAY + s.workEnd * HOUR];
}

/** Posts in a working day needed before it counts as having spent the day online. */
export const SKIPPED_WORK_POSTS = 5;

function skippedWork(db: DB, c: Character, day: number): LifeItem | null {
  if (!hasBoss(c)) return null;
  const win = workWindow(c, day);
  if (!win) return null;
  const n = (db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE author_id = ? AND source = 'agent' AND sim_time >= ? AND sim_time < ?`).get(c.id, win[0], win[1]) as { n: number }).n;
  if (n < SKIPPED_WORK_POSTS) return null;
  if (seeded(`life-boss:${c.id}:${day}`)() >= 0.5) return null; // not every absence is noticed
  const week = Math.floor(day / 7);
  return {
    key: `skipwork:${week}`, kind: "work", startSim: (day + 1) * DAY + 9 * HOUR,
    memory: "Your manager asked where you had got to yesterday afternoon, and you did not have a good answer.",
    importance: 5, valence: -0.4, stress: 0.1, mood: -0.05,
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------

function itemsFor(db: DB, c: Character, nowSim: number): LifeItem[] {
  const out: LifeItem[] = [];
  const today = Math.floor(nowSim / DAY);

  for (let d = today - 2; d <= today; d++) {
    const ev = eventOnDay(c, d);
    if (!ev || ev.startSim > nowSim) continue;
    out.push({
      key: ev.key, kind: "event", startSim: ev.startSim, memory: ev.event.memory(c, ev.variant),
      importance: ev.event.weight ?? 3.5, valence: Math.max(-1, Math.min(1, (ev.event.mood ?? 0) * 4)),
      mood: ev.event.mood, energy: ev.event.energy, stress: ev.event.stress,
    });
  }
  for (const a of arcsNow(c, nowSim)) {
    out.push({ key: a.key, kind: "arc", startSim: startOfSimDay(nowSim), memory: a.text.memory, importance: 3.5, valence: (a.text.mood ?? 0) * 4, mood: a.text.mood, stress: a.text.stress });
  }
  for (const b of [...bodyFacts(c, nowSim), ...lingeringFacts(db, c, nowSim)]) {
    out.push({ key: b.key, kind: "body", startSim: startOfSimDay(nowSim), memory: b.memory, importance: 2.5, valence: (b.mood ?? 0) * 4, mood: b.mood, energy: b.energy, stress: b.stress });
  }
  for (const f of calendarFacts(c, nowSim)) {
    out.push({ key: f.key, kind: "calendar", startSim: startOfSimDay(nowSim), memory: f.memory, importance: f.key.startsWith("birthday:") ? 5 : 2.5, valence: (f.mood ?? 0) * 4, mood: f.mood, stress: f.stress });
  }
  for (const f of [...weatherFacts(c, nowSim), rainExposure(db, c, nowSim)]) {
    if (!f) continue;
    out.push({ key: f.key, kind: "body", startSim: nowSim, memory: f.memory, importance: 2, valence: (f.mood ?? 0) * 4, mood: f.mood, energy: f.energy, stress: f.stress });
  }
  const sw = skippedWork(db, c, today - 1);
  if (sw && sw.startSim <= nowSim) out.push(sw);
  return out;
}

/** Look at every living resident, write down what has newly happened to them. Returns how many things were written. */
export function resolveLife(db: DB, nowSim: number, nowReal: number): number {
  if (!getSettings(db)["life.enabled"]) return 0;
  const insert = db.prepare(`INSERT OR IGNORE INTO life_log (char_id, key, kind, sim_time, data, created_real) VALUES (?,?,?,?,?,?)`);
  const hiatusOf = db.prepare(`SELECT hiatus_until_sim AS h FROM character_state WHERE char_id = ?`);
  const bump = db.prepare(
    `UPDATE character_state SET mood = MAX(-1, MIN(1, mood + ?)), energy = MAX(0, MIN(1, energy + ?)), stress = MAX(0, MIN(1, stress + ?)) WHERE char_id = ?`
  );
  const planBusy = db.prepare(`SELECT 1 FROM plans WHERE (proposer_id = ? OR invitee_id = ?) AND status IN ('proposed','confirmed') AND start_sim >= ? AND start_sim <= ? LIMIT 1`);
  const today = Math.floor(nowSim / DAY);
  let written = 0;

  tx(db, () => {
    for (const c of listAiCharacters(db)) {
      if (c.isDormant) continue;
      const away = ((hiatusOf.get(c.id) as { h: number | null } | undefined)?.h ?? 0) > nowSim;

      // coming home from a trip
      for (let d = today - 4; d <= today; d++) {
        const t = tripOnDay(c, d);
        if (!t || nowSim < t.endSim) continue;
        const began = db.prepare(`SELECT 1 FROM life_log WHERE char_id = ? AND key = ?`).get(c.id, `trip:${d}`);
        if (!began) continue;
        if (insert.run(c.id, `trip-back:${d}`, "trip_back", t.endSim, "{}", nowReal).changes) {
          addMemory(db, { charId: c.id, kind: "episodic", content: `You got back from ${t.back} and the place felt a little different for having been away.`, importance: 3.5, valence: 0.2, intensity: 0.3, source: "witnessed", simTime: t.endSim });
          written++;
        }
      }

      if (away) continue; // somebody away does not have a day at home

      // setting off on a trip (never over an arrangement they have made, and never while already away)
      for (let d = today - 1; d <= today; d++) {
        const t = tripOnDay(c, d);
        if (!t || t.startSim > nowSim || nowSim >= t.endSim) continue;
        if (planBusy.get(c.id, c.id, t.startSim - HOUR, t.endSim)) continue;
        const nights = Math.round((t.endSim - t.startSim) / DAY);
        const data = JSON.stringify({ endSim: t.endSim, going: t.going });
        if (insert.run(c.id, `trip:${d}`, "trip", t.startSim, data, nowReal).changes) {
          db.prepare(`UPDATE character_state SET hiatus_until_sim = ? WHERE char_id = ?`).run(t.endSim, c.id);
          addMemory(db, { charId: c.id, kind: "episodic", content: `You are away for ${nights === 1 ? "a night" : `${nights} nights`}: ${t.going}.`, importance: 4, valence: 0.2, intensity: 0.3, source: "witnessed", simTime: t.startSim });
          written++;
        }
        break;
      }

      for (const it of itemsFor(db, c, nowSim)) {
        const data = JSON.stringify({ mood: it.mood ?? 0, energy: it.energy ?? 0, stress: it.stress ?? 0 });
        if (!insert.run(c.id, it.key, it.kind, it.startSim, data, nowReal).changes) continue;
        written++;
        if (it.memory) {
          addMemory(db, { charId: c.id, kind: "episodic", content: it.memory, importance: it.importance ?? 3, valence: Math.max(-1, Math.min(1, it.valence ?? 0)), intensity: 0.3, source: "witnessed", simTime: it.startSim });
        }
        if (nowSim - it.startSim <= FRESH_MS && (it.mood || it.energy || it.stress)) bump.run(it.mood ?? 0, it.energy ?? 0, it.stress ?? 0, c.id);
      }
    }
  });
  written += tx(db, () => resolveHappeningMemories(db, nowSim, nowReal));
  return written;
}

/** For the operator's overview. Never public. */
export function lifeStats(db: DB, nowSim: number): { eventsToday: number; activeArcs: number; away: number; workNotices7d: number; total: number } {
  const count = (sql: string, ...args: unknown[]) => (db.prepare(sql).get(...args) as { n: number }).n;
  const eventsToday = count(`SELECT COUNT(*) AS n FROM life_log WHERE kind = 'event' AND sim_time >= ?`, startOfSimDay(nowSim));
  const away = count(`SELECT COUNT(*) AS n FROM character_state WHERE hiatus_until_sim > ?`, nowSim);
  const workNotices7d = count(`SELECT COUNT(*) AS n FROM life_log WHERE kind = 'work' AND sim_time >= ?`, nowSim - 7 * DAY);
  const total = count(`SELECT COUNT(*) AS n FROM life_log`);
  let activeArcs = 0;
  for (const c of listAiCharacters(db)) if (!c.isDormant) activeArcs += arcsNow(c, nowSim).length;
  return { eventsToday, activeArcs, away, workNotices7d, total };
}
