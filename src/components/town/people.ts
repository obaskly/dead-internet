import * as THREE from "three";
import type { BodyLook, TownCompanion, TownHome, TownLayout, TownPerson } from "@/lib/town";
import { Batch, colour } from "./batch";
import type { Surface } from "./ground";
import { solid } from "./materials";
import type { Rides } from "./rides";
import { MIN_TRIP } from "./rides";
import { Router, pathLength, type Pt } from "./walk";
import { busFor, waitSpot, type BusTrip, type TransitPlan } from "./transit";

/**
 * The residents. Every body is made of a few boxes, and every box of every body is drawn by ONE instanced mesh per part (legs, arms, hands,
 * torso, head, the hair styles, clothes and extras): a few draw calls for the whole population, however many there are. A body is only rewritten into the
 * buffers when something about it changed, so people standing still cost nothing per frame.
 *
 * Where they are comes from the server (`set`): a spot at a place, or hidden (asleep, away). Getting there is done here: along the
 * pavement on the roads' own graph, out of the front door when waking, back to it to go to bed.
 */

const SCALE = 0.62;
const WALK = 7.5;
const FADE = 0.35;
const LOOK_Y = 2.82;

const WHITE = "#ffffff";
const gray = (k: number) => new THREE.Color(k, k, k);

function part(fn: (b: Batch) => void): THREE.BufferGeometry {
  const b = new Batch();
  b.ao = 0;
  b.jitter = 0;
  fn(b);
  return b.geometry();
}

/** Every part is drawn at the origin of the body (feet on the ground, facing +z); the pivots of the limbs are at their tops. */
const GEO = {
  legs: () =>
    part((b) => {
      b.box(0, -1.05, 0, 0.32, 1.05, 0.32, WHITE, { bottom: true });
      b.box(0, -1.05, 0.04, 0.34, 0.16, 0.42, gray(0.3), { bottom: true });
    }),
  arms: () => part((b) => b.box(0, -0.82, 0, 0.24, 0.82, 0.24, WHITE, { bottom: true })),
  hands: () => part((b) => b.box(0, -1.04, 0, 0.2, 0.22, 0.2, WHITE, { bottom: true })),
  torso: () =>
    part((b) => {
      b.box(0, 1.05, 0, 0.82, 1.0, 0.46, WHITE, { bottom: true });
      b.box(0, 1.05, 0, 0.84, 0.12, 0.48, gray(0.55));
    }),
  head: () =>
    part((b) => {
      b.box(0, 2.09, 0, 0.58, 0.58, 0.56, WHITE, { bottom: true });
      b.box(0, 2.28, 0.31, 0.1, 0.12, 0.08, WHITE);
      for (const s of [-1, 1]) {
        b.box(s * 0.13, 2.405, 0.29, 0.08, 0.09, 0.04, gray(0.05));
        b.box(s * 0.13, 2.52, 0.285, 0.14, 0.035, 0.03, gray(0.4));
      }
      b.box(0, 2.2, 0.285, 0.2, 0.035, 0.03, gray(0.5));
    }),
  // a woman's shape: wider hips, a waist, narrower shoulders, a little chest (arms hang from x +-0.5 instead of +-0.54)
  torsoF: () =>
    part((b) => {
      b.box(0, 1.05, 0, 0.8, 0.34, 0.46, WHITE, { bottom: true });
      b.box(0, 1.05, 0, 0.82, 0.1, 0.48, gray(0.55));
      b.box(0, 1.39, 0, 0.62, 0.26, 0.4, WHITE);
      b.box(0, 1.65, 0, 0.74, 0.4, 0.44, WHITE);
      b.box(0, 1.72, 0.25, 0.5, 0.2, 0.1, WHITE);
    }),
  hairShort: () =>
    part((b) => {
      b.box(0, 2.62, -0.01, 0.64, 0.2, 0.62, WHITE);
      b.box(0, 2.31, -0.3, 0.64, 0.38, 0.14, WHITE);
    }),
  hairLong: () =>
    part((b) => {
      b.box(0, 2.62, -0.01, 0.64, 0.2, 0.62, WHITE);
      b.box(0, 1.925, -0.3, 0.64, 0.75, 0.16, WHITE);
    }),
  hairBun: () => part((b) => b.box(0, 2.8, -0.12, 0.28, 0.24, 0.26, WHITE)),
  // the cap of hair, the back, and a tail tied high at the back of the head
  hairPony: () =>
    part((b) => {
      b.box(0, 2.62, -0.01, 0.64, 0.2, 0.62, WHITE);
      b.box(0, 2.31, -0.3, 0.64, 0.38, 0.14, WHITE);
      b.box(0, 2.5, -0.42, 0.16, 0.2, 0.18, WHITE);
      b.box(0, 1.9, -0.52, 0.18, 0.62, 0.15, WHITE);
    }),
  // chin length, with a fringe and the sides down over the ears
  hairBob: () =>
    part((b) => {
      b.box(0, 2.62, -0.01, 0.64, 0.2, 0.62, WHITE);
      b.box(0, 2.1, -0.3, 0.64, 0.6, 0.14, WHITE);
      for (const s of [-1, 1]) b.box(s * 0.315, 2.1, 0, 0.08, 0.55, 0.5, WHITE);
      b.box(0, 2.5, 0.3, 0.6, 0.14, 0.06, WHITE);
    }),
  // a skirt or dress below the waist (a long coat is this, stretched)
  skirt: () => part((b) => b.frustum(0, 0.62, 0, 0.56, 0.34, 0.5, 0.43, 0.27, WHITE)),
  // the top of a pair of shorts, one per leg, hung from the hip
  shorts: () => part((b) => b.box(0, -0.55, 0, 0.35, 0.5, 0.35, WHITE, { bottom: true })),
  beard: () =>
    part((b) => {
      b.box(0, 2.09, 0.03, 0.6, 0.22, 0.52, WHITE);
      b.box(0, 2.3, 0.0, 0.6, 0.1, 0.56, WHITE);
    }),
  glasses: () =>
    part((b) => {
      const k = gray(0.08);
      for (const s of [-1, 1]) {
        const x = s * 0.13;
        b.box(x, 2.53, 0.3, 0.2, 0.03, 0.03, k);
        b.box(x, 2.36, 0.3, 0.2, 0.03, 0.03, k);
        b.box(x - 0.1, 2.36, 0.3, 0.03, 0.2, 0.03, k);
        b.box(x + 0.1, 2.36, 0.3, 0.03, 0.2, 0.03, k);
        b.box(s * 0.3, 2.44, 0.0, 0.03, 0.03, 0.56, k);
      }
      b.box(0, 2.45, 0.3, 0.06, 0.03, 0.03, k);
    }),
  // a flat cap: a low crown and a short peak
  capHat: () =>
    part((b) => {
      b.box(0, 2.72, -0.02, 0.7, 0.14, 0.66, WHITE);
      b.box(0, 2.68, 0.36, 0.5, 0.04, 0.2, gray(0.7));
    }),
  // an open umbrella, drawn with the hand at the origin: a pole up from it and a shallow canopy over the head (the body's x is the hand's, so the canopy sits at -0.6)
  umbrella: () =>
    part((b) => {
      b.box(0, 0, 0, 0.05, 1.95, 0.05, gray(0.25));
      b.cyl(-0.6, 1.9, 0, 1.0, 0.05, 0.3, 10, WHITE);
      b.ball(-0.6, 2.22, 0, 0.05, 0.05, 0.05, gray(0.25));
    }),
};

