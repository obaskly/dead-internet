import { PAVEMENT, SETBACK, WORLD, type HomeStyle, type TownHome, type TownLayout, type TownPlace } from "@/lib/town";
import { distToStreet } from "./roads";

/**
 * Where the things that show the town being worked on stand: the barriers, cones, boards and the hole of a dug-up road, the poles of a
 * scaffold up a house front, the way a tree came down, the spot for a board in a front garden. Plain numbers only (no drawing here), so
 * the tests can check that a barrier stays on the carriageway and a scaffold against its wall. Everything is in world units: x east, z
 * south, a facing angle `rot` points along (sin rot, cos rot).
 */

export type P2 = [number, number];

/** A dug-up stretch of road, as a frame: along it (d) from a to b, across it (n, the right-hand side), its half width. */
export interface RoadFrame {
  cx: number;
  cz: number;
  dx: number;
  dz: number;
  nx: number;
  nz: number;
  /** length a to b */
  len: number;
  /** half the asphalt */
  half: number;
}

export function roadFrame(a: P2, b: P2, width: number): RoadFrame {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const dx = (b[0] - a[0]) / len;
  const dz = (b[1] - a[1]) / len;
  return { cx: (a[0] + b[0]) / 2, cz: (a[1] + b[1]) / 2, dx, dz, nx: -dz, nz: dx, len, half: width / 2 };
}

/** A point given along (u) and across (v) the road, in the world. */
export function onRoad(f: RoadFrame, u: number, v: number): P2 {
  return [f.cx + f.dx * u + f.nx * v, f.cz + f.dz * u + f.nz * v];
}

export interface Spot {
  x: number;
  z: number;
  rot: number;
}

export interface RoadPlan {
  frame: RoadFrame;
  /** barrier runs, end to end: [x0, z0, x1, z1] */
  barriers: [number, number, number, number][];
  /** amber lamps on the barrier tops */
  lamps: P2[];
  cones: P2[];
  /** the "road closed" boards, one at each end, facing the traffic that comes up to it */
  boards: Spot[];
  /** the hole: four corners on the ground */
  hole: [P2, P2, P2, P2];
  /** heaps of dug earth */
  spoil: { x: number; z: number; r: number }[];
  /** the machine standing inside (a small digger when there is room, a plate compactor otherwise) and the generator */
  machine: Spot & { kind: "digger" | "compactor" };
  generator: Spot;
}

/** How far in from the edge of the asphalt the barriers stand (their feet are 0.25 either side). */
export const BARRIER_IN = 0.32;
/** How far past the ends of the hole the end barriers stand. */
const END_OUT = 0.5;

/** The hole of a dug-up stretch (also where the new tarmac goes once it is filled in). */
export function holeOf(f: RoadFrame): [P2, P2, P2, P2] {
  const u0 = -f.len / 2 + 0.6;
  const u1 = f.len / 2 - Math.min(2.8, Math.max(1.2, f.len * 0.3));
  const v0 = -f.half + 0.85;
  const v1 = f.half * 0.25;
  return [onRoad(f, u0, v0), onRoad(f, u1, v0), onRoad(f, u1, v1), onRoad(f, u0, v1)];
}

