import * as THREE from "three";
import type { Ride } from "@/lib/town";
import { bike, car, moto } from "./open";
import type { Loop } from "./route";
import { setLamps, twinBeams, vehicleKit, type Beam, type VehicleKit } from "./vehicle";
import type { Pt, Router } from "./walk";

/**
 * The vehicles on the road are residents' own: a car, a motorbike or a bicycle belongs to the person who owns it (the server says who has
 * what), and it is on the road only while that person is using it. Two ways:
 *  - a TRIP: the owner is going somewhere far, so they drive there along the right-hand lane of the road graph and park beside the road
 *    where they get out; the vehicle stays there while they are about, and goes when they do;
 *  - a CRUISE: the server says they are out for a spin with nowhere to go, so the vehicle goes round the ring road, its place a function of
 *    the clock alone (everybody who looks sees it in the same place).
 * Nobody drives at night unless somebody really is out: with no owner out there is no vehicle on the road. Nothing here is remembered.
 */

/** How many vehicles can be on the road at once (the rest of the owners walk). */
export const MAX_RIDES = 16;
/** How far a trip has to be before an owner takes the vehicle rather than walk. */
export const MIN_TRIP = 45;

const CAR_PAINT = ["#5b7fa6", "#a8483a", "#d8d2c2", "#4f6b52", "#2f3640", "#b58a3c"];
const MOTO_PAINT = ["#b23a32", "#2f5d8a", "#2b2d33", "#c9a227"];
const BIKE_PAINT = ["#3b6e5a", "#a63f3f", "#2d4a73", "#b9b3a0"];
const JACKETS = ["#3a3f4a", "#6a2f2f", "#2f4a63", "#4f5a3c", "#7a6a3c"];

const SPEED: Record<Exclude<Ride, "none">, number> = { car: 11, moto: 12, bike: 7.5 };

const BEAMS: Record<Exclude<Ride, "none">, Beam[]> = {
  car: twinBeams(0.6, 2.2, 9, 1.9, 0.07),
  moto: [{ x: 0, z: 1.1, len: 7, wide: 1.5, yaw: 0 }],
  bike: [{ x: 0, z: 0.75, len: 4, wide: 1.0, yaw: 0 }],
};

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

type Mode = "trip" | "cruise" | "parked";

interface Rig {
  user: string;
  ride: Exclude<Ride, "none">;
  key: string;
  g: THREE.Group;
  mode: Mode;
  x: number;
  z: number;
  heading: number;
  path: Pt[];
  speed: number;
  onArrive: ((at: Pt & { heading: number }) => void) | null;
  /** how far along the car loop a cruiser starts, 0..1 of its length */
  phase: number;
}

export interface RideInfo {
  user: string;
  ride: Exclude<Ride, "none">;
  mode: Mode;
  x: number;
  z: number;
  heading: number;
  lit: boolean;
}

