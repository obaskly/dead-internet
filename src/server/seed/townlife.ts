/**
 * Living in a town means knowing the people on your street and at your counter. A world that has been running for weeks never had
 * neighbours or workmates (the roster was built without a map), so this gives it them once, idempotently (flag `town.v1`), at the
 * worker's start: onto a blank world and onto an old one alike. Nothing is overwritten: a pair who already has a relationship keeps
 * it, and only the missing direction is added.
 *
 * What a pair gets is small: an acquaintance's familiarity, a label ("neighbour", "works at the same place"), a person-fact each way,
 * and a "backstory" ledger row (so their first run-in in the street is not written up as a first meeting, and the relationship story
 * pages, which only read public interactions, never show it). Homes are frozen first, so an address in a fact is never one the
 * resident could later be moved out of.
 */
import type { DB } from "../db";
import { tx } from "../db";
import { DAY, simNow } from "../clock";
import { getFlag, setFlag } from "../settings";
import { addPersonFact, recordInteraction } from "../world/ledger";
import { getRel, setRelationship } from "../world/relationships";
import type { Character } from "../world/types";
import { ensureHomes, neighboursOf } from "../town/homes";
import { workGroups, workPairs } from "../town/workmates";
import { clearTownContext, placeName, townContext } from "../town/whereabouts";

export const TOWN_LIFE_VERSION = "town.v1";

/** Neighbours each resident gets to know (the nearest few). */
const NEIGHBOURS_EACH = 3;

export interface TownLifeResult {
  applied: boolean;
  neighbours: number;
  workmates: number;
}

type Tie = { a: Character; b: Character; kind: "neighbour" | "work"; where: string };

/** Add the people-you-know that living in the town implies. Once per world (flag), safe to call on every start. */
export function applyTownLife(db: DB, o: { force?: boolean } = {}): TownLifeResult {
  if (!o.force && getFlag(db, TOWN_LIFE_VERSION)) return { applied: false, neighbours: 0, workmates: 0 };
  ensureHomes(db);
  clearTownContext();
  const ctx = townContext(db);
  const people = ctx.chars.filter((c) => !c.isDormant && ctx.homes.has(c.username));

  // each unordered pair once, whichever way round it is found
  const ties = new Map<string, Tie>();
  const key = (a: Character, b: Character, kind: string) => (a.id < b.id ? `${a.id}|${b.id}|${kind}` : `${b.id}|${a.id}|${kind}`);

  for (const c of people) {
    for (const n of neighboursOf(ctx.layout, c.username).slice(0, NEIGHBOURS_EACH)) {
      const other = ctx.byName.get(n.username);
      if (!other || other.isDormant) continue;
      const k = key(c, other, "neighbour");
      if (!ties.has(k)) ties.set(k, { a: c, b: other, kind: "neighbour", where: n.address });
    }
  }

  // workmates: people at the same counter (see town/workmates.ts for who counts)
  for (const w of workPairs(workGroups(ctx))) ties.set(key(w.a, w.b, "work"), { a: w.a, b: w.b, kind: "work", where: placeName(ctx, w.place) });

  const out: TownLifeResult = { applied: true, neighbours: 0, workmates: 0 };
  const sims = simNow(db) - 20 * DAY; // they have lived here a while: the record of it simply begins later
  tx(db, () => {
    for (const t of ties.values()) {
      let added = false;
      for (const [me, them] of [[t.a, t.b], [t.b, t.a]] as const) {
        if (getRel(db, me.id, them.id)) continue; // whatever is already between them stays
        added = true;
        setRelationship(
          db, me.id, them.id,
          t.kind === "work"
            ? { familiarity: 0.4, trust: 0.45, affection: 0.2, respect: 0.45, tension: 0, status: "colleague", label: "works at the same place", summary: "", isPublic: true, pinned: false }
            : { familiarity: 0.3, trust: 0.4, affection: 0.25, respect: 0.4, tension: 0, status: "acquaintance", label: "neighbour", summary: "", isPublic: false, pinned: false },
          sims
        );
        addPersonFact(db, {
          charId: me.id,
          aboutId: them.id,
          fact: t.kind === "work" ? `${them.name} (@${them.username}) works at ${t.where}, the same as you` : `${them.name} (@${them.username}) lives close by, at ${addressOf(ctx, them)}`,
          source: "observed",
          confidence: 0.95,
          simTime: sims,
        });
      }
      if (!added) continue;
      recordInteraction(db, { actorId: t.a.id, otherId: t.b.id, kind: "backstory", refId: `town:${t.kind}:${t.a.id}>${t.b.id}`, text: t.kind === "work" ? "same workplace" : "neighbours", isPrivate: true, simTime: sims });
      if (t.kind === "work") out.workmates++;
      else out.neighbours++;
    }
    setFlag(db, TOWN_LIFE_VERSION, "1");
  });
  return out;
}

function addressOf(ctx: ReturnType<typeof townContext>, c: Character): string {
  return ctx.homes.get(c.username)?.address ?? "the same street";
}
