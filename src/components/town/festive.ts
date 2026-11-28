import * as THREE from "three";
import { PAVEMENT, type TownHome, type TownLayout, type TownSquare } from "@/lib/town";
import { FESTIVE_PLACES, FESTIVE_SQUARE, FESTIVE_STREETS, eavesLit, festiveSeason, hash01, shopDressed, wreathOn } from "@/lib/townSeason";
import { Batch } from "./batch";
import type { DoorRec, WinRec } from "./facade";
import type { Surface } from "./ground";
import { U, patch, solid } from "./materials";
import { along, crossingSpots, lampSpots, polylineLength, type StreetIndex } from "./roads";

/**
 * The town dressed for December: strings of warm bulbs zig-zagging across the high street and its neighbours, a tree with lights and a star
 * in Vesper Square, wreaths on front doors, lights along a few gutters and a garland in the shop windows. What is up on a given day comes
 * from `lib/townSeason.ts` (a pure function of the date, so the wreaths go up on different days and come down together on 7 January).
 *
 * Two meshes when it is all up: every bulb is one instanced mesh (lit by the town's lamp level, with a slow twinkle), everything else (poles,
 * wires, the tree, garlands, wreaths) one merged mesh. Both are rebuilt only when something goes up or comes down; outside the season
 * nothing is built at all.
 */

const FH = 2.9;

/** How high the wires hang over the street, and how far apart the poles stand. Buses are about 3.3 tall. */
export const SPAN = { gap: 9, pole: 6.1, sag: 0.55, bulbEvery: 0.5, clearJunction: 1.0, clearSquare: 2.0 } as const;
/** The tree: how far its lowest branches reach, how tall it is (to the foot of the star). */
export const TREE = { r: 1.75, h: 7.3 } as const;
/** The tree's tiers of branches: [foot, radius at the foot, height], each a cone; the top one ends at `TREE.h`. */
const TIERS = [
  [1.2, TREE.r, 2.6],
  [2.5, 1.4, 2.3],
  [3.8, 1.05, 2.0],
  [5.0, 0.7, TREE.h - 5.0],
] as const;

/** How far the branches reach at a height on the tree (the outside of whichever tier is widest there). */
export function treeRadius(y: number): number {
  let r = 0;
  for (const [b, r0, h] of TIERS) if (y >= b && y <= b + h) r = Math.max(r, r0 * (1 - (y - b) / h));
  return r;
}

export type P3 = [number, number, number];

export interface LightSpan {
  street: string;
  a: P3;
  b: P3;
}

export interface Pole {
  x: number;
  z: number;
  y: number;
}

/** A point along a hanging wire: straight between the ends, dipping by `sag` in the middle. */
export function hang(a: P3, b: P3, sag: number, t: number): P3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - sag * 4 * t * (1 - t), a[2] + (b[2] - a[2]) * t];
}

/** Things already standing on the pavement that a pole must not be put through, and how far to keep from each: the street lamps and the bollards at the crossings. */
export function pavementClutter(layout: TownLayout, streets: StreetIndex): [number, number, number][] {
  const out: [number, number, number][] = lampSpots(layout, streets).map((l) => [l.x, l.z, 1.3]);
  for (const k of crossingSpots(layout, streets)) {
    for (const side of [-1, 1]) for (const e of [-1, 1]) {
      const off = k.half + PAVEMENT * 0.45;
      out.push([k.x + k.nx * off * side + k.dx * 1.6 * e, k.z + k.nz * off * side + k.dz * 1.6 * e, 0.6]);
    }
  }
  return out;
}

/**
 * The wires across the festive streets. Each street is cut into the stretches between its junctions and squares; along each stretch poles
 * stand on alternate kerbs, evenly spaced about `SPAN.gap` apart, with a wire from each to the next, so the lights zig-zag down the street
 * and never hang over a junction. A pole is nudged along the kerb to keep clear of a lamp post, a bollard or a shelter; if it can't be, the
 * wires on either side of it are left out.
 */
