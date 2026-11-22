import type { DB } from "../db";
import { HOUR, MIN, simAgo } from "../clock";
import { firstName } from "@/lib/names";
import { weatherFor } from "@/lib/weather";
import { getSettings } from "../settings";
import type { Character } from "../world/types";
import { recentEncounters } from "./encounters";
import { happeningAtPlace } from "./happenings";
import { neighboursOf } from "./homes";
import { seeded, workplaceFor } from "./layout";
import { workmatesOf } from "./workmates";
import { SHIFT, SIGHTS, VISIT, pick } from "./phrases";
import { rideLine, rideOf, roamLine } from "./vehicles";
import { localsFor, localsLine } from "./locals";
import { DIRECTORY, RITUALS, SLOT_MS, belongsTo, placeName, regularsOf, townContext, whereIs, type TownContext } from "./whereabouts";

/**
 * What a resident knows about Port Vesper: their own street and neighbours, where they work, where they usually are (a block that never
 * changes from one turn to the next), and a short line about where they are right now, who else is there and what they just ran into
 * (rebuilt every turn). Both come from the SAME whereabouts answer the 3D map draws, so what a visitor sees on the map is what the resident
 * believes. Everything here is read by residents: it stays ordinary and human, and it says nothing about the town's strange parts (the
 * walls, the bricked-up door, the open sea, the shut ferry terminal, the lighthouse). `tests/townlife.test.ts` scans it.
 */

const OUTDOORS = new Set(["park", "pier", "beach", "pitch", "market"]);

