import * as THREE from "three";
import { WORLD, type TownLayout } from "@/lib/town";
import { CATS, CAT_IDS, catsAt, makeCtx, whereIs, type CatAnchors, type CatCtx, type CatId, type CatInfo, type CatNow, type CatPose, type Haunt, type P } from "@/lib/townCats";
import { Batch } from "./batch";
import { FENCE, HALL, MOLE, QUAY } from "./ferry";
import type { Surface } from "./ground";
import { glow, solid } from "./materials";
import { Router, type Pt } from "./walk";

/**
 * The three strays, drawn. Where each one is comes from `lib/townCats.ts` (a pure function of the date); this file turns that into a body:
 * a cat is thirteen boxes (body, head, two eyes as one piece, two tail pieces, four legs, four paws), every box of every cat drawn by ONE
 * instanced mesh per part, so all three cats are six draw calls. The legs and tails are single stretched boxes that reach from one point to
 * the next, so a pose is only a handful of points.
 */

/** A cat is about a third of a person's height here: bigger than life, so it can be found from the camera that looks over the whole town. */
export const CAT_SCALE = 1.5;
const FADE = 1.2;
const TAU = Math.PI * 2;

const WHITE = "#ffffff";
const gray = (k: number) => new THREE.Color(k, k, k);

function part(fn: (b: Batch) => void): THREE.BufferGeometry {
  const b = new Batch();
  b.ao = 0;
  b.jitter = 0;
  fn(b);
  return b.geometry();
}

/** Drawn facing +z, standing on y = 0; the pivots are the middle of the body, the neck and the ends of the stretched boxes. */
const GEO = {
  body: () =>
    part((b) => {
      b.box(0, -0.075, 0, 0.16, 0.15, 0.34, WHITE, { bottom: true });
      b.box(0, -0.075, -0.1, 0.185, 0.15, 0.14, WHITE, { bottom: true });
      b.box(0, -0.075, 0.1, 0.17, 0.16, 0.12, WHITE, { bottom: true });
    }),
  head: () =>
    part((b) => {
      b.box(0, -0.035, 0.07, 0.13, 0.11, 0.115, WHITE, { bottom: true });
      for (const s of [-1, 1]) b.box(s * 0.042, 0.07, 0.045, 0.04, 0.055, 0.03, WHITE, { bottom: true });
      b.box(0, -0.045, 0.135, 0.07, 0.05, 0.04, WHITE, { bottom: true });
      b.box(0, -0.028, 0.158, 0.03, 0.022, 0.012, gray(0.3));
    }),
  eyes: () =>
    part((b) => {
      for (const s of [-1, 1]) b.box(s * 0.032, 0.02, 0.1285, 0.026, 0.022, 0.012, WHITE);
    }),
  tail: () => part((b) => b.box(0, -0.02, 0.5, 0.04, 0.04, 1, WHITE, { bottom: true })),
  legs: () => part((b) => b.box(0, -0.025, 0.5, 0.05, 0.05, 1, WHITE, { bottom: true })),
  paws: () => part((b) => b.box(0, 0, 0.012, 0.06, 0.035, 0.075, WHITE, { bottom: true })),
};
type PartName = keyof typeof GEO;
/** instances per cat, and whether the part throws a shadow */
const PARTS: Record<PartName, [number, boolean]> = {
  body: [1, true],
  head: [1, true],
  eyes: [1, false],
  tail: [2, false],
  legs: [4, false],
  paws: [4, false],
};

interface Look {
  coat: THREE.Color;
  socks: THREE.Color;
  eyes: THREE.Color;
}
const LOOK: Record<CatId, Look> = {
  marmalade: { coat: new THREE.Color("#c8782f"), socks: new THREE.Color("#f2efe6"), eyes: new THREE.Color("#6fd06a") },
  soot: { coat: new THREE.Color("#26262e"), socks: new THREE.Color("#26262e"), eyes: new THREE.Color("#d6f23a") },
  pewter: { coat: new THREE.Color("#8a8f98"), socks: new THREE.Color("#a9adb5"), eyes: new THREE.Color("#f0b030") },
};

