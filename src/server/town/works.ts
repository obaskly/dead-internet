import type { DB } from "../db";
import type { TownLayout, TownMarks, TownWork } from "@/lib/town";
import { doorPoint } from "@/lib/town";
import { edgeKey, reachable, roadGraph } from "@/lib/townPath";
import { DAY, HOUR, MIN, dayOfWeek } from "../clock";
import { DISTRICTS } from "./plan";
import { seeded } from "./geometry";
import { weatherFor } from "@/lib/weather";

/**
 * The town changes. A road is dug up for a fortnight, a cafe shuts for a refit, the painters put scaffolding up a house, a tree comes down
 * in a storm. Each leaves something behind: new black tarmac where the hole was, a house a different colour, a stump. A shop can also be
 * shut for a while because its licence was held up (that one comes from a resident's own life, in the database).
 *
 * The schedule is a pure function of the date and the layout, seeded week by week from `WORKS_EPOCH` (nothing before it is ever dug up), so
 * the map, a resident's sense of where they are and the memories they are given all agree, and nothing has to be stored. Everything here is
 * ordinary town life, worded plainly, and none of it touches the town's strange parts or how the world is made (`tests/works.test.ts` scans it).
 */

/** Monday 23 November 2026: the first week anything is done to the town. */
export const WORKS_EPOCH = Date.UTC(2026, 10, 23);
const WEEK = 7 * DAY;

export type WorkKind = TownWork["kind"];

export interface Work {
  id: string;
  kind: WorkKind;
  start: number;
  end: number;
  /** road: the two graph nodes of the dug-up edge, the stretch dug, the road's width and its name */
  nodes?: [number, number];
  a?: [number, number];
  b?: [number, number];
  width?: number;
  street?: string;
  /** refit / closed */
  place?: string;
  /** scaffold: whose house, and the colour it goes from and to */
  owner?: string;
  wall?: { from: string; to: string };
  /** fallen: index into the layout's trees */
  tree?: number;
}

/** Shops and cafes that have a refit now and then (their staff are in, doing it; customers are not). */
export const REFITS = ["grindhouse", "bakery", "fade", "anchor"];
/** Workplaces a resident runs themselves: held-up paperwork shuts them. */
export const OWN_BUSINESS = new Set(["tacos", "fade", "grindhouse", "bakery"]);

/** A tree lies where it fell for this long before it is cut up and taken away (a stump stays). */
export const FALLEN_MS = 3 * DAY;
/** New tarmac is "new" for this long; a stump for this long. */
export const PATCH_DAYS = 120;
export const STUMP_DAYS = 200;

// ---------------------------------------------------------------------------------------------------------------------------------
// colours, in plain words

