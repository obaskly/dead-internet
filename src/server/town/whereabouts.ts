import type { DB } from "../db";
import type { Doing, TownHome, TownLayout, TownPlace } from "@/lib/town";
import type { Character } from "../world/types";
import { availabilityAt, listAiCharacters } from "../world/characters";
import { dayOfWeek, hourOfDay, MIN, simNow } from "../clock";
import { getSettings } from "../settings";
import { seeded, workplaceFor } from "./layout";
import { layoutFor, loadHomeRows } from "./homes";
import { clearErrandMemo, errandNow, type ErrandDef } from "./errands";
import { loadStints, stintAt, type Stint } from "./stints";
import { ROAM_MS, rideOf } from "./vehicles";
import { loadGatherings, type GatheringStint } from "./gatherings";
import { closuresFromLife, shutAt, worksSchedule, type Work } from "./works";

/**
 * ONE answer to "where is this person right now?". The 3D map, the "where you are" line in a resident's prompt, the
 * "at Grindhouse Café right now" in a message thread and the encounter resolver all read it, so what a visitor sees on the map is what the
 * resident believes. Stateless: a pure function of the date, the schedule, the profile and seeded randomness. No model calls, nothing private.
 */

export const SLOT_MS = 90 * MIN;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

type Leisure = { id: string; morning: number; day: number; evening: number; late: number; likes: RegExp };
export const LEISURE: Leisure[] = [
  { id: "grindhouse", morning: 4, day: 2, evening: 1, late: 0, likes: /coffee|caf[eé]|espresso|latte|zine|gossip/i },
  { id: "bakery", morning: 3, day: 1, evening: 0, late: 0, likes: /bread|bak|pastr|cake/i },
  { id: "market", morning: 2, day: 2, evening: 0, late: 0, likes: /market|cook|food|garden|vegetable/i },
  { id: "park", morning: 1, day: 3, evening: 1, late: 0, likes: /run|walk|dog|bird|garden|nature|park|picnic/i },
  { id: "library", morning: 0, day: 2, evening: 1, late: 0, likes: /book|read|librar|history|philosoph|study/i },
  { id: "pier", morning: 1, day: 2, evening: 2, late: 0.5, likes: /sea|boat|fish|harbou?r|ferry|ship|sail/i },
  { id: "tacos", morning: 0, day: 2, evening: 2, late: 0.5, likes: /taco|food|eat|street food/i },
  { id: "beach", morning: 1, day: 1.5, evening: 1, late: 0, likes: /surf|swim|beach|sun|sea/i },
  { id: "pitch", morning: 0.5, day: 1, evening: 1.5, late: 0, likes: /football|soccer|basketball|sport|fitness|gym|run/i },
  { id: "anchor", morning: 0, day: 0.5, evening: 4, late: 2, likes: /beer|pub|jazz|band|music|quiz|darts|karaoke/i },
];

/** Places a stranger can walk into and be served: a worker there is somebody you can run into. */
export const PUBLIC_VENUES = new Set(["grindhouse", "bakery", "tacos", "anchor", "fade", "market", "library", "vets", "museum", "hotel", "playhouse", "bank"]);

export const ADULT_ONLY = new Set(["anchor"]);

/** The places a resident would name when they say where they are going. Only ordinary ones. */
export const DIRECTORY = ["grindhouse", "bakery", "tacos", "anchor", "market", "park", "library", "pier", "beach", "pitch", "fade", "hotel", "museum", "playhouse", "vets", "bank", "chapel", "cemetery"];

// ---------------------------------------------------------------------------------------------------------------------------------
// weekly rituals: the town's habits. Whole groups of people turn up in the same place at the same time, week after week.

export interface Ritual {
  id: string;
  /** how it is spoken of: "Friday at The Anchor" */
  name: string;
  place: string;
  /** 0 = Sunday */
  dow: number;
  /** UTC hours the gathering is on */
  from: number;
  to: number;
  /** chance a resident belongs to it, before their nature and tastes */
  base: number;
  likes: RegExp;
  adultsOnly?: boolean;
}