// ------------------------------------------------------------------ where the ferry's cat spots are

/** The cat spots that belong to the ferry terminal and the old door in the north wall, taken from the same numbers those are built from. */
export function ferryAnchors(): CatAnchors {
  const benchZ = HALL.cz + HALL.d / 2 + 1.15;
  return {
    wallDoor: { x: WORLD.doorX + 1.2, z: WORLD.north + 4.5 },
    ferry: {
      gateX: FENCE.gateX,
      fenceZ: FENCE.z,
      approachZ: FENCE.z - 2,
      hallStep: { x: HALL.cx, z: HALL.cz - HALL.d / 2 - 0.8 },
      benches: [
        { x: HALL.cx - 8.6, z: benchZ },
        { x: HALL.cx + 8.2, z: benchZ },
      ],
      westLane: HALL.cx - HALL.w / 2 - 1.6,
      eastLane: HALL.cx + HALL.w / 2 + 1.6,
      northLane: FENCE.z + 1,
      southLane: HALL.cz + HALL.d / 2 + 2.2,
      moleStart: { x: MOLE.x0 + 2.8, z: MOLE.z0 - 0.6 },
      moleSeat: { x: MOLE.x0 + 2.8, z: MOLE.z0 + 31 },
    },
  };
}

const sm = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** The ground a cat walks on: the town's own, raised onto the quay and the mole where those are, with a soft edge so it can step up. */
export function deckSurface(ground: Surface): Surface {
  const edge = 0.35;
  const on = (x: number, z: number, r: { x0: number; x1: number; z0: number; z1: number }) =>
    sm(r.x0, r.x0 + edge, x) * (1 - sm(r.x1 - edge, r.x1, x)) * sm(r.z0, r.z0 + edge, z) * (1 - sm(r.z1 - edge, r.z1, z));
  return (x, z) => {
    let y = ground(x, z);
    if (x > QUAY.x0 - 1 && x < MOLE.x1 + 1 && z > QUAY.z0 - 1 && z < MOLE.z0 + 48) {
      y += (QUAY.top - y) * on(x, z, QUAY);
      y += (MOLE.top - y) * on(x, z, MOLE);
    }
    return y;
  };
}

// ------------------------------------------------------------------ a route

interface Route {
  pts: Pt[];
  /** distance along the route at each point */
  cum: number[];
  len: number;
}

function route(pts: Pt[]): Route {
  const keep: Pt[] = [];
  for (const p of pts) {
    const last = keep[keep.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.z - last.z) > 1e-3) keep.push(p);
  }
  const cum = [0];
  for (let i = 1; i < keep.length; i++) cum.push(cum[i - 1] + Math.hypot(keep[i].x - keep[i - 1].x, keep[i].z - keep[i - 1].z));
  return { pts: keep, cum, len: cum[cum.length - 1] };
}

const same = (a: P, b: P) => Math.hypot(a.x - b.x, a.z - b.z) < 1e-6;

// ------------------------------------------------------------------ the pose of a cat

/** A cat's shape, eased from one moment to the next. Heights and lengths are in the cat's own units (before CAT_SCALE). */
interface Shape {
  /** centre of the body above the ground */
  y: number;
  /** nose up, radians */
  pitch: number;
  sx: number;
  sy: number;
  sz: number;
  /** head, in the cat's frame (not the body's): nose up, and turned */
  hp: number;
  hy: number;
  /** tail: the first piece up and swung out, the second relative to it */
  ta: number;
  ty: number;
  tb: number;
  tby: number;
  /** 0 .. 1: the head tucked in against the body */
  curl: number;
  /** 0 asleep .. 1 awake */
  eyes: number;
}

const SHAPE_KEYS = Object.keys({ y: 0, pitch: 0, sx: 0, sy: 0, sz: 0, hp: 0, hy: 0, ta: 0, ty: 0, tb: 0, tby: 0, curl: 0, eyes: 0 }) as (keyof Shape)[];

