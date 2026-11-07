import type { DB } from "../db";
import { tx } from "../db";
import { DAY, HOUR } from "../clock";
import { getSettings } from "../settings";
import { seeded } from "../town/layout";
import { listAiCharacters } from "../world/characters";
import { addMemory } from "../world/memory";
import type { Character } from "../world/types";
import { die } from "./death";

/**
 * Colds, bruises and, rarely, something serious. Everything is rolled from the date and the resident (seeded), written once (`ailments` has
 * UNIQUE(char_id, key)), and said to the resident afterwards as plain facts. A serious illness is rolled WITH its outcome at the start:
 * a hospital stay, then either a slow recovery or a decline that ends in a death. Deaths are gated (setting, a gap between them, a few
 * protected residents). No model calls.
 */

export type AilmentKind = "cold" | "flu" | "injury" | "serious";

const PER_DAY = { cold: 0.012, flu: 0.0035, injury: 0.002 };

/** Chance per day of something serious, by age. */
export function seriousChance(age: number): number {
  return age < 40 ? 0.0001 : age < 55 ? 0.0003 : age < 65 ? 0.0007 : age < 75 ? 0.0017 : 0.0035;
}
/** Chance that a serious illness ends a life, by age. */
export function fatalShare(age: number): number {
  return age >= 65 ? 0.35 : age >= 55 ? 0.15 : 0.04;
}

/** Residents the town keeps alive: their stories are still being told, or somebody is counting on them. */
export const PROTECTED = new Set(["hollis_notices", "leila_h"]);

export function isProtected(db: DB, c: Character, nowSim: number): boolean {
  if (PROTECTED.has(c.username)) return true;
  const wild = (c.identity as { wild?: { kind?: string } }).wild;
  if (wild?.kind === "bot-spotter") return true;
  // somebody with a wedding ahead, or a baby in the house
  const wedding = db.prepare(`SELECT 1 FROM gatherings g JOIN gathering_guests gg ON gg.gathering_id = g.id WHERE gg.char_id = ? AND g.kind = 'wedding' AND g.end_sim > ? LIMIT 1`).get(c.id, nowSim);
  if (wedding) return true;
  const baby = db.prepare(`SELECT 1 FROM kin WHERE parent_id = ? AND born_sim > ? LIMIT 1`).get(c.id, nowSim - 3 * 365 * DAY);
  return !!baby;
}

interface Text {
  start: string;
  now: string;
  over: string;
  mood: number;
  energy: number;
  stress: number;
  days: [number, number];
}

const TEXT: Record<Exclude<AilmentKind, "serious">, Text> = {
  cold: { start: "You came down with a cold: a heavy head, a sore throat, and no appetite for much.", now: "You have a cold and feel run-down, the kind where everything takes more effort than it should.", over: "The cold has finally let go and you feel like yourself again.", mood: -0.05, energy: -0.2, stress: 0.02, days: [3, 6] },
  flu: { start: "You went down with the flu: aches everywhere, a fever, and most of a day in bed.", now: "You are getting over the flu and still wiped out; stairs are an effort.", over: "The flu is behind you and your strength is coming back.", mood: -0.1, energy: -0.35, stress: 0.05, days: [5, 9] },
  injury: { start: "You hurt yourself, a twisted ankle or a bad knock, and moving about hurts.", now: "Your injury is still sore and you are moving carefully.", over: "The injury has healed and you have stopped thinking about it.", mood: -0.05, energy: -0.1, stress: 0.03, days: [6, 14] },
};

function careful(n: number) {
  return Math.round(n);
}

/** Write one ailment, once. Returns true when it is new. */
function start(db: DB, c: Character, key: string, kind: AilmentKind, startSim: number, endSim: number, serious: boolean, outcome: "recovers" | "dies"): boolean {
  const r = db.prepare(`INSERT OR IGNORE INTO ailments (char_id, key, kind, serious, start_sim, end_sim, outcome) VALUES (?,?,?,?,?,?,?)`).run(c.id, key, kind, serious ? 1 : 0, startSim, endSim, outcome);
  return r.changes > 0;
}

const ongoing = (db: DB, charId: string) => !!db.prepare(`SELECT 1 FROM ailments WHERE char_id = ? AND status = 'ongoing' LIMIT 1`).get(charId);

function lastDeath(db: DB): number {
  return (db.prepare(`SELECT COALESCE(MAX(died_sim), 0) AS d FROM characters`).get() as { d: number }).d;
}
function dyingSoon(db: DB): boolean {
  return !!db.prepare(`SELECT 1 FROM ailments WHERE status = 'ongoing' AND outcome = 'dies' LIMIT 1`).get();
}