/** "cream", "sage green", "brick red": what a resident would call the colour of a house. */
export function colourName(hex: string): string {
  const n = parseInt(hex.replace("#", ""), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const s = max === min ? 0 : l > 0.5 ? (max - min) / (2 - max - min) : (max - min) / (max + min);
  let h = 0;
  if (max !== min) {
    if (max === r) h = ((g - b) / (max - min) + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / (max - min) + 2) * 60;
    else h = ((r - g) / (max - min) + 4) * 60;
  }
  if (s < 0.12) return l > 0.85 ? "white" : l > 0.6 ? "pale grey" : "grey";
  if (h < 20 || h >= 340) return l > 0.7 ? "pale pink" : "brick red";
  if (h < 45) return l > 0.75 ? "cream" : l > 0.55 ? "sand" : "terracotta";
  if (h < 70) return l > 0.75 ? "pale yellow" : "ochre";
  if (h < 170) return l > 0.7 ? "pale green" : "sage green";
  if (h < 260) return l > 0.7 ? "pale blue" : "slate blue";
  return l > 0.7 ? "lilac" : "plum";
}

// ---------------------------------------------------------------------------------------------------------------------------------
// what can be dug up

interface RoadEdge {
  a: number;
  b: number;
  key: number;
  width: number;
  street: string;
}

const edgeMemo = new WeakMap<TownLayout, RoadEdge[]>();

function distToSeg(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

/** The street an edge runs along (its middle is on the street's line), or null. */
function streetOf(layout: TownLayout, ax: number, az: number, bx: number, bz: number) {
  const mx = (ax + bx) / 2;
  const mz = (az + bz) / 2;
  for (const s of layout.streets) {
    for (let i = 0; i + 1 < s.pts.length; i++) {
      const [x0, z0] = s.pts[i];
      const [x1, z1] = s.pts[i + 1];
      if (distToSeg(mx, mz, x0, z0, x1, z1) < 1) return s;
    }
  }
  return null;
}

/**
 * Edges that can be dug up: a proper street, avenue or lane (never the ring road or the promenade, which the buses and the cars cruising use,
 * nor a path), long enough, clear of a square, and not the only way to anywhere (with it shut, every node can still be reached by car).
 */
export function diggableEdges(layout: TownLayout): RoadEdge[] {
  const hit = edgeMemo.get(layout);
  if (hit) return hit;
  const n = layout.nodes.length;
  const g = roadGraph(layout.nodes, layout.edges);
  const out: RoadEdge[] = [];
  for (const [a, b, width] of layout.edges) {
    const [ax, az] = layout.nodes[a];
    const [bx, bz] = layout.nodes[b];
    if (Math.hypot(bx - ax, bz - az) < 12) continue;
    const s = streetOf(layout, ax, az, bx, bz);
    if (!s || !(s.kind === "street" || s.kind === "avenue" || s.kind === "lane")) continue;
    if (layout.squares.some((q) => distToSeg(q.x, q.z, ax, az, bx, bz) < q.r + 4)) continue;
    const key = edgeKey(a, b, n);
    if (reachable(g, a, new Set([key])) < n) continue;
    out.push({ a, b, key, width: width ?? s.width, street: s.name });
  }
  edgeMemo.set(layout, out);
  return out;
}

const neighbourMemo = new WeakMap<TownLayout, Map<number, number>>();

/** How many homes and places have their door beside the stretch of this edge that would be dug. */
function edgeNeighbours(layout: TownLayout, e: RoadEdge): number {
  let m = neighbourMemo.get(layout);
  if (!m) neighbourMemo.set(layout, (m = new Map()));
  const hit = m.get(e.key);
  if (hit !== undefined) return hit;
  const s = digStretch(layout, e);
  const w: Work = { id: "", kind: "road", start: 0, end: 0, a: s.a, b: s.b, width: e.width };
  const n = homesBeside(layout, w).length + layout.places.filter((p) => {
    const d = doorPoint(p);
    return besideRoad(w, d.x, d.z);
  }).length;
  m.set(e.key, n);
  return n;
}

/** The stretch of an edge that is dug: the middle of it, at most 22 long, clear of the junctions at its ends. */
function digStretch(layout: TownLayout, e: RoadEdge): { a: [number, number]; b: [number, number] } {
  const [ax, az] = layout.nodes[e.a];
  const [bx, bz] = layout.nodes[e.b];
  const len = Math.hypot(bx - ax, bz - az);
  const keep = Math.min(22, len - 9);
  const t0 = 0.5 - keep / len / 2;
  const t1 = 0.5 + keep / len / 2;
  const at = (t: number): [number, number] => [Math.round((ax + (bx - ax) * t) * 10) / 10, Math.round((az + (bz - az) * t) * 10) / 10];
  return { a: at(t0), b: at(t1) };
}

const hashPick = <T,>(items: T[], key: (t: T) => string): T | null => {
  let best: T | null = null;
  let bv = Infinity;
  for (const it of items) {
    const v = seeded(key(it))();
    if (v < bv) {
      bv = v;
      best = it;
    }
  }
  return best;
};

// ---------------------------------------------------------------------------------------------------------------------------------
// the schedule

const overlaps = (w: Work, start: number, end: number) => w.start < end && start < w.end;

/** Was it a stormy night (heavy rain in the small hours of this UTC day)? */
export function stormyNight(day: number): boolean {
  for (let h = 0; h < 6; h++) if (weatherFor(day * DAY + h * HOUR + 30 * MIN).rain > 0.55) return true;
  return false;
}

const scheduleMemo = new WeakMap<TownLayout, { upto: number; diedSig: string; list: Work[] }>();

/**
 * Every piece of work planned up to `upTo` (sim ms), oldest first. `diedAt` = owner username -> when they died: nobody paints a house that
 * stands empty. Pure: the same layout and date always give the same list.
 */
export function worksSchedule(layout: TownLayout, upTo: number, diedAt: ReadonlyMap<string, number> = new Map()): Work[] {
  const diedSig = [...diedAt.entries()].map(([k, v]) => `${k}:${v}`).sort().join(",");
  const weeks = Math.max(0, Math.floor((upTo - WORKS_EPOCH) / WEEK) + 1);
  const memo = scheduleMemo.get(layout);
  if (memo && memo.diedSig === diedSig && memo.upto === weeks) return memo.list;
  const list: Work[] = [];
  const edges = diggableEdges(layout);
  const homes = layout.homes;
  const empty = (owner: string, at: number) => {
    const d = diedAt.get(owner);
    return d !== undefined && d <= at;
  };
  for (let k = 0; k < weeks; k++) {
    const week = WORKS_EPOCH + k * WEEK;
    const r = seeded(`works:${k}`);

    // the road works. The first week is fixed, so the town is not untouched on the first day: a street is dug up from the Wednesday
    const road = k === 0 || r() < 0.55;
    if (road && edges.length) {
      const start = k === 0 ? week + 2 * DAY + 7.5 * HOUR : week + Math.floor(r() * 5) * DAY + 7.5 * HOUR;
      const end = start + (k === 0 ? 10 : 6 + Math.floor(r() * 9)) * DAY + 9.5 * HOUR;
      const busy = new Set(list.filter((w) => w.kind === "road" && overlaps(w, start - 30 * DAY, end)).map((w) => w.street));
      // somewhere people live or go: a hole in the road nobody passes is not news to anyone
      const lived = edges.filter((x) => !busy.has(x.street) && edgeNeighbours(layout, x) >= (k === 0 ? 3 : 1));
      const e = hashPick(lived, (x) => `road:${k}:${x.key}`);
      if (e) {
        const s = digStretch(layout, e);
        list.push({ id: `road-${k}`, kind: "road", start, end, nodes: [e.a, e.b], a: s.a, b: s.b, width: e.width, street: e.street });
      }
    }

    // a refit: a shop closes for most of a week
    if (k > 0 && r() < 0.28) {
      const start = week + Math.floor(r() * 2) * DAY + 7 * HOUR;
      const end = start + (4 + Math.floor(r() * 5)) * DAY;
      const recent = new Set(list.filter((w) => w.kind === "refit" && w.end > start - 120 * DAY).map((w) => w.place));
      const free = REFITS.filter((p) => !recent.has(p) && layout.places.some((x) => x.id === p));
      if (free.length) {
        const place = free[Math.floor(r() * free.length) % free.length];
        list.push({ id: `refit-${k}`, kind: "refit", start, end, place });
      }
    }

    // a house painted: scaffolding up the front for a week or so, and a new colour after
    const paint = k === 0 || r() < 0.5;
    if (paint && homes.length) {
      const start = k === 0 ? week + 3 * DAY + 8 * HOUR : week + Math.floor(r() * 4) * DAY + 8 * HOUR;
      const end = start + (k === 0 ? 7 : 5 + Math.floor(r() * 5)) * DAY + 8 * HOUR;
      const h = hashPick(homes, (x) => `paint:${k}:${x.owner}`);
      const painting = h && list.some((w) => w.kind === "scaffold" && w.owner === h.owner && w.end > start - 365 * DAY);
      if (h && !painting && !empty(h.owner, start)) {
        const from = currentWall(list, h.owner, h.wall);
        const palette = (DISTRICTS.find((d) => d.id === h.district)?.walls ?? []).filter((c) => c.toLowerCase() !== from.toLowerCase() && colourName(c) !== colourName(from));
        if (palette.length) list.push({ id: `paint-${k}`, kind: "scaffold", start, end, owner: h.owner, wall: { from, to: palette[Math.floor(r() * palette.length) % palette.length] } });
      }
    }

    // a tree down after a stormy night (looked at day by day)
    for (let d = 0; d < 7; d++) {
      const day = Math.floor(week / DAY) + d;
      if (day * DAY > upTo) break;
      if (!stormyNight(day) || seeded(`fall:${day}`)() >= 0.25 || !layout.trees.length) continue;
      // a storm that brings one down is news for weeks: not another for a fortnight
      if (list.some((w) => w.kind === "fallen" && w.start > day * DAY - 14 * DAY)) continue;
      const down = new Set(list.filter((w) => w.kind === "fallen").map((w) => w.tree));
      const idx = layout.trees.map((_, i) => i).filter((i) => !down.has(i) && layout.trees[i][2] >= 0.9);
      const tree = hashPick(idx, (i) => `fall:${day}:${i}`);
      if (tree === null) continue;
      const start = day * DAY + 4 * HOUR;
      list.push({ id: `fallen-${day}`, kind: "fallen", start, end: start + FALLEN_MS + 6 * HOUR, tree });
    }
  }
  list.sort((a, b) => a.start - b.start);
  scheduleMemo.set(layout, { upto: weeks, diedSig, list });
  return list;
}

/** The colour a house is painted before `owner`'s next job, from the jobs already listed. */
function currentWall(list: Work[], owner: string, original: string): string {
  let wall = original;
  for (const w of list) if (w.kind === "scaffold" && w.owner === owner && w.wall) wall = w.wall.to;
  return wall;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// shops shut because a resident's paperwork was held up (from their life in the database)

interface ClosureRow {
  id: string;
  char_id: string;
  occupation: string;
  reveal_sim: number;
}

/** A licence that was turned down shuts the resident's own business for about a week from the day they heard. */
export function closuresFromLife(db: DB, now: number, workplaceOf: (occupation: string) => string | null): Work[] {
  const rows = db
    .prepare(
      `SELECT p.id, p.char_id, c.occupation, p.reveal_sim FROM projects p JOIN characters c ON c.id = p.char_id
        WHERE p.kind = 'licence' AND p.passes = 0 AND p.reveal_sim <= ? AND p.reveal_sim > ? AND c.died_sim IS NULL`
    )
    .all(now + 2 * DAY, now - 30 * DAY) as ClosureRow[];
  const out: Work[] = [];
  for (const r of rows) {
    const place = workplaceOf(r.occupation);
    if (!place || !OWN_BUSINESS.has(place)) continue;
    const days = 4 + Math.floor(seeded(`shut:${r.id}`)() * 5);
    out.push({ id: `closed-${r.id}`, kind: "closed", start: r.reveal_sim, end: r.reveal_sim + days * DAY, place, owner: r.char_id });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// reading the list

export const activeAt = (list: Work[], now: number): Work[] => list.filter((w) => w.start <= now && now < w.end);

/** The refit or closure a place is under at this moment, or null. */
export function shutAt(list: Work[], place: string, now: number): Work | null {
  for (const w of list) if ((w.kind === "refit" || w.kind === "closed") && w.place === place && w.start <= now && now < w.end) return w;
  return null;
}

/** The day it opens again, as a word: "Friday", or "tomorrow". */
export function reopensWord(end: number, now: number): string {
  const days = Math.floor(end / DAY) - Math.floor(now / DAY);
  if (days <= 0) return "later today";
  if (days === 1) return "tomorrow";
  if (days < 7) return ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][dayOfWeek(end)];
  return "next week";
}

/** Is a point (a house's door) right beside a stretch of dug-up road? */
export function besideRoad(w: Work, x: number, z: number): boolean {
  if (w.kind !== "road" || !w.a || !w.b) return false;
  return distToSeg(x, z, w.a[0], w.a[1], w.b[0], w.b[1]) <= (w.width ?? 6) / 2 + 9;
}

/** Owners of homes beside a dug-up stretch. */
export function homesBeside(layout: TownLayout, w: Work): string[] {
  return layout.homes.filter((h) => {
    const d = doorPoint(h);
    return besideRoad(w, d.x, d.z);
  }).map((h) => h.owner);
}

/** Owners of homes within `reach` of a fallen tree. */
export function homesNearTree(layout: TownLayout, tree: number, reach = 25): string[] {
  const t = layout.trees[tree];
  if (!t) return [];
  return layout.homes.filter((h) => Math.hypot(h.x - t[0], h.z - t[1]) <= reach).map((h) => h.owner);
}

/** The places within `reach` of a fallen tree (the park it fell in, a shop it fell outside). */
export function placesNearTree(layout: TownLayout, tree: number, reach = 18): string[] {
  const t = layout.trees[tree];
  if (!t) return [];
  return layout.places.filter((p) => Math.hypot(p.x - t[0], p.z - t[1]) <= reach + Math.max(p.w, p.d) / 2).map((p) => p.id);
}

const SIGN: Record<WorkKind, (w: Work, now: number) => string> = {
  road: () => "ROAD CLOSED",
  refit: (w, now) => `CLOSED FOR REFIT · OPEN AGAIN ${reopensWord(w.end, now).toUpperCase()}`,
  closed: () => "CLOSED · SORRY FOR ANY INCONVENIENCE",
  scaffold: () => "",
  fallen: () => "",
};

/** What the browser is sent: only where things are and a board's few words. Nothing about whose paperwork or why. */
export function publicWorks(list: Work[], now: number): TownWork[] {
  return activeAt(list, now).map((w) => {
    const out: TownWork = { id: w.id, kind: w.kind, until: w.end, sign: SIGN[w.kind](w, now) };
    if (w.kind === "road") Object.assign(out, { a: w.a, b: w.b, width: w.width, nodes: w.nodes });
    if (w.place) out.place = w.place;
    if (w.kind === "scaffold") out.owner = w.owner;
    if (w.tree !== undefined) out.tree = w.tree;
    return out;
  });
}

/** What is left of past works (new tarmac, stumps) and which houses stand empty. */
export function worksMarks(layout: TownLayout, list: Work[], now: number, emptyHomes: string[]): Omit<TownMarks, "dressed"> {
  const patches: TownMarks["patches"] = [];
  const stumps: number[] = [];
  for (const w of list) {
    if (w.end > now) continue;
    const days = Math.floor((now - w.end) / DAY);
    if (w.kind === "road" && w.a && w.b && days < PATCH_DAYS) patches.push([w.a[0], w.a[1], w.b[0], w.b[1], w.width ?? 6, days]);
    if (w.kind === "fallen" && w.tree !== undefined && days < STUMP_DAYS) stumps.push(w.tree);
  }
  return { patches, stumps, toLet: emptyHomes.filter((o) => layout.homes.some((h) => h.owner === o)) };
}

/** The layout with every finished paint job applied (a house stays the colour it was painted). A copy: the cached layout is not touched. */
export function repainted(layout: TownLayout, list: Work[], now: number): TownLayout {
  const walls = new Map<string, string>();
  for (const w of list) if (w.kind === "scaffold" && w.end <= now && w.owner && w.wall) walls.set(w.owner, w.wall.to);
  if (!walls.size) return layout;
  return { ...layout, homes: layout.homes.map((h) => (walls.has(h.owner) ? { ...h, wall: walls.get(h.owner)! } : h)) };
}

/** For the operator: what is on now and how much has been done. */
export function worksStats(list: Work[], now: number): { now: Record<string, number>; total: number } {
  const counts: Record<string, number> = {};
  for (const w of activeAt(list, now)) counts[w.kind] = (counts[w.kind] ?? 0) + 1;
  return { now: counts, total: list.filter((w) => w.start <= now).length };
}
