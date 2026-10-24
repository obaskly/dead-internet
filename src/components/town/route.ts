import { PAVEMENT, type TownLayout } from "@/lib/town";
import { distToStreet, lampSpots, type StreetIndex } from "./roads";

/**
 * Where the traffic goes. Pure maths, no THREE: a closed loop of straight pieces and round corners, a timetable that makes a bus pull up to
 * each stop, wait and pull away, and a planner that picks where the stops and their shelters can stand without being in the way of a lamp, a
 * tree, a street mouth or a house. Everything is a function of the clock, so every visitor sees the same bus in the same place.
 */

export type Pt = [number, number];

export interface Pose {
  x: number;
  z: number;
  /** radians around Y; the vehicle's front is (sin h, cos h) */
  heading: number;
}

interface Piece {
  /** distance along the loop where this piece starts */
  s0: number;
  len: number;
  x0: number;
  z0: number;
  psi0: number;
  /** turning rate, radians per metre (0 on a straight) */
  k: number;
}

const TAU = Math.PI * 2;
const wrapPi = (a: number) => {
  let r = (a + Math.PI) % TAU;
  if (r < 0) r += TAU;
  return r - Math.PI;
};

/** A closed path: pieces end to end, each a straight line or a circular arc, so the heading is continuous all the way round. */
export class Loop {
  readonly length: number;
  private pieces: Piece[] = [];

  /** `pts` is the corner list of a closed polygon (not repeating the first point); each corner is rounded with radius `r`. */
  constructor(pts: Pt[], r: number) {
    const n = pts.length;
    const unit = (a: Pt, b: Pt) => {
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return [(b[0] - a[0]) / l, (b[1] - a[1]) / l] as Pt;
    };
    interface Corner { a: Pt; b: Pt; psiIn: number; turn: number }
    const corners: Corner[] = [];
    for (let i = 0; i < n; i++) {
      const prev = pts[(i + n - 1) % n];
      const cur = pts[i];
      const next = pts[(i + 1) % n];
      const uin = unit(prev, cur);
      const uout = unit(cur, next);
      const psiIn = Math.atan2(uin[0], uin[1]);
      const turn = wrapPi(Math.atan2(uout[0], uout[1]) - psiIn);
      const t = r * Math.tan(Math.abs(turn) / 2);
      corners.push({ a: [cur[0] - uin[0] * t, cur[1] - uin[1] * t], b: [cur[0] + uout[0] * t, cur[1] + uout[1] * t], psiIn, turn });
    }
    let s = 0;
    const push = (x0: number, z0: number, psi0: number, len: number, k: number) => {
      if (len < 1e-9) return;
      this.pieces.push({ s0: s, len, x0, z0, psi0, k });
      s += len;
    };
    for (let i = 0; i < n; i++) {
      const c = corners[i];
      const from = corners[(i + n - 1) % n].b;
      push(from[0], from[1], c.psiIn, Math.hypot(c.a[0] - from[0], c.a[1] - from[1]), 0);
      const arc = r * Math.abs(c.turn);
      push(c.a[0], c.a[1], c.psiIn, arc, arc > 0 ? c.turn / arc : 0);
    }
    this.length = s;
  }