type PartName = keyof typeof GEO;
/** instances per person, and whether the part throws a shadow */
const PARTS: Record<PartName, [number, boolean]> = {
  legs: [2, true],
  arms: [2, false],
  hands: [2, false],
  torso: [1, true],
  head: [1, true],
  torsoF: [1, true],
  hairShort: [1, false],
  hairLong: [1, false],
  hairBun: [1, false],
  hairPony: [1, false],
  hairBob: [1, false],
  skirt: [1, false],
  shorts: [2, false],
  beard: [1, false],
  glasses: [1, false],
  capHat: [1, false],
  umbrella: [1, false],
};

interface Body {
  username: string;
  slot: number;
  p: TownPerson;
  home: TownHome | undefined;
  x: number;
  y: number;
  z: number;
  heading: number;
  /** a heading to turn to while standing (towards whoever is next to them, or just looking round) */
  want: number | null;
  path: Pt[];
  /** the little shuffle on the spot: slow, small steps */
  slow: boolean;
  phase: number;
  /** 0 standing .. 1 walking: the legs ease in and out */
  swing: number;
  /** 0 arm down .. 1 phone in hand */
  armUp: number;
  /** 0 umbrella down .. 1 open over their head */
  brolly: number;
  /** does this person own an umbrella (some people just get wet) */
  carries: boolean;
  phone: boolean;
  walking: boolean;
  visible: boolean;
  /** on the way to the door to go in */
  leaving: boolean;
  fade: number;
  fadeDir: number;
  target: Pt | null;
  /** where they stand on a raised floor (the cook in a food truck): the floor rises under their feet as they get close to it */
  floor: (Pt & { lift: number }) | null;
  /** the door they are behind (or last used): where they come out and go in; null until known */
  door: (Pt & { heading: number; node: number }) | null;
  open: boolean;
  idleAt: number;
  dirty: boolean;
  /** what the look was when it was last painted */
  lookKey: string;
  /** 0 arms by the sides .. 1 both arms out holding a baby */
  holds: number;
  /** is there a baby in their arms */
  carrying: boolean;
  /** a child or baby that follows a resident (not a resident itself) */
  kid: { spec: TownCompanion; side: number } | null;
  /** away in their own vehicle on a trip: not drawn on foot until it parks */
  driving: boolean;
  /** out for a spin in their vehicle (it is on the ring road): not drawn on foot */
  roaming: boolean;
  /** where the journey they are on ends (a spot outdoors, or a door to go in at): what a refresh is compared with while they drive or ride */
  goal: (Pt & { inside: boolean }) | null;
  /** going by bus: walking to the stop, waiting at it, or on board (not drawn) */
  bus: (BusTrip & { stage: "walk" | "wait" | "ride" }) | null;
}

/**
 * How a baby is held (in body units, before the body's scale): how far in front of the parent the bundle's middle is, how high, where the
 * middle of the baby's own body is, and how far the parent's arms come up.
 */
export const CRADLE = { reach: 0.62, height: 1.5, middle: 1.55, arms: 0.95 };
/** Lying on its back across the parent: head towards the parent's left arm and a little raised, face up and half turned outwards. */
const CRADLE_TURN = new THREE.Quaternion()
  .setFromAxisAngle(new THREE.Vector3(0, 0, 1), -1.3)
  .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -1.0));