export function lightSpans(layout: TownLayout, streets: StreetIndex, avoid: [number, number, number][] = [], surface: Surface = () => 0): { spans: LightSpan[]; poles: Pole[] } {
  const spans: LightSpan[] = [];
  const poles = new Map<string, Pole>();
  for (const id of FESTIVE_STREETS) {
    const st = layout.streets.find((s) => s.id === id);
    if (!st || polylineLength(st.pts) < SPAN.gap) continue;
    const off = st.width / 2 + PAVEMENT * 0.3;
    const centre = along(st.pts, 0.5, 0);
    const clear = centre.map((p) => streets.clearance(p.x, p.z, st.id) >= SPAN.clearJunction && !streets.inSquare(p.x, p.z, SPAN.clearSquare));
    // the clear stretches, as [first, last] sample
    const runs: [number, number][] = [];
    for (let i = 0; i < centre.length; i++) {
      if (!clear[i]) continue;
      let j = i;
      while (j + 1 < centre.length && clear[j + 1]) j++;
      runs.push([i, j]);
      i = j;
    }
    let side = -1;
    for (const [i0, i1] of runs) {
      const a0 = i0 + 1;
      const a1 = i1 - 1;
      const len = (a1 - a0) * 0.5;
      if (len < 7) continue;
      const n = Math.max(1, Math.round(len / SPAN.gap));
      const anchors = Array.from({ length: n + 1 }, (_, k) => {
        const mine = side;
        side = -side;
        const base = a0 + Math.round(((a1 - a0) * k) / n);
        // the spot itself, then a little way along either side of it (inside the stretch: the end poles only move inwards)
        for (const step of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, 7, -7, 8, -8]) {
          const shift = k === 0 ? Math.abs(step) : k === n ? -Math.abs(step) : step;
          const idx = base + shift;
          if (idx < a0 || idx > a1) continue;
          const p = centre[idx];
          const x = p.x + p.nx * off * mine;
          const z = p.z + p.nz * off * mine;
          if (streets.clearance(x, z, st.id) < 0.6 || streets.inSquare(x, z, 1.5)) continue;
          if (avoid.some(([ax, az, r]) => Math.hypot(ax - x, az - z) < r)) continue;
          return { x, z };
        }
        return null;
      });
      for (let k = 1; k < anchors.length; k++) {
        const a = anchors[k - 1];
        const b = anchors[k];
        if (!a || !b) continue;
        const ya = surface(a.x, a.z);
        const yb = surface(b.x, b.z);
        spans.push({ street: st.id, a: [a.x, ya + SPAN.pole - 0.15, a.z], b: [b.x, yb + SPAN.pole - 0.15, b.z] });
        poles.set(`${a.x.toFixed(2)},${a.z.toFixed(2)}`, { x: a.x, z: a.z, y: ya });
        poles.set(`${b.x.toFixed(2)},${b.z.toFixed(2)}`, { x: b.x, z: b.z, y: yb });
      }
    }
  }
  return { spans, poles: [...poles.values()] };
}

/** How far a point is from a building's footprint (a box turned by `rot`): 0 inside it. */
function boxDist(x: number, z: number, b: { x: number; z: number; rot: number; w: number; d: number }): number {
  const dx = x - b.x;
  const dz = z - b.z;
  const c = Math.cos(b.rot);
  const s = Math.sin(b.rot);
  // into the building's own frame (the inverse of placeToWorld)
  const lx = c * dx - s * dz;
  const lz = s * dx + c * dz;
  const ox = Math.max(0, Math.abs(lx) - b.w / 2);
  const oz = Math.max(0, Math.abs(lz) - b.d / 2);
  return Math.hypot(ox, oz);
}

/** Where walkers keep from the middle of a square (the same rule as `Router.clear`). */
export const walkRing = (q: TownSquare) => Math.max(3.8, q.r * 0.34);

/**
 * Where the tree stands in the square: at its edge, off the roads and pavements that cross it, clear of the walkers' ring round the fountain,
 * the buildings and the trees already there. The roomiest spot wins; null if there is none.
 */
