import type { DB } from "../db";
import { tx } from "../db";
import { DAY, MIN } from "../clock";
import { addMemory } from "../world/memory";
import { newId } from "../util/ids";

/**
 * Gatherings: a funeral at the chapel and the burial after it, a wedding and its reception. A gathering has a place, a time and a list of
 * guests; for those hours `whereIs` puts every guest there (it beats work and habit, like a plan), and the map and the resident's own sense
 * of where they are agree. Afterwards each guest gets one memory of having been. No model calls.
 */

export interface GatheringRow {
  id: string;
  kind: "funeral" | "wedding" | "reception";
  place: string;
  title: string;
  start_sim: number;
  end_sim: number;
  ref: string;
  noted: number;
}

/** What `whereIs` needs: where a guest is expected, until when. */
export interface GatheringStint {
  id: string;
  kind: GatheringRow["kind"];
  place: string;
  title: string;
  startSim: number;
  endSim: number;
}

/** Guests start walking over a little before the hour. */
const EARLY = 20 * MIN;

export function loadGatherings(db: DB, now: number): Map<string, GatheringStint> {
  const rows = db
    .prepare(
      `SELECT g.id, g.kind, g.place, g.title, g.start_sim AS startSim, g.end_sim AS endSim, gg.char_id AS charId
         FROM gatherings g JOIN gathering_guests gg ON gg.gathering_id = g.id
        WHERE g.start_sim - ? <= ? AND g.end_sim > ?
        ORDER BY g.start_sim`
    )
    .all(EARLY, now, now) as (GatheringStint & { charId: string })[];
  const out = new Map<string, GatheringStint>();
  for (const r of rows) if (!out.has(r.charId)) out.set(r.charId, r);
  return out;
}

export function createGathering(db: DB, g: { kind: GatheringRow["kind"]; place: string; title: string; startSim: number; endSim: number; ref: string; guests: string[] }): string | null {
  return tx(db, () => {
    const id = newId("gth");
    const r = db.prepare(`INSERT OR IGNORE INTO gatherings (id, kind, place, title, start_sim, end_sim, ref) VALUES (?,?,?,?,?,?,?)`).run(id, g.kind, g.place, g.title, g.startSim, g.endSim, g.ref);
    if (!r.changes) return null;
    const add = db.prepare(`INSERT OR IGNORE INTO gathering_guests (gathering_id, char_id) VALUES (?, ?)`);
    for (const c of new Set(g.guests)) add.run(id, c);
    return id;
  });
}

const MEMORY: Record<GatheringRow["kind"], (title: string) => { text: string; valence: number; importance: number }> = {
  funeral: (t) => ({ text: `You were at ${t}. People spoke quietly, a few told stories, and it was strange to be among so many who had known them.`, valence: -0.5, importance: 6 }),
  wedding: (t) => ({ text: `You were at ${t}. There was a good deal of laughing, somebody cried, and the chapel was warm with people.`, valence: 0.7, importance: 5.5 }),
  reception: (t) => ({ text: `You stayed on for ${t}: food, speeches, a lot of people talking over each other, and the happy couple going round every table.`, valence: 0.7, importance: 4.5 }),
};

/** When a gathering is over, each guest who is still with us gets one memory of it. Returns how many were written. */
export function resolveGatherings(db: DB, nowSim: number): number {
  const due = db.prepare(`SELECT * FROM gatherings WHERE noted = 0 AND end_sim <= ? ORDER BY end_sim`).all(nowSim) as GatheringRow[];
  let n = 0;
  tx(db, () => {
    for (const g of due) {
      const guests = db
        .prepare(`SELECT gg.char_id AS id FROM gathering_guests gg JOIN characters c ON c.id = gg.char_id WHERE gg.gathering_id = ? AND c.died_sim IS NULL`)
        .all(g.id) as { id: string }[];
      const m = MEMORY[g.kind](g.title);
      const bump = db.prepare(`UPDATE character_state SET mood = MAX(-1, MIN(1, mood + ?)), stress = MAX(0, MIN(1, stress + ?)) WHERE char_id = ?`);
      for (const { id } of guests) {
        if (nowSim - g.end_sim > 2 * DAY) continue; // missed by a long way (the worker was off): no memory of an old day
        addMemory(db, { charId: id, kind: "episodic", content: m.text, importance: m.importance, valence: m.valence, intensity: 0.5, source: "witnessed", simTime: g.end_sim, people: guests.map((x) => x.id).filter((x) => x !== id).slice(0, 6) });
        bump.run(g.kind === "funeral" ? -0.06 : 0.1, g.kind === "funeral" ? 0.04 : -0.03, id);
        n++;
      }
      db.prepare(`UPDATE gatherings SET noted = 1 WHERE id = ?`).run(g.id);
    }
  });
  return n;
}
