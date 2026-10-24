import type { DB } from "../db";
import type { Doing, TownBubble, TownHome, TownLayout, TownPeopleView, TownPerson, TownPlace, TownView } from "@/lib/town";
import type { Character } from "../world/types";
import { availabilityAt, listAiCharacters } from "../world/characters";
import { dayOfWeek, hourOfDay, MIN, simNow } from "../clock";
import { oneLine } from "../util/text";
import { buildLayout, seeded, workplaceFor } from "./layout";
import { bodyLook } from "./look";

/**
 * Where everybody is right now. Worked out ONLY from things that are already public or harmless: the schedule (the same one behind
 * "Asleep right now" on a profile), the job title, the district on the profile, and public posts for the speech bubbles. No model calls, no
 * private messages, no posts from anonymous communities, no relationship scores, nothing from anyone's memory.
 */

export const BUBBLE_WINDOW_MS = 20 * MIN;
const SLOT_MS = 90 * MIN;

type Leisure = { id: string; morning: number; day: number; evening: number; late: number; likes: RegExp };
const LEISURE: Leisure[] = [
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

function shiftNow(c: Character, simMs: number): boolean {
  const s = c.schedule;
  if (s.workStart === null || s.workEnd === null) return false;
  const h = hourOfDay(simMs);
  const dow = dayOfWeek(simMs);
  if (s.workStart < s.workEnd) return s.workDays.includes(dow) && h >= s.workStart && h < s.workEnd && !(h >= 12 && h < 13);
  // an overnight shift belongs to the day it started on
  return (s.workDays.includes(dow) && h >= s.workStart) || (s.workDays.includes((dow + 6) % 7) && h < s.workEnd);
}

function hoursSinceWake(c: Character, simMs: number): number {
  return (hourOfDay(simMs) - c.schedule.wake + 24) % 24;
}

function chooseLeisure(c: Character, simMs: number, places: Map<string, TownPlace>, from: { x: number; z: number }, r: () => number): string {
  const h = hourOfDay(simMs);
  const band = h >= 5 && h < 11 ? "morning" : h >= 11 && h < 17 ? "day" : h >= 17 && h < 22 ? "evening" : "late";
  const likes = [...c.interests, ...c.hobbies].join(" ");
  const weights = LEISURE.map((l) => {
    const p = places.get(l.id)!;
    const near = 1 / (1 + Math.hypot(p.x - from.x, p.z - from.z) / 70);
    return l[band] * near * (l.likes.test(likes) ? 3 : 1);
  });
  const total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) return "home";
  let pick = r() * total;
  for (let i = 0; i < LEISURE.length; i++) {
    pick -= weights[i];
    if (pick <= 0) return LEISURE[i].id;
  }
  return LEISURE[LEISURE.length - 1].id;
}

/** A spot to stand at a place: in front of a building's door, or somewhere on an open space (a park, the pier, the beach). */
function spotAt(p: TownPlace, who: string): { x: number; z: number } {
  const r = seeded(`spot:${who}:${p.id}`);
  const open = p.shape === "park" || p.shape === "field" || p.shape === "market" || p.shape === "beach" || p.shape === "pier";
  if (open) {
    const a = (r() - 0.5) * (p.w - 2);
    const b = (r() - 0.5) * (p.d - 2);
    return { x: p.x + Math.cos(p.rot) * a + Math.sin(p.rot) * b, z: p.z - Math.sin(p.rot) * a + Math.cos(p.rot) * b };
  }
  const fx = Math.sin(p.rot);
  const fz = Math.cos(p.rot);
  // the pavement is 2 wide and a building stands 0.8-1.5 back from it: stay in the strip in front of the door
  const out = p.d / 2 + (p.shape === "hall" ? 1.6 : 1.0) + r() * 0.7;
  const side = (r() - 0.5) * (p.w * 0.7);
  return { x: p.x + fx * out + fz * side, z: p.z + fz * out - fx * side };
}

/** A spot in a home's front garden, between the house and the pavement. */
function gardenSpot(h: TownHome): { x: number; z: number } {
  const r = seeded(`yard:${h.owner}`);
  const fx = Math.sin(h.rot);
  const fz = Math.cos(h.rot);
  const out = h.d / 2 + 0.75;
  const side = (r() - 0.5) * h.w * 0.55;
  return { x: h.x + fx * out + fz * side, z: h.z + fz * out - fx * side };
}

const round = (n: number) => Math.round(n * 10) / 10;