export const RITUALS: Ritual[] = [
  { id: "friday_anchor", name: "Friday night at The Anchor", place: "anchor", dow: 5, from: 19, to: 23.25, base: 0.27, likes: /beer|pub|jazz|band|music|karaoke|darts|friends|dance|social/i, adultsOnly: true },
  { id: "thursday_quiz", name: "quiz night at The Anchor", place: "anchor", dow: 4, from: 19.5, to: 22, base: 0.12, likes: /quiz|trivia|puzzle|history|science|chess|crossword|book/i, adultsOnly: true },
  { id: "saturday_market", name: "Saturday morning at the market", place: "market", dow: 6, from: 9, to: 12, base: 0.4, likes: /market|cook|food|garden|vegetable|bread|bak/i },
  { id: "sunday_park", name: "Sunday afternoon in Lantern Park", place: "park", dow: 0, from: 14, to: 17.5, base: 0.27, likes: /run|walk|dog|bird|nature|picnic|garden|park|yoga/i },
];

function interestsOf(c: Character): string {
  return [...c.interests, ...c.hobbies].join(" ");
}

/** Does this resident belong to the gathering? Stable: decided once, from who they are. */
export function belongsTo(c: Character, r: Ritual): boolean {
  if (r.adultsOnly && c.age < 18) return false;
  const u = seeded(`ritual:${r.id}:${c.id}`)();
  const p = Math.min(0.85, r.base * (0.5 + c.traits.extraversion) * (r.likes.test(interestsOf(c)) ? 2 : 1));
  return u < p;
}

