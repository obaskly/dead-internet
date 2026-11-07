import type { DB } from "../db";
import { firstName } from "@/lib/names";
import { happeningsAt } from "../town/happenings";
import { placeName, townContext, whereEveryone } from "../town/whereabouts";
import { getSettings } from "../settings";
import { addMemory } from "../world/memory";

/**
 * Something is going on at a place, and the people standing there remember it afterwards: once per happening and per resident, with the
 * people who were there too. No model calls; the feed spreads it on its own if anyone mentions it. Guarded by `life_log` UNIQUE(char_id, key).
 */
export function resolveHappeningMemories(db: DB, nowSim: number, nowReal: number): number {
  const s = getSettings(db);
  if (!s["town.happenings"]) return 0;
  const now = happeningsAt(nowSim);
  if (!now.length) return 0;
  const ctx = townContext(db, nowSim);
  const where = whereEveryone(ctx, nowSim);
  const insert = db.prepare(`INSERT OR IGNORE INTO life_log (char_id, key, kind, sim_time, data, created_real) VALUES (?,?,?,?,?,?)`);
  let written = 0;
  for (const h of now) {
    const here = ctx.chars.filter((c) => !c.isDormant && where.get(c.id)?.at === h.place && where.get(c.id)?.doing !== "asleep");
    for (const c of here) {
      if (!insert.run(c.id, `happening:${h.id}:${Math.floor(h.startSim / 60_000)}`, "event", h.startSim, "{}", nowReal).changes) continue;
      const others = here.filter((o) => o.id !== c.id).slice(0, 2).map((o) => firstName(o.name));
      const also = others.length ? ` ${others.join(" and ")} ${others.length > 1 ? "were" : "was"} there too.` : "";
      addMemory(db, { charId: c.id, kind: "episodic", content: `Something was going on at ${placeName(ctx, h.place)}: ${h.text}.${also}`, importance: 2.5, valence: 0.05, intensity: 0.25, source: "witnessed", simTime: nowSim });
      written++;
    }
  }
  return written;
}
