import type { DB } from "../db";
import { tx } from "../db";
import { DAY, dayOfWeek, hourOfDay } from "../clock";
import type { BodyGender, TownCompanion } from "@/lib/town";
import { getSettings } from "../settings";
import { childLook, bodyLook } from "../town/look";
import { listAiCharacters } from "../world/characters";
import { recordEvent } from "../world/events";
import { addMemory } from "../world/memory";
import type { Character } from "../world/types";

/**
 * The children in residents' lives. They are not accounts and take no turns: a row in `kin` (name, sex, birth date) that the town draws
 * beside a parent who is out, and that a parent's sheet already mentions. A pregnancy is a `kin` row with a birth date in the future; on
 * the day it comes, the baby is born, the parent gets a memory and the town a quiet public note. No model calls.
 */

export interface KinRow {
  id: string;
  parent_id: string;
  name: string;
  gender: "f" | "m" | "n";
  born_sim: number;
  weekends: number;
  source: string;
  announced: number;
}

export const ageOf = (k: KinRow, nowSim: number) => (nowSim - k.born_sim) / (365.25 * DAY);

export function kinOf(db: DB, parentId: string): KinRow[] {
  return db.prepare(`SELECT * FROM kin WHERE parent_id = ? ORDER BY born_sim`).all(parentId) as KinRow[];
}

/** Say an age the way a parent would: "eight months", "two", "twelve". */
export function ageWords(years: number): string {
  if (years < 1) {
    const m = Math.max(1, Math.round(years * 12));
    return m === 1 ? "one month" : `${m} months`;
  }
  return String(Math.floor(years));
}

/** School runs Monday to Friday, 08:30 to 15:00 (UTC, like everything else here). */
function atSchool(nowSim: number, years: number): boolean {
  if (years < 4.5 || years >= 18) return false;
  const dow = dayOfWeek(nowSim);
  const h = hourOfDay(nowSim);
  return dow >= 1 && dow <= 5 && h >= 8.5 && h < 15;
}

function inBed(nowSim: number, years: number): boolean {
  const h = hourOfDay(nowSim);
  return years < 12 ? h >= 20 || h < 7 : h >= 22.5 || h < 7;
}

/** Which of a parent's children are with them right now (the parent is out, in the open, it is not school, bed or a weekend-only absence). */
export function withParent(kids: KinRow[], nowSim: number): KinRow[] {
  const dow = dayOfWeek(nowSim);
  return kids.filter((k) => {
    const y = ageOf(k, nowSim);
    if (y < 0 || y >= 17) return false; // not born yet / grown
    if (k.weekends && dow !== 0 && dow !== 6) return false;
    if (y >= 11 && !k.weekends && Math.abs(Math.sin(k.born_sim)) < 0.5) return false; // the older ones are often off with friends
    return !atSchool(nowSim, y) && !inBed(nowSim, y);
  });
}

export function companionFor(k: KinRow, parent: Character, nowSim: number): TownCompanion {
  const years = ageOf(k, nowSim);
  const pl = bodyLook(parent.avatarSeed || parent.id, parent.age, parent.identity.pronouns);
  return { key: k.id, parent: parent.username, name: k.name, look: childLook(k.id, years, k.gender as BodyGender, pl.skin, pl.hair), carried: years < 3 };
}

// ---------------------------------------------------------------------------------------------------------------------------------

/** The day a baby arrives: the parent is told, and the town reads a quiet line. Returns how many were born. */
export function resolveKin(db: DB, nowSim: number): number {
  if (!getSettings(db)["life.enabled"]) return 0;
  const due = db.prepare(`SELECT * FROM kin WHERE announced = 0 AND source LIKE 'pregnancy%' AND born_sim <= ?`).all(nowSim) as KinRow[];
  let n = 0;
  tx(db, () => {
    for (const k of due) {
      const parent = listAiCharacters(db).find((c) => c.id === k.parent_id);
      db.prepare(`UPDATE kin SET announced = 1 WHERE id = ?`).run(k.id);
      if (!parent || parent.isDormant || parent.diedSim) continue;
      const partner = k.source.split(":")[1] ?? "your partner";
      const girl = k.gender === "f";
      addMemory(db, { charId: parent.id, kind: "episodic", content: `${partner} gave birth to a ${girl ? "daughter" : "son"}. You named ${girl ? "her" : "him"} ${k.name}. You have never felt anything quite like it, and you were awake for two days.`, importance: 10, valence: 0.95, intensity: 1, source: "witnessed", simTime: k.born_sim });
      db.prepare(`UPDATE character_state SET mood = MAX(-1, MIN(1, mood + 0.4)), energy = MAX(0, MIN(1, energy - 0.2)), stress = MAX(0, MIN(1, stress + 0.1)) WHERE char_id = ?`).run(parent.id);
      recordEvent(db, { kind: "world", actorId: parent.id, summary: `${parent.name} became a parent: a baby ${girl ? "girl" : "boy"}, ${k.name}.`, significance: 7, simTime: k.born_sim, dedupeKey: `birth:${k.id}` });
      n++;
    }
  });
  return n;
}

/** What a parent knows about their children and the baby on the way, as plain facts. */
export function kinLines(db: DB, c: Character, nowSim: number): string[] {
  if (c.isDormant || c.diedSim) return [];
  const out: string[] = [];
  for (const k of kinOf(db, c.id)) {
    const y = ageOf(k, nowSim);
    if (k.source.startsWith("pregnancy")) {
      if (y < 0) {
        const weeks = Math.ceil((k.born_sim - nowSim) / (7 * DAY));
        const partner = k.source.split(":")[1] ?? "your partner";
        if (weeks <= 9) out.push(weeks <= 1 ? `${partner}'s baby is due any day now.` : `${partner}'s baby is due in about ${weeks} weeks.`);
      } else if (y < 0.5) out.push(`${k.name} is ${ageWords(y)} old, and sleep is in short supply at home.`);
    } else if (y < 1) {
      out.push(`${k.name}, your baby, is ${ageWords(y)} old and still keeps the household's hours.`);
    }
  }
  return out.slice(0, 2);
}