export function treeSpot(layout: TownLayout, streets: StreetIndex): { x: number; z: number; room: number } | null {
  const q = layout.squares.find((s) => s.name === FESTIVE_SQUARE);
  if (!q) return null;
  const blocks = [...layout.homes, ...layout.spare, ...layout.places.filter((p) => p.shape !== "park" && p.shape !== "field")];
  let best: { x: number; z: number; room: number } | null = null;
  let bestScore = -Infinity;
  for (let a = 0; a < 360; a += 5) {
    for (let rad = walkRing(q) + TREE.r + 1; rad <= q.r + 2.5; rad += 0.25) {
      const x = q.x + Math.cos((a * Math.PI) / 180) * rad;
      const z = q.z + Math.sin((a * Math.PI) / 180) * rad;
      let room = streets.clearance(x, z) - TREE.r;
      for (const b of blocks) room = Math.min(room, boxDist(x, z, b) - TREE.r);
      for (const [tx, tz, size] of layout.trees) room = Math.min(room, Math.hypot(tx - x, tz - z) - TREE.r - size * 1.6);
      if (room < 0.3) continue;
      // nearer the middle of the square is better, as long as there is room
      const score = Math.min(room, 2) - rad * 0.05;
      if (score > bestScore) {
        bestScore = score;
        best = { x, z, room };
      }
    }
  }
  return best;
}

/**
 * A house's front gutter in the house's own frame (front = +z): where a string of lights along it hangs. It is the lip of the roof (the
 * eave of a pitched roof, the edge of a flat one), so the lights are seen from above as well as from the street.
 */
export function eaveLine(h: Pick<TownHome, "style" | "w" | "d" | "floors">): { x0: number; x1: number; y: number; z: number } {
  const { w, d, floors } = h;
  switch (h.style) {
    case "townhouse":
      return { x0: -w / 2 + 0.1, x1: w / 2 - 0.1, y: floors * FH - 0.24, z: d / 2 + 0.34 };
    case "terrace":
      return { x0: -w / 2 + 0.1, x1: w / 2 - 0.1, y: floors * FH - 0.17, z: d / 2 + 0.27 };
    case "flat":
      return { x0: -w / 2 + 0.3, x1: w / 2 - 0.3, y: floors * FH + 0.6, z: d / 2 + 0.06 };
    case "cottage": {
      const H = floors * (floors > 1 ? 2.6 : 3.0);
      return { x0: -w / 2 + 0.1, x1: w / 2 - 0.1, y: H - 0.55, z: d / 2 + 0.55 };
    }
    case "villa":
      return { x0: -w / 2 + 0.1, x1: w / 2 - 0.1, y: floors * 3.1 - 0.05, z: d / 2 + 0.6 };
    case "modern":
      return { x0: -w / 2 - 0.3, x1: w / 2 + 0.3, y: FH * 2 - 0.22, z: 0.6 + d / 2 + 1.1 };
  }
}

/** The bulbs' glass: a dull warm glass by day, lit at night or under a dark sky, each bulb breathing a little on its own beat. */
function bulbMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.35, metalness: 0, emissive: "#ffffff", emissiveIntensity: 0 });
  return patch(m, {
    key: "town-festive-bulb",
    uniforms: { uLamp: U.lamp, uTime: U.time },
    vertexHead: "varying float vTw;",
    vertex: "#ifdef USE_INSTANCING\n vTw = fract(sin(dot(instanceMatrix[3].xz + instanceMatrix[3].y, vec2(12.9898, 78.233))) * 43758.5453);\n#else\n vTw = 0.5;\n#endif",
    fragHead: "uniform float uLamp; uniform float uTime; varying float vTw;",
    fragEmissive: "float tw = 0.8 + 0.2 * sin(uTime * (0.4 + vTw * 0.8) + vTw * 40.0); totalEmissiveRadiance = diffuseColor.rgb * (0.05 + 1.7 * uLamp * tw);",
  });
}

interface Bulb {
  x: number;
  y: number;
  z: number;
  s: number;
  col: string;
  /** a stretched bulb (the star's points): scale x/y/z and a turn about the facing axis */
  st?: [number, number, number];
  roll?: number;
  rot?: number;
}

const WARM = ["#ffb45a", "#ffc678", "#ffa848"];
const MULTI = ["#ff5a4a", "#ffc23a", "#5fb0ff", "#7ee07a", "#ffd9a0", "#ff8ad0"];
const WIRE = "#1d1f22";
const GREEN = ["#3a6e3e", "#467d45", "#2c5a33", "#4f8448"];

