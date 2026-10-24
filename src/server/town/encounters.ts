import type { DB } from "../db";
import { tx } from "../db";
import { DAY, HOUR, MIN } from "../clock";
import { firstName } from "@/lib/names";
import { weatherFor } from "@/lib/weather";
import { getSettings } from "../settings";
import { newId } from "../util/ids";
import { oneLine } from "../util/text";
import { addMemory } from "../world/memory";
import { addPersonFact, recordInteraction } from "../world/ledger";
import { applyDelta, touchInteraction } from "../world/relationships";
import type { Character } from "../world/types";
import { NEIGHBOUR_REACH, parseAddress } from "./homes";
import { seeded } from "./layout";
import { chatTopic, pick, SHIFT, VISIT } from "./phrases";
import { PUBLIC_VENUES, placeName, regularsOf, townContext, whereIs, type TownContext, type Where } from "./whereabouts";

/**
 * Chance meetings. Residents take a turn only a dozen times a day, so two of them standing in the same café would never find out unless
 * somebody writes it down. This does: when two people are in the same place at the same time (the SAME answer the map draws), a deterministic
 * roll decides whether they notice each other, and if so both get the same short memory, a private ledger row, and a very small step in how
 * well they know each other. Code only: no model calls. The rolls are seeded, so a repeat tick finds the same answer and writes nothing twice.
 *
 * Privacy: an encounter is private (the ledger row is `is_private`, the table is never read by a public page). The memory carries only what a
 * person standing there would see: what the other was doing, how well they know each other, the weather, and sometimes the other's PUBLIC
 * post from the last day. Never a worry, a secret, a private message or anything from an anonymous community.
 */

export type EncounterKind = "chance" | "ritual" | "regular" | "work" | "neighbour";

/** Rolls are fixed per pair, place and 90-minute stretch, so ticks in between agree with each other. */
export const BUCKET_MS = 90 * MIN;
/** After a run-in, a resident is not drawn into another for this long. */
const SOCIAL_COOLDOWN_MS = 60 * MIN;
/** A worker serving customers is met more often than somebody out for the evening. */
const WORK_COOLDOWN_MS = 25 * MIN;
const WORK_PER_DAY = 4;
const PAIR_PER_DAY = 2;
const SAME_PLACE_MS = 6 * HOUR;
const MAX_PER_TICK = 6;

const lastRun = new WeakMap<DB, number>();

interface Tally {
  social: number;
  work: number;
  lastSocial: number;
  lastWork: number;
}

const blank = (): Tally => ({ social: 0, work: 0, lastSocial: -Infinity, lastWork: -Infinity });

interface Candidate {
  x: Character;
  y: Character;
  wx: Where;
  wy: Where;
  place: string;
  kind: EncounterKind;
  p: number;
  r: number;
  bucket: number;
  fam: number;
  strained: boolean;
}

function doorsBetween(ctx: TownContext, a: string, b: string): number | null {
  const ha = ctx.homes.get(a);
  const hb = ctx.homes.get(b);
  const pa = ha && parseAddress(ha.address);
  const pb = hb && parseAddress(hb.address);
  if (!pa || !pb || pa.street !== pb.street) return null;
  const d = Math.abs(pa.number - pb.number);
  return d <= NEIGHBOUR_REACH ? d : null;
}

/** Everyone who could be run into right now, by place. Asleep, away and at-home people are out of reach; two people on shift at the same place are colleagues, not a chance meeting. */
function present(ctx: TownContext, nowSim: number): Map<string, { c: Character; w: Where }[]> {
  const byPlace = new Map<string, { c: Character; w: Where }[]>();
  for (const c of ctx.chars) {
    if (c.isDormant) continue;
    const w = whereIs(c, nowSim, ctx);
    if (w.at === "home") continue;
    if (!(w.doing === "out" || (w.doing === "working" && PUBLIC_VENUES.has(w.at)))) continue;
    (byPlace.get(w.at) ?? byPlace.set(w.at, []).get(w.at)!).push({ c, w });
  }
  return byPlace;
}

