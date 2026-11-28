import type { DB } from "../db";
import { tx } from "../db";
import { DAY, MIN } from "../clock";
import { getSettings } from "../settings";
import { addMemory } from "../world/memory";
import { ERRANDS, runsErrand, slotFor } from "./errands";
import { seeded } from "./layout";
import { freeBetween, townContext, whereIs, workPlaceOf } from "./whereabouts";
import { breadSellout } from "./causes";
import { hourOfDay } from "../clock";

const GERUND: Record<string, string> = { "picking up": "to pick up", getting: "to get", doing: "to do", sorting: "to sort", returning: "to return", buying: "to buy" };

/** "picking up bread" -> "to pick up bread", for "Went to the bakery to pick up bread, but it was shut". */
export function toInfinitive(label: string): string {
  const m = /^(picking up|getting|doing|sorting|returning|buying)\b/.exec(label);
  return m ? `${GERUND[m[1]]}${label.slice(m[1].length)}` : `for ${label}`;
}

/**
 * The other half of an errand (errands.ts decides when a resident is out for one; this notices that the slot has passed and keeps it).
 * Each finished errand is written down once (the primary key on `errands_done`), as one small, plainly worded memory, so "I got my hair cut
 * on Tuesday" is something the resident can remember. It only counts if the map really had them out on that errand at the time: a plan,
 * a break away or a shift change that took them elsewhere means it did not happen, and the next cycle will try again.
 */

const lastRun = new WeakMap<DB, number>();

export interface ErrandDone {
  charId: string;
  errand: string;
  day: number;
}

/** Settle the errands whose slot ended in the last day and a half. Cheap and idempotent. `every` is the least real time between runs. */
export function resolveErrands(db: DB, nowSim: number, nowReal: number, o: { every?: number } = {}): ErrandDone[] {
  const s = getSettings(db);
  if (!s["town.errands"]) return [];
  const gap = o.every ?? 60_000;
  const last = lastRun.get(db);
  if (gap > 0 && last !== undefined && nowReal - last < gap) return [];
  lastRun.set(db, nowReal);

  const ctx = townContext(db, nowSim);
  const today = Math.floor(nowSim / DAY);
  const done: ErrandDone[] = [];
  const insert = db.prepare(`INSERT INTO errands_done (char_id, errand, day) VALUES (?,?,?) ON CONFLICT DO NOTHING`);
  tx(db, () => {
    for (const c of ctx.chars) {
      if (c.isDormant || !ctx.homes.has(c.username)) continue;
      const work = workPlaceOf(c, ctx)?.id ?? null;
      for (const def of ERRANDS) {
        if (!runsErrand(c, def, work)) continue;
        for (let d = today - 1; d <= today; d++) {
          const slot = slotFor(c, def, d, (a, b) => freeBetween(c, a, b));
          if (!slot || slot.end > nowSim || nowSim - slot.end > 36 * 60 * MIN) continue;
          const day = Math.floor(slot.start / DAY);
          // it only happened if the map really had them there then
          const w = whereIs(c, slot.start + 5 * MIN, ctx);
          if (w.doing !== "out" || w.errand?.id !== def.id) continue;
          if (insert.run(c.id, def.id, day).changes === 0) continue;
          const place = ctx.places.get(def.place)?.name ?? def.place;
          const words = seeded(`errand-words:${c.id}:${def.id}:${day}`)();
          // the place was shut when they got there, or the bread had gone: that is what they remember
          const soldOut = def.id === "bread" && !w.shut && (() => {
            const at = breadSellout(ctx, day);
            return at !== null && slot.start >= at && hourOfDay(slot.start) < 13;
          })();
          const line = w.shut
            ? `Went to ${place} ${toInfinitive(def.label)}, but it was shut${w.shut.kind === "refit" ? " for a refit, with paper over the windows" : ""}. Came home without.`
            : soldOut
              ? `Went to ${place} for bread, but they had sold out by the time I got there. Had to make do.`
              : def.done[Math.floor(words * def.done.length)].replace("{place}", place);
          addMemory(db, { charId: c.id, kind: "episodic", content: line, importance: 2, valence: 0.05, intensity: 0.15, source: "witnessed", simTime: slot.end });
          done.push({ charId: c.id, errand: def.id, day });
        }
      }
    }
  });
  return done;
}

/** For the operator's overview: errands kept over the last two days, by kind. */
export function errandStats(db: DB, nowSim: number): { recent: Record<string, number>; total: number } {
  const rows = db.prepare(`SELECT errand, COUNT(*) AS n FROM errands_done WHERE day >= ? GROUP BY errand`).all(Math.floor(nowSim / DAY) - 1) as { errand: string; n: number }[];
  const recent: Record<string, number> = {};
  for (const r of rows) recent[r.errand] = r.n;
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM errands_done`).get() as { n: number }).n;
  return { recent, total };
}