function shapeOf(pose: CatPose | "walk", sec: number, seed: number, out: Shape, still: boolean) {
  const calm = still ? 0 : 1;
  const sway = Math.sin(sec * 1.4 + seed) * calm;
  Object.assign(out, { y: 0.2, pitch: 0, sx: 1, sy: 1, sz: 1, hp: 0.05, hy: 0, ta: 0.5, ty: 0, tb: 0.5, tby: 0, curl: 0, eyes: 1 });
  switch (pose) {
    case "walk":
      out.hp = -0.12;
      out.ta = 0.55;
      out.tb = 0.55;
      out.ty = sway * 0.25;
      out.tby = sway * 0.3;
      break;
    case "sit":
      Object.assign(out, { y: 0.19, pitch: 0.95, hp: 0.05, ta: 0.85, ty: 0.55, tb: -0.1, tby: 0.9 + sway * 0.12 });
      break;
    case "look":
      Object.assign(out, { y: 0.19, pitch: 0.95, hp: 0.12 * Math.sin(sec * 0.3 + seed) * calm + 0.05, hy: 0.85 * Math.sin(sec * 0.42 + seed * 2) * calm, ta: 0.85, ty: 0.55, tb: -0.1, tby: 0.9 + sway * 0.18 });
      break;
    case "wash":
      Object.assign(out, { y: 0.19, pitch: 0.95, hp: -0.55 + 0.22 * Math.sin(sec * 11 + seed) * calm, hy: 0.25, ta: 0.85, ty: 0.55, tb: -0.1, tby: 0.9 });
      break;
    case "loaf":
      Object.assign(out, { y: 0.085, pitch: 0, sx: 1.05, sy: 0.95, sz: 0.88, hp: 0.0, hy: 0.15 * Math.sin(sec * 0.2 + seed) * calm, ta: 0.05, ty: 1.1, tb: 0, tby: 0.9 });
      break;
    case "curl":
      Object.assign(out, { y: 0.078, pitch: 0, sx: 1.2, sy: 0.85, sz: 0.72, hp: -0.35, hy: 2.35, ta: -0.05, ty: 1.35, tb: 0, tby: 1.25, curl: 1, eyes: 0 });
      break;
  }
}

// ------------------------------------------------------------------ the cats

interface Cat {
  id: CatId;
  i: number;
  seed: number;
  // where it is drawn
  x: number;
  y: number;
  z: number;
  heading: number;
  alpha: number;
  hidden: boolean;
  /** 0 standing .. 1 on the move */
  swing: number;
  phase: number;
  shape: Shape;
  /** the feet as they are posed (root frame), and as they are drawn */
  feet: Float32Array;
  moved: boolean;
  /** the last thing asked of it, for the sidebar and the name tag */
  now: CatNow | null;
}

const LEG_X = [-1, 1, -1, 1];
const LEG_Z = [1, 1, -1, -1];
/** diagonal pairs move together */
const LEG_PHASE = [0, Math.PI, Math.PI, 0];

const wrap = (a: number) => ((((a + Math.PI) % TAU) + TAU) % TAU) - Math.PI;

export class Cats {
  readonly group = new THREE.Group();
  triangles = 0;

  private ctx: CatCtx;
  private deck: Surface;
  private routes = new Map<string, Route>();
  private cats: Cat[] = [];
  private meshes = {} as Record<PartName, THREE.InstancedMesh>;
  private geos = {} as Record<PartName, THREE.BufferGeometry>;
  private mats: THREE.Material[] = [];
  private held = new Map<CatId, { key: string; pose: CatPose }>();
  private disposed = false;
  private haunts: Map<string, Haunt>;
  private raining: (ms: number) => boolean = () => false;
  private dirty = false;

  /** is it raining at this moment? (set by the scene, which may be showing a made-up sky) */
  get rainy(): (ms: number) => boolean {
    return this.raining;
  }
  set rainy(fn: (ms: number) => boolean) {
    this.raining = fn;
    this.ctx.memo.clear();
  }