/** Look at every living resident: new ailments, ones that have run their course, and the end of a serious one. Returns how many things changed. */
export function resolveHealth(db: DB, nowSim: number, nowReal: number): number {
  const s = getSettings(db);
  if (!s["health.enabled"]) return 0;
  const today = Math.floor(nowSim / DAY);
  const bump = db.prepare(`UPDATE character_state SET mood = MAX(-1, MIN(1, mood + ?)), energy = MAX(0, MIN(1, energy + ?)), stress = MAX(0, MIN(1, stress + ?)) WHERE char_id = ?`);
  let changed = 0;
  tx(db, () => {
    for (const c of listAiCharacters(db)) {
      if (c.isDormant || c.diedSim) continue;

      // a serious illness (or an ordinary one) that has run its course
      const open = db.prepare(`SELECT * FROM ailments WHERE char_id = ? AND status = 'ongoing' AND end_sim <= ?`).all(c.id, nowSim) as { seq: number; kind: AilmentKind; serious: number; outcome: string; end_sim: number }[];
      for (const a of open) {
        changed++;
        if (a.outcome === "dies") {
          db.prepare(`UPDATE ailments SET status = 'died' WHERE seq = ?`).run(a.seq);
          die(db, c, a.end_sim, nowReal);
          break;
        }
        db.prepare(`UPDATE ailments SET status = 'recovered' WHERE seq = ?`).run(a.seq);
        const text = a.kind === "serious" ? "You are over the worst of it. The doctors say the illness is behind you, and you are slowly getting your strength back." : TEXT[a.kind as Exclude<AilmentKind, "serious">].over;
        addMemory(db, { charId: c.id, kind: "episodic", content: text, importance: a.kind === "serious" ? 6 : 2, valence: 0.5, intensity: 0.3, source: "witnessed", simTime: a.end_sim });
        if (a.kind === "serious") bump.run(0.2, 0.1, -0.1, c.id);
      }
      if (c.diedSim) continue;
      if (ongoing(db, c.id)) continue;

      for (let d = today - 1; d <= today; d++) {
        const r = seeded(`ail:${c.id}:${d}`);
        const hour = 6 + r() * 14;
        const startSim = d * DAY + Math.floor(hour * 4) * (DAY / 96);
        if (startSim > nowSim) continue;
        const roll = r();
        const serious = r() < seriousChance(c.age);
        if (serious) {
          // the outcome is decided now, and a fatal one needs room: deaths are allowed only when nothing protects this resident
          let outcome: "recovers" | "dies" = r() < fatalShare(c.age) ? "dies" : "recovers";
          if (outcome === "dies") {
            const gap = s["health.minDaysBetweenDeaths"] * DAY;
            if (!s["health.deaths"] || isProtected(db, c, nowSim) || nowSim - lastDeath(db) < gap || dyingSoon(db)) outcome = "recovers";
          }
          const stay = (3 + Math.floor(r() * 3)) * DAY;
          const lasts = outcome === "dies" ? (10 + Math.floor(r() * 12)) * DAY : (14 + Math.floor(r() * 26)) * DAY;
          if (!start(db, c, `serious:${d}`, "serious", startSim, startSim + lasts, true, outcome)) continue;
          // admitted: away from the town until they are out (for the last illness, until the end)
          const hospitalUntil = outcome === "dies" ? startSim + lasts : startSim + stay;
          db.prepare(`UPDATE character_state SET hiatus_until_sim = MAX(COALESCE(hiatus_until_sim, 0), ?) WHERE char_id = ?`).run(hospitalUntil, c.id);
          addMemory(db, { charId: c.id, kind: "episodic", content: "You were taken into hospital. It happened fast, and for a few days you were frightened in a way you had not been before.", importance: 8, valence: -0.8, intensity: 0.7, source: "witnessed", simTime: startSim });
          bump.run(-0.25, -0.3, 0.3, c.id);
          changed++;
          break;
        }
        const kind: Exclude<AilmentKind, "serious"> | null = roll < PER_DAY.injury ? "injury" : roll < PER_DAY.injury + PER_DAY.flu ? "flu" : roll < PER_DAY.injury + PER_DAY.flu + PER_DAY.cold ? "cold" : null;
        if (!kind) continue;
        const t = TEXT[kind];
        const days = t.days[0] + Math.floor(r() * (t.days[1] - t.days[0] + 1));
        if (!start(db, c, `${kind}:${d}`, kind, startSim, startSim + days * DAY, false, "recovers")) continue;
        addMemory(db, { charId: c.id, kind: "episodic", content: t.start, importance: 2.5, valence: -0.3, intensity: 0.3, source: "witnessed", simTime: startSim });
        if (nowSim - startSim <= 12 * HOUR) bump.run(t.mood, t.energy, t.stress, c.id);
        changed++;
        break;
      }
    }
  });
  return careful(changed);
}

/** The line a resident is told about their body today, if they are unwell. */
export function healthLines(db: DB, c: Character, nowSim: number): string[] {
  if (!getSettings(db)["health.enabled"] || c.isDormant || c.diedSim) return [];
  const a = db.prepare(`SELECT kind, serious, start_sim AS startSim FROM ailments WHERE char_id = ? AND status = 'ongoing' ORDER BY seq DESC LIMIT 1`).get(c.id) as { kind: AilmentKind; serious: number; startSim: number } | undefined;
  if (!a) return [];
  if (a.kind === "serious") {
    const days = Math.floor((nowSim - a.startSim) / DAY);
    return [days < 5 ? "You have just been very ill and have only recently come home from hospital; you are weak and the doctors want you to take it slowly." : "You are still recovering from a serious illness; some days are better than others, and you tire easily."];
  }
  return [TEXT[a.kind].now];
}

/** For the operator's overview. Never public. */
export function healthStats(db: DB, nowSim: number): { unwell: number; serious: number; dying: number; deaths: number; lastDeathDaysAgo: number | null } {
  const n = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;
  const last = lastDeath(db);
  return {
    unwell: n(`SELECT COUNT(DISTINCT char_id) AS n FROM ailments WHERE status = 'ongoing'`),
    serious: n(`SELECT COUNT(*) AS n FROM ailments WHERE status = 'ongoing' AND serious = 1`),
    dying: n(`SELECT COUNT(*) AS n FROM ailments WHERE status = 'ongoing' AND outcome = 'dies'`),
    deaths: n(`SELECT COUNT(*) AS n FROM characters WHERE died_sim IS NOT NULL`),
    lastDeathDaysAgo: last ? Math.floor((nowSim - last) / DAY) : null,
  };
}