/** What each pair knows of each other, taken in one query for the people who are out. */
function loadRelations(db: DB, ids: string[]): Map<string, { fam: number; tension: number; affection: number }> {
  const out = new Map<string, { fam: number; tension: number; affection: number }>();
  if (!ids.length) return out;
  const rows = db
    .prepare(`SELECT char_id, other_id, familiarity, tension, affection FROM relationships WHERE char_id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(ids)) as { char_id: string; other_id: string; familiarity: number; tension: number; affection: number }[];
  for (const r of rows) {
    const k = r.char_id < r.other_id ? `${r.char_id}|${r.other_id}` : `${r.other_id}|${r.char_id}`;
    const cur = out.get(k);
    // either side's view counts: the closer of the two, the more strained of the two
    out.set(k, cur
      ? { fam: Math.max(cur.fam, r.familiarity), tension: Math.max(cur.tension, r.tension), affection: Math.min(cur.affection, r.affection) }
      : { fam: r.familiarity, tension: r.tension, affection: r.affection });
  }
  return out;
}

interface Recent {
  tally: Map<string, Tally>;
  pairDay: Map<string, number>;
  pairPlace: Map<string, number>;
}

function loadRecent(db: DB, nowSim: number): Recent {
  const rows = db
    .prepare(`SELECT a_id, b_id, kind, place, sim_time FROM encounters WHERE sim_time >= ? ORDER BY sim_time`)
    .all(nowSim - DAY) as { a_id: string; b_id: string; kind: string; place: string; sim_time: number }[];
  const tally = new Map<string, Tally>();
  const pairDay = new Map<string, number>();
  const pairPlace = new Map<string, number>();
  for (const r of rows) {
    for (const id of [r.a_id, r.b_id]) {
      const t = tally.get(id) ?? tally.set(id, blank()).get(id)!;
      if (r.kind === "work") { t.work++; t.lastWork = Math.max(t.lastWork, r.sim_time); }
      else { t.social++; t.lastSocial = Math.max(t.lastSocial, r.sim_time); }
    }
    const k = `${r.a_id}|${r.b_id}`;
    pairDay.set(k, (pairDay.get(k) ?? 0) + 1);
    pairPlace.set(`${k}|${r.place}`, Math.max(pairPlace.get(`${k}|${r.place}`) ?? 0, r.sim_time));
  }
  return { tally, pairDay, pairPlace };
}

/** How likely these two are to notice each other here, and why. */
function weigh(ctx: TownContext, x: Character, y: Character, wx: Where, wy: Where, place: string, rel: { fam: number; tension: number; affection: number } | undefined): { kind: EncounterKind; p: number; fam: number; strained: boolean } {
  const fam = rel?.fam ?? 0;
  const hx = ctx.homes.get(x.username);
  const hy = ctx.homes.get(y.username);
  let p = 0.07 + (hx && hy && hx.district === hy.district ? 0.05 : 0);
  let kind: EncounterKind = "chance";
  if (fam >= 0.3) p += 0.22;
  const regularHere = regularsOf(x, ctx).includes(place) && regularsOf(y, ctx).includes(place);
  if (regularHere) { p += 0.2; kind = "regular"; }
  if (doorsBetween(ctx, x.username, y.username) !== null) { p += 0.25; kind = "neighbour"; }
  if (wx.doing === "working" || wy.doing === "working") {
    p = Math.max(p, 0.3) + (fam >= 0.3 ? 0.2 : 0);
    kind = "work";
  }
  if (wx.ritual && wy.ritual && wx.ritual.id === wy.ritual.id) { p = Math.max(p, 0.6); kind = "ritual"; }
  const strained = !!rel && (rel.tension > 0.5 || rel.affection < -0.2);
  if (strained) p *= 0.5; // people who are at odds do not go looking for each other
  return { kind, p: Math.min(0.85, p), fam, strained };
}

/** One of the other person's own public posts from the last day, if there is one. Never from an anonymous community. */
function recentPostOf(db: DB, charId: string, nowSim: number): string | null {
  const r = db
    .prepare(
      `SELECT p.text FROM posts p LEFT JOIN communities cm ON cm.id = p.community_id
        WHERE p.author_id = ? AND p.sim_time <= ? AND p.sim_time > ? AND p.kind != 'repost' AND COALESCE(cm.is_anonymous, 0) = 0
        ORDER BY p.sim_time DESC LIMIT 1`
    )
    .get(charId, nowSim, nowSim - DAY) as { text: string } | undefined;
  const t = r ? oneLine(r.text, 110).replace(/[“”"]/g, "'") : "";
  return t || null;
}

/** Who was doing what, in words that read the same from either side. Never the same thing twice in one scene. */
function activity(w: Where, r: () => number, not?: string): string {
  const bank = w.doing === "working" ? SHIFT : VISIT;
  const fallback = w.doing === "working" ? "at work" : "passing through";
  const words = (bank[w.at] ?? [fallback]).filter((x) => x !== not);
  return pick(r, words.length ? words : [fallback]);
}

function clauseFor(ctx: TownContext, c: Candidate, other: Character): string {
  if (c.kind === "ritual") return `It was ${c.wx.ritual!.name}, the way it usually is.`;
  if (c.kind === "neighbour") return `${firstName(other.name)} lives on your street, at ${ctx.homes.get(other.username)!.address}.`;
  if (c.kind === "regular") return "You are both regulars there.";
  return "";
}

/** What happened, fixed once per meeting so both people remember the same scene. */
interface Scene {
  actX: string;
  actY: string;
  exchange: string;
}

function sceneOf(c: Candidate, id: string, nowSim: number): Scene {
  const r = seeded(`enc-scene:${id}`);
  const actX = activity(c.wx, r);
  const actY = activity(c.wy, r, actX);
  const talk = chatTopic(r, weatherFor(nowSim).label);
  const exchange = c.strained
    ? "Things between them are still strained, so neither said much."
    : c.fam < 0.2
      ? pick(r, ["They exchanged a nod.", "They caught each other's eye and nodded.", "A nod across the room was all."])
      : c.fam < 0.5
        ? pick(r, [`They stopped for a minute and talked about ${talk}.`, "They said hello and traded a few words.", "They stopped for a quick chat."])
        : pick(r, ["They stayed a while and talked.", "They ended up talking for a good ten minutes.", "They stopped and caught up."]);
  return { actX, actY, exchange };
}

/** The neutral, third-person sentence that is kept on the encounter row. */
function beatOf(ctx: TownContext, c: Candidate, sc: Scene): string {
  return `At ${placeName(ctx, c.place)}: ${firstName(c.x.name)} was ${sc.actX}, ${firstName(c.y.name)} was ${sc.actY}. ${sc.exchange}`;
}

/** What one of them remembers. Second person, no pronouns for the other. */
function memoryFor(ctx: TownContext, db: DB, c: Candidate, sc: Scene, id: string, me: Character, other: Character, nowSim: number): string {
  const mineIsX = me.id === c.x.id;
  const o = firstName(other.name);
  const parts: string[] = [
    `Ran into ${other.name} (@${other.username}) at ${placeName(ctx, c.place)}.`,
    `You were ${mineIsX ? sc.actX : sc.actY}; ${o} was ${mineIsX ? sc.actY : sc.actX}.`,
  ];
  const clause = clauseFor(ctx, c, other);
  if (clause) parts.push(clause);
  parts.push(sc.exchange.replace(/^They /, "You ").replace(/^Things between them are/, "Things between you are").replace("neither said much", "neither said much").replace("A nod across the room was all.", "A nod across the room was all."));
  if (seeded(`enc-post:${id}:${me.id}`)() < 0.35) {
    const post = recentPostOf(db, other.id, nowSim);
    if (post) parts.push(`Earlier ${o} had posted: “${post}”`);
  }
  return parts.join(" ");
}

function record(db: DB, ctx: TownContext, c: Candidate, nowSim: number, nowReal: number): void {
  const [A, B] = c.x.id < c.y.id ? [c.x, c.y] : [c.y, c.x];
  const id = newId("enc");
  const sc = sceneOf(c, id, nowSim);
  const beat = beatOf(ctx, c, sc);
  const r = db
    .prepare(`INSERT OR IGNORE INTO encounters (id, a_id, b_id, place, kind, sim_time, bucket, beat, created_real) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(id, A.id, B.id, c.place, c.kind, nowSim, c.bucket, beat, nowReal);
  if (!r.changes) return; // another process got there first

  const first = !db.prepare(`SELECT 1 FROM interactions WHERE a_id = ? AND b_id = ? LIMIT 1`).get(A.id, B.id);
  // the first time two people meet, the ledger writes the memory itself ("First contact with ..."); after that each one keeps their own
  recordInteraction(db, { actorId: A.id, otherId: B.id, kind: "meeting", refId: id, text: first ? beat : `at ${placeName(ctx, c.place)}`, tone: "neutral", isPrivate: true, simTime: nowSim });
  if (!first) {
    for (const [me, other] of [[A, B], [B, A]] as const) {
      addMemory(db, {
        charId: me.id,
        kind: "relationship",
        content: memoryFor(ctx, db, c, sc, id, me, other, nowSim),
        importance: c.kind === "chance" ? 3 : 3.5,
        valence: c.strained ? -0.1 : 0.1,
        intensity: 0.2,
        source: "witnessed",
        people: [other.id],
        simTime: nowSim,
      });
    }
  }
  touchInteraction(db, A.id, B.id, nowSim, c.kind === "work" ? 0.4 : 0.7);
  if (!c.strained) {
    const small = c.kind === "work" ? { trust: 0.003, affection: 0.005 } : { trust: 0.005, affection: 0.008 };
    applyDelta(db, A.id, B.id, small, nowSim, "ran into each other");
    applyDelta(db, B.id, A.id, small, nowSim, "ran into each other");
  }
  if (c.kind === "ritual" || c.kind === "regular") {
    const ritual = c.wx.ritual;
    for (const [me, other] of [[A, B], [B, A]] as const) {
      addPersonFact(db, {
        charId: me.id,
        aboutId: other.id,
        fact: ritual ? `${firstName(other.name)} turns up for ${ritual.name}` : `${firstName(other.name)} is often at ${placeName(ctx, c.place)}`,
        source: "observed",
        confidence: 0.6,
        simTime: nowSim,
      });
    }
  }
}

/**
 * Notice who is standing next to whom. Returns how many meetings were written. Called from the slow maintenance tick (about every 25 s);
 * it does its work at most every `every` ms (default 45 s).
 */
export function resolveEncounters(db: DB, nowSim: number, nowReal: number, o: { every?: number } = {}): number {
  const s = getSettings(db);
  const perDay = s["town.maxEncountersPerDay"];
  if (!s["town.encounters"] || perDay <= 0) return 0;
  const gap = o.every ?? 45_000;
  const last = lastRun.get(db);
  if (last !== undefined && nowReal - last < gap) return 0;
  lastRun.set(db, nowReal);

  const ctx = townContext(db, nowSim);
  const byPlace = present(ctx, nowSim);
  const people = [...byPlace.values()].flat();
  if (people.length < 2) return 0;

  const rels = loadRelations(db, people.map((p) => p.c.id));
  const recent = loadRecent(db, nowSim);
  const bucket = Math.floor(nowSim / BUCKET_MS);

  const cands: Candidate[] = [];
  for (const [place, here] of byPlace) {
    for (let i = 0; i < here.length; i++) {
      for (let j = i + 1; j < here.length; j++) {
        const a = here[i];
        const b = here[j];
        if (a.w.doing === "working" && b.w.doing === "working") continue; // colleagues
        if (a.w.plan && a.w.plan.id === b.w.plan?.id) continue; // they came to meet each other: the plan's own record says so
        const [lo, hi] = a.c.id < b.c.id ? [a.c.id, b.c.id] : [b.c.id, a.c.id];
        const k = `${lo}|${hi}`;
        const w = weigh(ctx, a.c, b.c, a.w, b.w, place, rels.get(k));
        const roll = seeded(`enc:${k}:${place}:${bucket}`)();
        if (roll >= w.p) continue;
        cands.push({ x: a.c, y: b.c, wx: a.w, wy: b.w, place, kind: w.kind, p: w.p, r: roll / w.p, bucket, fam: w.fam, strained: w.strained });
      }
    }
  }
  if (!cands.length) return 0;
  // the likeliest meetings first, so a crowded room gives each person the one they were most bound to have
  cands.sort((m, n) => m.r - n.r || (m.x.id + m.y.id < n.x.id + n.y.id ? -1 : 1));

  const busy = new Set<string>();
  let n = 0;
  for (const c of cands) {
    if (n >= MAX_PER_TICK) break;
    if (busy.has(c.x.id) || busy.has(c.y.id)) continue;
    const [lo, hi] = c.x.id < c.y.id ? [c.x.id, c.y.id] : [c.y.id, c.x.id];
    const k = `${lo}|${hi}`;
    if ((recent.pairDay.get(k) ?? 0) >= PAIR_PER_DAY) continue;
    if (nowSim - (recent.pairPlace.get(`${k}|${c.place}`) ?? -Infinity) < SAME_PLACE_MS) continue;
    const tx_ = recent.tally.get(c.x.id) ?? blank();
    const ty_ = recent.tally.get(c.y.id) ?? blank();
    if (c.kind === "work") {
      if (tx_.work >= WORK_PER_DAY || ty_.work >= WORK_PER_DAY) continue;
      if (nowSim - tx_.lastWork < WORK_COOLDOWN_MS || nowSim - ty_.lastWork < WORK_COOLDOWN_MS) continue;
    } else {
      if (tx_.social >= perDay || ty_.social >= perDay) continue;
      if (nowSim - tx_.lastSocial < SOCIAL_COOLDOWN_MS || nowSim - ty_.lastSocial < SOCIAL_COOLDOWN_MS) continue;
    }
    tx(db, () => record(db, ctx, c, nowSim, nowReal));
    busy.add(c.x.id);
    busy.add(c.y.id);
    for (const [id, t] of [[c.x.id, tx_], [c.y.id, ty_]] as const) {
      if (c.kind === "work") { t.work++; t.lastWork = nowSim; } else { t.social++; t.lastSocial = nowSim; }
      recent.tally.set(id, t);
    }
    recent.pairDay.set(k, (recent.pairDay.get(k) ?? 0) + 1);
    recent.pairPlace.set(`${k}|${c.place}`, nowSim);
    n++;
  }
  return n;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// reading them back

export interface RecentEncounter {
  otherId: string;
  username: string;
  name: string;
  place: string;
  kind: EncounterKind;
  simTime: number;
}

/** The meetings this resident had lately (newest first). Feeds the "just now" line in their prompt. */
export function recentEncounters(db: DB, charId: string, nowSim: number, windowMs = 3 * HOUR, limit = 2): RecentEncounter[] {
  const rows = db
    .prepare(
      `SELECT e.place, e.kind, e.sim_time, o.id AS other_id, o.username, o.name
         FROM encounters e JOIN characters o ON o.id = CASE WHEN e.a_id = ? THEN e.b_id ELSE e.a_id END
        WHERE (e.a_id = ? OR e.b_id = ?) AND e.sim_time <= ? AND e.sim_time > ?
        ORDER BY e.sim_time DESC LIMIT ?`
    )
    .all(charId, charId, charId, nowSim, nowSim - windowMs, limit) as { place: string; kind: EncounterKind; sim_time: number; other_id: string; username: string; name: string }[];
  return rows.map((r) => ({ otherId: r.other_id, username: r.username, name: r.name, place: r.place, kind: r.kind, simTime: r.sim_time }));
}

/** For the operator's overview: how many meetings happened lately, how they split, who was involved and how many addresses are on file. */
export function encounterStats(db: DB, nowSim: number): { last24h: number; byKind: Record<string, number>; people: number; total: number; homes: number } {
  const rows = db.prepare(`SELECT kind, COUNT(*) AS n FROM encounters WHERE sim_time >= ? GROUP BY kind`).all(nowSim - DAY) as { kind: string; n: number }[];
  const byKind: Record<string, number> = {};
  let last24h = 0;
  for (const r of rows) { byKind[r.kind] = r.n; last24h += r.n; }
  const people = (db.prepare(`SELECT COUNT(*) AS n FROM (SELECT a_id AS id FROM encounters WHERE sim_time >= ? UNION SELECT b_id FROM encounters WHERE sim_time >= ?)`).get(nowSim - DAY, nowSim - DAY) as { n: number }).n;
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM encounters`).get() as { n: number }).n;
  const homes = (db.prepare(`SELECT COUNT(*) AS n FROM character_homes`).get() as { n: number }).n;
  return { last24h, byKind, people, total, homes };
}