  // scratch
  private root = new THREE.Matrix4();
  private body = new THREE.Matrix4();
  private local = new THREE.Matrix4();
  private out = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private q2 = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private v2 = new THREE.Vector3();
  private v3 = new THREE.Vector3();
  private sc = new THREE.Vector3();
  private base = new THREE.Vector3();
  private a0 = new THREE.Vector3();
  private a1 = new THREE.Vector3();
  private a2 = new THREE.Vector3();
  private d1 = new THREE.Vector3();
  private d2 = new THREE.Vector3();
  private one = new THREE.Vector3(1, 1, 1);
  private zero = new THREE.Matrix4().makeScale(0, 0, 0);
  private Y = new THREE.Vector3(0, 1, 0);
  private Z = new THREE.Vector3(0, 0, 1);
  private euler = new THREE.Euler();
  private sphere = new THREE.Sphere();
  private target: Shape = { y: 0, pitch: 0, sx: 1, sy: 1, sz: 1, hp: 0, hy: 0, ta: 0, ty: 0, tb: 0, tby: 0, curl: 0, eyes: 1 };
  private gait = new Float32Array(12);
  private posed = new Float32Array(12);
  private hips = new Float32Array(12);
  private drawn = new Float32Array(12);

  constructor(
    private layout: TownLayout,
    surface: Surface,
    private router: Router,
    /** prefers-reduced-motion: they appear where they are and stay as they are */
    private still = false,
  ) {
    this.group.name = "cats";
    this.deck = deckSurface(surface);
    this.ctx = makeCtx(layout, ferryAnchors(), (ms) => this.raining(ms));
    this.haunts = new Map(Object.values(this.ctx.haunts).flat().map((h) => [h.key, h]));
    const solidMat = solid();
    const glowMat = glow();
    this.mats.push(solidMat, glowMat);
    for (const k of Object.keys(GEO) as PartName[]) {
      this.geos[k] = GEO[k]();
      const [per, shadow] = PARTS[k];
      const m = new THREE.InstancedMesh(this.geos[k], k === "eyes" ? glowMat : solidMat, CAT_IDS.length * per);
      m.frustumCulled = false;
      m.castShadow = shadow;
      m.name = `cats:${k}`;
      for (let i = 0; i < m.count; i++) m.setMatrixAt(i, this.zero);
      this.meshes[k] = m;
      this.group.add(m);
      const g = this.geos[k];
      this.triangles += (g.index ? g.index.count / 3 : g.attributes.position.count / 3) * m.count;
    }
    CAT_IDS.forEach((id, i) => {
      const look = LOOK[id];
      const m = this.meshes;
      m.body.setColorAt(i, look.coat);
      m.head.setColorAt(i, look.coat);
      m.eyes.setColorAt(i, look.eyes);
      for (let k = 0; k < 2; k++) m.tail.setColorAt(i * 2 + k, look.coat);
      for (let k = 0; k < 4; k++) {
        m.legs.setColorAt(i * 4 + k, look.coat);
        m.paws.setColorAt(i * 4 + k, look.socks);
      }
      const shape = {} as Shape;
      shapeOf("sit", 0, 0, shape, true);
      this.cats.push({ id, i, seed: i * 2.7 + 1, x: 0, y: 0, z: 0, heading: 0, alpha: 0, hidden: true, swing: 0, phase: 0, shape, feet: new Float32Array(12), moved: false, now: null });
    });
    for (const k of Object.keys(this.meshes) as PartName[]) if (this.meshes[k].instanceColor) this.meshes[k].instanceColor!.needsUpdate = true;
  }

  // ------------------------------------------------------------------ the way between two haunts

