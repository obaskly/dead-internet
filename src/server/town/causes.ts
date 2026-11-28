import type { TownHappening } from "@/lib/town";
import { DAY, HOUR, dayOfWeek, hourOfDay } from "../clock";
import { ERRANDS, runsErrand, slotFor } from "./errands";
import { seeded } from "./geometry";
import { happeningsAt } from "./happenings";
import { activeAt, reopensWord, shutAt, type Work } from "./works";
import { freeBetween, workPlaceOf, type TownContext, type Where } from "./whereabouts";

/**
 * Things in town that happen BECAUSE of the residents, not by chance: the bakery sells out on a morning when enough of them came for bread,
 * the pub is packed and people take their drinks outside, there is a wait at the barber's when the chairs are all taken. Worked out from the
 * same whereabouts the map shows (no model calls, nothing stored), so what a resident is told is what a visitor can see.
 */

const BREAD = ERRANDS.find((e) => e.id === "bread")!;

const selloutMemo = new Map<string, number | null>();

/**
 * When the bread sells out at the bakery on this UTC day, or null if it lasts. Every resident who comes for bread takes some; a seeded
 * number of loaves (fewer on a Saturday, when everyone wants one) is all there is, and after that the shelf is bare until closing.
 */
export function breadSellout(ctx: TownContext, day: number): number | null {
  const key = `${ctx.layout.rev}:${ctx.chars.length}:${day}`;
  if (selloutMemo.has(key)) return selloutMemo.get(key)!;
  const starts: number[] = [];
  for (const c of ctx.chars) {
    if (c.isDormant || (c.diedSim && c.diedSim <= day * DAY) || !ctx.homes.has(c.username)) continue;
    const work = workPlaceOf(c, ctx)?.id ?? null;
    if (!runsErrand(c, BREAD, work)) continue;
    const slot = slotFor(c, BREAD, day, (a, b) => freeBetween(c, a, b));
    if (slot && Math.floor(slot.start / DAY) === day) starts.push(slot.start);
  }
  starts.sort((a, b) => a - b);
  const loaves = 5 + Math.floor(seeded(`loaves:${day}`)() * 4) - (dayOfWeek(day * DAY) === 6 ? 1 : 0);
  const at = starts.length >= loaves ? starts[loaves - 1] + 10 * 60_000 : null;
  const out = at !== null && hourOfDay(at) < 11.5 && !shutAt(ctx.works, "bakery", at) ? at : null;
  if (selloutMemo.size > 64) selloutMemo.clear();
  selloutMemo.set(key, out);
  return out;
}

/** The bakery is bare from the sell-out until it shuts at one. */
export function soldOutNow(ctx: TownContext, now: number): boolean {
  const at = breadSellout(ctx, Math.floor(now / DAY));
  return at !== null && now >= at && hourOfDay(now) < 13;
}

/** More customers than this at once and somebody waits, or stands outside. */
export const CROWD: Record<string, { at: number; text: string; outside?: boolean }> = {
  anchor: { at: 7, text: "it is packed, and a few people have taken their drinks outside", outside: true },
  grindhouse: { at: 5, text: "there is a queue out of the door and every table is taken", outside: true },
  bakery: { at: 3, text: "there is a queue out of the door", outside: true },
  fade: { at: 3, text: "every chair is taken and there is a wait for a cut" },
  bank: { at: 3, text: "there is a queue at the counter and only one window open" },
};

/** How many customers (not staff) each place has at this moment. */
export function customersAt(where: Iterable<Where>): Map<string, number> {
  const out = new Map<string, number>();
  for (const w of where) if (w.doing === "out" && !w.shut && w.at !== "home") out.set(w.at, (out.get(w.at) ?? 0) + 1);
  return out;
}

/** The ones at a crowded place who are drawn outside the door rather than in it: the last to arrive, stable for the hour. */
export function standingOutside(place: string, customers: string[], now: number): Set<string> {
  const c = CROWD[place];
  if (!c?.outside || customers.length < c.at) return new Set();
  const hour = Math.floor(now / HOUR);
  const order = customers.slice().sort((a, b) => seeded(`outside:${place}:${a}:${hour}`)() - seeded(`outside:${place}:${b}:${hour}`)());
  return new Set(order.slice(0, customers.length - (c.at - 1)));
}

const SHUT_TEXT = (w: Work, now: number) =>
  w.kind === "refit" ? `it is shut for a refit, with paper over the windows and a sign saying open again ${reopensWord(w.end, now)}` : "it is shut, with a sign on the door apologising for any inconvenience";

/**
 * What is going on at a place right now, for a resident standing there and for the town page: a scheduled happening, the bakery's bare
 * shelves, a crowd, a shut door. The first that applies (a shut shop has nothing else going on).
 */
export function goingOnAt(ctx: TownContext, now: number, place: string, customers: number): string | null {
  const shut = shutAt(ctx.works, place, now);
  if (shut) return SHUT_TEXT(shut, now);
  if (place === "bakery" && soldOutNow(ctx, now)) return "the bread has sold out for the day and a handwritten sign is propped against the glass";
  // something on (quiz night, a busker) says more than "it is busy"
  const on = happeningsAt(now).find((h) => h.place === place)?.text;
  if (on) return on;
  const crowd = CROWD[place];
  if (crowd && customers >= crowd.at) return crowd.text;
  const reopened = ctx.works.find((w) => w.kind === "refit" && w.place === place && w.end <= now && now < w.end + 30 * HOUR);
  if (reopened && hourOfDay(now) >= 7) return "it has just reopened after the refit, and everything smells of fresh paint";
  return null;
}

/** Everything going on in town right now, for the town page: one line per place, and the dug-up roads. */
export function townHappenings(ctx: TownContext, now: number, customers: Map<string, number>, enabled: boolean): TownHappening[] {
  const out: TownHappening[] = [];
  const seen = new Set<string>();
  const add = (place: string, text: string | null) => {
    const p = ctx.places.get(place);
    if (!p || !text || seen.has(place)) return;
    seen.add(place);
    out.push({ place, placeName: p.name, text });
  };
  for (const w of activeAt(ctx.works, now)) if (w.place) add(w.place, goingOnAt(ctx, now, w.place, customers.get(w.place) ?? 0));
  if (!enabled) return out;
  add("bakery", soldOutNow(ctx, now) ? goingOnAt(ctx, now, "bakery", 0) : null);
  for (const place of Object.keys(CROWD)) if ((customers.get(place) ?? 0) >= CROWD[place].at) add(place, goingOnAt(ctx, now, place, customers.get(place) ?? 0));
  for (const w of ctx.works) if (w.kind === "refit" && w.place && w.end <= now && now < w.end + 30 * HOUR && hourOfDay(now) >= 7) add(w.place, goingOnAt(ctx, now, w.place, customers.get(w.place) ?? 0));
  for (const h of happeningsAt(now)) add(h.place, goingOnAt(ctx, now, h.place, customers.get(h.place) ?? 0));
  for (const w of activeAt(ctx.works, now)) {
    if (w.kind === "road" && w.street) out.push({ place: `street:${w.id}`, placeName: w.street, text: "part of the road is dug up for works, closed to traffic" });
  }
  return out;
}
