import type { DistrictId, HomeStyle, TownHome, TownLayout, TownLot, TownPlace } from "@/lib/town";
import { PAVEMENT, WORLD } from "@/lib/town";
import { hashString } from "../util/rng";
import {
  boxCircleClash, boxesClash, footprint, makePoly, pointInBox, project, r1, r2, sampleAt, seeded,
  type Box, type Poly, type V,
} from "./geometry";
import { DISTRICTS, LOT_STYLES, OVERFLOW_DISTRICT, PLACE_DEFS, SHORE, SQUARES, STREETS, type DistrictDef, type PlaceDef, type StreetDef } from "./plan";

export { seeded } from "./geometry";
export { DISTRICTS, SHORE } from "./plan";

/**
 * Port Vesper as a place. The streets, the squares, the workplaces and haunts and every plot a house could stand on come from `plan.ts`
 * and are the same whoever lives in town. A resident only picks a plot: the k-th resident of a district gets that district's k-th plot
 * (nearest its heart first), so a newcomer takes the next free one and nobody has to move. Plots left over show as empty houses,
 * building sites and garden plots.
 */

/** Where a job is done, from the words of the job title. First match wins, so the specific ones come first. Retired people have no workplace. */
const WORK_RULES: [RegExp, string][] = [
  [/\bretired\b/i, ""],
  [/lumen labs/i, "lumen"],
  [/ledger|reporter|journalis/i, "ledger"],
  [/grindhouse|barista/i, "grindhouse"],
  [/harbourview|hotel|pastry|chef/i, "hotel"],
  [/port authority|ferry|deckhand|harbou?r ?master|dock/i, "port"],
  [/radio|\bdj\b/i, "radio"],
  [/museum|curator/i, "museum"],
  [/playhouse|stage|theatre|theater/i, "playhouse"],
  [/bakery|baker/i, "bakery"],
  [/taco|food[- ]truck/i, "tacos"],
  [/nurse|paramedic|medic|doctor|hospital|surgeon/i, "hospital"],
  [/police/i, "police"],
  [/defender|lawyer|attorney|judge|court|solicitor/i, "court"],
  [/council|policy|city hall|mayor|planning/i, "hall"],
  [/librar/i, "library"],
  [/student|undergraduate|\bphd\b|university|professor|lecturer|astrophysic|researcher/i, "uni"],
  [/vesper savings|credit analyst|bank teller|\bbank(er)?\b/i, "bank"],
  [/kestrel|analytics|software|engineer|analyst|developer/i, "kestrel"],
  [/teacher|coach|school/i, "school"],
  [/barber/i, "fade"],
  [/tattoo|design|photograph|singer|guitar|musician|creator|zine|stream|architect|artist|writer/i, "studios"],
  [/capital|investor|venture|accountant|banker|finance/i, "capital"],
  [/real[- ]estate|realtor|estate agent/i, "estates"],
  [/\bvet/i, "vets"],
  [/garden|farm/i, "gardens"],
  [/bus|driver|delivery|courier|metro/i, "depot"],
  [/electric|weld|union|plumb|mechanic|carpent|builder/i, "workshops"],
  [/social worker|therapist|nonprofit|fundrais|organi[sz]er|columnist|counsel/i, "centre"],
];

export function workplaceFor(occupation: string): string | null {
  for (const [re, id] of WORK_RULES) if (re.test(occupation)) return id || null;
  return "offices";
}

export function districtFor(location: string): DistrictDef {
  return DISTRICTS.find((d) => d.match.test(location)) ?? DISTRICTS.find((d) => d.id === "oldtown")!;
}