/** The gathering this resident is at this very minute, if any: members mostly turn up, each at their own time, and leave in their own. */
export function ritualNow(c: Character, now: number): Ritual | null {
  const dow = dayOfWeek(now);
  const h = hourOfDay(now);
  for (const r of RITUALS) {
    if (r.dow !== dow || h < r.from || h >= r.to) continue;
    if (!belongsTo(c, r)) continue;
    const day = Math.floor(now / DAY);
    const rnd = seeded(`ritual-day:${r.id}:${c.id}:${day}`);
    if (rnd() >= 0.85) continue; // not this week
    const span = r.to - r.from;
    const arrive = r.from + rnd() * span * 0.45;
    const leave = Math.min(r.to, arrive + span * (0.4 + rnd() * 0.5));
    if (h >= arrive && h < leave) return r;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the context every answer is worked out from

export interface TownContext {
  layout: TownLayout;
  chars: Character[];
  byId: Map<string, Character>;
  byName: Map<string, Character>;
  places: Map<string, TownPlace>;
  homes: Map<string, TownHome>;
  /** char id -> hiatus end (sim ms) for residents who are away right now */
  hiatus: Map<string, number>;
  /** char id -> the confirmed plans they are due at around now (read afresh on every call, like `hiatus`) */
  plans: Map<string, Stint[]>;
  /** whether errands are switched on */
  errands: boolean;
  /** char id -> the funeral, wedding or reception they are due at around now (read afresh on every call) */
  gatherings: Map<string, GatheringStint>;
  /** residents laid up with the flu: they stay in (read afresh on every call) */
  sick: Set<string>;
  /** the town's works (road works, refits, scaffolding, fallen trees, shops shut) up to a fortnight ahead, oldest first */
  works: Work[];
  regulars: Map<string, string[]>;
}

let ctxMemo = new WeakMap<DB, { sig: string; at: number; ctx: TownContext }>();

export function clearTownContext(): void {
  ctxMemo = new WeakMap();
  clearErrandMemo();
}

/** Everything a whereabouts answer needs. The roster and layout are reused for up to a minute (or until the roster changes). `atSim` is the moment the plans are read for (default: now). */
export function townContext(db: DB, atSim?: number): TownContext {
  const s = db.prepare(`SELECT COUNT(*) AS n, COALESCE(MAX(seq), 0) AS m, COALESCE(SUM(is_dormant), 0) AS d FROM characters WHERE kind = 'ai'`).get() as { n: number; m: number; d: number };
  const h = db.prepare(`SELECT COUNT(*) AS n, COALESCE(MAX(assigned_real), 0) AS m FROM character_homes`).get() as { n: number; m: number };
  const sig = `${s.n}:${s.m}:${s.d}:${h.n}:${h.m}`;
  const t = Date.now();
  const memo = ctxMemo.get(db);
  const hiatus = new Map(
    (db.prepare(`SELECT char_id, hiatus_until_sim FROM character_state WHERE hiatus_until_sim IS NOT NULL`).all() as { char_id: string; hiatus_until_sim: number }[]).map((r) => [r.char_id, r.hiatus_until_sim])
  );
  const settings = getSettings(db);
  const plans = settings["town.plans"] ? loadStints(db, atSim ?? simNow(db), settings["town.flakeChance"]) : new Map<string, Stint[]>();
  const errands = settings["town.errands"];
  const at = atSim ?? simNow(db);
  const gatherings = loadGatherings(db, at);
  const sick = new Set((db.prepare(`SELECT DISTINCT char_id FROM ailments WHERE status = 'ongoing' AND kind IN ('flu') AND start_sim <= ? AND end_sim > ?`).all(at, at) as { char_id: string }[]).map((r) => r.char_id));
  const worksFor = (layout: TownLayout, chars: Character[]) => {
    const died = new Map(chars.filter((c) => c.diedSim).map((c) => [c.username, c.diedSim!]));
    return [...worksSchedule(layout, at + 14 * DAY, died), ...closuresFromLife(db, at, workplaceFor)].sort((a, b) => a.start - b.start);
  };
  if (memo && memo.sig === sig && t - memo.at < 60_000) return { ...memo.ctx, hiatus, plans, errands, gatherings, sick, works: worksFor(memo.ctx.layout, memo.ctx.chars) };
  const chars = listAiCharacters(db, { includeDormant: true });
  const layout = layoutFor(chars, loadHomeRows(db));
  const ctx: TownContext = {
    layout,
    chars,
    byId: new Map(chars.map((c) => [c.id, c])),
    byName: new Map(chars.map((c) => [c.username, c])),
    places: new Map(layout.places.map((p) => [p.id, p])),
    homes: new Map(layout.homes.map((x) => [x.owner, x])),
    hiatus,
    plans,
    errands,
    gatherings,
    sick,
    works: worksFor(layout, chars),
    regulars: new Map(),
  };
  ctxMemo.set(db, { sig, at: t, ctx });
  return ctx;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the day

export function shiftNow(c: Character, simMs: number): boolean {
  const s = c.schedule;
  if (s.workStart === null || s.workEnd === null) return false;
  const h = hourOfDay(simMs);
  const dow = dayOfWeek(simMs);
  if (s.workStart < s.workEnd) return s.workDays.includes(dow) && h >= s.workStart && h < s.workEnd && !(h >= 12 && h < 13);
  // an overnight shift belongs to the day it started on
  return (s.workDays.includes(dow) && h >= s.workStart) || (s.workDays.includes((dow + 6) % 7) && h < s.workEnd);
}

export function hoursSinceWake(c: Character, simMs: number): number {
  return (hourOfDay(simMs) - c.schedule.wake + 24) % 24;
}

export type Band = "morning" | "day" | "evening" | "late";
export function bandAt(simMs: number): Band {
  const h = hourOfDay(simMs);
  return h >= 5 && h < 11 ? "morning" : h >= 11 && h < 17 ? "day" : h >= 17 && h < 22 ? "evening" : "late";
}

function leisureWeights(c: Character, ctx: TownContext, from: { x: number; z: number }, weight: (l: Leisure) => number, at?: number): number[] {
  const likes = interestsOf(c);
  return LEISURE.map((l) => {
    const p = ctx.places.get(l.id);
    if (!p || (ADULT_ONLY.has(l.id) && c.age < 18)) return 0;
    if (at !== undefined && shutAt(ctx.works, l.id, at)) return 0;
    const near = 1 / (1 + Math.hypot(p.x - from.x, p.z - from.z) / 70);
    return weight(l) * near * (l.likes.test(likes) ? 3 : 1);
  });
}

/** The two places this resident keeps going back to. Stable, from who they are and where they live. */
export function regularsOf(c: Character, ctx: TownContext): string[] {
  const hit = ctx.regulars.get(c.id);
  if (hit) return hit;
  const home = ctx.homes.get(c.username);
  const from = home ?? { x: 0, z: 0 };
  const w = leisureWeights(c, ctx, from, (l) => l.morning + l.day + l.evening + l.late * 0.5);
  const r = seeded(`regulars:${c.id}`);
  const out: string[] = [];
  for (let n = 0; n < 2; n++) {
    const total = w.reduce((a, b) => a + b, 0);
    if (total <= 0) break;
    let pick = r() * total;
    let i = 0;
    for (; i < w.length - 1; i++) {
      pick -= w[i];
      if (pick <= 0) break;
    }
    out.push(LEISURE[i].id);
    w[i] = 0;
  }
  ctx.regulars.set(c.id, out);
  return out;
}

function chooseLeisure(c: Character, simMs: number, ctx: TownContext, from: { x: number; z: number }, r: () => number): string {
  const band = bandAt(simMs);
  // half the time a resident goes where they always go (if it is the sort of place that is open and busy at this hour)
  const mine = regularsOf(c, ctx).filter((id) => LEISURE.find((l) => l.id === id)![band] > 0 && !shutAt(ctx.works, id, simMs));
  if (mine.length && r() < 0.5) return mine[Math.floor(r() * mine.length)];
  const weights = leisureWeights(c, ctx, from, (l) => l[band], simMs);
  const total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) return "home";
  let pick = r() * total;
  for (let i = 0; i < LEISURE.length; i++) {
    pick -= weights[i];
    if (pick <= 0) return LEISURE[i].id;
  }
  return LEISURE[LEISURE.length - 1].id;
}

/**
 * Is this resident free to be out for the whole stretch? Awake (and not just up), not on shift, not at a weekly gathering: sampled every
 * quarter hour. Used to pick errand slots and plan times, so nobody is sent out of bed or off a shift. Hiatus is not part of it (that is
 * checked first by `whereIs`, and changes while a slot is memoised).
 */
export function freeBetween(c: Character, from: number, to: number): boolean {
  if (hoursSinceWake(c, from) < 1 && availabilityAt(c, from) !== "asleep") return false;
  for (let t = from; ; t += 15 * MIN) {
    const at = Math.min(t, to);
    if (availabilityAt(c, at) === "asleep" || shiftNow(c, at) || ritualNow(c, at)) return false;
    if (at >= to) break;
  }
  return true;
}

export interface Where {
  doing: Doing;
  /** a place id, or "home" */
  at: string;
  /** the weekly gathering they are at, if that is why they are here */
  ritual: Ritual | null;
  /** the plan they made with somebody, if that is why they are here */
  plan?: { id: string; withId: string; lateMs: number } | null;
  /** the errand they are out on, if that is why they are here */
  errand?: ErrandDef | null;
  /** the funeral, wedding or reception they are at, if that is why they are here */
  gathering?: GatheringStint | null;
  /** out for a spin on their own vehicle with nowhere to be (the first stretch of a leisure outing, daytime and evening only) */
  roam?: boolean;
  /** they went on an errand and found the place shut (a refit, or closed): they stand at the door a few minutes, then go home */
  shut?: Work | null;
}

/** How long somebody stands at the door of a shut shop before giving up. */
export const SHUT_LOOK_MS = 8 * MIN;

export function workPlaceOf(c: Character, ctx: TownContext): TownPlace | null {
  const id = workplaceFor(c.occupation);
  return id ? ctx.places.get(id) ?? null : null;
}

/** Where this resident is at `now`. */
export function whereIs(c: Character, now: number, ctx: TownContext): Where {
  const home = ctx.homes.get(c.username);
  if (!home) return { doing: "home", at: "home", ritual: null };
  if (c.diedSim && c.diedSim <= now) return { doing: "away", at: "home", ritual: null };
  if ((ctx.hiatus.get(c.id) ?? 0) > now) return { doing: "away", at: "home", ritual: null };
  if (availabilityAt(c, now) === "asleep") return { doing: "asleep", at: "home", ritual: null };
  // a funeral or a wedding they were asked to: they are there, whatever else the day held
  const gathering = ctx.gatherings.get(c.id);
  if (gathering && ctx.places.has(gathering.place)) return { doing: "out", at: gathering.place, ritual: null, gathering };
  if (ctx.sick.has(c.id)) return { doing: "home", at: "home", ritual: null };
  const work = workPlaceOf(c, ctx);
  // a refit has the staff in (they are doing it); a shop shut for its paperwork has nobody in
  const closed = work ? shutAt(ctx.works, work.id, now) : null;
  if (work && shiftNow(c, now) && closed?.kind !== "closed") return { doing: "working", at: work.id, ritual: null };

  // a plan they agreed to with somebody beats the habits below: they said they would be there
  const stint = stintAt(ctx.plans, c.id, now);
  if (stint && ctx.places.has(stint.place)) return { doing: "out", at: stint.place, ritual: null, plan: { id: stint.planId, withId: stint.withId, lateMs: stint.lateMs } };

  const ritual = ritualNow(c, now);
  if (ritual && ctx.places.has(ritual.place) && !shutAt(ctx.works, ritual.place, now)) return { doing: "out", at: ritual.place, ritual };

  // a chore that takes them out of the house (a haircut, the bread, the shopping)
  if (ctx.errands) {
    const slot = errandNow(c, now, work?.id ?? null, (a, b) => freeBetween(c, a, b));
    if (slot && ctx.places.has(slot.def.place)) {
      const shut = shutAt(ctx.works, slot.def.place, slot.start);
      // they walk there, find it shut, look at the sign for a few minutes and go home again
      if (!shut) return { doing: "out", at: slot.def.place, ritual: null, errand: slot.def };
      if (now < slot.start + SHUT_LOOK_MS) return { doing: "out", at: slot.def.place, ritual: null, errand: slot.def, shut };
      return { doing: "home", at: "home", ritual: null };
    }
  }

  const phase = seeded(`phase:${c.id}`)() * SLOT_MS;
  const slot = Math.floor((now + phase) / SLOT_MS);
  const r = seeded(`slot:${c.id}:${slot}`);
  const h = hourOfDay(now);
  const lateNight = h >= 23 || h < 6;
  const justUp = hoursSinceWake(c, now) < 1;
  const pOut = (0.22 + c.traits.extraversion * 0.4 + c.activityLevel * 0.12) * (lateNight ? 0.3 : 1) * (justUp ? 0.25 : 1);
  // a lunch break on a working day: somewhere near the job
  const lunch = !!work && c.schedule.workDays.includes(dayOfWeek(now)) && h >= 12 && h < 13 && c.schedule.workStart !== null && c.schedule.workStart < 12;
  if (lunch && r() < 0.45 && closed?.kind !== "closed") return { doing: "working", at: work!.id, ritual: null }; // a sandwich at the desk
  if (lunch || r() < pOut) {
    const from = lunch && work ? work : home;
    const pick = chooseLeisure(c, now, ctx, from, r);
    if (pick !== "home") {
      // someone with a vehicle sometimes takes the long way: the first half hour of the outing is a drive with no destination
      const sinceStart = (now + phase) % SLOT_MS;
      const roam = !lunch && h >= 8 && h < 21.5 && sinceStart < ROAM_MS && rideOf(c) !== "none" && seeded(`roam:${c.id}:${slot}`)() < 0.22;
      return roam ? { doing: "out", at: pick, ritual: null, roam: true } : { doing: "out", at: pick, ritual: null };
    }
  }
  return { doing: "home", at: "home", ritual: null };
}

/** Everybody's whereabouts at once. */
export function whereEveryone(ctx: TownContext, now: number): Map<string, Where> {
  return new Map(ctx.chars.map((c) => [c.id, whereIs(c, now, ctx)]));
}

/** "Grindhouse Café", or "home" for a resident who is at home. */
export function placeName(ctx: TownContext, at: string): string {
  return at === "home" ? "home" : ctx.places.get(at)?.name ?? at;
}