  /** The points a cat walks to get from one haunt to another: out through any gate it came in by, along the pavement, in through the next. */
  private pathBetween(a: Haunt, b: Haunt): Route {
    const key = `${a.key}>${b.key}`;
    let r = this.routes.get(key);
    if (r) return r;
    // a gate they both use is not left and entered again: they go straight across inside it
    let k = 0;
    while (k < a.via.length && k < b.via.length && same(a.via[k], b.via[k])) k++;
    const pts: Pt[] = [{ x: a.x, z: a.z }];
    for (let i = a.via.length - 1; i >= k; i--) pts.push(a.via[i]);
    if (k === 0) {
      const last = pts[pts.length - 1];
      const to = b.via.length ? b.via[0] : { x: b.x, z: b.z };
      const fromNode = a.via.length ? null : (a.node ?? null);
      const toNode = b.via.length ? this.router.nearest(to.x, to.z) : (b.node ?? this.router.nearest(b.x, b.z));
      pts.push(...this.router.route(last, fromNode, to, toNode));
      for (let i = 1; i < b.via.length; i++) pts.push(b.via[i]);
      if (b.via.length) pts.push({ x: b.x, z: b.z });
    } else {
      for (let i = k; i < b.via.length; i++) pts.push(b.via[i]);
      pts.push({ x: b.x, z: b.z });
    }
    r = route(pts);
    if (this.routes.size > 200) this.routes.clear();
    this.routes.set(key, r);
    return r;
  }

  /** The way between two haunts, for tests. */
  walkFrom(fromKey: string, toKey: string): Route | null {
    const a = this.haunts.get(fromKey);
    const b = this.haunts.get(toKey);
    return a && b ? this.pathBetween(a, b) : null;
  }

  /** How fast a cat covers a given route: a long way is trotted. */
  speedOf(id: CatId, len: number): number {
    return CATS[id].speed * (len > 40 ? 1.7 : 1);
  }

  hauntList(): Haunt[] {
    return [...this.haunts.values()];
  }

  get context(): CatCtx {
    return this.ctx;
  }

  // ------------------------------------------------------------------ what the scene asks

  /** Hold a cat at a haunt in a pose (for looking at it), or let it go back to its day (null). */
  hold(id: CatId, key: string | null, pose: CatPose = "sit") {
    if (key && this.haunts.has(key)) this.held.set(id, { key, pose });
    else this.held.delete(id);
  }

  private nowOf(id: CatId, base: CatNow): CatNow {
    const h = this.held.get(id);
    const at = h && this.haunts.get(h.key);
    return h && at ? { id, leg: "stay", from: at, to: null, t: 0, pose: h.pose } : base;
  }

  private states(now: number): CatNow[] {
    return catsAt(now, this.ctx).map((n) => this.nowOf(n.id, n));
  }

  /** For the sidebar. */
  list(now: number): CatInfo[] {
    return this.states(now).map((n) => ({ id: n.id, name: CATS[n.id].name, blurb: CATS[n.id].blurb, where: whereIs(n) }));
  }

  private cat(id: CatId): Cat {
    return this.cats[CAT_IDS.indexOf(id)];
  }

  visible(id: CatId): boolean {
    return this.cat(id).alpha > 0.3;
  }

  position(id: CatId, out: THREE.Vector3): boolean {
    const c = this.cat(id);
    if (c.alpha < 0.3) return false;
    out.set(c.x, c.y, c.z);
    return true;
  }

  /** The ground under the cat (without whatever it is sitting on). */
  ground(id: CatId): number {
    const c = this.cat(id);
    return this.deck(c.x, c.z);
  }

  /** A point just over the cat, for its name. */
  head(id: CatId, out: THREE.Vector3, lift = 0.3): boolean {
    const c = this.cat(id);
    if (c.alpha < 0.3) return false;
    out.set(c.x, c.y + 0.5 * CAT_SCALE + lift, c.z);
    return true;
  }

  /** Where the cat is, or where it would be next: for flying the camera to it. */
  focus(id: CatId): Pt | null {
    const c = this.cat(id);
    return c.alpha > 0.05 ? { x: c.x, z: c.z } : null;
  }

  /** The cat a ray passes through, with the distance to it. `fat` makes the target bigger for a finger. */
  pick(ray: THREE.Ray, fat: number): { id: CatId; t: number } | null {
    let best: { id: CatId; t: number } | null = null;
    for (const c of this.cats) {
      if (c.alpha < 0.5) continue;
      this.sphere.center.set(c.x, c.y + 0.3 * CAT_SCALE, c.z);
      this.sphere.radius = 0.42 * CAT_SCALE + fat;
      const hit = ray.intersectSphere(this.sphere, this.v);
      if (!hit) continue;
      const t = ray.origin.distanceTo(hit);
      if (!best || t < best.t) best = { id: c.id, t };
    }
    return best;
  }

