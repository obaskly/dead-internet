import type { DB } from "../db";
import { ENCLOSED_SHAPES, TRUCK, WORLD, doorPoint, placeToWorld } from "@/lib/town";
import type { TownBubble, TownCompanion, TownGrave, TownHappening, TownHome, TownLayout, TownPeopleView, TownPerson, TownPlace, TownView } from "@/lib/town";
import { MIN, simNow } from "../clock";
import { companionFor, kinOf, withParent } from "../kin/kin";
import { oneLine } from "../util/text";
import { getSettings } from "../settings";
import { happeningsAt } from "./happenings";
import { seeded } from "./layout";
import { bodyLook } from "./look";
import { sceneBubbles } from "./scenes";
import { rideOf } from "./vehicles";
import { townContext, whereIs } from "./whereabouts";

/**
 * Where everybody is right now. Worked out ONLY from things that are already public or harmless: the schedule (the same one behind
 * "Asleep right now" on a profile), the job title, the district on the profile, and public posts for the speech bubbles. No model calls, no
 * private messages, no posts from anonymous communities, no relationship scores, nothing from anyone's memory.
 */

export const BUBBLE_WINDOW_MS = 20 * MIN;

/** A spot to stand at a place: in front of a building's door, or somewhere on an open space (a park, the pier, the beach). */
function spotAt(p: TownPlace, who: string): { x: number; z: number } {
  const r = seeded(`spot:${who}:${p.id}`);
  const open = p.shape === "park" || p.shape === "field" || p.shape === "market" || p.shape === "beach" || p.shape === "pier" || p.shape === "yard";
  if (open) {
    const a = (r() - 0.5) * (p.w - 2);
    const b = (r() - 0.5) * (p.d - 2);
    const z = p.z - Math.sin(p.rot) * a + Math.cos(p.rot) * b;
    // the beach is dry sand to the seaward edge of the place: people stand on it, never in the swash
    return { x: p.x + Math.cos(p.rot) * a + Math.sin(p.rot) * b, z: p.shape === "beach" ? Math.min(z, WORLD.shore + 2.8) : z };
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
  const ctx = townContext(db);
  const { layout, chars, places, homes } = ctx;
  const said = bubbles(db, now);
  const overheard = sceneBubbles(db, now);

  const districts = new Map(layout.districts.map((d) => [d.id, d]));
  const people: TownPerson[] = [];
  const graves: TownGrave[] = [];
  const companions: TownCompanion[] = [];
  const dead = chars.filter((c) => c.diedSim && c.diedSim <= now).sort((a, b) => (a.diedSim ?? 0) - (b.diedSim ?? 0));
  dead.forEach((c, i) => graves.push({ key: `grave_${c.id}`, name: c.name, username: c.username, slot: i, year: new Date(c.diedSim!).getUTCFullYear() }));
  for (const c of chars) {
    // the dead are not walking about: they are in the cemetery
    if (c.diedSim && c.diedSim <= now) continue;
    // somebody the town has no plot left for is not drawn (the plan has room for far more people than the world allows)
    const home = homes.get(c.username);
    if (!home) continue;
    const district = districts.get(home.district)!;
    const { doing, at, roam } = whereIs(c, now, ctx);
    // a few words overheard at a table: only while they are still at that place, and a post (which can be opened) wins
    const heard = overheard.get(c.id);
    const chat: TownBubble | null = heard && doing === "out" && at === heard.place ? { postId: null, text: heard.text, ago: heard.ago, replyTo: null } : null;

    const place = at === "home" ? null : places.get(at)!;
    // in a house or an enclosed building they are INSIDE: the body is not in the street, and x/z is the door they come out of
    const indoors = doing !== "away" && (!place || ENCLOSED_SHAPES.includes(place.shape));
    // whoever works a food truck is IN it, behind the serving hatch, where a passer-by can see them
    const cooking = doing === "working" && place?.shape === "truck";
    const spot = cooking ? placeToWorld(place!, TRUCK.hatchX, TRUCK.cookZ) : indoors ? doorPoint(place ?? home) : place ? spotAt(place, c.username) : gardenSpot(home);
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
      look: bodyLook(c.avatarSeed || c.id, c.age, c.identity.pronouns),
      doing,
      at,
      label,
      x: round(spot.x),
      z: round(spot.z),
      node: place ? place.node : home.node,
      bubble: doing === "asleep" || doing === "away" ? null : said.get(c.id) ?? chat,
      indoors,
      facing: round((place ?? home).rot),
      lift: cooking ? TRUCK.floor : 0,
      ride: rideOf(c),
      ...(roam ? { roam: true } : {}),
    });
    // children go along when the parent is out in the open (a shop or a hall is somewhere to leave a pram, not to draw it)
    if (doing === "out" && !indoors) for (const k of withParent(kinOf(db, c.id), now)) companions.push(companionFor(k, c, now));
  }
  const happenings: TownHappening[] = getSettings(db)["town.happenings"]
    ? happeningsAt(now).flatMap((h) => {
        const p = places.get(h.place);
        return p ? [{ place: h.place, placeName: p.name, text: h.text }] : [];
      })
    : [];
  return { layout, view: { now, rev: layout.rev, people, companions, graves, happenings } };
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