/** Everything that stands on a dug-up stretch. All of it stays on the asphalt: the pavements either side are left for people. */
export function roadPlan(a: P2, b: P2, width: number): RoadPlan {
  const f = roadFrame(a, b, width);
  const L = f.len / 2 + END_OUT;
  const V = f.half - BARRIER_IN;
  const c = (u: number, v: number) => onRoad(f, u, v);
  const run = (u0: number, v0: number, u1: number, v1: number): [number, number, number, number] => {
    const p = c(u0, v0);
    const q = c(u1, v1);
    return [p[0], p[1], q[0], q[1]];
  };
  const barriers = [run(-L, -V, L, -V), run(L, -V, L, V), run(L, V, -L, V), run(-L, V, -L, -V)];
  const lamps: P2[] = [c(-L, -V), c(L, -V), c(L, V), c(-L, V), c(-L, 0), c(L, 0)];
  // more along the sides of a long stretch, about every four metres
  const n = Math.floor((2 * L) / 4);
  for (let i = 1; i < n; i++) for (const v of [-V, V]) lamps.push(c(-L + (2 * L * i) / n, v));
  // a taper of cones in front of each end barrier
  const cones: P2[] = [];
  const cv = Math.max(0.4, f.half - 0.55);
  for (const s of [-1, 1]) for (const [du, v] of [[1.3, -cv], [1.3, 0], [1.3, cv], [2.6, -cv * 0.5], [2.6, cv * 0.5]] as const) cones.push(c(s * (L + du), v));
  const boards: Spot[] = [-1, 1].map((s) => {
    const p = c(s * (L + 0.35), 0);
    return { x: p[0], z: p[1], rot: Math.atan2(s * f.dx, s * f.dz) };
  });
  const hole = holeOf(f);
  const u1 = f.len / 2 - Math.min(2.8, Math.max(1.2, f.len * 0.3));
  const spoil: RoadPlan["spoil"] = [];
  const sv = (f.half * 0.25 + (f.half - BARRIER_IN - 0.25)) / 2;
  const sr = Math.max(0.35, Math.min(0.7, (f.half - BARRIER_IN - 0.25 - f.half * 0.25) / 2));
  for (let u = -f.len / 2 + 1.0; u < u1 - 0.3; u += 1.5) {
    const p = c(u, sv);
    spoil.push({ x: p[0], z: p[1], r: sr });
  }
  // the machine stands in the room left at the far end, facing the hole
  const room = f.len / 2 + END_OUT - 0.3 - (u1 + 0.25);
  const kind = room >= 2.4 && f.half >= 2 ? "digger" : "compactor";
  const mu = kind === "digger" ? u1 + 0.25 + room / 2 : u1 + 0.25 + Math.min(room, 1.6) / 2;
  const mp = c(mu, kind === "digger" ? 0 : -f.half * 0.3);
  const machine = { x: mp[0], z: mp[1], rot: Math.atan2(-f.dx, -f.dz), kind } as RoadPlan["machine"];
  const gp = c(Math.min(L - 0.7, mu + (kind === "digger" ? 0 : 1.0)), kind === "digger" ? V - 0.55 : f.half * 0.45);
  const generator = { x: gp[0], z: gp[1], rot: Math.atan2(f.nx, f.nz) };
  return { frame: f, barriers, lamps, cones, boards, hole, spoil, machine, generator };
}

/** Every point a road plan puts down (to check it stays on the asphalt). The barrier feet stick out 0.25 either side of their line. */
export function roadPlanPoints(p: RoadPlan): { pts: P2[]; foot: number }[] {
  const out: { pts: P2[]; foot: number }[] = [];
  for (const [x0, z0, x1, z1] of p.barriers) out.push({ pts: [[x0, z0], [x1, z1]], foot: 0.25 });
  out.push({ pts: p.cones, foot: 0.2 }, { pts: p.lamps, foot: 0.1 }, { pts: p.hole, foot: 0 });
  out.push({ pts: p.boards.map((b) => [b.x, b.z] as P2), foot: 0.5 });
  out.push({ pts: p.spoil.map((s) => [s.x, s.z] as P2), foot: Math.max(...p.spoil.map((s) => s.r), 0) });
  out.push({ pts: [[p.machine.x, p.machine.z]], foot: p.machine.kind === "digger" ? 0.75 : 0.4 }, { pts: [[p.generator.x, p.generator.z]], foot: 0.4 });
  return out;
}