  // ------------------------------------------------------------------ each frame

  step(dt: number, sec: number, now: number) {
    if (this.disposed) return;
    const states = this.states(now);
    for (const c of this.cats) this.advance(c, states[c.i], dt, sec);
    // nothing to upload while all three are out of sight (and the frame they went out of it)
    if (!this.dirty && this.cats.every((c) => c.hidden)) return;
    this.dirty = false;
    for (const k of Object.keys(this.meshes) as PartName[]) this.meshes[k].instanceMatrix.needsUpdate = true;
  }

  private hide(c: Cat) {
    for (const k of Object.keys(PARTS) as PartName[]) {
      const per = PARTS[k][0];
      for (let i = 0; i < per; i++) this.meshes[k].setMatrixAt(c.i * per + i, this.zero);
    }
  }

  private advance(c: Cat, n: CatNow, dt: number, sec: number) {
    c.now = n;
    // ---- where it should be
    let tx = c.x;
    let tz = c.z;
    let th = c.heading;
    let lift = 0;
    let walking = false;
    let pose: CatPose = n.pose;
    let show = n.leg !== "gone" && n.leg !== "out";
    if (n.leg === "walk" && n.from && n.to) {
      const r = this.pathBetween(n.from, n.to);
      const v = this.speedOf(c.id, r.len);
      const s = this.still ? r.len : Math.min(r.len, v * n.t);
      if (s >= r.len - 1e-6) {
        tx = n.to.x;
        tz = n.to.z;
        th = n.to.heading;
        lift = n.to.lift;
      } else {
        let i = 1;
        while (i < r.pts.length - 1 && r.cum[i] < s) i++;
        const a = r.pts[i - 1];
        const b = r.pts[i];
        const seg = r.cum[i] - r.cum[i - 1] || 1;
        const u = (s - r.cum[i - 1]) / seg;
        tx = a.x + (b.x - a.x) * u;
        tz = a.z + (b.z - a.z) * u;
        th = Math.atan2(b.x - a.x, b.z - a.z);
        walking = true;
        // up onto a bench or a sack in the last step, and down from one in the first
        lift = n.from.lift * (1 - sm(0, 0.9, s)) + n.to.lift * sm(r.len - 0.9, r.len, s);
      }
    } else if (n.from) {
      tx = n.from.x;
      tz = n.from.z;
      th = n.from.heading;
      lift = n.from.lift;
    } else show = false;

    // ---- in and out of sight
    let fresh = false;
    if (c.hidden) {
      if (!show) return;
      fresh = true;
      c.hidden = false;
      c.alpha = this.still ? 1 : 0;
      c.x = tx;
      c.z = tz;
      c.heading = th;
      c.y = this.deck(tx, tz) + lift;
      c.swing = walking && !this.still ? 1 : 0;
    } else if (this.still) c.alpha = show ? 1 : 0;
    else c.alpha += Math.max(-dt / FADE, Math.min(dt / FADE, (show ? 1 : 0) - c.alpha));
    if (!show && c.alpha < 0.01) {
      this.hide(c);
      c.hidden = true;
      this.dirty = true;
      return;
    }

    // ---- move, turn
    const ease = Math.min(1, dt * 10);
    const px = c.x;
    const pz = c.z;
    if (Math.hypot(tx - c.x, tz - c.z) > 6 || this.still) {
      c.x = tx;
      c.z = tz;
    } else {
      c.x += (tx - c.x) * ease;
      c.z += (tz - c.z) * ease;
    }
    const ty = this.deck(c.x, c.z) + lift;
    c.y += (ty - c.y) * Math.min(1, dt * 12);
    if (Math.abs(ty - c.y) > 1.5 || this.still) c.y = ty;
    const moved = Math.hypot(c.x - px, c.z - pz);
    c.heading = wrap(c.heading + wrap(th - c.heading) * Math.min(1, dt * (walking ? 9 : 4)));
    if (this.still) c.heading = th;
    c.phase += (moved / (0.34 * CAT_SCALE)) * TAU;
    c.swing += Math.max(-dt * 5, Math.min(dt * 5, (walking ? 1 : 0) - c.swing));
    if (this.still) c.swing = 0;

    // ---- the shape
    const calm = this.still ? 0 : 1;
    shapeOf(walking || c.swing > 0.5 ? "walk" : pose, sec, c.seed, this.target, this.still);
    if (walking) this.target.y += Math.abs(Math.sin(c.phase * 2 + 1)) * 0.01 * calm;
    const k = fresh || this.still ? 1 : Math.min(1, dt * 6);
    for (const key of SHAPE_KEYS) c.shape[key] += (this.target[key] - c.shape[key]) * k;
    // breathing at rest
    const breath = (1 - c.swing) * 0.02 * Math.sin(sec * 2.2 + c.seed) * calm;

    this.write(c, pose, breath, sec, dt, fresh);
  }