/** A thin three-sided wire between two points. */
function wire(b: Batch, a: P3, c: P3, r: number, col: string) {
  const dx = c[0] - a[0];
  const dy = c[1] - a[1];
  const dz = c[2] - a[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  // two directions square to the wire
  let ux = -dz;
  let uz = dx;
  const ul = Math.hypot(ux, uz) || 1;
  ux /= ul;
  uz /= ul;
  const vx = (dy * uz) / len;
  const vy = (dz * ux - dx * uz) / len;
  const vz = (-dy * ux) / len;
  const ring = [0, 1, 2].map((k) => {
    const t = (k / 3) * Math.PI * 2;
    return [ux * Math.cos(t) * r + vx * Math.sin(t) * r, vy * Math.sin(t) * r, uz * Math.cos(t) * r + vz * Math.sin(t) * r];
  });
  for (let k = 0; k < 3; k++) {
    const p = ring[k];
    const q = ring[(k + 1) % 3];
    b.quad([a[0] + p[0], a[1] + p[1], a[2] + p[2]], [a[0] + q[0], a[1] + q[1], a[2] + q[2]], [c[0] + q[0], c[1] + q[1], c[2] + q[2]], [c[0] + p[0], c[1] + p[1], c[2] + p[2]], col, 1);
  }
}

/** A hanging string: a wire along the curve and a bulb every `every` metres just under it. */
function stringOf(b: Batch, bulbs: Bulb[], a: P3, c: P3, sag: number, every: number, cols: string[], seed: string, size = 0.075) {
  const len = Math.hypot(c[0] - a[0], c[2] - a[2], c[1] - a[1]);
  const seg = Math.max(2, Math.round(len / 1.6));
  let prev = a;
  for (let i = 1; i <= seg; i++) {
    const p = hang(a, c, sag, i / seg);
    wire(b, prev, p, 0.018, WIRE);
    prev = p;
  }
  const n = Math.max(1, Math.floor(len / every));
  for (let i = 1; i < n; i++) {
    const p = hang(a, c, sag, i / n);
    bulbs.push({ x: p[0], y: p[1] - size * 0.9, z: p[2], s: size, col: cols[Math.floor(hash01(`${seed}:${i}`) * cols.length)] });
  }
}

/** A swag of greenery: a line of little leafy balls along a hanging curve, with a bulb in it here and there. In the frame `b` is in. */
function garland(b: Batch, bulbs: Bulb[], x0: number, x1: number, y: number, z: number, sag: number, seed: string, cols: string[] = WARM) {
  const len = x1 - x0;
  const n = Math.max(4, Math.round(len / 0.14));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const yy = y - sag * 4 * t * (1 - t);
    const x = x0 + len * t;
    b.ball(x, yy, z, 0.085, 0.075, 0.06, GREEN[i % GREEN.length], i);
    if (i % 3 === 1) {
      const p = b.world(x, yy - 0.02, z + 0.06);
      bulbs.push({ x: p[0], y: p[1], z: p[2], s: 0.045, col: cols[Math.floor(hash01(`${seed}:${i}`) * cols.length)] });
    }
  }
}

/** A wreath on a door, in the door's frame: a ring of greenery, a few berries and a red bow. */
function wreath(b: Batch, seed: string, cy: number, z: number) {
  const ring = 12;
  for (let i = 0; i < ring; i++) {
    const a = (i / ring) * Math.PI * 2;
    b.ball(Math.cos(a) * 0.2, cy + Math.sin(a) * 0.2, z, 0.085, 0.085, 0.05, GREEN[(i + Math.floor(hash01(seed) * 4)) % GREEN.length], i);
  }
  for (let i = 0; i < 5; i++) {
    const a = hash01(`${seed}:berry:${i}`) * Math.PI * 2;
    b.ball(Math.cos(a) * 0.22, cy + Math.sin(a) * 0.22, z + 0.05, 0.028, 0.028, 0.028, "#b8262b");
  }
  const bow = hash01(`${seed}:bow`) < 0.7 ? "#c0262d" : "#d9a640";
  b.ball(-0.07, cy - 0.21, z + 0.05, 0.07, 0.05, 0.03, bow);
  b.ball(0.07, cy - 0.21, z + 0.05, 0.07, 0.05, 0.03, bow);
  b.box(-0.05, cy - 0.4, z + 0.05, 0.035, 0.17, 0.02, bow);
  b.box(0.05, cy - 0.4, z + 0.05, 0.035, 0.17, 0.02, bow);
}