/** Is a parked car standing at (x, z) inside, or just beyond, a dug-up stretch? */
export function inRoadWorks(a: P2, b: P2, width: number, x: number, z: number, margin = 3.5): boolean {
  const f = roadFrame(a, b, width);
  const u = (x - f.cx) * f.dx + (z - f.cz) * f.dz;
  const v = (x - f.cx) * f.nx + (z - f.cz) * f.nz;
  return Math.abs(u) <= f.len / 2 + END_OUT + margin && Math.abs(v) <= f.half + 0.5;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// a scaffold up a house front

/** How far the front of each kind of house sticks out past its wall (a bay, a porch, balconies, a jutting upper storey): the scaffold stands clear of it. */
const FRONT_OUT: Record<HomeStyle, number> = { townhouse: 1.05, terrace: 0.35, flat: 1.55, cottage: 1.3, villa: 0.35, modern: 1.75 };

/** How tall each kind of house is to its eaves. */
export function eavesOf(h: Pick<TownHome, "style" | "floors">): number {
  if (h.style === "cottage") return h.floors * (h.floors > 1 ? 2.6 : 3.0);
  if (h.style === "villa") return h.floors * 3.1;
  if (h.style === "modern") return 2 * 2.9 - 0.2;
  return h.floors * 2.9;
}

export interface ScaffoldPlan {
  /** the house's own frame: the scaffold is drawn in it (x across the front, z out of it) */
  x: number;
  z: number;
  rot: number;
  /** the inner and outer rows of standards, as local z */
  zin: number;
  zout: number;
  /** runs along the front, as local x ranges (a villa's portico splits it in two) */
  runs: [number, number][];
  /** local x of every standard in each run */
  standards: number[][];
  /** the heights of the working platforms */
  lifts: number[];
  /** how tall the standards are */
  top: number;
}

/** Scaffolding up the front of a house: two rows of standards clear of the front, a platform about every two metres up to the eaves. */
export function scaffoldPlan(h: Pick<TownHome, "x" | "z" | "rot" | "w" | "d" | "style" | "floors">): ScaffoldPlan {
  const zin = h.d / 2 + FRONT_OUT[h.style];
  const zout = zin + (h.style === "modern" || h.style === "flat" ? 0.7 : 0.85);
  const half = h.w / 2 + 0.25;
  const runs: [number, number][] = h.style === "villa" ? [[-half, -2.75], [2.75, half]] : [[-half, half]];
  const standards = runs.map(([x0, x1]) => {
    const n = Math.max(1, Math.round((x1 - x0) / 1.9));
    return Array.from({ length: n + 1 }, (_, i) => x0 + ((x1 - x0) * i) / n);
  });
  const eaves = eavesOf(h);
  const lifts: number[] = [];
  for (let y = 2.0; y <= eaves - 0.3; y += 2.0) lifts.push(Math.round(y * 100) / 100);
  if (!lifts.length) lifts.push(Math.max(1.4, eaves - 0.5));
  return { x: h.x, z: h.z, rot: h.rot, zin, zout, runs, standards, lifts, top: lifts[lifts.length - 1] + 1.1 };
}

/** A local point of a house (or a place) in the world. */
export function local(b: { x: number; z: number; rot: number }, lx: number, lz: number): P2 {
  return [b.x + Math.cos(b.rot) * lx + Math.sin(b.rot) * lz, b.z - Math.sin(b.rot) * lx + Math.cos(b.rot) * lz];
}

/** A world point in a house's (or a place's) own frame. */
export function toLocal(b: { x: number; z: number; rot: number }, x: number, z: number): P2 {
  const dx = x - b.x;
  const dz = z - b.z;
  return [Math.cos(b.rot) * dx - Math.sin(b.rot) * dz, Math.sin(b.rot) * dx + Math.cos(b.rot) * dz];
}

/** Where a "to let" board stands in a front garden: near the pavement, to one side, facing the street. */
export function toLetSpot(h: Pick<TownHome, "x" | "z" | "rot" | "w" | "d" | "style">): Spot {
  const [x, z] = local(h, h.w / 2 - 0.55, h.d / 2 + SETBACK[h.style] * 0.72);
  return { x, z, rot: h.rot };
}

/** Where a board stands on the pavement in front of a place: `lx` across its front (local), a little out from the wall, facing the street. */
export function frontSpot(p: Pick<TownPlace, "x" | "z" | "rot" | "d">, lx: number, out = 0.85): Spot {
  const [x, z] = local(p, lx, p.d / 2 + out);
  return { x, z, rot: p.rot };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// a tree that came down

/** How long a fallen tree lies (trunk and crown) for a tree of this size: what the drawing uses. */
export function fallenLength(size: number, pine: boolean): number {
  return pine ? 0.9 + size * 0.7 + (1.0 * size + 0.55) * 2.6 : 1.3 + size * 1.1 + (1.35 * size + 0.5) * 1.5;
}

interface Box {
  x: number;
  z: number;
  rot: number;
  w: number;
  d: number;
}

const inBox = (b: Box, x: number, z: number, pad: number) => {
  const [lx, lz] = toLocal(b, x, z);
  return Math.abs(lx) <= b.w / 2 + pad && Math.abs(lz) <= b.d / 2 + pad;
};

/** What a line of fall from (x, z) at `angle` lands on: 3 a carriageway, 2 a building, 1 a pavement, per sample. */
export function fallCost(layout: TownLayout, x: number, z: number, angle: number, len: number): { cost: number; road: boolean } {
  const dx = Math.sin(angle);
  const dz = Math.cos(angle);
  const boxes: Box[] = [...layout.homes, ...layout.places.filter((p) => p.shape !== "park" && p.shape !== "field" && p.shape !== "beach" && p.shape !== "yard")];
  let cost = 0;
  let road = false;
  for (let s = 0.8; s <= len + 0.01; s += 0.6) {
    const px = x + dx * s;
    const pz = z + dz * s;
    // the crown is wide: look a little to either side of the line near the top
    const spread = s > len * 0.5 ? 1.0 : 0.35;
    for (const k of [-1, 0, 1]) {
      const qx = px + -dz * spread * k;
      const qz = pz + dx * spread * k;
      let worst = 0;
      for (const st of layout.streets) {
        const d = distToStreet(qx, qz, st);
        if (st.kind !== "path" && d < st.width / 2 + 0.2) worst = Math.max(worst, 3);
        else if (d < st.width / 2 + PAVEMENT) worst = Math.max(worst, 1);
      }
      if (boxes.some((b) => inBox(b, qx, qz, 0.2))) worst = Math.max(worst, 2);
      if (qz > WORLD.shore - 2 || qx < WORLD.west + 2 || qx > WORLD.east - 2 || qz < WORLD.north + 2) worst = Math.max(worst, 2);
      if (worst === 3 && k === 0) road = true;
      cost += worst;
    }
  }
  return { cost, road };
}

/** The way a tree falls: of 24 directions, the one that lands on the least (no road if any way avoids one), the tree's own seed breaking ties. */
export function fallDirection(layout: TownLayout, index: number, pine = false): { angle: number; len: number; road: boolean } {
  const t = layout.trees[index];
  if (!t) return { angle: 0, len: 0, road: false };
  const [x, z, size] = t;
  const len = fallenLength(size, pine);
  const pref = (((Math.sin(index * 12.9898 + x * 78.233) * 43758.5453) % 1) + 1) % 1;
  let best = { angle: 0, len, road: true, cost: Infinity };
  for (let i = 0; i < 24; i++) {
    const angle = ((i + pref) / 24) * Math.PI * 2;
    const c = fallCost(layout, x, z, angle, len);
    const score = c.cost + (c.road ? 1000 : 0);
    if (score < best.cost) best = { angle, len, road: c.road, cost: score };
  }
  return { angle: best.angle, len: best.len, road: best.road };
}

/** How far a point is from the asphalt of the nearest road (negative = on it). */
export function offRoad(layout: TownLayout, x: number, z: number): number {
  let best = Infinity;
  for (const s of layout.streets) if (s.kind !== "path") best = Math.min(best, distToStreet(x, z, s) - s.width / 2);
  return best;
}

/**
 * The posts of the tape round a fallen tree: the corners of the ground it covers (from just behind the roots to past the crown, `half`
 * either side), each one pulled in towards the trunk until it is off the road, so the tape never runs out across the traffic.
 */
export function tapeCorners(layout: TownLayout, x: number, z: number, angle: number, len: number, half: number): P2[] {
  const dx = Math.sin(angle);
  const dz = Math.cos(angle);
  const at = (u: number, v: number): P2 => [x + dx * u - dz * v, z + dz * u + dx * v];
  return [
    [-0.9, -half],
    [len + 0.4, -half],
    [len + 0.4, half],
    [-0.9, half],
  ].map(([u, v]) => {
    for (let k = 0; k <= 10; k++) {
      const p = at(u * (1 - k * 0.06), v * (1 - k * 0.1));
      if (offRoad(layout, p[0], p[1]) > 0.3) return p;
    }
    return at(u * 0.4, 0);
  });
}
