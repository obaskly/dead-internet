import * as THREE from "three";
import { Batch } from "./batch";
import { glowMesh } from "./buildings";
import { IRON, TIMBER, glowAt, makeCtx, type Ctx } from "./facade";
import { glow, solid } from "./materials";
import { bus } from "./open";
import { twinBeams, vehicleKit } from "./vehicle";
import { SHELTER, type TrafficPlan } from "./route";

/**
 * The traffic: two buses on the ring road that pull up at each stop, wait and pull away (only in the hours the service runs), and a shelter at
 * every bus stop. The cars are not here: a car, motorbike or bicycle on the road is a resident's own (rides.ts). Nothing here is remembered: where a vehicle is comes from the clock alone (the timetable in route.ts), so
 * every visitor sees the same bus in the same place, and a page opened an hour later finds the bus where it should be.
 */

export interface Vehicle {
  kind: "bus";
  x: number;
  z: number;
  heading: number;
  /** a bus standing at a stop */
  stopped: boolean;
  /** is the service running (the buses stay in the depot at night) */
  running: boolean;
}

/** The hours (UTC, the town's clock) the buses run: first bus 05:30, last 23:30. */
export const SERVICE = { from: 5.5, to: 23.5 } as const;
export function serviceRunning(nowMs: number): boolean {
  const d = new Date(nowMs);
  const h = d.getUTCHours() + d.getUTCMinutes() / 60;
  return h >= SERVICE.from && h < SERVICE.to;
}

/** What `nearestBus` fills in. */
export interface BusNear {
  x: number;
  z: number;
  dist: number;
  moving: boolean;
}

export interface Traffic {
  group: THREE.Group;
  /** put every vehicle where the clock (milliseconds since 1970) says it is */
  step(nowMs: number): void;
  /** where they are right now, for the tests and for looking at them */
  vehicles(): Vehicle[];
  /**
   * The nearest running bus to a point, written into `out` without allocating anything (the sound asks a few times a second).
   * Returns false, and leaves `out` alone, when no bus is on the road.
   */
  nearestBus(x: number, z: number, out: BusNear): boolean;
  /** triangles drawn for the vehicles and shelters (for the performance report) */
  triangles: number;
  dispose(): void;
}

const GLASS = "#5f7f8e";
const FRAME = "#33383f";
const ROOF = "#3d444c";
const PLATE = "#d9b13a";

/** A bus stop shelter, drawn in its own frame: its front looks at the road (+z), its length runs along x. */
function shelter(c: Ctx, x: number, z: number, rot: number) {
  const b = c.b;
  const L = SHELTER.along;
  const D = SHELTER.deep;
  b.frame(x, 0, z, rot, () => {
    // a low plinth the posts stand on
    b.box(0, 0, 0, L + 0.2, 0.08, D + 0.2, "#a9a496");
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(sx * (L / 2 - 0.08), 0.08, sz * (D / 2 - 0.08), 0.09, 2.4, 0.09, FRAME);
    // roof, a little deeper at the front
    b.box(0, 2.48, 0.05, L + 0.3, 0.1, D + 0.35, ROOF);
    // glass at the back and at one end
    b.box(0, 0.35, -D / 2 + 0.06, L - 0.2, 2.0, 0.05, GLASS);
    b.box(-L / 2 + 0.1, 0.35, 0, 0.05, 2.0, D - 0.2, GLASS);
    // the rail along the top of the glass
    b.box(0, 2.3, -D / 2 + 0.06, L - 0.1, 0.07, 0.09, FRAME);
    // a bench and a faded timetable
    b.box(0, 0.5, -D / 2 + 0.38, L - 1.2, 0.07, 0.4, TIMBER);
    for (const sx of [-1, 1]) b.box(sx * (L / 2 - 0.9), 0.08, -D / 2 + 0.38, 0.06, 0.42, 0.34, IRON);
    b.box(0.9, 1.0, -D / 2 + 0.09, 0.55, 0.75, 0.02, "#e4dfcb");
    b.box(0.9, 1.5, -D / 2 + 0.09, 0.55, 0.05, 0.025, "#b9473a");
    // the stop sign, on its own pole at the end the bus comes from
    b.cyl(L / 2 + 0.55, 0, D / 2 - 0.1, 0.04, 0.04, 2.9, 6, IRON);
    b.box(L / 2 + 0.55, 2.35, D / 2 - 0.1, 0.5, 0.5, 0.05, PLATE);
    b.box(L / 2 + 0.55, 2.52, D / 2 - 0.07, 0.3, 0.07, 0.03, IRON);
    b.box(L / 2 + 0.55, 2.38, D / 2 - 0.07, 0.07, 0.2, 0.03, IRON);
    // a strip of light under the roof for the night
    glowAt(c, 0, 2.4, 0.15, L - 0.6, 0.05, 0.14, "#fff0c4");
  });
}

export function buildTraffic(plan: TrafficPlan): Traffic {
  const group = new THREE.Group();
  group.name = "traffic";
  const disposables: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(x: T): T => (disposables.push(x), x);
  let triangles = 0;

  const bodyMat = own(solid());
  const glowMat = own(glow());

  // ---- the shelters: one merged mesh for all of them
  if (plan.stops.length) {
    const b = new Batch();
    const c = makeCtx(b, "stops", "lot", "#808080");
    for (const s of plan.stops) shelter(c, s.shelter.x, s.shelter.z, s.shelter.rot);
    const geo = own(b.geometry());
    triangles += b.triangles;
    const mesh = new THREE.Mesh(geo, bodyMat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = "bus-shelters";
    group.add(mesh);
    const lights = glowMesh(c.glows, glowMat);
    own(lights.geometry);
    own(lights);
    group.add(lights);
  }

  // ---- the buses: each its own group, drawn at the origin so the group's position and turn are the bus's
  const kit = vehicleKit();
  own(kit);
  const buses = plan.buses.map((spec, i) => {
    const g = kit.make((c, lit) => bus(c, 0, 0, 0, spec.colour, lit), `bus-${i}`, twinBeams(0.9, 4.6, 13, 2.4, 0.05));
    group.add(g);
    return g;
  });
  const state: Vehicle[] = buses.map((): Vehicle => ({ kind: "bus", x: 0, z: 0, heading: 0, stopped: false, running: true }));

  function step(nowMs: number) {
    const t = nowMs / 1000;
    const running = serviceRunning(nowMs);
    buses.forEach((g, i) => {
      g.visible = running;
      const m = plan.schedule.at(t + plan.buses[i].offset);
      const p = plan.bus.at(m.s);
      g.position.set(p.x, 0, p.z);
      g.rotation.y = p.heading;
      const v = state[i];
      v.x = p.x;
      v.z = p.z;
      v.heading = p.heading;
      v.stopped = m.stopped;
      v.running = running;
    });
  }

  return {
    group,
    step,
    vehicles: () => state.map((v) => ({ ...v })),
    nearestBus(x: number, z: number, out: BusNear) {
      let best = Infinity;
      for (let i = 0; i < state.length; i++) {
        const v = state[i];
        if (!v.running) continue;
        const d = Math.hypot(v.x - x, v.z - z);
        if (d < best) {
          best = d;
          out.x = v.x;
          out.z = v.z;
          out.dist = d;
          out.moving = !v.stopped;
        }
      }
      return best < Infinity;
    },
    get triangles() {
      return triangles + kit.triangles();
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