function bubbles(db: DB, now: number): Map<string, TownBubble> {
  const rows = db.prepare(
    `SELECT p.id, p.author_id, p.text, p.sim_time, pa.username AS parent_user, pa.kind AS parent_kind
       FROM posts p
       JOIN characters a ON a.id = p.author_id AND a.kind = 'ai'
       LEFT JOIN communities cm ON cm.id = p.community_id
       LEFT JOIN posts par ON par.id = p.parent_id
       LEFT JOIN characters pa ON pa.id = par.author_id
      WHERE p.sim_time > ? AND p.sim_time <= ? AND p.kind != 'repost' AND COALESCE(cm.is_anonymous, 0) = 0
      ORDER BY p.sim_time DESC`
  ).all(now - BUBBLE_WINDOW_MS, now) as { id: string; author_id: string; text: string; sim_time: number; parent_user: string | null; parent_kind: string | null }[];
  const out = new Map<string, TownBubble>();
  for (const row of rows) {
    if (out.has(row.author_id)) continue;
    const text = oneLine(row.text, 140);
    if (!text) continue;
    // a visitor is never named in the town; a resident is (their handle is already in the post's own thread)
    out.set(row.author_id, { postId: row.id, text, ago: Math.max(0, Math.round((now - row.sim_time) / MIN)), replyTo: row.parent_kind === "ai" ? row.parent_user : null });
  }
  return out;
}

function compute(db: DB, now: number): { layout: TownLayout; view: TownPeopleView } {
  const chars = listAiCharacters(db, { includeDormant: true });
  const layout = buildLayout(chars.map((c) => ({ seq: c.seq, username: c.username, location: c.location })));
  const places = new Map(layout.places.map((p) => [p.id, p]));
  const homes = new Map(layout.homes.map((h) => [h.owner, h]));
  const hiatus = new Map(
    (db.prepare(`SELECT char_id, hiatus_until_sim FROM character_state WHERE hiatus_until_sim IS NOT NULL`).all() as { char_id: string; hiatus_until_sim: number }[]).map((r) => [r.char_id, r.hiatus_until_sim])
  );
  const said = bubbles(db, now);

  const districts = new Map(layout.districts.map((d) => [d.id, d]));
  const people: TownPerson[] = [];
  for (const c of chars) {
    // somebody the town has no plot left for is not drawn (the plan has room for far more people than the world allows)
    const home = homes.get(c.username);
    if (!home) continue;
    const district = districts.get(home.district)!;
    const workId = workplaceFor(c.occupation);
    const work = workId ? places.get(workId) ?? null : null;
    const phase = seeded(`phase:${c.id}`)() * SLOT_MS;
    const slot = Math.floor((now + phase) / SLOT_MS);
    const r = seeded(`slot:${c.id}:${slot}`);

    let doing: Doing;
    let at = "home";
    const away = (hiatus.get(c.id) ?? 0) > now;
    if (away) doing = "away";
    else if (availabilityAt(c, now) === "asleep") doing = "asleep";
    else if (work && shiftNow(c, now)) {
      doing = "working";
      at = work.id;
    } else {
      const h = hourOfDay(now);
      const lateNight = h >= 23 || h < 6;
      const justUp = hoursSinceWake(c, now) < 1;
      const pOut = (0.22 + c.traits.extraversion * 0.4 + c.activityLevel * 0.12) * (lateNight ? 0.3 : 1) * (justUp ? 0.25 : 1);
      // a lunch break on a working day: somewhere near the job
      const lunch = !!work && c.schedule.workDays.includes(dayOfWeek(now)) && h >= 12 && h < 13 && c.schedule.workStart !== null && c.schedule.workStart < 12;
      if (lunch && r() < 0.45) {
        doing = "working"; // a sandwich at the desk
        at = work!.id;
      } else if (lunch || r() < pOut) {
        const from = lunch && work ? work : home;
        const pick = chooseLeisure(c, now, places, from, r);
        if (pick !== "home") {
          doing = "out";
          at = pick;
        } else doing = "home";
      } else doing = "home";
    }

    const place = at === "home" ? null : places.get(at)!;
    const spot = place ? spotAt(place, c.username) : gardenSpot(home);
    const label =
      doing === "away" ? "Away for a while"
      : doing === "asleep" ? "Asleep at home"
      : doing === "working" ? `At work · ${place!.name}`
      : doing === "out" ? `At ${place!.name}`
      : `At home in ${district.name}`;

    people.push({
      username: c.username,
      name: c.name,
      occupation: c.occupation,
      seed: c.avatarSeed || c.id,
      district: district.id,
      look: bodyLook(c.avatarSeed || c.id, c.age),
      doing,
      at,
      label,
      x: round(spot.x),
      z: round(spot.z),
      node: place ? place.node : home.node,
      bubble: doing === "asleep" || doing === "away" ? null : said.get(c.id) ?? null,
    });
  }
  return { layout, view: { now, rev: layout.rev, people } };
}

export function townPeople(db: DB, now = simNow(db)): TownPeopleView {
  return compute(db, now).view;
}

let memo: { db: DB; at: number; view: TownView } | null = null;

/** The town and everyone in it. Cached for a few seconds: every visitor polls it. */
export function getTownView(db: DB, o: { fresh?: boolean } = {}): TownView {
  const t = Date.now();
  if (!o.fresh && memo && memo.db === db && t - memo.at < 5000) return memo.view;
  const { layout, view } = compute(db, simNow(db));
  const full: TownView = { ...view, layout };
  memo = { db, at: t, view: full };
  return full;
}