/** The tree: a tub, a trunk, four tiers of branches; lights wound round it and a star on top. */
function tree(b: Batch, bulbs: Bulb[], x: number, y: number, z: number) {
  b.cyl(x, y, z, 1.05, 0.95, 0.75, 10, "#6b4a2e");
  b.cyl(x, y + 0.7, z, 1.1, 1.1, 0.08, 10, "#4f3622");
  b.cyl(x, y + 0.75, z, 0.18, 0.15, 1.0, 6, "#5a3e28");
  TIERS.forEach(([y0, r, h], i) => {
    b.cyl(x, y + y0, z, r, 0, h, 12, GREEN[i % 2], false);
    // the underside, so the tier does not look hollow from below
    b.disc(x, y + y0, z, r, 12, GREEN[2]);
  });
  // lights wound round from the bottom up, on the outside of the branches
  const turns = 7;
  const n = 130;
  const bottom = 1.3;
  const top = TREE.h - 0.45;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const yy = bottom + (top - bottom) * t;
    const rr = treeRadius(yy) + 0.05;
    const a = t * turns * Math.PI * 2;
    bulbs.push({ x: x + Math.cos(a) * rr, y: y + yy, z: z + Math.sin(a) * rr, s: 0.085, col: MULTI[i % MULTI.length] });
  }
  // a star: a big four-pointed one, a smaller one turned between its points, and the same again side on
  const sy = y + TREE.h + 0.3;
  for (const rot of [0, Math.PI / 2]) {
    bulbs.push({ x, y: sy, z, s: 1, col: "#ffc23a", st: [0.42, 0.5, 0.09], roll: 0, rot });
    bulbs.push({ x, y: sy, z, s: 1, col: "#ffc23a", st: [0.26, 0.26, 0.08], roll: Math.PI / 4, rot });
  }
}

export interface FestiveStats {
  on: boolean;
  bulbs: number;
  triangles: number;
  spans: number;
  wreaths: number;
  eaves: number;
  shops: number;
  tree: boolean;
}

export class Festive {
  readonly group = new THREE.Group();
  private key = "";
  private minute = NaN;
  private decor: THREE.Mesh | null = null;
  private bulbs: THREE.InstancedMesh | null = null;
  private decorMat = Object.assign(solid(), { side: THREE.DoubleSide });
  private bulbMat = bulbMaterial();
  private bulbGeo = new THREE.OctahedronGeometry(1, 0);
  private plan: () => { spans: LightSpan[]; poles: Pole[]; spot: { x: number; z: number } | null };
  private planned: ReturnType<Festive["plan"]> | null = null;
  private doorOf = new Map<string, DoorRec>();
  private windowOf = new Map<string, WinRec>();
  private info: FestiveStats = { on: false, bulbs: 0, triangles: 0, spans: 0, wreaths: 0, eaves: 0, shops: 0, tree: false };

  constructor(
    private layout: TownLayout,
    streets: StreetIndex,
    private surface: Surface,
    built: { doors: DoorRec[]; wins: WinRec[] },
    avoid: [number, number][] = [],
  ) {
    const posts = avoid.map(([x, z]) => [x, z, 1.2] as [number, number, number]);
    this.group.name = "festive";
    this.group.visible = false;
    // where the wires and the tree go is worked out the first time the season is on, not at every page load
    this.plan = () => {
      const lines = lightSpans(layout, streets, [...pavementClutter(layout, streets), ...posts], surface);
      return { spans: lines.spans, poles: lines.poles, spot: treeSpot(layout, streets) };
    };
    for (const d of built.doors) if (!this.doorOf.has(`${d.group}:${d.owner}`)) this.doorOf.set(`${d.group}:${d.owner}`, d);
    // the shop window: the widest pane on the ground floor of the front
    const shops = new Set(layout.places.filter((p) => p.shape === "shop").map((p) => p.id));
    for (const w of built.wins) {
      if (w.group !== "place" || w.floor !== 0 || !shops.has(w.owner) || w.w < 1.5) continue;
      const was = this.windowOf.get(w.owner);
      if (!was || w.w > was.w) this.windowOf.set(w.owner, w);
    }
  }