  // ------------------------------------------------------------------ the boxes

  /** A box stretched from a to b (in the cat's own frame) into instance `index` of a mesh. */
  private seg(mesh: THREE.InstancedMesh, index: number, a: THREE.Vector3, b: THREE.Vector3) {
    this.v3.subVectors(b, a);
    let len = this.v3.length();
    if (len < 1e-4) {
      len = 1e-4;
      this.v3.set(0, -1, 0);
    } else this.v3.divideScalar(len);
    this.q2.setFromUnitVectors(this.Z, this.v3);
    this.local.compose(a, this.q2, this.sc.set(1, 1, len));
    this.out.multiplyMatrices(this.root, this.local);
    mesh.setMatrixAt(index, this.out);
  }

  private write(c: Cat, pose: CatPose, breath: number, sec: number, dt: number, fresh: boolean) {
    const m = this.meshes;
    const s = c.shape;
    const grow = CAT_SCALE * (c.alpha * c.alpha * (3 - 2 * c.alpha));
    this.q.setFromAxisAngle(this.Y, c.heading);
    this.root.compose(this.v.set(c.x, c.y, c.z), this.q, this.v2.set(grow, grow, grow));

    // the body: tipped nose-up, squashed a little
    this.euler.set(-s.pitch, 0, 0);
    this.q.setFromEuler(this.euler);
    this.body.compose(this.v.set(0, s.y, 0), this.q, this.v2.set(s.sx, s.sy * (1 + breath), s.sz));
    this.out.multiplyMatrices(this.root, this.body);
    m.body.setMatrixAt(c.i, this.out);

    // the hips (where the legs hang from)
    const hips = this.hips;
    for (let i = 0; i < 4; i++) {
      this.v.set(LEG_X[i] * 0.055, -0.03, LEG_Z[i] * 0.12).applyMatrix4(this.body);
      hips[i * 3] = this.v.x;
      hips[i * 3 + 1] = this.v.y;
      hips[i * 3 + 2] = this.v.z;
    }

    // the head: on the neck, or tucked against the flank
    const neck = this.v.set(0, 0.045, 0.165).applyMatrix4(this.body);
    const nx = neck.x;
    const ny = neck.y;
    const nz = neck.z;
    const hx = nx + (0.085 - nx) * s.curl;
    const hy = ny + (0.075 - ny) * s.curl;
    const hz = nz + (0.07 - nz) * s.curl;
    this.euler.set(-s.hp, s.hy, 0, "YXZ");
    this.q.setFromEuler(this.euler);
    this.local.compose(this.v.set(hx, hy, hz), this.q, this.one);
    this.out.multiplyMatrices(this.root, this.local);
    m.head.setMatrixAt(c.i, this.out);
    m.eyes.setMatrixAt(c.i, s.eyes > 0.5 ? this.out : this.zero);

    // the tail: two pieces from the base of the spine
    const base = this.base.set(0, 0.03, -0.17);
    const pa = this.dir(s.ta, s.ty, 0.15, this.d1);
    const pb = this.dir(s.ta + s.tb, s.ty + s.tby, 0.15, this.d2);
    const a0 = this.a0.copy(base).applyMatrix4(this.body);
    const a1 = this.a1.copy(base).add(pa).applyMatrix4(this.body);
    const a2 = this.a2.copy(base).add(pa).add(pb).applyMatrix4(this.body);
    this.seg(m.tail, c.i * 2, a0, a1);
    this.seg(m.tail, c.i * 2 + 1, a1, a2);

    // the feet
    this.feet(c, pose, hips, hx, hy, hz, sec, dt, fresh);
    const f = this.drawn;
    for (let i = 0; i < 4; i++) {
      const hip = this.v.set(hips[i * 3], hips[i * 3 + 1], hips[i * 3 + 2]);
      const foot = this.v2.set(f[i * 3], f[i * 3 + 1] + 0.03, f[i * 3 + 2]);
      this.seg(m.legs, c.i * 4 + i, hip, foot);
      this.local.makeTranslation(f[i * 3], f[i * 3 + 1], f[i * 3 + 2]);
      this.out.multiplyMatrices(this.root, this.local);
      m.paws.setMatrixAt(c.i * 4 + i, this.out);
    }
  }