const wrap = (a: number) => ((((a + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI;

export class Rides {
  readonly group = new THREE.Group();
  private kit: VehicleKit = vehicleKit();
  private rigs = new Map<string, Rig>();
  private free = new Map<string, THREE.Group[]>();
  private all: THREE.Group[] = [];

  constructor(private router: Router, private loop: Loop, private speedScale = 1) {
    this.group.name = "rides";
  }

  // ---------------------------------------------------------------- building

  private paint(user: string, ride: Exclude<Ride, "none">): { colour: string; jacket: string } {
    const pal = ride === "car" ? CAR_PAINT : ride === "moto" ? MOTO_PAINT : BIKE_PAINT;
    return { colour: pal[Math.floor(hash(`paint:${user}`) * pal.length)], jacket: JACKETS[Math.floor(hash(`jacket:${user}`) * JACKETS.length)] };
  }

  private acquire(user: string, ride: Exclude<Ride, "none">): { g: THREE.Group; key: string } {
    const { colour, jacket } = this.paint(user, ride);
    const key = `${ride}:${colour}:${ride === "car" ? "" : jacket}`;
    const spare = this.free.get(key)?.pop();
    if (spare) {
      spare.visible = true;
      return { g: spare, key };
    }
    const draw =
      ride === "car"
        ? (c: Parameters<typeof car>[0], lit: boolean) => car(c, 0, 0, 0, colour, lit)
        : ride === "moto"
          ? (c: Parameters<typeof car>[0], lit: boolean) => moto(c, 0, 0, 0, colour, lit, jacket)
          : (c: Parameters<typeof car>[0], lit: boolean) => bike(c, 0, 0, 0, colour, lit, jacket);
    const g = this.kit.make(draw, `${ride}-${user}`, BEAMS[ride]);
    this.group.add(g);
    this.all.push(g);
    return { g, key };
  }

  private put(r: Rig) {
    r.g.position.set(r.x, 0, r.z);
    r.g.rotation.y = r.heading;
    setLamps(r.g, r.mode !== "parked");
  }

  private take(user: string, ride: Exclude<Ride, "none">, x: number, z: number, heading: number, mode: Mode): Rig {
    const { g, key } = this.acquire(user, ride);
    const r: Rig = { user, ride, key, g, mode, x, z, heading, path: [], speed: SPEED[ride], onArrive: null, phase: hash(`loop:${user}`) };
    this.rigs.set(user, r);
    this.put(r);
    return r;
  }

  private release(r: Rig) {
    r.g.visible = false;
    const list = this.free.get(r.key) ?? [];
    list.push(r.g);
    this.free.set(r.key, list);
    this.rigs.delete(r.user);
  }

  // ---------------------------------------------------------------- the owners' side

  /** Is there room for another vehicle on the road? */
  room(user: string): boolean {
    return this.rigs.has(user) || this.rigs.size < MAX_RIDES;
  }

  /** Where this person's vehicle stands, if it is on the road. */
  where(user: string): (Pt & { heading: number }) | null {
    const r = this.rigs.get(user);
    return r ? { x: r.x, z: r.z, heading: r.heading } : null;
  }

  /** Has this person a vehicle parked on the road within `reach` of a point? */
  parkedNear(user: string, p: Pt, reach: number): boolean {
    const r = this.rigs.get(user);
    return !!r && r.mode === "parked" && Math.hypot(r.x - p.x, r.z - p.z) <= reach;
  }

  /**
   * Set off from `from` (a point on foot, or where the vehicle is parked) for the road node `toNode`. `fromNode` is the node in front of
   * where they are. The vehicle goes along the lane and parks at the end of it, and `onArrive` is told where. False when it can't start
   * (no room, or nowhere to go): the owner walks.
   */
  trip(user: string, ride: Exclude<Ride, "none">, from: Pt, fromNode: number | null, toNode: number, onArrive: (at: Pt & { heading: number }) => void): boolean {
    const near = this.parkedNear(user, from, 14);
    if (!near && !this.room(user)) return false;
    const a = fromNode ?? this.router.nearest(from.x, from.z);
    const lane = this.router.laneRoute(a, toNode);
    if (lane.length < 2) return false;
    const old = this.rigs.get(user);
    if (old && (old.ride !== ride || !near)) this.release(old);
    let r = this.rigs.get(user);
    const start: Pt = near && r ? { x: r.x, z: r.z } : from;
    const h0 = Math.atan2(lane[0].x - start.x, lane[0].z - start.z);
    if (!r) r = this.take(user, ride, start.x, start.z, h0, "trip");
    r.mode = "trip";
    r.path = lane.slice();
    r.speed = SPEED[ride] * this.speedScale;
    r.onArrive = onArrive;
    this.put(r);
    return true;
  }

  /** Out for a spin: the vehicle goes round the ring road, wherever the clock says. */
  cruise(user: string, ride: Exclude<Ride, "none">): boolean {
    const old = this.rigs.get(user);
    if (old && old.mode === "cruise" && old.ride === ride) return true;
    if (old) this.release(old);
    if (!this.room(user)) return false;
    const r = this.take(user, ride, 0, 0, 0, "cruise");
    r.speed = SPEED[ride] * 0.8 * this.speedScale;
    return true;
  }

  /** Take their vehicle off the road (they have gone indoors, or changed their mind). */
  dismiss(user: string) {
    const r = this.rigs.get(user);
    if (r) this.release(r);
  }

  // ---------------------------------------------------------------- every frame

  step(dt: number, nowMs: number) {
    dt = Math.min(dt, 0.1);
    const t = nowMs / 1000;
    for (const r of [...this.rigs.values()]) {
      if (r.mode === "cruise") {
        const p = this.loop.at(r.phase * this.loop.length + r.speed * t);
        r.x = p.x;
        r.z = p.z;
        r.heading = p.heading;
        this.put(r);
      } else if (r.mode === "trip") {
        this.drive(r, dt);
      }
    }
  }

  private drive(r: Rig, dt: number) {
    let left = r.speed * dt;
    while (left > 1e-6 && r.path.length) {
      const tg = r.path[0];
      const dx = tg.x - r.x;
      const dz = tg.z - r.z;
      const d = Math.hypot(dx, dz);
      // ease off over the last few metres so it pulls in rather than stops dead
      const rest = r.path.length === 1 ? d : Infinity;
      const ease = Math.min(1, 0.3 + rest / 9);
      const step = left * ease;
      if (d <= step) {
        r.x = tg.x;
        r.z = tg.z;
        r.path.shift();
        left -= d;
      } else {
        r.x += (dx / d) * step;
        r.z += (dz / d) * step;
        left = 0;
      }
      if (d > 1e-4) r.heading += wrap(Math.atan2(dx, dz) - r.heading) * Math.min(1, dt * 9);
    }
    if (!r.path.length) {
      // park at the kerb: a little to the right of the way it was going
      const h = r.heading;
      r.x += Math.cos(h) * -1.1;
      r.z += -Math.sin(h) * -1.1;
      r.mode = "parked";
      const done = r.onArrive;
      r.onArrive = null;
      this.put(r);
      if (done) done({ x: r.x, z: r.z, heading: r.heading });
      return;
    }
    this.put(r);
  }

  // ---------------------------------------------------------------- looking at it

  list(): RideInfo[] {
    return [...this.rigs.values()].map((r) => ({ user: r.user, ride: r.ride, mode: r.mode, x: r.x, z: r.z, heading: r.heading, lit: r.mode !== "parked" }));
  }

  stats(): { active: number; driving: number; cruising: number; parked: number; cars: number; motos: number; bikes: number; triangles: number } {
    const l = this.list();
    return {
      active: l.length,
      driving: l.filter((v) => v.mode === "trip").length,
      cruising: l.filter((v) => v.mode === "cruise").length,
      parked: l.filter((v) => v.mode === "parked").length,
      cars: l.filter((v) => v.ride === "car").length,
      motos: l.filter((v) => v.ride === "moto").length,
      bikes: l.filter((v) => v.ride === "bike").length,
      triangles: this.kit.triangles(),
    };
  }

  dispose() {
    this.kit.dispose();
  }
}
