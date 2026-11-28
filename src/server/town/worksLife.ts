import type { DB } from "../db";
import { tx } from "../db";
import { DAY } from "../clock";
import { doorPoint } from "@/lib/town";
import { FESTIVE_SQUARE, festiveSeason, hash01 } from "@/lib/townSeason";
import { aboutDollars, balance, transfer, WORLD } from "../economy/money";
import { ownsHome, rents } from "../life/profile";
import { getSettings } from "../settings";
import { addMemory } from "../world/memory";
import type { Character } from "../world/types";
import { seeded } from "./geometry";
import { besideRoad, colourName, homesBeside, homesNearTree, placesNearTree, reopensWord, type Work } from "./works";
import { placeName, regularsOf, townContext, workPlaceOf, type TownContext } from "./whereabouts";

/**
 * The other half of the town's works: the people they touch are told, once, in a plain memory. Somebody whose house is beside the dug-up
 * road, whoever works at or keeps going to a shop shut for a refit, the owner of the house the painters are on (who pays for it, if it is
 * theirs), the people who live by a tree that came down. And everyone hears when the Christmas lights go up. Each is written once
 * (`life_log` UNIQUE(char_id, key)); news that is days old by the time the worker runs (it was off) is left unwritten.
 */

/** News is only written while it is fresh. */
const FRESH_START = 4 * DAY;
const FRESH_END = 2 * DAY;

const lastRun = new WeakMap<DB, number>();

interface Note {
  c: Character;
  key: string;
  text: string;
  at: number;
  valence: number;
  importance: number;
}

function living(ctx: TownContext, now: number): Character[] {
  return ctx.chars.filter((c) => !c.isDormant && !(c.diedSim && c.diedSim <= now) && ctx.homes.has(c.username));
}

function notesFor(db: DB, ctx: TownContext, w: Work, now: number): Note[] {
  const out: Note[] = [];
  const people = living(ctx, now);
  const starting = w.start <= now && now - w.start < FRESH_START && now < w.end;
  const ending = w.end <= now && now - w.end < FRESH_END;
  const note = (c: Character, phase: "start" | "end", text: string, valence: number, importance = 3) =>
    out.push({ c, key: `works:${w.id}:${phase}`, text, at: phase === "start" ? w.start : w.end, valence, importance });

  if (w.kind === "road" && w.street) {
    const beside = new Set(homesBeside(ctx.layout, w));
    for (const c of people) {
      const work = workPlaceOf(c, ctx);
      const atWork = !!work && besideRoad(w, doorPoint(work).x, doorPoint(work).z);
      if (beside.has(c.username)) {
        if (starting) note(c, "start", `The council started digging up part of ${w.street} outside your house: barriers, a generator and a sign saying it will be a couple of weeks.`, -0.15);
        if (ending) note(c, "end", `The road works outside on ${w.street} finished. The road is open again, with a long patch of new black tarmac where the hole was.`, 0.1);
      } else if (atWork && starting) {
        note(c, "start", `Part of ${w.street} outside ${work!.name} has been dug up for works, with barriers and a digger right outside the door.`, -0.05, 2);
      }
    }
  }

  if ((w.kind === "refit" || w.kind === "closed") && w.place) {
    const name = placeName(ctx, w.place);
    for (const c of people) {
      const staff = workPlaceOf(c, ctx)?.id === w.place;
      const regular = regularsOf(c, ctx).includes(w.place);
      if (w.kind === "refit") {
        if (staff && starting) note(c, "start", `${name} is shut to customers for a refit from today until ${reopensWord(w.end, w.start)}. You are going in anyway, to help clear out and paint.`, -0.05);
        else if (regular && starting) note(c, "start", `${name} is shut for a refit until ${reopensWord(w.end, w.start)}; there is paper over the windows.`, -0.1, 2.5);
        if ((staff || regular) && ending) note(c, "end", `${name} reopened after its refit, all fresh paint and new chairs.`, 0.15, 2.5);
      } else {
        if (c.id === w.owner && starting) note(c, "start", `You have had to shut ${name} until the paperwork is sorted out. A sign on the door says sorry for any inconvenience.`, -0.3, 5);
        else if (regular && starting) note(c, "start", `${name} is shut, with a sign on the door apologising. Nobody seems to know until when.`, -0.05, 2.5);
        if (c.id === w.owner && ending) note(c, "end", `${name} is open again. The paperwork finally went through.`, 0.25, 4);
      }
    }
  }

  if (w.kind === "scaffold" && w.owner && w.wall) {
    const c = people.find((x) => x.username === w.owner);
    if (c && starting) {
      const from = colourName(w.wall.from);
      const to = colourName(w.wall.to);
      if (rents(c) || !ownsHome(c)) {
        note(c, "start", `Your landlord has sent painters round: there is scaffolding up the front of your house, and it is going from ${from} to ${to}.`, 0, 3);
      } else {
        const cents = (1200 + Math.floor(seeded(`paint-cost:${w.id}`)() * 13) * 100) * 100;
        const paid = balance(db, c.id) >= cents && transfer(db, { key: `works:${w.id}:${c.id}`, from: c.id, to: WORLD, cents, reason: "painters", simTime: w.start });
        note(c, "start", paid
          ? `The painters put scaffolding up the front of your house today. It is going from ${from} to ${to}, and it is costing you ${aboutDollars(cents)}.`
          : `The painters put scaffolding up the front of your house today. It is going from ${from} to ${to}, and you have arranged to pay them in instalments.`, 0, 3.5);
      }
    }
    if (c && ending) note(c, "end", `The painters finished and took the scaffolding down. The house is ${colourName(w.wall.to)} now.`, 0.2, 3);
  }

  if (w.kind === "fallen" && w.tree !== undefined && starting) {
    const homes = new Set(homesNearTree(ctx.layout, w.tree));
    const places = placesNearTree(ctx.layout, w.tree);
    for (const c of people) {
      if (homes.has(c.username)) note(c, "start", "A tree came down in the storm last night near your house. It is lying across the ground and somebody from the council has put tape round it.", -0.05, 2.5);
      else {
        const p = regularsOf(c, ctx).find((id) => places.includes(id));
        if (p) note(c, "start", `A tree came down in the storm last night by ${placeName(ctx, p)}. It is lying across the ground with tape round it.`, -0.02, 2);
      }
    }
  }
  return out;
}

