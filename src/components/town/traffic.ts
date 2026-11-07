import * as THREE from "three";
import { Batch } from "./batch";
import { glowMesh } from "./buildings";
import { IRON, TIMBER, glowAt, makeCtx, type Ctx } from "./facade";
import { U, glow, solid, windows } from "./materials";
import { bus, car } from "./open";
import { SHELTER, type TrafficPlan } from "./route";

/**
 * The traffic: two buses on the ring road that pull up at each stop, wait and pull away, three cars going round the block of the long avenues,
 * and a shelter at every bus stop. Nothing here is remembered: where a vehicle is comes from the clock alone (the timetable in route.ts), so
 * every visitor sees the same bus in the same place, and a page opened an hour later finds the bus where it should be.
 */

export interface Vehicle {
  kind: "bus" | "car";
  x: number;
  z: number;
  heading: number;
  /** a bus standing at a stop */
  stopped: boolean;
}

export interface Traffic {
  group: THREE.Group;
  /** put every vehicle where the clock (milliseconds since 1970) says it is */
  step(nowMs: number): void;
  /** where they are right now, for the tests and for looking at them */
  vehicles(): Vehicle[];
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

/** Two soft wedges of light on the road ahead of a vehicle; only there when it is dark or gloomy. Drawn in the vehicle's own frame (+z ahead). */
function headlightMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -8,
    polygonOffsetUnits: -8,
    uniforms: { uLamp: U.lamp },
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: `
      varying vec2 vUv; uniform float uLamp;
      void main(){
        float along = vUv.y;
        float across = abs(vUv.x - 0.5) * 2.0;
        float spread = mix(0.35, 1.0, along);
        float a = (1.0 - along) * (1.0 - along) * clamp(1.0 - across / spread, 0.0, 1.0) * 0.5 * smoothstep(0.15, 0.7, uLamp);
        if (a < 0.004) discard;
        gl_FragColor = vec4(vec3(1.0, 0.93, 0.74) * a, 1.0);
      }`,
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
  const paneMat = own(windows());
  const beamMat = own(headlightMaterial());
  const beamGeo = own(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0, 0, 0.5));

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

  // ---- a vehicle: its own group, drawn at the origin so the group's position and turn are the vehicle's
  function vehicle(draw: (c: Ctx) => void, name: string, beam: { z: number; len: number; wide: number }): THREE.Group {
    const b = new Batch();
    const c = makeCtx(b, name, "place", "#808080");
    draw(c);
    const g = new THREE.Group();
    g.name = name;
    const geo = own(b.geometry());
    triangles += b.triangles;
    const body = new THREE.Mesh(geo, bodyMat);
    body.castShadow = true;
    body.receiveShadow = true;
    g.add(body);
    if (c.wins.length) {
      const paneGeo = own(new THREE.PlaneGeometry(1, 1));
      const state = new Float32Array(c.wins.length * 2);
      const mtx = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const up = new THREE.Vector3(0, 1, 0);
      const pos = new THREE.Vector3();
      const sc = new THREE.Vector3();
      const panes = new THREE.InstancedMesh(paneGeo, paneMat, c.wins.length);
      c.wins.forEach((w, i) => {
        q.setFromAxisAngle(up, w.rot);
        mtx.compose(pos.set(w.x, w.y, w.z), q, sc.set(w.w, w.h, 1));
        panes.setMatrixAt(i, mtx);
        // a bus is always lit inside
        state[i * 2] = 1;
        state[i * 2 + 1] = w.rand;
      });
      paneGeo.setAttribute("aWin", new THREE.InstancedBufferAttribute(state, 2));
      panes.instanceMatrix.needsUpdate = true;
      panes.computeBoundingSphere();
      g.add(panes);
      own(panes);
    }
    if (c.glows.length) {
      const lights = glowMesh(c.glows, glowMat);
      own(lights.geometry);
      own(lights);
      g.add(lights);
    }
    const lights = new THREE.Mesh(beamGeo, beamMat);
    lights.position.set(0, 0.12, beam.z);
    lights.scale.set(beam.wide, 1, beam.len);
    lights.renderOrder = 6;
    lights.frustumCulled = false;
    lights.name = `${name}-beams`;
    g.add(lights);
    group.add(g);
    return g;
  }

  const buses = plan.buses.map((spec, i) => vehicle((c) => bus(c, 0, 0, 0, spec.colour), `bus-${i}`, { z: 4.6, len: 13, wide: 4.2 }));
  const cars = plan.cars.map((spec, i) => vehicle((c) => car(c, 0, 0, 0, spec.colour), `car-${i}`, { z: 2.2, len: 9, wide: 3.2 }));
  const state: Vehicle[] = [...buses.map((): Vehicle => ({ kind: "bus", x: 0, z: 0, heading: 0, stopped: false })), ...cars.map((): Vehicle => ({ kind: "car", x: 0, z: 0, heading: 0, stopped: false }))];

  function step(nowMs: number) {
    const t = nowMs / 1000;
    buses.forEach((g, i) => {
      const m = plan.schedule.at(t + plan.buses[i].offset);
      const p = plan.bus.at(m.s);
      g.position.set(p.x, 0, p.z);
      g.rotation.y = p.heading;
      const v = state[i];
      v.x = p.x;
      v.z = p.z;
      v.heading = p.heading;
      v.stopped = m.stopped;
    });
    cars.forEach((g, i) => {
      const p = plan.car.at(plan.cars[i].phase + plan.cars[i].speed * t);
      g.position.set(p.x, 0, p.z);
      g.rotation.y = p.heading;
      const v = state[buses.length + i];
      v.x = p.x;
      v.z = p.z;
      v.heading = p.heading;
    });
  }

  return {
    group,
    step,
    vehicles: () => state.map((v) => ({ ...v })),
    triangles,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