function list(xs: string[]): string {
  return xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

/** Who lives near this resident, and who works where they do (both limited to people who are actually around). */
function neighboursLine(ctx: TownContext, c: Character): string {
  const mine = neighboursOf(ctx.layout, c.username)
    .map((n) => ({ ...n, who: ctx.byName.get(n.username) }))
    .filter((n): n is typeof n & { who: Character } => !!n.who && !n.who.isDormant)
    .slice(0, 3);
  return mine.length ? `Your neighbours include ${list(mine.map((n) => `${n.who.name} (@${n.who.username}) at ${n.address}`))}.` : "";
}

/**
 * The part of a resident's profile about the town. Stable (a function of the roster and the plan), so it can sit in the system prompt next to
 * who they are. Empty for somebody the plan has no house for.
 */
export function townBlock(db: DB, c: Character): string {
  const ctx = townContext(db);
  const home = ctx.homes.get(c.username);
  if (!home) return "";
  const district = ctx.layout.districts.find((d) => d.id === home.district);
  // a district named after its one street ("3 Orlin Row, in Orlin Row") says the same thing twice
  const inDistrict = district && !home.address.toLowerCase().endsWith(district.name.toLowerCase()) ? `, in ${district.name}` : "";
  const lines: string[] = [`YOUR TOWN: Port Vesper. You live at ${home.address}${inDistrict}.`];
  const nb = neighboursLine(ctx, c);
  if (nb) lines.push(nb);
  lines.push(rideLine(rideOf(c)));

  const workId = workplaceFor(c.occupation);
  const work = workId ? ctx.places.get(workId) : null;
  if (work) {
    lines.push(`You work at ${work.name}.`);
    const co = workmatesOf(ctx, c);
    if (co.length) lines.push(`The people you work alongside there: ${list(co.map((o) => `${o.name} (@${o.username})`))}.`);
  }

  const reg = regularsOf(c, ctx).map((id) => ctx.places.get(id)?.name).filter((n): n is string => !!n);
  if (reg.length) lines.push(`Your usual haunts: ${list(reg)}.`);
  const rituals = RITUALS.filter((r) => belongsTo(c, r) && ctx.places.has(r.place)).map((r) => r.name);
  if (rituals.length) lines.push(`Most weeks you turn up for ${list(rituals)}.`);

  const around = DIRECTORY.map((id) => ctx.places.get(id)?.name).filter((n): n is string => !!n);
  lines.push(`Around town: ${around.join(", ")}.`);
  const faces = localsFor(DIRECTORY, (id) => ctx.places.get(id)?.name);
  if (faces) lines.push(faces);
  lines.push("You pass people you know in these places all the time. What is around you is background: you mention it only when it matters to you.");
  return lines.join("\n");
}

/** Residents this one has already had something to do with (so they would know them by name at a glance). */
function knownIds(db: DB, charId: string): Set<string> {
  const rows = db.prepare(`SELECT other_id FROM relationships WHERE char_id = ? AND (familiarity >= 0.1 OR interaction_count > 0)`).all(charId) as { other_id: string }[];
  return new Set(rows.map((r) => r.other_id));
}

/** "Rain" in plain words for somebody standing in it. */
function weatherLine(label: string): string {
  return label === "clear" ? "The weather is clear." : `The weather: ${label}.`;
}

/**
 * One short paragraph for this turn: where the resident is right now, who else is there, anything they ran into lately, the weather when they
 * are out in it, and now and then a small thing they notice. Empty when there is nothing to say (asleep or away).
 */
export function whereYouAre(db: DB, c: Character, nowSim: number): string {
  const s = getSettings(db);
  if (!s["town.encounters"] && !s["town.sightLines"] && !s["town.happenings"]) return "";
  const ctx = townContext(db, nowSim);
  const home = ctx.homes.get(c.username);
  if (!home) return "";
  const w = whereIs(c, nowSim, ctx);
  if (w.doing === "away" || w.doing === "asleep") return "";

  const slot = Math.floor((nowSim + (seeded(`phase:${c.id}`)() * SLOT_MS)) / SLOT_MS);
  const r = seeded(`where:${c.id}:${slot}`);
  const parts: string[] = [];
  const place = w.at === "home" ? null : placeName(ctx, w.at);

  if (w.doing === "home") parts.push(`You are at home (${home.address}).`);
  else if (w.doing === "working") parts.push(`You are at ${place}, on shift, ${pick(r, SHIFT[w.at] ?? ["at work"])}.`);
  else if (w.gathering) {
    const g = w.gathering;
    parts.push(`You are at ${place} for ${g.title}.`);
  } else if (w.plan) {
    const mate = ctx.byId.get(w.plan.withId);
    parts.push(mate ? `You are out at ${place} to meet ${firstName(mate.name)} (@${mate.username}), as you arranged.` : `You are out at ${place} to meet someone, as you arranged.`);
  } else if (w.errand) {
    parts.push(`You are out at ${place}, ${w.errand.label}.`);
  } else if (w.roam) {
    parts.push(roamLine(rideOf(c)));
  } else {
    parts.push(`You are out at ${place}, ${pick(r, VISIT[w.at] ?? ["passing through"])}.`);
    if (w.ritual) parts.push(`It is ${w.ritual.name}.`);
  }

  if (place && !w.roam) {
    const known = knownIds(db, c.id);
    const here = ctx.chars.filter((o) => o.id !== c.id && !o.isDormant && whereIs(o, nowSim, ctx).at === w.at);
    const names = here.filter((o) => known.has(o.id)).slice(0, 4).map((o) => firstName(o.name));
    const strangers = here.filter((o) => !known.has(o.id)).length;
    const bits = [...names, ...(strangers ? [`${strangers === 1 ? "one person" : `${strangers} people`} you don't know by name`] : [])];
    if (bits.length) parts.push(`Also there: ${list(bits)}.`);
  }

  const faces = place && !w.gathering && !w.roam ? localsLine(w.at, nowSim) : "";
  if (faces) parts.push(faces);

  const going = s["town.happenings"] && place && !w.roam ? happeningAtPlace(nowSim, w.at) : null;
  if (going) parts.push(`Going on here: ${going.text}.`);

  for (const e of recentEncounters(db, c.id, nowSim, 3 * HOUR, 2)) {
    parts.push(`You ran into ${firstName(e.name)} (@${e.username}) at ${placeName(ctx, e.place)} ${e.simTime > nowSim - MIN ? "just now" : simAgo(e.simTime, nowSim)}.`);
  }

  const label = weatherFor(nowSim).label;
  // not on every turn: a line that says "mist" to everyone who is outdoors, all day, puts mist into every second post in town
  const wr = r();
  if ((place && OUTDOORS.has(w.at) && wr < 0.3) || (label !== "clear" && wr < 0.1)) parts.push(weatherLine(label));

  if (s["town.sightLines"] && place && r() < 0.2) {
    const sights = SIGHTS[w.at];
    if (sights?.length) parts.push(`You notice that ${pick(r, sights)}.`);
  }
  return `WHERE YOU ARE: ${parts.join(" ")}`;
}