  /** What is up at this moment. Cheap; the meshes are only rebuilt when the answer changes (and only looked at once a minute of the clock). */
  private empty = new Set<string>();

  /** Houses standing empty (their owner has died): no wreath, no lights. Takes effect at the next update. */
  setEmpty(owners: string[]) {
    const next = new Set(owners);
    if (next.size === this.empty.size && [...next].every((o) => this.empty.has(o))) return;
    this.empty = next;
    this.minute = -1;
  }

  update(now: number) {
    const minute = Math.floor(now / 60_000);
    if (minute === this.minute) return;
    this.minute = minute;
    const season = festiveSeason(now);
    if (!season) {
      if (this.key !== "off") this.clear();
      this.key = "off";
      return;
    }
    // nobody dresses an empty house
    const lived = this.layout.homes.filter((h) => !this.empty.has(h.owner));
    const wreaths = lived.filter((h) => wreathOn(h.owner, now)).map((h) => h.owner);
    const eaves = lived.filter((h) => eavesLit(h.owner, now)).map((h) => h.owner);
    const shops = FESTIVE_PLACES.filter((id) => shopDressed(id, now));
    const key = `${season.from}|${wreaths.join(",")}|${eaves.join(",")}|${shops.join(",")}`;
    if (key === this.key) return;
    this.key = key;
    this.build(wreaths, new Set(eaves), shops);
  }

  stats(): FestiveStats {
    return { ...this.info };
  }

  private clear() {
    if (this.decor) {
      this.group.remove(this.decor);
      this.decor.geometry.dispose();
      this.decor = null;
    }
    if (this.bulbs) {
      this.group.remove(this.bulbs);
      this.bulbs.dispose();
      this.bulbs = null;
    }
    this.group.visible = false;
    this.info = { on: false, bulbs: 0, triangles: 0, spans: 0, wreaths: 0, eaves: 0, shops: 0, tree: false };
  }

