import type { DB } from "../db";
import { tx } from "../db";
import { DAY, HOUR } from "../clock";
import { firstName } from "@/lib/names";
import { settleEstate } from "../economy/resolve";
import { createGathering } from "../town/gatherings";
import { neighboursOf } from "../town/homes";
import { workGroups } from "../town/workmates";
import { townContext } from "../town/whereabouts";
import { listAiCharacters } from "../world/characters";
import { recordEvent } from "../world/events";
import { addMemory } from "../world/memory";
import type { Character } from "../world/types";

/**
 * A death in the town. The resident stops: they are marked dormant with a `died_sim`, their queued turns and open arrangements are
 * cancelled, nothing is deleted (everything they ever wrote stays). The people who knew them are told, as a memory, and grieve for a few
 * weeks; the town holds a funeral at the chapel three days later and a burial at the cemetery after it. Gentle and plain: no cause is
 * ever described beyond "after an illness". No model calls.
 */

const GRIEF_DAYS = [21, 45] as const;

/** Who knew them well enough to feel it: warm relationships, same street, same counter. Closest first, at most 12. */
export function mourners(db: DB, dead: Character): { id: string; close: number }[] {
  const score = new Map<string, number>();
  const bump = (id: string, v: number) => { if (id !== dead.id) score.set(id, Math.max(score.get(id) ?? 0, v)); };
  const rows = db
    .prepare(
      `SELECT other_id AS id, familiarity, affection, status FROM relationships
        WHERE char_id = ? AND (familiarity >= 0.35 OR affection >= 0.25 OR status IN ('friend','close_friend','family','partner'))`
    )
    .all(dead.id) as { id: string; familiarity: number; affection: number; status: string }[];
  for (const r of rows) bump(r.id, Math.min(1, r.familiarity * 0.6 + Math.max(0, r.affection) + (r.status === "close_friend" || r.status === "family" || r.status === "partner" ? 0.4 : 0)));
  const ctx = townContext(db);
  for (const n of neighboursOf(ctx.layout, dead.username).slice(0, 4)) { const o = ctx.byName.get(n.username); if (o) bump(o.id, 0.3); }
  for (const group of workGroups(ctx).values()) if (group.some((g) => g.id === dead.id)) for (const g of group.slice(0, 4)) bump(g.id, 0.3);
  const alive = new Set(listAiCharacters(db).filter((c) => !c.isDormant && !c.diedSim).map((c) => c.id));
  return [...score.entries()].filter(([id]) => alive.has(id)).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id, close]) => ({ id, close }));
}

function memoryFor(dead: Character, relation: "close" | "known"): string {
  const name = firstName(dead.name);
  return relation === "close"
    ? `${dead.name} died, after an illness. You heard it from somebody else and for a while could not take it in; you keep thinking of ordinary things ${name} said.`
    : `You heard that ${dead.name} had died, after an illness. You knew them to say hello to and it still sits oddly in the day.`;
}

/** Mark the resident dead and set everything in motion. Idempotent: a second call does nothing. */
export function die(db: DB, c: Character, diedSim: number, nowReal: number): void {
  tx(db, () => {
    const fresh = db.prepare(`UPDATE characters SET died_sim = ?, is_dormant = 1 WHERE id = ? AND died_sim IS NULL`).run(diedSim, c.id).changes;
    if (!fresh) return;
    db.prepare(`UPDATE jobs SET status = 'cancelled' WHERE char_id = ? AND status IN ('queued','leased')`).run(c.id);
    db.prepare(`UPDATE plans SET status = 'cancelled' WHERE (proposer_id = ? OR invitee_id = ?) AND status IN ('proposed','confirmed')`).run(c.id, c.id);
    db.prepare(`UPDATE character_state SET hiatus_until_sim = NULL WHERE char_id = ?`).run(c.id);
    settleEstate(db, c.id, diedSim);
    recordEvent(db, { kind: "world", actorId: c.id, summary: `${c.name} died, after an illness.`, significance: 8, simTime: diedSim, dedupeKey: `death:${c.id}` });

    const people = mourners(db, c);
    const insert = db.prepare(`INSERT OR IGNORE INTO life_log (char_id, key, kind, sim_time, data, created_real) VALUES (?,?,?,?,?,?)`);
    people.forEach(({ id, close }, i) => {
      const rel = close >= 0.5 ? "close" : "known";
      addMemory(db, { charId: id, kind: "episodic", content: memoryFor(c, rel), importance: rel === "close" ? 9 : 6, valence: -0.8, intensity: rel === "close" ? 0.9 : 0.5, source: "witnessed", simTime: diedSim, people: [c.id] });
      const days = GRIEF_DAYS[0] + Math.round((GRIEF_DAYS[1] - GRIEF_DAYS[0]) * Math.min(1, close));
      insert.run(id, `grief:${c.id}`, "grief", diedSim, JSON.stringify({ name: c.name, until: diedSim + days * DAY, close: rel }), nowReal);
      db.prepare(`UPDATE character_state SET mood = MAX(-1, MIN(1, mood - ?)), stress = MAX(0, MIN(1, stress + ?)), energy = MAX(0, MIN(1, energy - 0.1)) WHERE char_id = ?`).run(rel === "close" ? 0.35 : 0.15, rel === "close" ? 0.2 : 0.08, id);
      if (i < 3 && rel === "close") db.prepare(`UPDATE character_state SET baseline_mood = MAX(-1, baseline_mood - 0.04) WHERE char_id = ?`).run(id);
    });

    // the funeral at the chapel, three days on at eleven; the burial at the cemetery just after
    const day = Math.floor(diedSim / DAY) + 3;
    const guests = people.map((p) => p.id);
    createGathering(db, { kind: "funeral", place: "chapel", title: `${firstName(c.name)}'s funeral`, startSim: day * DAY + 11 * HOUR, endSim: day * DAY + 12 * HOUR + 30 * 60_000, ref: c.id, guests });
    createGathering(db, { kind: "funeral", place: "cemetery", title: `${firstName(c.name)}'s burial`, startSim: day * DAY + 12 * HOUR + 30 * 60_000, endSim: day * DAY + 13 * HOUR + 30 * 60_000, ref: `${c.id}:burial`, guests: guests.slice(0, 8) });
  });
}

/** The grief a resident is carrying today, as plain lines (closest losses first). */
export function griefLines(db: DB, charId: string, nowSim: number): string[] {
  const rows = db.prepare(`SELECT data FROM life_log WHERE char_id = ? AND kind = 'grief' ORDER BY sim_time DESC LIMIT 3`).all(charId) as { data: string }[];
  const out: string[] = [];
  for (const r of rows) {
    let d: { name?: string; until?: number; close?: string } = {};
    try { d = JSON.parse(r.data); } catch { continue; }
    if (!d.name || !d.until || nowSim > d.until) continue;
    out.push(d.close === "close" ? `You are grieving ${d.name}. Some days it is quiet and some days it catches you off guard.` : `${d.name}'s death is still on your mind now and then.`);
  }
  return out;
}