const wrap = (a: number) => ((((a + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI;
const smooth = (f: number) => f * f * (3 - 2 * f);

/** Does this resident own an umbrella and use it? Most do; a few always just get wet. Stable per person. */
export function carriesUmbrella(username: string): boolean {
  let h = 17;
  for (let i = 0; i < username.length; i++) h = (Math.imul(h, 33) + username.charCodeAt(i)) | 0;
  return (h >>> 0) % 100 < 78;
}

/** Light rain is enough to put an umbrella up. */
export const UMBRELLA_RAIN = 0.12;

/** The umbrella's colour: a handful of ordinary ones, by person. */
const UMBRELLA_COLOURS = ["#1f2a44", "#2b2b2b", "#7a1f2b", "#2d5a45", "#c8b23a", "#3a5f9a", "#6b3a7a", "#d8d3c4"];
export function umbrellaColour(username: string): string {
  let h = 5;
  for (let i = 0; i < username.length; i++) h = (Math.imul(h, 31) + username.charCodeAt(i) * 7) | 0;
  return UMBRELLA_COLOURS[(h >>> 0) % UMBRELLA_COLOURS.length];
}

const OPEN = new Set(["pier", "field", "market", "beach", "park", "yard"]);

/** Where the neck turns: the head (and everything on it) grows about this height. */
const NECK = 2.07;

/** Is this body drawn with a woman's shape (never a child or a baby: they are straight up and down)? */
export function womanShaped(L: BodyLook): boolean {
  if (L.stage === "baby" || L.stage === "child") return false;
  return L.gender === "f" || (L.gender === "n" && L.outfit === 1);
}

const lookKeyOf = (L: BodyLook) => `${L.skin}${L.hair}${L.hairStyle}${L.top}${L.bottom}${L.gender}${L.stage}${L.outfit}${+L.beard}${+L.glasses}${+L.cap}`;

export interface Lights {
  /** owners of homes where someone is up and about */
  awake: Set<string>;
  /** place id -> how many people are there */
  busy: Map<string, number>;
}

export class People {
  readonly group = new THREE.Group();
  private bodies = new Map<string, Body>();
  /** the little ones that follow a resident: their own bodies, never picked, named or lit */
  private kids = new Map<string, Body>();
  private specs = new Map<string, TownCompanion>();
  private homes = new Map<string, TownHome>();
  private shapes = new Map<string, string>();
  private meshes = {} as Record<PartName, THREE.InstancedMesh>;
  private geos = {} as Record<PartName, THREE.BufferGeometry>;
  private mat = solid();
  private cap = 0;
  private high = 0;
  private free: number[] = [];
  private faceT = 0;
  private t = 0;
  private dirtyAll = false;
  /** is it raining hard enough for umbrellas */
  private wet = false;
  /** the road vehicles of the residents who own one (set by the scene) */
  private rides: Rides | null = null;
  /** the buses' stops and timetable: without it nobody takes the bus */
  private transit: TransitPlan | null = null;
  /** the town's clock (ms), kept by `step` */
  private clock = 0;

  // scratch
  private root = new THREE.Matrix4();
  private local = new THREE.Matrix4();
  private out = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0);
  private zero = new THREE.Matrix4().makeScale(0, 0, 0);
  private headM = new THREE.Matrix4();
  private headRoot = new THREE.Matrix4();
  private extra = new THREE.Matrix4();

  constructor(
    layout: TownLayout,
    private surface: Surface,
    private router: Router,
    /** prefers-reduced-motion: people appear where they are and stand still */
    private still = false,
  ) {
    this.group.name = "people";
    for (const h of layout.homes) this.homes.set(h.owner, h);
    for (const p of layout.places) this.shapes.set(p.id, p.shape);
    for (const k of Object.keys(GEO) as PartName[]) this.geos[k] = GEO[k]();
    this.build(128);
  }

  // ------------------------------------------------------------------ buffers

  private build(cap: number) {
    for (const k of Object.keys(this.meshes) as PartName[]) {
      this.group.remove(this.meshes[k]);
      this.meshes[k].dispose();
    }
    this.cap = cap;
    for (const k of Object.keys(GEO) as PartName[]) {
      const [per, shadow] = PARTS[k];
      const m = new THREE.InstancedMesh(this.geos[k], this.mat, cap * per);
      m.count = this.high * per;
      m.frustumCulled = false;
      m.castShadow = shadow;
      m.name = `people:${k}`;
      this.meshes[k] = m;
      this.group.add(m);
    }
    for (const b of [...this.bodies.values(), ...this.kids.values()]) {
      this.paint(b);
      b.dirty = true;
    }
    this.dirtyAll = true;
  }

  private setCounts() {
    for (const k of Object.keys(PARTS) as PartName[]) this.meshes[k].count = this.high * PARTS[k][0];
  }

  private paint(b: Body) {
    const L = b.p.look;
    const m = this.meshes;
    const s = b.slot;
    const top = colour(L.top);
    const bottom = colour(L.bottom);
    const skin = colour(L.skin);
    const hair = colour(L.hair);
    // bare legs under a skirt or shorts
    const legs = b.kid?.spec.carried ? top : L.outfit === 1 || L.outfit === 3 ? skin : bottom;
    b.lookKey = lookKeyOf(L);
    m.legs.setColorAt(s * 2, legs);
    m.legs.setColorAt(s * 2 + 1, legs);
    m.arms.setColorAt(s * 2, top);
    m.arms.setColorAt(s * 2 + 1, top);
    m.hands.setColorAt(s * 2, skin);
    m.hands.setColorAt(s * 2 + 1, skin);
    m.torso.setColorAt(s, top);
    m.torsoF.setColorAt(s, top);
    m.head.setColorAt(s, skin);
    // a buzz cut shows the scalp through it
    m.hairShort.setColorAt(s, L.hairStyle === 7 ? hair.clone().lerp(skin, 0.4) : hair);
    m.hairLong.setColorAt(s, hair);
    m.hairBun.setColorAt(s, hair);
    m.hairPony.setColorAt(s, hair);
    m.hairBob.setColorAt(s, hair);
    m.skirt.setColorAt(s, top);
    m.shorts.setColorAt(s * 2, bottom);
    m.shorts.setColorAt(s * 2 + 1, bottom);
    m.beard.setColorAt(s, hair);
    m.glasses.setColorAt(s, colour(WHITE));
    m.capHat.setColorAt(s, bottom);
    m.umbrella.setColorAt(s, colour(umbrellaColour(b.username)));
    for (const k of Object.keys(m) as PartName[]) if (m[k].instanceColor) m[k].instanceColor!.needsUpdate = true;
  }

  private release(b: Body) {
    this.rides?.dismiss(b.username);
    for (const k of Object.keys(PARTS) as PartName[]) {
      const per = PARTS[k][0];
      for (let i = 0; i < per; i++) this.meshes[k].setMatrixAt(b.slot * per + i, this.zero);
    }
    this.free.push(b.slot);
    this.dirtyAll = true;
  }

  /** Where the residents' own cars, motorbikes and bicycles are kept; without it everybody walks. */
  setRides(r: Rides | null) {
    this.rides = r;
  }

  /** Their vehicle has pulled in: they get out of it where it stopped and walk the rest of the way. */
  private arrive(b: Body, at: Pt & { heading: number }) {
    if (!b.driving) return;
    b.driving = false;
    if (!this.bodies.has(b.username)) return;
    this.resume(b, at, at.heading, null);
  }

  /**
   * Off the bus or out of the vehicle at `at`: they walk the rest of the way to wherever the server NOW says they are (a spot in the street,
   * or the door of the building they are in), whatever changed while they were on the way.
   */
  private resume(b: Body, at: Pt, heading: number | null, node: number | null) {
    this.place(b, at.x, at.z);
    if (heading !== null) b.heading = heading;
    this.show(b, false);
    b.slow = false;
    const p = b.p;
    const here = !p.indoors && p.doing !== "away";
    if (here) {
      b.target = { x: p.x, z: p.z };
      b.path = this.router.route(at, node, b.target, p.node);
      b.leaving = false;
      b.goal = { ...b.target, inside: false };
    } else if (b.door && p.doing !== "away") {
      b.target = null;
      b.path = this.router.route(at, node, b.door, b.door.node);
      b.leaving = true;
      b.goal = { x: b.door.x, z: b.door.z, inside: true };
    } else {
      // gone away while on the way: they just go
      b.path = [];
      b.leaving = true;
      b.goal = null;
    }
    b.dirty = true;
  }

  /** Called off: no bus for them (a snap to where the server says, or the clock jumped). */
  private dropBus(b: Body) {
    b.bus = null;
    b.goal = null;
  }

  /** Walking to the stop, waiting at it, getting on, getting off: by the town's clock, so they board the bus that is really there. */
  private stepBus(b: Body) {
    const bus = b.bus!;
    const stops = this.transit?.stops;
    if (!stops || !stops[bus.from] || !stops[bus.to]) return this.dropBus(b);
    if (bus.stage === "walk" && b.visible && !b.path.length && !b.leaving) {
      bus.stage = "wait";
      b.want = stops[bus.from].shelter.rot;
    }
    if (bus.stage === "walk" && this.clock > bus.board + 5000) {
      // they did not make it to the stop in time (the clock jumped): they walk the rest
      this.dropBus(b);
      this.resume(b, { x: b.x, z: b.z }, null, null);
      return;
    }
    if (bus.stage === "wait" && this.clock >= bus.board) {
      if (this.clock > bus.board + 30_000) {
        this.dropBus(b);
        this.resume(b, { x: b.x, z: b.z }, null, null);
        return;
      }
      // on board: not drawn until the bus stops where they get off
      bus.stage = "ride";
      this.hide(b);
      return;
    }
    if (bus.stage === "ride" && (this.clock >= bus.alight || this.clock < bus.board - 1000)) {
      const stop = stops[bus.to];
      const at = waitSpot(stop);
      b.bus = null;
      this.resume(b, at, stop.shelter.rot, this.router.nearest(at.x, at.z));
    }
  }

  /** Who is waiting at a stop or riding a bus right now (for the tests and for looking at them). */
  busStats(): { walking: number; waiting: number; riding: number } {
    const out = { walking: 0, waiting: 0, riding: 0 };
    for (const b of this.bodies.values()) if (b.bus) out[b.bus.stage === "walk" ? "walking" : b.bus.stage === "wait" ? "waiting" : "riding"]++;
    return out;
  }

  /** The buses' stops and timetable (the same ones the buses run to). */
  setTransit(t: TransitPlan | null) {
    this.transit = t;
  }

  /** Would they take the bus for this walk (no vehicle of their own, a long way, and most of the time yes)? Sets them off to the stop. */
  private startBus(b: Body, from: Pt, route: Pt[], to: Pt): boolean {
    if (!this.transit || this.still || (b.p.ride && b.p.ride !== "none") || b.p.look.stage === "baby" || b.p.look.stage === "child") return false;
    const walk = pathLength(from, route);
    let h = 11;
    for (const ch of `${b.username}:bus:${Math.round(to.x)},${Math.round(to.z)}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    if ((h % 100) / 100 >= 0.75) return false;
    const trip = busFor(this.transit, from, to, walk, WALK * b.p.look.pace, this.clock);
    if (!trip) return false;
    const stop = this.transit.stops[trip.from];
    const spot = waitSpot(stop);
    b.bus = { ...trip, stage: "walk" };
    b.path = this.router.route(from, null, spot, this.router.nearest(spot.x, spot.z));
    b.leaving = false;
    return true;
  }

  /**
   * Set off from `from` to `to` (a spot in the street, or a door to go in at when `inside`): by their own vehicle if they have one and it is
   * far, by bus if it is far and they have none, otherwise on foot. `visible`: they are already in the street (else they come out at `from`).
   */
  private journey(b: Body, from: Pt & { heading?: number }, fromNode: number | null, to: Pt, toNode: number, inside: boolean, visible: boolean) {
    b.goal = { x: to.x, z: to.z, inside };
    b.slow = false;
    if (!visible) {
      this.place(b, from.x, from.z);
      if (from.heading !== undefined) b.heading = from.heading;
    }
    const way = this.router.route(from, fromNode, to, toNode);
    if (this.startDrive(b, from, fromNode, way)) {
      // they get into their vehicle where they are: nothing to draw until it pulls in
      if (b.visible) this.hide(b);
      b.visible = false;
      b.path = [];
      b.leaving = false;
      return;
    }
    if (!visible) this.show(b, false);
    if (this.startBus(b, from, way, to)) return;
    b.path = way;
    b.leaving = inside;
  }

  /** The trip is over or called off while they were still in the vehicle: they step out where it is. */
  private endDrive(b: Body) {
    const at = this.rides?.where(b.username) ?? null;
    this.rides?.dismiss(b.username);
    b.driving = false;
    if (at) {
      this.place(b, at.x, at.z);
      this.show(b, true);
    }
  }

  /** Would this person take their vehicle for a walk this far (they own one, there is room, and most of the time they do)? */
  private takesRide(b: Body, from: Pt, route: Pt[], key: string): boolean {
    const ride = b.p.ride;
    if (!this.rides || this.still || !ride || ride === "none") return false;
    if (pathLength(from, route) < MIN_TRIP) return false;
    let h = 7;
    for (const ch of `${b.username}:${key}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return (h % 100) / 100 < 0.8;
  }

  /** Set off in the vehicle from a spot on foot (or from where it is parked). False when it can't be done: they walk. */
  private startDrive(b: Body, from: Pt, fromNode: number | null, route: Pt[]): boolean {
    const ride = b.p.ride;
    if (!this.rides || !ride || ride === "none" || !this.takesRide(b, from, route, `${Math.round(b.p.x)},${Math.round(b.p.z)}`)) return false;
    const ok = this.rides.trip(b.username, ride, from, fromNode, b.p.node, (at) => this.arrive(b, at));
    if (!ok) return false;
    b.driving = true;
    return true;
  }

  // ------------------------------------------------------------------ the server's word

  /** Where is the front door, and which way does it face? */
  private door(h: TownHome): Pt & { heading: number } {
    const fx = Math.sin(h.rot);
    const fz = Math.cos(h.rot);
    return { x: h.x + fx * (h.d / 2 + 0.25), z: h.z + fz * (h.d / 2 + 0.25), heading: Math.atan2(fx, fz) };
  }

  private spawn(p: TownPerson): Body {
    const b = this.make(p);
    this.bodies.set(p.username, b);
    this.paint(b);
    return b;
  }

  private make(p: TownPerson): Body {
    let slot = this.free.pop();
    if (slot === undefined) {
      slot = this.high;
      if (slot >= this.cap) this.build(this.cap * 2);
      this.high = Math.max(this.high, slot + 1);
      this.setCounts();
    }
    let h = 7;
    for (let i = 0; i < p.username.length; i++) h = (Math.imul(h, 31) + p.username.charCodeAt(i)) | 0;
    const b: Body = {
      username: p.username,
      slot,
      p,
      home: this.homes.get(p.username),
      x: p.x,
      y: 0,
      z: p.z,
      heading: ((h >>> 0) % 628) / 100 - 3.14,
      want: null,
      path: [],
      slow: false,
      phase: ((h >>> 3) % 100) / 16,
      swing: 0,
      armUp: 0,
      brolly: 0,
      carries: carriesUmbrella(p.username),
      phone: false,
      walking: false,
      visible: false,
      leaving: false,
      fade: 0,
      fadeDir: 0,
      target: null,
      floor: null,
      door: null,
      open: false,
      idleAt: 0,
      dirty: true,
      lookKey: "",
      holds: 0,
      carrying: false,
      kid: null,
      driving: false,
      roaming: false,
      goal: null,
      bus: null,
    };
    return b;
  }

  /** The ground under a body, plus the floor of the truck once it is at the hatch (it steps up over the last 1.6 units). */
  private ground(b: Body, x: number, z: number): number {
    const f = b.floor;
    const up = f ? f.lift * (1 - smooth(Math.min(1, Math.hypot(x - f.x, z - f.z) / 1.6))) : 0;
    return this.surface(x, z) + up;
  }

  private place(b: Body, x: number, z: number) {
    b.x = x;
    b.z = z;
    b.y = this.ground(b, x, z);
  }

  private show(b: Body, instant: boolean) {
    b.visible = true;
    b.idleAt = this.t + 2 + Math.random() * 14;
    b.fade = instant ? 1 : 0;
    b.fadeDir = instant ? 0 : 1;
    b.dirty = true;
  }

  private hide(b: Body) {
    b.visible = false;
    b.leaving = false;
    if (b.bus?.stage !== "ride") b.bus = null;
    b.fade = 0;
    b.fadeDir = 0;
    b.path = [];
    b.walking = false;
    b.swing = 0;
    for (const k of Object.keys(PARTS) as PartName[]) {
      const per = PARTS[k][0];
      for (let i = 0; i < per; i++) this.meshes[k].setMatrixAt(b.slot * per + i, this.zero);
    }
    this.dirtyAll = true;
  }

  /**
   * The state of the town changed: put each person where the server says. `first` (and reduced motion) snaps everyone to their spot;
   * otherwise they walk there.
   */
  set(people: TownPerson[], first: boolean) {
    const snap = first || this.still;
    if (snap) for (const b of this.bodies.values()) if (b.bus) this.dropBus(b);
    const seen = new Set<string>();
    for (const p of people) {
      seen.add(p.username);
      let b = this.bodies.get(p.username);
      if (!b) b = this.spawn(p);
      b.p = p;
      if (lookKeyOf(p.look) !== b.lookKey) this.paint(b);
      b.phone = !!p.bubble && !!p.bubble.postId && p.bubble.ago <= 4;
      b.open = OPEN.has(this.shapes.get(p.at) ?? "");
      // the door they are behind: the one of the house or building they are in (away: their own front door)
      const homeDoor = b.home ? { ...this.door(b.home), node: b.home.node } : null;
      const was = b.door;
      if (p.indoors) b.door = { x: p.x, z: p.z, heading: p.facing, node: p.node };
      else if (p.doing === "away" && homeDoor) b.door = homeDoor;
      else if (!b.door && homeDoor) b.door = homeDoor;
      if (p.lift > 0) b.floor = { x: p.x, z: p.z, lift: p.lift };
      const doorMoved = !!was && !!b.door && Math.hypot(was.x - b.door.x, was.z - b.door.z) > 0.2;
      const here = !p.indoors && p.doing !== "away";

      // out for a spin: the vehicle is on the ring road and they are in it
      const spin = !!this.rides && !this.still && !!p.roam && !!p.ride && p.ride !== "none" && here;
      if (spin && this.rides) {
        if (b.driving) this.endDrive(b);
        if (this.rides.cruise(p.username, p.ride as "car" | "moto" | "bike")) {
          if (b.visible) this.hide(b);
          b.roaming = true;
          b.target = null;
          b.dirty = true;
          continue;
        }
      }
      if (b.roaming) {
        // the spin is over: the vehicle goes and they come out of their door like anyone else
        b.roaming = false;
        this.rides?.dismiss(p.username);
      }

      // on the way somewhere (in a vehicle or by bus) and still going to the same place: leave them be
      const want = here ? { x: p.x, z: p.z, inside: false } : p.doing !== "away" && b.door ? { x: b.door.x, z: b.door.z, inside: true } : null;
      const same = !!b.goal && !!want && b.goal.inside === want.inside && Math.hypot(b.goal.x - want.x, b.goal.z - want.z) <= 0.4;
      if (b.bus) {
        // on board: they ride on to their stop and make their way from there to wherever they are wanted by then
        if (b.bus.stage === "ride" || same) {
          if (here) b.target = { x: p.x, z: p.z };
          b.dirty = true;
          continue;
        }
        // still on foot (walking to the stop, or waiting): plans changed, so no bus
        b.bus = null;
        b.goal = null;
      }

      // on a trip in the vehicle: leave them be unless the plan changed
      if (b.driving) {
        if (same) {
          if (here) b.target = { x: p.x, z: p.z };
          b.dirty = true;
          continue;
        }
        if (here) this.endDrive(b);
        else {
          // they went indoors (or away) while driving: the vehicle is put away
          this.rides?.dismiss(p.username);
          b.driving = false;
        }
      }
      // anyone who is indoors or away has put their vehicle away
      if (!here && !b.driving && this.rides?.where(p.username)) this.rides.dismiss(p.username);

      if (here) {
        const moved = !b.target || Math.hypot(b.target.x - p.x, b.target.z - p.z) > 0.4;
        b.target = { x: p.x, z: p.z };
        if (!b.visible) {
          const d = b.door;
          if (snap || !d) {
            this.place(b, p.x, p.z);
            this.show(b, true);
            b.leaving = false;
          } else {
            // out of the door of wherever they were, and on their way (on foot, in their vehicle, or to the bus stop)
            this.journey(b, d, d.node, b.target, p.node, false, false);
          }
        } else if (moved || b.leaving) {
          if (snap) {
            this.place(b, p.x, p.z);
            b.path = [];
          } else if (b.leaving) {
            // they were on their way in, and now they are wanted outside again: turn round and walk
            b.path = this.router.route({ x: b.x, z: b.z }, null, b.target, p.node);
            b.goal = null;
          } else {
            // a long way: their own vehicle (it may be parked right where they stand), the bus, or on foot
            this.journey(b, { x: b.x, z: b.z }, null, b.target, p.node, false, true);
          }
          b.slow = false;
          if (b.leaving) {
            b.leaving = false;
            b.fadeDir = 1;
          }
        }
      } else {
        b.target = null;
        const d = b.door;
        if (!b.visible && !snap && d && was && doorMoved && p.doing !== "away" && !b.driving && Math.hypot(was.x - d.x, was.z - d.z) > 3) {
          // from one door to another (home to work, the cafe to the bank): they come out of the one, make their way and go in at the other
          this.journey(b, was, was.node, d, d.node, true, false);
        } else if (b.visible && (!b.leaving || doorMoved)) {
          if (snap || !d) this.hide(b);
          else {
            // in at the door of the house or building they are going into, from wherever they are (a long way may be by bus or by car)
            this.journey(b, { x: b.x, z: b.z }, null, d, d.node, true, true);
          }
        }
      }
      b.dirty = true;
    }
    for (const [name, b] of this.bodies) {
      if (seen.has(name)) continue;
      this.release(b);
      this.bodies.delete(name);
    }
    this.lightState = null;
  }

  private lightState: Lights | null = null;

  /** Which homes have someone up and which workplaces have people in them (for the windows). */
  lights(): Lights {
    if (this.lightState) return this.lightState;
    const awake = new Set<string>();
    const busy = new Map<string, number>();
    for (const b of this.bodies.values()) {
      if (b.p.doing === "home") awake.add(b.username);
      else if (b.p.doing === "working" || b.p.doing === "out") busy.set(b.p.at, (busy.get(b.p.at) ?? 0) + 1);
    }
    return (this.lightState = { awake, busy });
  }

  /** How hard it is raining (0..1): above a drizzle, everybody who owns an umbrella puts it up (and takes it down when it stops). */
  setRain(rain: number) {
    const wet = rain >= UMBRELLA_RAIN;
    if (wet === this.wet) return;
    this.wet = wet;
    for (const b of this.bodies.values()) b.dirty = true;
  }

  /** How many people have an umbrella up right now (for the tests). */
  umbrellasUp(): number {
    let n = 0;
    for (const b of this.bodies.values()) if (b.visible && b.brolly > 0.5) n++;
    return n;
  }

  // ------------------------------------------------------------------ queries

  has(username: string): boolean {
    return this.bodies.has(username);
  }

  /** Is the person in the street right now (not asleep indoors, not away)? */
  visible(username: string): boolean {
    const b = this.bodies.get(username);
    return !!b && b.visible && b.fade > 0.2;
  }

  walking(username: string): boolean {
    const b = this.bodies.get(username);
    return !!b?.walking || !!b?.driving || !!b?.roaming;
  }

  /** Is the person walking about outdoors on their own two feet right now (drawn, not in a vehicle, not behind a door)? */
  onFoot(username: string): boolean {
    const b = this.bodies.get(username);
    return !!b && b.visible && b.fade > 0.2 && !b.driving && !b.roaming && !b.leaving && !b.p.indoors && b.p.doing !== "asleep" && b.p.doing !== "away";
  }

  /** Which way they face, in radians (0 looks south along +z, like the body's own turn); null if they are not here. */
  heading(username: string): number | null {
    const b = this.bodies.get(username);
    return b && b.visible ? b.heading : null;
  }

  /** How many steps they have taken so far, as a number that grows as they walk (for the sound of footsteps); -1 if they are not here. */
  stride(username: string): number {
    const b = this.bodies.get(username);
    return b && b.visible && !b.driving && !b.roaming ? Math.floor(b.phase / Math.PI) : -1;
  }

  /** Whether they are moving along right now (not the slow shuffle on the spot). */
  striding(username: string): boolean {
    const b = this.bodies.get(username);
    return !!b && b.visible && b.walking && !b.driving && !b.roaming;
  }

  /**
   * How many people are out walking near a point, as a smooth count: each one counts fully at the point and less the farther they are
   * (half at `ref`). The sound of the town's murmur follows this.
   */
  crowdNear(x: number, z: number, ref: number): number {
    let sum = 0;
    for (const b of this.bodies.values()) {
      if (!b.visible || b.fade < 0.5 || b.driving || b.roaming || b.kid) continue;
      const q = Math.hypot(b.x - x, b.z - z) / ref;
      sum += 1 / (1 + q * q);
    }
    return sum;
  }

  /** How many residents are at a place right now (indoors or out), not asleep and not away: who is in the pub, for the sound of it. */
  countAt(place: string): number {
    let n = 0;
    for (const b of this.bodies.values()) if (b.p.at === place && b.p.doing !== "asleep" && b.p.doing !== "away" && !b.leaving) n++;
    return n;
  }

  /** The point they stand at, on the ground. */
  position(username: string, out: THREE.Vector3): boolean {
    const b = this.bodies.get(username);
    const v = b && (b.driving || b.roaming) ? this.rides?.where(username) : null;
    if (v) {
      out.set(v.x, this.surface(v.x, v.z), v.z);
      return true;
    }
    if (!b || !b.visible) return false;
    out.set(b.x, b.y, b.z);
    return true;
  }

  /** Can they be heard: in the street, or indoors (their words then hang over the door they are behind)? */
  voice(username: string): boolean {
    const b = this.bodies.get(username);
    if (!b) return false;
    return (b.visible && b.fade > 0.2) || (!b.visible && b.p.indoors && !!b.door);
  }

  /** A point just over their head, for names and speech (indoors: over the door). */
  head(username: string, out: THREE.Vector3, lift = 0.35): boolean {
    const b = this.bodies.get(username);
    if (!b) return false;
    const v = b.driving || b.roaming ? this.rides?.where(username) : null;
    if (v) {
      out.set(v.x, this.surface(v.x, v.z) + 1.9 + lift, v.z);
      return true;
    }
    if (!b.visible) {
      if (!b.p.indoors || !b.door) return false;
      out.set(b.door.x, this.surface(b.door.x, b.door.z) + 3.2 + lift, b.door.z);
      return true;
    }
    out.set(b.x, b.y + LOOK_Y * SCALE * b.p.look.height + lift, b.z);
    return true;
  }

  /** Where the person is while in the street, or where they will be: for flying the camera to them. */
  focus(username: string): Pt | null {
    const b = this.bodies.get(username);
    if (!b) return null;
    const v = b.driving || b.roaming ? this.rides?.where(username) : null;
    if (v) return { x: v.x, z: v.z };
    if (b.visible) return { x: b.x, z: b.z };
    if (b.target) return b.target;
    if (b.door) return { x: b.door.x, z: b.door.z };
    if (b.home) return this.door(b.home);
    return null;
  }

  /** The nearest person under a ray (a capped cylinder round each body); `fat` makes the target easier to hit with a finger. */
  pick(ray: THREE.Ray, fat = 0): { username: string; t: number } | null {
    const o = ray.origin;
    const d = ray.direction;
    const a = d.x * d.x + d.z * d.z;
    let best: { username: string; t: number } | null = null;
    for (const b of this.bodies.values()) {
      if (!b.visible || b.fade < 0.5) continue;
      const r = 0.55 + 0.3 * b.p.look.build + fat;
      const y0 = b.y - fat * 0.3;
      const y1 = b.y + 1.8 * b.p.look.height + fat;
      let lo: number;
      let hi: number;
      const ox = o.x - b.x;
      const oz = o.z - b.z;
      if (a < 1e-9) {
        if (ox * ox + oz * oz > r * r || Math.abs(d.y) < 1e-9) continue;
        lo = -Infinity;
        hi = Infinity;
      } else {
        const B = ox * d.x + oz * d.z;
        const C = ox * ox + oz * oz - r * r;
        const disc = B * B - a * C;
        if (disc < 0) continue;
        const sq = Math.sqrt(disc);
        lo = (-B - sq) / a;
        hi = (-B + sq) / a;
      }
      let ta: number;
      let tb: number;
      if (Math.abs(d.y) < 1e-9) {
        if (o.y < y0 || o.y > y1) continue;
        ta = -Infinity;
        tb = Infinity;
      } else {
        ta = (y0 - o.y) / d.y;
        tb = (y1 - o.y) / d.y;
        if (ta > tb) [ta, tb] = [tb, ta];
      }
      const t0 = Math.max(lo, ta, 0);
      const t1 = Math.min(hi, tb);
      if (t0 <= t1 && (!best || t0 < best.t)) best = { username: b.username, t: t0 };
    }
    return best;
  }

  // ------------------------------------------------------------------ every frame

  step(dt: number, t: number, clockMs?: number) {
    dt = Math.min(dt, 0.1);
    this.t = t;
    if (clockMs !== undefined) this.clock = clockMs;
    for (const b of this.bodies.values()) if (b.bus) this.stepBus(b);
    const face = t - this.faceT > 0.4;
    if (face) this.faceT = t;
    let any = this.dirtyAll;
    this.dirtyAll = false;
    for (const b of this.bodies.values()) b.carrying = false;
    for (const sp of this.specs.values()) if (sp.carried) {
      const pb = this.bodies.get(sp.parent);
      if (pb) pb.carrying = true;
    }
    for (const b of this.bodies.values()) {
      if (!b.visible) continue;
      let changed = b.dirty;

      if (b.fadeDir !== 0) {
        b.fade = Math.min(1, Math.max(0, b.fade + (b.fadeDir * dt) / FADE));
        changed = true;
        if (b.fade === 0 && b.fadeDir < 0) {
          this.hide(b);
          any = true;
          continue;
        }
        if (b.fade === 1) b.fadeDir = 0;
      }

      let moving = false;
      if (b.path.length) {
        const tg = b.path[0];
        const dx = tg.x - b.x;
        const dz = tg.z - b.z;
        const d = Math.hypot(dx, dz);
        const sp = WALK * b.p.look.pace * (b.slow ? 0.35 : 1) * (b.fade < 1 ? 0.6 : 1);
        const stride = sp * dt;
        if (d <= stride) {
          b.x = tg.x;
          b.z = tg.z;
          b.path.shift();
        } else {
          b.x += (dx / d) * stride;
          b.z += (dz / d) * stride;
        }
        if (d > 1e-4) b.heading += wrap(Math.atan2(dx, dz) - b.heading) * Math.min(1, dt * 10);
        b.y = this.ground(b, b.x, b.z);
        b.phase += dt * 9 * b.p.look.pace * (b.slow ? 0.5 : 1);
        moving = true;
        changed = true;
        if (!b.path.length) b.slow = false;
      }
      b.walking = moving && !b.slow;

      // gone in at the door
      if (!moving && b.leaving && b.fadeDir === 0) b.fadeDir = -1;

      // legs ease in and out of the stride
      const swingTo = moving ? (b.slow ? 0.45 : 1) : 0;
      if (Math.abs(swingTo - b.swing) > 0.004) {
        b.swing += (swingTo - b.swing) * Math.min(1, dt * 8);
        changed = true;
      } else if (b.swing !== swingTo) {
        b.swing = swingTo;
        changed = true;
      }

      // umbrella up in the rain, down when it stops (somebody in the street only)
      const brollyTo = this.wet && b.carries ? 1 : 0;
      if (Math.abs(brollyTo - b.brolly) > 0.004) {
        b.brolly += (brollyTo - b.brolly) * Math.min(1, dt * 4);
        changed = true;
      } else if (b.brolly !== brollyTo) {
        b.brolly = brollyTo;
        changed = true;
      }

      // phone
      const armTo = b.phone && !moving ? 1 : 0;
      if (Math.abs(armTo - b.armUp) > 0.004) {
        b.armUp += (armTo - b.armUp) * Math.min(1, dt * 7);
        changed = true;
      } else if (b.armUp !== armTo) {
        b.armUp = armTo;
        changed = true;
      }

      // arms out for a baby
      const holdTo = b.carrying ? 1 : 0;
      if (Math.abs(holdTo - b.holds) > 0.004) {
        b.holds += (holdTo - b.holds) * Math.min(1, dt * 6);
        changed = true;
      } else if (b.holds !== holdTo) {
        b.holds = holdTo;
        changed = true;
      }

      if (!moving && b.fade === 1 && !b.leaving) {
        if (face) this.faceNeighbour(b);
        if (b.want !== null) {
          const dh = wrap(b.want - b.heading);
          if (Math.abs(dh) > 0.01) {
            b.heading += dh * Math.min(1, dt * 8);
            changed = true;
          } else b.want = null;
        }
        if (!this.still && t >= b.idleAt) this.idle(b, t);
      }

      if (changed) {
        this.write(b);
        b.dirty = false;
        any = true;
      }
    }
    if (this.stepKids(dt)) any = true;
    if (any) for (const k of Object.keys(this.meshes) as PartName[]) this.meshes[k].instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------------ the little ones

  /**
   * Children and babies who are with a resident. A child walks beside them and a baby is carried in their arms. They exist only while
   * the parent is out in the street: when the parent goes indoors, or is asleep or away, so do they.
   */
  setCompanions(list: TownCompanion[]) {
    const keep = new Set(list.map((c) => c.key));
    for (const [key, k] of this.kids) {
      if (keep.has(key)) continue;
      this.release(k);
      this.kids.delete(key);
    }
    this.specs.clear();
    for (const c of list) this.specs.set(c.key, c);
  }

  /** How many little ones are in the street right now, and how many of them are carried (for the tests). */
  companionStats(): { listed: number; shown: number; carried: number } {
    let shown = 0;
    let carried = 0;
    for (const k of this.kids.values()) {
      if (!k.visible) continue;
      shown++;
      if (k.kid?.spec.carried) carried++;
    }
    return { listed: this.specs.size, shown, carried };
  }

  /** Where a companion is, if shown (for flying a camera to it). */
  companionAt(key: string, out: THREE.Vector3): boolean {
    const k = this.kids.get(key);
    if (!k || !k.visible) return false;
    out.set(k.x, k.y, k.z);
    return true;
  }

  private stepKids(dt: number): boolean {
    let any = false;
    for (const [key, spec] of this.specs) {
      const par = this.bodies.get(spec.parent);
      let k = this.kids.get(key);
      if (!par || !par.visible || par.fade <= 0) {
        if (k && k.visible) {
          this.hide(k);
          any = true;
        }
        continue;
      }
      if (!k) {
        k = this.make({ ...par.p, username: key, name: spec.name, look: spec.look, bubble: null, indoors: false, lift: 0 });
        k.carries = false;
        k.kid = { spec, side: (k.slot + key.length) % 2 ? 1 : -1 };
        this.kids.set(key, k);
        this.paint(k);
      } else if (lookKeyOf(spec.look) !== k.lookKey) {
        k.p = { ...k.p, look: spec.look };
        this.paint(k);
      }
      k.kid!.spec = spec;
      k.p = { ...k.p, at: par.p.at, look: spec.look };
      const ph = par.heading;
      const fx = Math.sin(ph);
      const fz = Math.cos(ph);
      let tx: number;
      let tz: number;
      if (spec.carried) {
        // cradled: lying across the parent's forearms, close to the chest (x, y, z here are the middle of the bundle, see write())
        const reach = CRADLE.reach * SCALE * par.p.look.build;
        const parBob = par.walking ? Math.abs(Math.sin(par.phase)) * 0.08 : 0;
        tx = par.x + fx * reach;
        tz = par.z + fz * reach;
        k.y = par.y + parBob + CRADLE.height * SCALE * par.p.look.height;
        k.heading = ph;
        k.swing = 0;
        k.walking = false;
        k.visible = true;
        k.x = tx;
        k.z = tz;
      } else {
        const side = k.kid!.side;
        tx = par.x + Math.cos(ph) * side * 0.95 - fx * 0.35;
        tz = par.z - Math.sin(ph) * side * 0.95 - fz * 0.35;
        const dx = tx - k.x;
        const dz = tz - k.z;
        const d = Math.hypot(dx, dz);
        if (!k.visible || this.still || d > 9) {
          k.x = tx;
          k.z = tz;
          k.heading = ph;
          k.swing = 0;
        } else {
          const parSpeed = par.path.length ? WALK * par.p.look.pace * (par.slow ? 0.35 : 1) * (par.fade < 1 ? 0.6 : 1) : 0;
          const sp = parSpeed * 1.08 + Math.min(d, 4) * 1.6;
          const stride = Math.min(d, sp * dt);
          const moving = d > 0.12 || parSpeed > 0;
          if (d > 1e-4) {
            k.x += (dx / d) * stride;
            k.z += (dz / d) * stride;
          }
          const faceTo = moving && d > 0.35 ? Math.atan2(dx, dz) : ph;
          k.heading += wrap(faceTo - k.heading) * Math.min(1, dt * 8);
          k.swing += ((moving ? 1 : 0) - k.swing) * Math.min(1, dt * 8);
          if (moving) k.phase += dt * 9 * Math.max(0.8, k.p.look.pace);
          k.walking = moving && k.swing > 0.5;
        }
        k.y = this.surface(k.x, k.z);
        k.visible = true;
      }
      k.fade = par.fade;
      k.fadeDir = 0;
      this.write(k);
      any = true;
    }
    return any;
  }

  /** Stand facing whoever is next to you at the same place. */
  private faceNeighbour(b: Body) {
    if (b.p.at === "home") return;
    let best = 25;
    let hx = 0;
    let hz = 0;
    for (const o of this.bodies.values()) {
      if (o === b || !o.visible || o.p.at !== b.p.at || o.path.length) continue;
      const d = (o.x - b.x) ** 2 + (o.z - b.z) ** 2;
      if (d < best && d > 0.04) {
        best = d;
        hx = o.x - b.x;
        hz = o.z - b.z;
      }
    }
    if (best < 25) b.want = Math.atan2(hx, hz);
  }

  /** A shuffle on the spot, or a look round. */
  private idle(b: Body, t: number) {
    b.idleAt = t + 6 + Math.random() * 12;
    if (!b.target || b.path.length) return;
    if (Math.random() < 0.55) {
      const r = b.open ? 1.2 : 0.5;
      const a = Math.random() * Math.PI * 2;
      b.path = [{ x: b.target.x + Math.cos(a) * r * Math.random(), z: b.target.z + Math.sin(a) * r * Math.random() }];
      b.slow = true;
    } else if (b.want === null) b.want = b.heading + (Math.random() - 0.5) * 2.2;
  }

  /** Write one body into the buffers. */
  private write(b: Body) {
    const L = b.p.look;
    const m = this.meshes;
    const f = smooth(b.fade);
    const sc = SCALE * f;
    const bob = b.walking ? Math.abs(Math.sin(b.phase)) * 0.08 : 0;
    this.q.setFromAxisAngle(this.up, b.heading);
    const cradled = !!b.kid?.spec.carried;
    if (cradled) {
      // a baby in arms lies on its back across the parent, head a little raised, wrapped in a blanket: turn the body about its own middle
      this.q.multiply(CRADLE_TURN);
      this.v.set(0, -CRADLE.middle * sc * L.height, 0).applyQuaternion(this.q);
      this.v.set(b.x + this.v.x, b.y + this.v.y, b.z + this.v.z);
    } else this.v.set(b.x, b.y + bob, b.z);
    this.root.compose(this.v, this.q, this.s.set(sc * L.build, sc * L.height, sc * L.build));
    const s = b.slot;
    const fem = womanShaped(L);
    (fem ? m.torsoF : m.torso).setMatrixAt(s, this.root);
    (fem ? m.torso : m.torsoF).setMatrixAt(s, this.zero);
    m.head.setMatrixAt(s, this.headMatrix(L));

    // everything on the head grows with it, about the neck
    const hr = this.headRoot;
    const style = L.hairStyle;
    m.hairShort.setMatrixAt(s, style === 0 || style === 2 || style === 6 ? hr : style === 7 ? this.buzz(hr) : this.zero);
    m.hairLong.setMatrixAt(s, style === 1 ? hr : this.zero);
    m.hairPony.setMatrixAt(s, style === 4 ? hr : this.zero);
    m.hairBob.setMatrixAt(s, style === 5 ? hr : this.zero);
    if (style === 2) m.hairBun.setMatrixAt(s, hr);
    else if (style === 6) {
      // a high puff: the bun, doubled, sitting on the crown
      this.local.makeScale(2, 2, 2).setPosition(0, 2.78 * (1 - 2), -0.1 * (1 - 2));
      this.extra.multiplyMatrices(hr, this.local);
      m.hairBun.setMatrixAt(s, this.extra);
    } else m.hairBun.setMatrixAt(s, this.zero);
    m.beard.setMatrixAt(s, L.beard ? hr : this.zero);
    m.glasses.setMatrixAt(s, L.glasses ? hr : this.zero);
    m.capHat.setMatrixAt(s, L.cap ? hr : this.zero);

    // clothes below the waist
    m.skirt.setMatrixAt(s, L.outfit === 1 ? this.root : L.outfit === 2 ? this.coat() : this.zero);

    const a = Math.sin(b.phase) * 0.7 * b.swing;
    this.limb(m.legs, s * 2, 0.2, 1.05, a);
    this.limb(m.legs, s * 2 + 1, -0.2, 1.05, -a);
    if (L.outfit === 3) {
      this.limb(m.shorts, s * 2, 0.2, 1.05, a);
      this.limb(m.shorts, s * 2 + 1, -0.2, 1.05, -a);
    } else {
      m.shorts.setMatrixAt(s * 2, this.zero);
      m.shorts.setMatrixAt(s * 2 + 1, this.zero);
    }
    const ax = fem ? 0.5 : 0.54;
    const hold = smooth(b.holds);
    // arms: swing, or the phone, or bent up in front with a baby lying across them
    const armR = -a * 0.8 * (1 - hold) - CRADLE.arms * hold;
    const armL = (a * 0.8 * (1 - b.armUp) - 1.6 * b.armUp) * (1 - hold) - CRADLE.arms * hold;
    if (cradled) {
      // wrapped up: no arms showing
      for (const i of [s * 2, s * 2 + 1]) {
        m.arms.setMatrixAt(i, this.zero);
        m.hands.setMatrixAt(i, this.zero);
      }
    } else {
      this.limb(m.arms, s * 2, ax, 1.98, armR, m.hands);
      this.limb(m.arms, s * 2 + 1, -ax, 1.98, armL, m.hands);
    }

    // the umbrella opens out of the hand
    if (b.brolly > 0.01) {
      const o = smooth(b.brolly);
      this.local.makeScale(o, o, o).setPosition(0.6, 1.0, 0);
      this.out.multiplyMatrices(this.root, this.local);
      m.umbrella.setMatrixAt(s, this.out);
    } else m.umbrella.setMatrixAt(s, this.zero);
  }

  /** The head's matrix: the body's, grown about the neck by `headScale` (also left in `headRoot` for the hair, beard, glasses and cap). */
  private headMatrix(L: BodyLook): THREE.Matrix4 {
    const hs = L.headScale || 1;
    if (hs === 1) return this.headRoot.copy(this.root);
    this.headM.makeScale(hs, hs, hs).setPosition(0, NECK * (1 - hs), 0);
    return this.headRoot.multiplyMatrices(this.root, this.headM);
  }

  /** A close crop: the cap of hair flattened to a thin layer on the scalp. */
  private buzz(hr: THREE.Matrix4): THREE.Matrix4 {
    this.local.makeScale(0.98, 0.45, 0.98).setPosition(0, 2.62 * (1 - 0.45), 0);
    return this.extra.multiplyMatrices(hr, this.local);
  }

  /** A long coat: the skirt stretched down from the waist and out a little. */
  private coat(): THREE.Matrix4 {
    this.local.makeScale(1.06, 1.5, 1.25).setPosition(0, 1.12 * (1 - 1.5), 0);
    return this.out.multiplyMatrices(this.root, this.local);
  }

  private limb(mesh: THREE.InstancedMesh, i: number, x: number, y: number, angle: number, twin?: THREE.InstancedMesh) {
    this.local.makeRotationX(angle).setPosition(x, y, 0);
    this.out.multiplyMatrices(this.root, this.local);
    mesh.setMatrixAt(i, this.out);
    twin?.setMatrixAt(i, this.out);
  }

  dispose() {
    for (const k of Object.keys(this.meshes) as PartName[]) {
      this.group.remove(this.meshes[k]);
      this.meshes[k].dispose();
      this.geos[k].dispose();
    }
    this.mat.dispose();
    this.bodies.clear();
    this.kids.clear();
    this.specs.clear();
  }
}