  private build(wreaths: string[], eaves: Set<string>, shops: string[]) {
    this.clear();
    const b = new Batch();
    b.ao = 0;
    b.jitter = 0.02;
    const bulbs: Bulb[] = [];
    const plan = (this.planned ??= this.plan());

    // --- across the streets ---
    for (const p of plan.poles) {
      b.cyl(p.x, p.y, p.z, 0.07, 0.055, SPAN.pole, 6, "#2b2d31");
      b.cyl(p.x, p.y + SPAN.pole, p.z, 0.09, 0, 0.12, 6, "#2b2d31");
    }
    plan.spans.forEach((s, i) => stringOf(b, bulbs, s.a, s.b, SPAN.sag, SPAN.bulbEvery, WARM, `span:${s.street}:${i}`, 0.06));

    // --- the tree in the square ---
    if (plan.spot) tree(b, bulbs, plan.spot.x, this.surface(plan.spot.x, plan.spot.z), plan.spot.z);

    // --- the houses ---
    let nWreath = 0;
    let nEaves = 0;
    for (const h of this.layout.homes) {
      const door = this.doorOf.get(`home:${h.owner}`);
      if (door && wreaths.includes(h.owner)) {
        b.frame(door.x, door.y, door.z, door.rot, () => wreath(b, h.owner, Math.min(door.h * 0.68, 1.55), 0.2));
        nWreath++;
      }
      if (eaves.has(h.owner)) {
        const e = eaveLine(h);
        const cols = hash01(`eaves:${h.owner}:colours`) < 0.4 ? MULTI : WARM;
        // the two ends in the world (stringOf draws in world coordinates, so not inside a frame)
        const end = (lx: number): P3 => [h.x + Math.cos(h.rot) * lx + Math.sin(h.rot) * e.z, e.y, h.z - Math.sin(h.rot) * lx + Math.cos(h.rot) * e.z];
        const a = end(e.x0);
        const c = end(e.x1);
        // little loops between the gutter clips rather than one long sag
        const loops = Math.max(2, Math.round((e.x1 - e.x0) / 1.2));
        // a cottage's porch roof comes out under its eave: no lights through it
        const porch = h.style === "cottage" && door ? Math.cos(h.rot) * (door.x - h.x) - Math.sin(h.rot) * (door.z - h.z) : null;
        for (let k = 0; k < loops; k++) {
          const t0 = k / loops;
          const t1 = (k + 1) / loops;
          if (porch !== null) {
            const lx0 = e.x0 + (e.x1 - e.x0) * t0;
            const lx1 = e.x0 + (e.x1 - e.x0) * t1;
            if (lx1 > porch - 1.05 && lx0 < porch + 1.05) continue;
          }
          const p0: P3 = [a[0] + (c[0] - a[0]) * t0, a[1], a[2] + (c[2] - a[2]) * t0];
          const p1: P3 = [a[0] + (c[0] - a[0]) * t1, a[1], a[2] + (c[2] - a[2]) * t1];
          stringOf(b, bulbs, p0, p1, 0.1, 0.38, cols, `eaves:${h.owner}:${k}`, 0.055);
        }
        nEaves++;
      }
    }

    // --- the shops ---
    const shopFront = new Set(this.layout.places.filter((p) => p.shape === "shop").map((p) => p.id));
    for (const id of shops) {
      const door = this.doorOf.get(`place:${id}`);
      if (door) {
        b.frame(door.x, door.y, door.z, door.rot, () => {
          // a shop's garland sits tight on the door frame (a hanging basket or a lamp is often just above it); a grand door gets a swag
          if (shopFront.has(id)) garland(b, bulbs, -door.w / 2 - 0.15, door.w / 2 + 0.15, door.h + 0.12, 0.2, 0.1, `door:${id}`);
          else garland(b, bulbs, -door.w / 2 - 0.3, door.w / 2 + 0.3, door.h + 0.3, 0.24, 0.2, `door:${id}`);
          if (door.w >= 1.1) wreath(b, `door:${id}`, Math.min(door.h * 0.7, 1.7), 0.2);
        });
      }
      const w = this.windowOf.get(id);
      if (w) {
        b.frame(w.x, w.y, w.z, w.rot, () => {
          garland(b, bulbs, -w.w / 2 + 0.1, w.w / 2 - 0.1, w.h / 2 - 0.25, 0.12, 0.16, `win:${id}`);
          // a star hung in the middle of the window
          const p = b.world(0, w.h * 0.08, 0.06);
          bulbs.push({ x: p[0], y: p[1], z: p[2], s: 1, col: "#ffe2a0", st: [0.15, 0.19, 0.03], roll: 0, rot: w.rot });
          bulbs.push({ x: p[0], y: p[1], z: p[2], s: 1, col: "#ffe2a0", st: [0.09, 0.09, 0.03], roll: Math.PI / 4, rot: w.rot });
        });
      }
    }

    const geo = b.geometry();
    this.decor = new THREE.Mesh(geo, this.decorMat);
    this.decor.name = "festive:decor";
    // no shadows: a wire's shadow is a hard black line across the street under the moon, and the shadow pass would cost another draw
    this.decor.receiveShadow = true;
    this.group.add(this.decor);

    const inst = new THREE.InstancedMesh(this.bulbGeo, this.bulbMat, Math.max(1, bulbs.length));
    inst.name = "festive:bulbs";
    inst.count = bulbs.length;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const pos = new THREE.Vector3();
    const sc = new THREE.Vector3();
    const col = new THREE.Color();
    bulbs.forEach((u, i) => {
      e.set(0, u.rot ?? 0, u.roll ?? 0, "YXZ");
      q.setFromEuler(e);
      if (u.st) sc.set(u.st[0], u.st[1], u.st[2]);
      else sc.set(u.s, u.s * 1.25, u.s);
      m.compose(pos.set(u.x, u.y, u.z), q, sc);
      inst.setMatrixAt(i, m);
      inst.setColorAt(i, col.set(u.col));
    });
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.computeBoundingSphere();
    this.bulbs = inst;
    this.group.add(inst);
    this.group.visible = true;
    this.info = {
      on: true,
      bulbs: bulbs.length,
      triangles: b.triangles + bulbs.length * 8,
      spans: plan.spans.length,
      wreaths: nWreath,
      eaves: nEaves,
      shops: shops.length,
      tree: !!plan.spot,
    };
  }

  dispose() {
    this.clear();
    this.decorMat.dispose();
    this.bulbMat.dispose();
    this.bulbGeo.dispose();
  }
}