  at(s: number): Pose {
    const d = ((s % this.length) + this.length) % this.length;
    let lo = 0;
    let hi = this.pieces.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.pieces[mid].s0 <= d) lo = mid;
      else hi = mid - 1;
    }
    const p = this.pieces[lo];
    const u = d - p.s0;
    if (Math.abs(p.k) < 1e-9) return { x: p.x0 + Math.sin(p.psi0) * u, z: p.z0 + Math.cos(p.psi0) * u, heading: p.psi0 };
    const psi = p.psi0 + p.k * u;
    return { x: p.x0 + (Math.cos(p.psi0) - Math.cos(psi)) / p.k, z: p.z0 + (Math.sin(psi) - Math.sin(p.psi0)) / p.k, heading: psi };
  }

  /** The distance along the loop of the point nearest (x, z), found by sampling. */
  nearestS(x: number, z: number, step = 0.5): number {
    let best = 0;
    let bd = Infinity;
    for (let s = 0; s < this.length; s += step) {
      const p = this.at(s);
      const d = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    return best;
  }

  /** Points every `step` metres, for drawing the loop or testing along it. */
  samples(step: number): Pose[] {
    const out: Pose[] = [];
    for (let s = 0; s < this.length; s += step) out.push(this.at(s));
    return out;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// the timetable

export interface Timing {
  cruise: number;
  accel: number;
  dwell: number;
}

export const BUS_TIMING: Timing = { cruise: 7, accel: 1.6, dwell: 10 };

/** Seconds to cover `d` metres from rest to rest: speed up, cruise if there is room, slow down. */
export function legTime(d: number, v: number, a: number): number {
  if (d <= 0) return 0;
  return d >= (v * v) / a ? d / v + v / a : 2 * Math.sqrt(d / a);
}

/** How far along a rest-to-rest leg of `d` metres the vehicle is `t` seconds in, and how fast. */
export function legAt(t: number, d: number, v: number, a: number): { x: number; speed: number } {
  const total = legTime(d, v, a);
  if (t <= 0) return { x: 0, speed: 0 };
  if (t >= total) return { x: d, speed: 0 };
  const flat = d >= (v * v) / a;
  const peak = flat ? v : Math.sqrt(d * a);
  const ta = peak / a;
  const da = (peak * peak) / (2 * a);
  if (t < ta) return { x: 0.5 * a * t * t, speed: a * t };
  if (flat && t < total - ta) return { x: da + v * (t - ta), speed: v };
  const left = total - t;
  return { x: d - 0.5 * a * left * left, speed: a * left };
}

export interface Schedule {
  /** seconds for one full lap including every wait */
  cycle: number;
  /** where along the loop the vehicle is `t` seconds into the cycle (any t; it repeats), and whether it is standing at a stop */
  at(t: number): { s: number; speed: number; stopped: boolean; stop: number };
}

/** A timetable for a vehicle that stops at each of `stops` (distances along a loop of `length`, in order) for `dwell` seconds. */
export function timetable(length: number, stops: number[], timing: Timing = BUS_TIMING): Schedule {
  const n = stops.length;
  if (n === 0) return { cycle: length / timing.cruise, at: (t) => ({ s: (((t % (length / timing.cruise)) + length / timing.cruise) % (length / timing.cruise)) * timing.cruise, speed: timing.cruise, stopped: false, stop: 0 }) };
  const legs = stops.map((s, i) => {
    const next = stops[(i + 1) % n];
    let d = next - s;
    if (d <= 0) d += length;
    return d;
  });
  const times = legs.map((d) => legTime(d, timing.cruise, timing.accel));
  const cycle = n * timing.dwell + times.reduce((a, b) => a + b, 0);
  return {
    cycle,
    at(t) {
      let u = ((t % cycle) + cycle) % cycle;
      for (let i = 0; i < n; i++) {
        if (u < timing.dwell) return { s: stops[i], speed: 0, stopped: true, stop: i };
        u -= timing.dwell;
        if (u < times[i]) {
          const m = legAt(u, legs[i], timing.cruise, timing.accel);
          return { s: stops[i] + m.x, speed: m.speed, stopped: false, stop: i };
        }
        u -= times[i];
      }
      return { s: stops[0], speed: 0, stopped: true, stop: 0 };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// the plan

/** The lane a bus keeps to, measured in from the middle of the ring road (the road is 6 wide, so this is just inside the kerb line). */
export const BUS_LANE = 2;
/** The lane for cars, on the outer side of the ring road and measured out from its middle: the cars go round the other way from the buses, so the two lanes never cross. */
export const CAR_LANE = 2;
/** How tightly the bus lane turns at the ring's corners (the road's inner corner is square, so this keeps the bus close to the kerb line). */
export const BUS_CORNER = 4;
/** How far a bus stop shelter stands from the lane's centre: out to the middle of the pavement (the road is 6 wide, the lane 2 from its middle). */
export const SHELTER_OFF = 3 + PAVEMENT / 2 - BUS_LANE;
/** Shelter size: along the road, and deep. */
export const SHELTER = { along: 3.8, deep: 1.5 };

export interface BusStop {
  name: string;
  /** distance along the bus loop */
  s: number;
  /** where a bus stands */
  x: number;
  z: number;
  heading: number;
  shelter: { x: number; z: number; rot: number };
}

export interface TrafficPlan {
  bus: Loop;
  car: Loop;
  stops: BusStop[];
  /** the timetable for one bus (the second runs half a cycle behind) */
  schedule: Schedule;
  /** how many cars drive the car loop, and how far round each starts */
  cars: { phase: number; speed: number; colour: string }[];
  buses: { offset: number; colour: string }[];
  /** the shelters' posts: something else standing here should keep clear */
  posts: Pt[];
  /** is a point on, or close to, either lane? (parked cars must keep out) */
  nearLane(x: number, z: number, margin: number): boolean;
}

export interface Wish {
  name: string;
  x: number;
  z: number;
}

/** Places the ring road's buses want to stop. The planner moves each along the kerb until its shelter fits. */
export const STOP_WISHES: Wish[] = [
  { name: "Beach Steps", x: -104, z: 62 },
  { name: "Harbour Row", x: -40, z: 62 },
  { name: "Pier Plaza", x: 28, z: 62 },
  { name: "The Depot", x: 100, z: -58 },
  { name: "Vesper Gate", x: -22, z: -100 },
  { name: "West Wall", x: -140, z: -30 },
];

interface Box {
  x: number;
  z: number;
  ax: number;
  az: number;
  h1: number;
  h2: number;
}

const inBox = (b: Box, x: number, z: number, pad: number) => {
  const dx = x - b.x;
  const dz = z - b.z;
  return Math.abs(dx * b.ax + dz * b.az) <= b.h1 + pad && Math.abs(-dx * b.az + dz * b.ax) <= b.h2 + pad;
};

/** The footprint a building covers (its front is (sin rot, cos rot)); the same convention the layout uses. */
const boxOf = (x: number, z: number, rot: number, w: number, d: number): Box => ({ x, z, ax: Math.cos(rot), az: -Math.sin(rot), h1: w / 2, h2: d / 2 });

/**
 * The ring road's four corners as a lane sees them, clockwise from the north-west. `inset` is how far in from the middle of the road the lane
 * runs; a negative inset gives the outer lane.
 */
export function ringCorners(layout: TownLayout, inset: number): Pt[] {
  const ring = layout.streets.find((s) => s.id === "wall");
  const pts: Pt[] = ring && ring.pts.length >= 4 ? ring.pts : [[-140, 62], [-140, -100], [100, -100], [100, 62]];
  const [w, s] = pts[0];
  const n = pts[1][1];
  const e = pts[2][0];
  return [
    [w + inset, n + inset],
    [e - inset, n + inset],
    [e - inset, s - inset],
    [w + inset, s - inset],
  ];
}

const BUS_COLOURS = ["#e3b341", "#c9573f"];
const CAR_COLOURS = ["#5b7fa6", "#a8483a", "#d8d2c2"];

export function planTraffic(layout: TownLayout, streets: StreetIndex): TrafficPlan {
  // buses go clockwise on the inner lane; cars go the other way on the outer lane, a fixed 4 m away all the way round (a corner arc that is
  // concentric with the bus's), so a car and a bus can never be in the same place whatever the clock says
  const bus = new Loop(ringCorners(layout, BUS_LANE), BUS_CORNER);
  const car = new Loop(ringCorners(layout, -CAR_LANE).reverse(), BUS_CORNER + BUS_LANE + CAR_LANE);

  // ---- stops
  const lamps = lampSpots(layout, streets).map((l): Pt => [l.x, l.z]);
  const boxes: Box[] = [
    ...layout.places.map((p) => boxOf(p.x, p.z, p.rot, p.w, p.d)),
    ...layout.homes.map((h) => boxOf(h.x, h.z, h.rot, h.w, h.d)),
    ...layout.spare.map((l) => boxOf(l.x, l.z, l.rot, l.w, l.d)),
  ];
  const posts: Pt[] = [];
  const stops: BusStop[] = [];
  // distance to the nearest street band that is not the road the bus is on (the ring, and the promenade that closes it along the sea)
  const otherStreets = (x: number, z: number) => {
    let best = Infinity;
    for (const st of layout.streets) if (st.id !== "wall" && st.id !== "promenade") best = Math.min(best, distToStreet(x, z, st) - (st.width / 2 + PAVEMENT));
    return best;
  };
  const fits = (sx: number, sz: number, rot: number): boolean => {
    const here = boxOf(sx, sz, rot, SHELTER.along, SHELTER.deep);
    const probes: Pt[] = [];
    for (const u of [-1, -0.5, 0, 0.5, 1]) for (const v of [-1, 0, 1]) probes.push([sx + here.ax * u * (SHELTER.along / 2 + 0.6) - here.az * v * (SHELTER.deep / 2), sz + here.az * u * (SHELTER.along / 2 + 0.6) + here.ax * v * (SHELTER.deep / 2)]);
    for (const [px, pz] of probes) {
      // not in the mouth of another street, nor inside a square
      if (otherStreets(px, pz) < 1.4 || streets.inSquare(px, pz, 1)) return false;
      for (const b of boxes) if (inBox(b, px, pz, 0.6)) return false;
    }
    for (const [lx, lz] of lamps) if (Math.hypot(lx - sx, lz - sz) < 3.4) return false;
    for (const [tx, tz] of layout.trees) if (Math.hypot(tx - sx, tz - sz) < 3) return false;
    for (const [px, pz] of posts) if (Math.hypot(px - sx, pz - sz) < 5) return false;
    return true;
  };
  const wishes = STOP_WISHES.map((w) => ({ w, s: bus.nearestS(w.x, w.z) })).sort((a, b) => a.s - b.s);
  for (const { w, s } of wishes) {
    for (const shift of [0, 1.5, -1.5, 3, -3, 4.5, -4.5, 6, -6, 8, -8, 10, -10, 12, -12, 15, -15, 18, -18]) {
      const at = bus.at(s + shift);
      // the right-hand side of the direction of travel is the kerb: (-dz, dx)
      const dx = Math.sin(at.heading);
      const dz = Math.cos(at.heading);
      const sx = at.x - dz * SHELTER_OFF;
      const sz = at.z + dx * SHELTER_OFF;
      const rot = Math.atan2(dz, -dx);
      if (!fits(sx, sz, rot)) continue;
      stops.push({ name: w.name, s: (((s + shift) % bus.length) + bus.length) % bus.length, x: at.x, z: at.z, heading: at.heading, shelter: { x: sx, z: sz, rot } });
      // two posts at the ends of the shelter
      for (const e of [-1, 1]) posts.push([sx + dx * e * (SHELTER.along / 2 - 0.2), sz + dz * e * (SHELTER.along / 2 - 0.2)]);
      break;
    }
  }
  stops.sort((a, b) => a.s - b.s);

  const schedule = timetable(bus.length, stops.map((k) => k.s));
  const lanes = [bus, car].map((l) => l.samples(1));
  return {
    bus,
    car,
    stops,
    schedule,
    buses: [0, 0.5].map((f, i) => ({ offset: f * schedule.cycle, colour: BUS_COLOURS[i % BUS_COLOURS.length] })),
    cars: [0, 1, 2].map((i) => ({ phase: (car.length * i) / 3, speed: 7.5, colour: CAR_COLOURS[i % CAR_COLOURS.length] })),
    posts,
    nearLane(x, z, margin) {
      const m2 = margin * margin;
      for (const lane of lanes) for (const p of lane) if ((p.x - x) ** 2 + (p.z - z) ** 2 < m2) return true;
      return false;
    },
  };
}