function districtAt(x: number, z: number): DistrictDef | null {
  return DISTRICTS.find((d) => x >= d.rect[0] && x < d.rect[2] && z >= d.rect[1] && z < d.rect[3]) ?? null;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the skeleton: everything that does not depend on who lives here

interface Corridor {
  box: Box;
  street: string;
}

interface Cand {
  id: string;
  district: DistrictId;
  street: string;
  side: "a" | "b";
  s: number;
  x: number;
  z: number;
  rot: number;
  style: HomeStyle;
  w: number;
  d: number;
  wall: string;
  roof: string;
  floors: number;
  address: string;
  key: number;
  box: Box;
}

interface PlacedPlace extends Omit<TownPlace, "node"> {
  street: string;
  s: number;
  box: Box;
}

interface Skeleton {
  defs: Map<string, StreetDef>;
  polys: Map<string, Poly>;
  corridors: Corridor[];
  places: PlacedPlace[];
  /** places that found no room (a bug in the plan: the tests insist this is empty) */
  unplaced: string[];
  cands: Cand[];
  byDistrict: Map<DistrictId, Cand[]>;
  streetTrees: [number, number, number][];
}

/** Map-edge limits for anything built on the ground. */
const LIMIT = { w: WORLD.west + 6, e: WORLD.east - 6, n: WORLD.north + 6, s: SHORE - 1.5 };

function inside(b: Box): boolean {
  for (const dx of [-1, 1]) {
    for (const dz of [-1, 1]) {
      const x = b.x + b.ax * b.h1 * dx - b.az * b.h2 * dz;
      const z = b.z + b.az * b.h1 * dx + b.ax * b.h2 * dz;
      if (x < LIMIT.w || x > LIMIT.e || z < LIMIT.n || z > LIMIT.s) return false;
    }
  }
  return true;
}

/** How far a building stands back from the pavement, by what it is. */
const SETBACK: Record<string, number> = { shop: 1.4, block: 1.4, tower: 1.2, hall: 1.5, truck: 0.9, market: 0.8, park: 0.6, field: 0.8, pier: 0, beach: 0 };

function normal(t: { tx: number; tz: number }, side: "a" | "b"): V {
  return side === "a" ? [-t.tz, t.tx] : [t.tz, -t.tx];
}

let skeletonMemo: Skeleton | null = null;

function skeleton(): Skeleton {
  if (skeletonMemo) return skeletonMemo;
  const defs = new Map(STREETS.map((s) => [s.id, s]));
  const polys = new Map(STREETS.map((s) => [s.id, makePoly(s.pts)]));

  const corridors: Corridor[] = [];
  for (const s of STREETS) {
    const hw = s.width / 2 + PAVEMENT;
    for (let i = 1; i < s.pts.length; i++) {
      const [x1, z1] = s.pts[i - 1];
      const [x2, z2] = s.pts[i];
      const len = Math.hypot(x2 - x1, z2 - z1);
      if (len < 0.01) continue;
      corridors.push({ street: s.id, box: { x: (x1 + x2) / 2, z: (z1 + z2) / 2, ax: (x2 - x1) / len, az: (z2 - z1) / len, h1: len / 2 + hw * 0.6, h2: hw } });
    }
  }
  const hitsStreet = (b: Box, pad: number, except?: string) => corridors.some((c) => c.street !== except && boxesClash(b, c.box, pad));
  const hitsSquare = (b: Box, pad: number) => SQUARES.some((q) => boxCircleClash(b, q.x, q.z, q.r, pad));

  // ---- places
  const places: PlacedPlace[] = [];
  const unplaced: string[] = [];
  for (const def of PLACE_DEFS) {
    const base = { id: def.id, name: def.name, district: def.district, kind: def.kind, shape: def.shape, w: def.w, d: def.d, h: def.h, color: def.color };
    if (def.fixed) {
      const poly = polys.get(def.fixed.via)!;
      places.push({ ...base, x: def.fixed.x, z: def.fixed.z, rot: def.fixed.rot, street: def.fixed.via, s: poly.len, box: footprint(def.fixed.x, def.fixed.z, def.fixed.rot, def.w, def.d) });
      continue;
    }
    const found = placeBeside(def, defs, polys, (b) => inside(b) && !hitsStreet(b, 0.6) && !hitsSquare(b, 0.5) && !places.some((p) => boxesClash(b, p.box, 1.4)));
    if (!found) unplaced.push(def.id);
    else places.push({ ...base, ...found });
  }

  // ---- every plot a house could stand on
  const cands: Cand[] = [];
  const perSide = new Map<string, number>();
  for (const st of STREETS) {
    if (!st.lots) continue;
    const poly = polys.get(st.id)!;
    for (const side of st.lots.split("") as ("a" | "b")[]) {
      let s = 0.8;
      while (s < poly.len - 1.5) {
        const probe = sampleAt(poly, Math.min(poly.len, s + 3));
        const [pnx, pnz] = normal(probe, side);
        const reach = st.width / 2 + PAVEMENT + 8;
        const dist = districtAt(probe.x + pnx * reach, probe.z + pnz * reach);
        if (!dist) {
          s += 2.5;
          continue;
        }
        const ls = LOT_STYLES[dist.style];
        const c = sampleAt(poly, s + ls.w / 2);
        const [nx, nz] = normal(c, side);
        const off = st.width / 2 + PAVEMENT + ls.setback + ls.d / 2;
        const x = c.x + nx * off;
        const z = c.z + nz * off;
        const rot = Math.atan2(-nx, -nz);
        const box = footprint(x, z, rot, ls.w, ls.d);
        const home = districtAt(x, z);
        const ok = !!home && inside(box) && !hitsStreet(box, 0.5) && !hitsSquare(box, 0.8) && !places.some((p) => boxesClash(box, p.box, 1.2)) && !cands.some((o) => boxesClash(box, o.box, 0.15));
        if (!ok) {
          s += 1.5;
          continue;
        }
        const count = (perSide.get(`${st.id}:${side}`) ?? 0) + 1;
        perSide.set(`${st.id}:${side}`, count);
        const id = `${st.id}:${side}:${count}`;
        const r = seeded(`lot:${id}`);
        const floors = ls.floors[0] + Math.floor(r() * (ls.floors[1] - ls.floors[0] + 1));
        cands.push({
          id, district: home.id, street: st.id, side, s: s + ls.w / 2, x: r1(x), z: r1(z), rot: r2(rot), style: dist.style, w: ls.w, d: ls.d,
          wall: dist.walls[Math.floor(r() * dist.walls.length)], roof: dist.roofs[Math.floor(r() * dist.roofs.length)], floors,
          address: `${side === "a" ? count * 2 - 1 : count * 2} ${st.name}`,
          key: Math.hypot(x - home.x, z - home.z) + seeded(`key:${id}`)() * 6,
          box: footprint(x, z, rot, ls.w, ls.d),
        });
        s += ls.w + ls.gap;
      }
    }
  }
  const byDistrict = new Map<DistrictId, Cand[]>();
  for (const d of DISTRICTS) byDistrict.set(d.id, []);
  for (const c of cands) byDistrict.get(c.district)!.push(c);
  for (const list of byDistrict.values()) list.sort((a, b) => a.key - b.key || (a.id < b.id ? -1 : 1));

  // ---- trees along the streets
  const streetTrees: [number, number, number][] = [];
  const doors = cands.map((c) => {
    const poly = polys.get(c.street)!;
    const p = sampleAt(poly, c.s);
    const st = defs.get(c.street)!;
    const [nx, nz] = normal(p, c.side);
    return [p.x + nx * (st.width / 2 + 1.2), p.z + nz * (st.width / 2 + 1.2)] as V;
  });
  for (const st of STREETS) {
    if (st.kind === "ring" || st.kind === "path" || st.kind === "lane") continue;
    const poly = polys.get(st.id)!;
    const r = seeded(`street-trees:${st.id}`);
    const gap = st.kind === "avenue" ? 12 : 14;
    let i = 0;
    for (let s = 6 + r() * 4; s < poly.len - 4; s += gap, i++) {
      for (const side of ["a", "b"] as const) {
        if (st.kind === "promenade" && side === "a") continue;
        const p = sampleAt(poly, s + (side === "b" ? gap / 2 : 0));
        if (s + (side === "b" ? gap / 2 : 0) > poly.len - 3) continue;
        const [nx, nz] = normal(p, side);
        const off = st.width / 2 + 1.9;
        const x = p.x + nx * off;
        const z = p.z + nz * off;
        if (x < LIMIT.w || x > LIMIT.e || z < LIMIT.n || z > LIMIT.s - 3) continue;
        if (corridors.some((c) => c.street !== st.id && pointInBox(c.box, x, z, 1.2))) continue;
        if (SQUARES.some((q) => Math.hypot(x - q.x, z - q.z) < q.r + 1)) continue;
        if (doors.some(([dx, dz]) => Math.hypot(dx - x, dz - z) < 2.4)) continue;
        if (places.some((q) => pointInBox(q.box, x, z, 1.4))) continue;
        streetTrees.push([r1(x), r1(z), r2(0.85 + r() * 0.35)]);
      }
    }
  }

  skeletonMemo = { defs, polys, corridors, places, unplaced, cands, byDistrict, streetTrees };
  return skeletonMemo;
}

/** A place beside its street: as close to the wanted spot as it fits, sliding up and down the street. */
function placeBeside(
  def: PlaceDef,
  defs: Map<string, StreetDef>,
  polys: Map<string, Poly>,
  fits: (b: Box) => boolean
): { x: number; z: number; rot: number; street: string; s: number; box: Box } | null {
  const a = def.anchor!;
  const st = defs.get(a.street)!;
  const poly = polys.get(a.street)!;
  const s0 = project(poly, a.at[0], a.at[1]).s;
  const setback = SETBACK[def.shape] ?? 1.5;
  const sides: ("a" | "b")[] = [a.side, a.side === "a" ? "b" : "a"];
  for (const side of sides) {
    for (let k = 0; k <= 60; k++) {
      for (const sign of k === 0 ? [1] : [1, -1]) {
        const s = s0 + sign * k * 2;
        if (s < def.w / 2 || s > poly.len - def.w / 2) continue;
        const c = sampleAt(poly, s);
        const [nx, nz] = normal(c, side);
        const off = st.width / 2 + PAVEMENT + setback + def.d / 2;
        const x = c.x + nx * off;
        const z = c.z + nz * off;
        const rot = Math.atan2(-nx, -nz);
        const box = footprint(x, z, rot, def.w, def.d);
        if (fits(box)) return { x: r1(x), z: r1(z), rot: r2(rot), street: a.street, s, box };
      }
    }
  }
  return null;
}

/** For tests and the map preview. */
export function townSkeleton() {
  const k = skeleton();
  return { streets: STREETS, squares: SQUARES, places: k.places, cands: k.cands, unplaced: k.unplaced, corridors: k.corridors };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the walking graph

function buildGraph(
  k: Skeleton,
  stops: { street: string; s: number }[]
): { nodes: V[]; edges: [number, number, number][]; nodeOf: number[] } {
  const nodes: V[] = [];
  const nodeAt = (x: number, z: number): number => {
    for (let i = 0; i < nodes.length; i++) if (Math.hypot(nodes[i][0] - x, nodes[i][1] - z) < 0.9) return i;
    nodes.push([r1(x), r1(z)]);
    return nodes.length - 1;
  };
  const marks = new Map<string, { s: number; n: number }[]>();
  for (const st of STREETS) marks.set(st.id, []);

  // the bends and ends of every street
  for (const st of STREETS) {
    const poly = k.polys.get(st.id)!;
    poly.pts.forEach(([x, z], i) => marks.get(st.id)!.push({ s: poly.cum[i], n: nodeAt(x, z) }));
  }
  // where streets cross
  for (let i = 0; i < STREETS.length; i++) {
    for (let j = i + 1; j < STREETS.length; j++) {
      const A = k.polys.get(STREETS[i].id)!;
      const B = k.polys.get(STREETS[j].id)!;
      for (let a = 1; a < A.pts.length; a++) {
        for (let b = 1; b < B.pts.length; b++) {
          const [x1, z1] = A.pts[a - 1];
          const [x2, z2] = A.pts[a];
          const [x3, z3] = B.pts[b - 1];
          const [x4, z4] = B.pts[b];
          const den = (x2 - x1) * (z4 - z3) - (z2 - z1) * (x4 - x3);
          if (Math.abs(den) < 1e-9) continue;
          const t = ((x3 - x1) * (z4 - z3) - (z3 - z1) * (x4 - x3)) / den;
          const u = ((x3 - x1) * (z2 - z1) - (z3 - z1) * (x2 - x1)) / den;
          const eps = 0.02;
          if (t < -eps || t > 1 + eps || u < -eps || u > 1 + eps) continue;
          const n = nodeAt(x1 + (x2 - x1) * t, z1 + (z2 - z1) * t);
          marks.get(STREETS[i].id)!.push({ s: A.cum[a - 1] + Math.max(0, Math.min(1, t)) * (A.cum[a] - A.cum[a - 1]), n });
          marks.get(STREETS[j].id)!.push({ s: B.cum[b - 1] + Math.max(0, Math.min(1, u)) * (B.cum[b] - B.cum[b - 1]), n });
        }
      }
    }
  }
  // a street that ends beside another one joins it
  for (const st of STREETS) {
    const poly = k.polys.get(st.id)!;
    for (const e of [poly.pts[0], poly.pts[poly.pts.length - 1]]) {
      for (const o of STREETS) {
        if (o.id === st.id) continue;
        const pr = project(k.polys.get(o.id)!, e[0], e[1]);
        if (pr.d < 0.6) marks.get(o.id)!.push({ s: pr.s, n: nodeAt(e[0], e[1]) });
      }
    }
  }
  // the door of each house and building that has someone in it
  const nodeOf = stops.map((p) => {
    const c = sampleAt(k.polys.get(p.street)!, p.s);
    const n = nodeAt(c.x, c.z);
    marks.get(p.street)!.push({ s: p.s, n });
    return n;
  });

  const seen = new Set<string>();
  const edges: [number, number, number][] = [];
  for (const st of STREETS) {
    const list = marks.get(st.id)!.sort((a, b) => a.s - b.s);
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1].n;
      const b = list[i].n;
      if (a === b) continue;
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push([a, b, st.width]);
    }
  }
  return { nodes, edges, nodeOf };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the town for these residents

export interface HomeOwner {
  seq: number;
  username: string;
  location: string;
  /** The lot this resident was given for good (see town/homes.ts): honoured when it still exists and is free. */
  lot?: string;
}

const layoutCache = new Map<string, TownLayout>();
/** Which lot each resident's house stands on. Kept beside the layout (not in it) because the layout is what the browser downloads. */
const lotsOf = new WeakMap<TownLayout, Map<string, string>>();

/** `username -> lot id` for every house in this layout. */
export function lotIds(layout: TownLayout): Map<string, string> {
  return lotsOf.get(layout) ?? new Map();
}

/** The whole town for these residents (pass every resident, in any order: they are sorted by arrival). */
export function buildLayout(owners: HomeOwner[]): TownLayout {
  const sorted = [...owners].sort((a, b) => a.seq - b.seq);
  const key = sorted.map((o) => `${o.username}@${o.location}${o.lot ? `#${o.lot}` : ""}`).join("|");
  const hit = layoutCache.get(key);
  if (hit) return hit;
  const k = skeleton();

  // ---- who lives where
  const used = new Set<string>();
  const next = (list: Cand[]) => list.find((c) => !used.has(c.id));
  const overflow = k.byDistrict.get(OVERFLOW_DISTRICT)!;
  const everyLot = [...k.cands].sort((a, b) => (a.id < b.id ? -1 : 1));
  const taken: { owner: string; cand: Cand }[] = [];
  const residents = new Map<DistrictId, number>();
  // houses people were given for good come first, so nobody who arrives later (or leaves) can move them
  const byId = new Map(k.cands.map((c) => [c.id, c]));
  const kept = new Map<string, Cand>();
  for (const o of sorted) {
    const c = o.lot ? byId.get(o.lot) : undefined;
    if (c && !used.has(c.id)) {
      used.add(c.id);
      kept.set(o.username, c);
    }
  }
  for (const o of sorted) {
    const d = districtFor(o.location);
    residents.set(d.id, (residents.get(d.id) ?? 0) + 1);
    const lot = kept.get(o.username) ?? next(k.byDistrict.get(d.id)!) ?? next(overflow) ?? next(everyLot);
    if (!lot) continue;
    used.add(lot.id);
    taken.push({ owner: o.username, cand: lot });
  }
  const spare: Cand[] = [];
  for (const d of DISTRICTS) {
    const want = Math.max(d.minSpare, Math.ceil((residents.get(d.id) ?? 0) * 0.3));
    const list = k.byDistrict.get(d.id)!;
    let n = 0;
    for (const c of list) {
      if (n >= want) break;
      if (used.has(c.id)) continue;
      spare.push(c);
      n++;
    }
  }

  // ---- the walking graph: streets, and a door for every occupied house and building
  const stops = [...k.places.map((p) => ({ street: p.street, s: p.s })), ...taken.map((t) => ({ street: t.cand.street, s: t.cand.s }))];
  const g = buildGraph(k, stops);

  const places: TownPlace[] = k.places.map((p, i) => ({
    id: p.id, name: p.name, district: p.district, kind: p.kind, shape: p.shape, x: p.x, z: p.z, w: p.w, d: p.d, h: p.h, rot: p.rot, color: p.color, node: g.nodeOf[i],
  }));
  const homes: TownHome[] = taken.map((t, i) => ({
    owner: t.owner, district: t.cand.district, x: t.cand.x, z: t.cand.z, rot: t.cand.rot, style: t.cand.style, wall: t.cand.wall, roof: t.cand.roof,
    floors: t.cand.floors, w: t.cand.w, d: t.cand.d, node: g.nodeOf[k.places.length + i], address: t.cand.address,
  }));
  const lots: TownLot[] = spare.map((c) => {
    const r = seeded(`use:${c.id}`)();
    const fresh = c.district === "westfield";
    const use = r < (fresh ? 0.3 : 0.35) ? "vacant" : r < (fresh ? 0.75 : 0.6) ? "site" : "plot";
    return { id: c.id, district: c.district, x: c.x, z: c.z, rot: c.rot, style: c.style, wall: c.wall, roof: c.roof, floors: c.floors, w: c.w, d: c.d, use, address: c.address };
  });

  // ---- wild trees: more where the district is wooded, none on a road, a plot or a building
  const footprints = [...k.places.map((p) => p.box), ...taken.map((t) => t.cand.box), ...spare.map((c) => c.box)];
  const trees = [...k.streetTrees];
  const rnd = seeded("wild-trees");
  for (const d of DISTRICTS) {
    const [x0, z0, x1, z1] = d.rect;
    const tries = Math.round(((x1 - x0) * (z1 - z0) * d.wood) / 100) * 2;
    let placed = 0;
    for (let i = 0; i < tries && placed < tries / 2; i++) {
      const x = x0 + 3 + rnd() * (x1 - x0 - 6);
      const z = z0 + 3 + rnd() * (z1 - z0 - 6);
      const size = r2(0.8 + rnd() * 0.7);
      if (x < -143 || x > 103 || z < -103 || z > SHORE - 4) continue;
      if (k.corridors.some((c) => pointInBox(c.box, x, z, 2.2))) continue;
      if (SQUARES.some((q) => Math.hypot(x - q.x, z - q.z) < q.r + 2)) continue;
      if (footprints.some((b) => pointInBox(b, x, z, 2.6))) continue;
      trees.push([r1(x), r1(z), size]);
      placed++;
    }
  }
  // the greens have their own trees, round the edge
  for (const q of SQUARES) {
    if (q.kind !== "green") continue;
    const r = seeded(`green:${q.name}`);
    const n = Math.round(q.r * 1.3);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + r() * 0.3;
      const rad = q.r * (0.45 + r() * 0.5);
      trees.push([r1(q.x + Math.cos(a) * rad), r1(q.z + Math.sin(a) * rad), r2(0.9 + r() * 0.5)]);
    }
  }

  const layout: TownLayout = {
    rev: String(hashString(JSON.stringify([g.nodes, homes.map((h) => [h.owner, h.x, h.z])]))),
    districts: DISTRICTS.map(({ id, name, x, z, r, tint, rect }) => ({ id, name, x, z, r, tint, rect })),
    streets: STREETS.map((s) => ({ id: s.id, name: s.name, width: s.width, kind: s.kind, pts: s.pts })),
    squares: SQUARES.map(({ name, x, z, r, kind }) => ({ name, x, z, r, kind })),
    nodes: g.nodes,
    edges: g.edges,
    places,
    homes,
    spare: lots,
    trees,
    shore: SHORE,
  };
  lotsOf.set(layout, new Map(taken.map((t) => [t.owner, t.cand.id])));
  if (layoutCache.size > 20) layoutCache.clear();
  layoutCache.set(key, layout);
  return layout;
}