/** The Christmas lights going up: most people notice on the day. */
function festiveNotes(ctx: TownContext, now: number): Note[] {
  const s = festiveSeason(now);
  if (!s || now - s.from > 2 * DAY) return [];
  const year = new Date(s.from).getUTCFullYear();
  return living(ctx, now)
    .filter((c) => hash01(`festive-notice:${c.id}:${year}`) < 0.7)
    .map((c) => ({ c, key: `festive:${year}`, text: `The Christmas lights went up in town today: strings of bulbs across Vesper Avenue and a tree in ${FESTIVE_SQUARE}.`, at: s.from, valence: 0.1, importance: 2 }));
}

/** Write what is due. Cheap and idempotent. Returns how many memories were written. */
export function resolveWorks(db: DB, nowSim: number, nowReal: number, o: { every?: number } = {}): number {
  if (!getSettings(db)["town.works"]) return 0;
  const gap = o.every ?? 60_000;
  const last = lastRun.get(db);
  if (gap > 0 && last !== undefined && nowReal - last < gap) return 0;
  lastRun.set(db, nowReal);
  const ctx = townContext(db, nowSim);
  const insert = db.prepare(`INSERT OR IGNORE INTO life_log (char_id, key, kind, sim_time, data, created_real) VALUES (?,?,'town',?,'{}',?)`);
  const bump = db.prepare(`UPDATE character_state SET mood = MAX(-1, MIN(1, mood + ?)) WHERE char_id = ?`);
  let n = 0;
  tx(db, () => {
    const due = [...ctx.works.filter((w) => w.start <= nowSim).flatMap((w) => notesFor(db, ctx, w, nowSim)), ...festiveNotes(ctx, nowSim)];
    for (const x of due) {
      if (insert.run(x.c.id, x.key, x.at, nowReal).changes === 0) continue;
      addMemory(db, { charId: x.c.id, kind: "episodic", content: x.text, importance: x.importance, valence: x.valence, intensity: 0.3, source: "witnessed", simTime: Math.min(x.at, nowSim) });
      bump.run(x.valence * 0.2, x.c.id);
      n++;
    }
  });
  return n;
}