  /** A direction `len` long, tilted up by `pitch` and swung out by `yaw` from straight back. */
  private dir(pitch: number, yaw: number, len: number, out: THREE.Vector3): THREE.Vector3 {
    const cp = Math.cos(pitch);
    return out.set(Math.sin(yaw) * cp * len, Math.sin(pitch) * len, -Math.cos(yaw) * cp * len);
  }

  private feet(c: Cat, pose: CatPose, hips: Float32Array, hx: number, hy: number, hz: number, sec: number, dt: number, fresh: boolean) {
    const posed = this.posed;
    const gait = this.gait;
    for (let i = 0; i < 4; i++) {
      const sx = LEG_X[i];
      const front = LEG_Z[i] > 0;
      let x = hips[i * 3];
      let y = 0;
      let z = hips[i * 3 + 2];
      switch (pose) {
        case "sit":
        case "look":
        case "wash":
          if (!front) {
            x = sx * 0.1;
            z = 0.06;
          }
          if (pose === "wash" && i === 0) {
            x = hx - 0.03;
            y = Math.max(0.05, hy - 0.07);
            z = hz + 0.075 + 0.015 * Math.sin(sec * 11);
          }
          break;
        case "loaf":
          x = sx * (front ? 0.05 : 0.07);
          z = front ? 0.19 : -0.07;
          break;
        case "curl":
          x = sx * 0.07;
          z = LEG_Z[i] * 0.05;
          break;
      }
      posed[i * 3] = x;
      posed[i * 3 + 1] = y;
      posed[i * 3 + 2] = z;
      // the walk: each foot swings fore and aft, lifting as it comes forward
      const ph = c.phase + LEG_PHASE[i];
      gait[i * 3] = hips[i * 3];
      gait[i * 3 + 1] = 0.05 * Math.max(0, Math.cos(ph));
      gait[i * 3 + 2] = hips[i * 3 + 2] + 0.085 * Math.sin(ph);
    }
    // the standing feet settle into their pose; the stride is blended over them while it walks
    const k = fresh || this.still ? 1 : Math.min(1, dt * 9);
    const w = c.swing;
    for (let j = 0; j < 12; j++) {
      c.feet[j] += (posed[j] - c.feet[j]) * k;
      this.drawn[j] = c.feet[j] + (gait[j] - c.feet[j]) * w;
    }
  }

  // ------------------------------------------------------------------ clean up

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const k of Object.keys(this.meshes) as PartName[]) {
      this.group.remove(this.meshes[k]);
      this.meshes[k].dispose();
      this.geos[k].dispose();
    }
    for (const m of this.mats) m.dispose();
    this.routes.clear();
    this.held.clear();
  }
}
