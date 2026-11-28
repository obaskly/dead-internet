import * as THREE from "three";
import { placeHarbour } from "./harbour";
import { PAVEMENT, type TownLayout } from "@/lib/town";
import { Batch, colour, mix, rng } from "./batch";
import { glowMesh } from "./buildings";
import { IRON, TIMBER, bench, makeCtx, type GlowRec } from "./facade";
import { LEAVES, foliage, frostedSolid, glow, leafLitter, U } from "./materials";
import { placeFurniture } from "./furniture";
import { car } from "./open";
import { along, crossingSpots, lampSpots, polylineLength, type StreetIndex } from "./roads";
import type { Surface } from "./ground";

/**
 * What stands in the street rather than in a lot: trees, lamp posts (and the pools of light they throw at night), benches round the
 * squares, parked cars. Trees and lamp bulbs are instanced; the rest is merged into one mesh.
 */

export interface Props {
  group: THREE.Group;
  /** where every lamp is, so something else (a moth, a flicker) can use them */
  lamps: [number, number][];
  /** where every parked car stands */
  parked: [number, number][];
  /** what tree `i` looks like where it stands (a pine or a broad-leaved one, its trunk height, crown size and colour), or null */
  treeLook(i: number): TreeLook | null;
  /** take these trees out of the street (one that came down, one cut back to a stump); every other tree stands again */
  hideTrees(hidden: ReadonlySet<number>): void;
  /** take away the parked cars for which `gone` says so (a road dug up where they stood); the others come back */
  hideParked(gone: (x: number, z: number) => boolean): void;
  dispose(): void;
}

export interface TreeLook {
  pine: boolean;
  size: number;
  trunk: number;
  crown: number;
  colour: THREE.Color;
}

/** How far into autumn the year is, 0..1 (the town keeps the real calendar). */
export function autumnAt(now: number): number {
  const month = new Date(now).getUTCMonth();
  return [0, 0, 0, 0, 0, 0, 0, 0.15, 0.4, 0.75, 1, 0.55][month];
}

const GREENS = ["#4f7f3a", "#5a8a3f", "#46742f", "#68944a", "#3f6b30", "#5f8f45"];
const AUTUMN = ["#c9792b", "#d9a02b", "#a8532a", "#b9892b", "#8f6a2b", "#9a4a2a"];
const PINE = ["#2f5a3a", "#2a5034", "#35603f"];

function treeColour(r: () => number, autumn: number): THREE.Color {
  const g = colour(GREENS[Math.floor(r() * GREENS.length)]);
  if (r() >= autumn) return g;
  return mix(g, AUTUMN[Math.floor(r() * AUTUMN.length)], 0.55 + r() * 0.45);
}

/** A soft pool of warm light on the ground under a lamp; only there at night. */
function lightPool(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -6,
    polygonOffsetUnits: -6,
    uniforms: { uNight: U.lamp },
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }",
    fragmentShader: `
      varying vec2 vUv; uniform float uNight;
      void main(){
        float r = length(vUv - 0.5) * 2.0;
        float a = pow(clamp(1.0 - r, 0.0, 1.0), 2.0) * 0.42 * smoothstep(0.1, 0.7, uNight);
        if (a < 0.004) discard;
        gl_FragColor = vec4(vec3(1.0, 0.72, 0.4) * a, 1.0);
      }`,
  });
}

/** What else shares the street: things that need room of their own. */
export interface PropsRoom {
  /** posts that furniture keeps clear of (the bus shelters) */
  avoid?: [number, number][];
  /** is this point within `margin` of a lane that vehicles drive? A parked car is not put there. */
  nearLane?(x: number, z: number, margin: number): boolean;
}

export function buildProps(layout: TownLayout, streets: StreetIndex, surface: Surface, now: number, room: PropsRoom = {}): Props {
  const group = new THREE.Group();
  group.name = "props";
  const disposables: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(x: T): T => (disposables.push(x), x);

  // ------------------------------------------------------------------ trees
  const autumn = autumnAt(now);
  const trees = layout.trees;
  const tr = rng("trees");
  const trunk = own(new THREE.CylinderGeometry(0.13, 0.22, 1, 6).translate(0, 0.5, 0));
  const blob = own(new THREE.IcosahedronGeometry(1, 1));
  const cone = own(new THREE.ConeGeometry(1, 2.2, 7).translate(0, 1.1, 0));
  const trunkMat = own(new THREE.MeshStandardMaterial({ color: "#5a4330", roughness: 1, flatShading: true }));
  const leafMat = own(foliage());
  const kinds: number[] = trees.map(() => (tr() < 0.16 ? 1 : 0));
  const round = kinds.filter((k) => k === 0).length;
  const pines = trees.length - round;
  const trunks = new THREE.InstancedMesh(trunk, trunkMat, Math.max(1, trees.length));
  const crownA = new THREE.InstancedMesh(blob, leafMat, Math.max(1, round));
  const crownB = new THREE.InstancedMesh(blob, leafMat, Math.max(1, round));
  const pineA = new THREE.InstancedMesh(cone, leafMat, Math.max(1, pines));
  const pineB = new THREE.InstancedMesh(cone, leafMat, Math.max(1, pines));
  trunks.count = trees.length;
  crownA.count = crownB.count = round;
  pineA.count = pineB.count = pines;
  const m4 = new THREE.Matrix4();
  const qq = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const P = new THREE.Vector3();
  const S = new THREE.Vector3();
  let ri = 0;
  let pi = 0;
  const looks: TreeLook[] = [];
  /** each tree's instances: [mesh, slot] for the trunk and both parts of the crown */
  const slots: [THREE.InstancedMesh, number][][] = [];
  trees.forEach(([x, z, size], i) => {
    const y = surface(x, z);
    const spin = tr() * Math.PI * 2;
    qq.setFromAxisAngle(up, spin);
    if (kinds[i] === 0) {
      const th = 1.3 + size * 1.1;
      const cr = 1.35 * size + 0.5;
      trunks.setMatrixAt(i, m4.compose(P.set(x, y, z), qq, S.set(size, th, size)));
      crownA.setMatrixAt(ri, m4.compose(P.set(x, y + th + cr * 0.45, z), qq, S.set(cr, cr * 0.85, cr)));
      crownB.setMatrixAt(ri, m4.compose(P.set(x + Math.cos(spin) * cr * 0.55, y + th + cr * 0.95, z + Math.sin(spin) * cr * 0.55), qq, S.set(cr * 0.62, cr * 0.55, cr * 0.62)));
      const c = treeColour(tr, autumn);
      crownA.setColorAt(ri, c);
      crownB.setColorAt(ri, mix(c, "#ffffff", 0.08));
      looks[i] = { pine: false, size, trunk: th, crown: cr, colour: c };
      slots[i] = [[trunks, i], [crownA, ri], [crownB, ri]];
      ri++;
    } else {
      const th = 0.9 + size * 0.7;
      const cr = 1.0 * size + 0.55;
      trunks.setMatrixAt(i, m4.compose(P.set(x, y, z), qq, S.set(size * 0.8, th, size * 0.8)));
      pineA.setMatrixAt(pi, m4.compose(P.set(x, y + th - 0.2, z), qq, S.set(cr * 1.1, cr * 1.3, cr * 1.1)));
      pineB.setMatrixAt(pi, m4.compose(P.set(x, y + th + cr * 1.5, z), qq, S.set(cr * 0.7, cr * 1.0, cr * 0.7)));
      const c = colour(PINE[Math.floor(tr() * PINE.length)]);
      pineA.setColorAt(pi, c);
      pineB.setColorAt(pi, c);
      looks[i] = { pine: true, size, trunk: th, crown: cr, colour: c };
      slots[i] = [[trunks, i], [pineA, pi], [pineB, pi]];
      pi++;
    }
  });
  for (const mesh of [trunks, crownA, crownB, pineA, pineB]) {
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.castShadow = mesh !== trunks;
    mesh.receiveShadow = false;
    group.add(mesh);
    disposables.push(mesh);
  }

  // fallen leaves under the broad-leaved trees, once the year is into autumn (one instanced mesh; the shader cuts the leaves out of each square)
  LEAVES.autumn.value = autumn;
  if (autumn > 0.2 && round > 0) {
    const sq = own(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
    const litterMat = own(leafLitter());
    const litter = new THREE.InstancedMesh(sq, litterMat, round);
    let li = 0;
    trees.forEach(([x, z, size], i) => {
      if (kinds[i] !== 0) return;
      const side = (1.35 * size + 0.5) * 3.4;
      litter.setMatrixAt(li++, m4.compose(P.set(x, surface(x, z) + 0.03, z), qq.identity(), S.set(side, 1, side)));
    });
    litter.instanceMatrix.needsUpdate = true;
    litter.computeBoundingSphere();
    litter.receiveShadow = true;
    litter.renderOrder = 1;
    group.add(litter);
    disposables.push(litter);
  }

  // ------------------------------------------------------------------ street furniture
  const b = new Batch();
  const ctx = makeCtx(b, "props", "lot", "#8a8a8a");
  const glows: GlowRec[] = [];
  const lamps: [number, number][] = [];
  const pools: [number, number][] = [];
  const r = rng("props");

  for (const l of lampSpots(layout, streets)) {
    const y = surface(l.x, l.z);
    // the arm reaches over the road
    const rot = Math.atan2(l.ax, l.az);
    b.cyl(l.x, y, l.z, 0.11, 0.075, 4.6, 6, IRON);
    b.cyl(l.x, y, l.z, 0.2, 0.2, 0.35, 6, IRON);
    b.frame(l.x, y + 4.6, l.z, rot, () => {
      b.box(0, -0.05, 0.5, 0.08, 0.1, 1.1, IRON);
      b.box(0, -0.2, 1.0, 0.42, 0.14, 0.62, IRON);
    });
    const hx = l.x + l.ax * 1.0;
    const hz = l.z + l.az * 1.0;
    glows.push({ x: hx, y: y + 4.34, z: hz, rot, sx: 0.3, sy: 0.08, sz: 0.46, col: "#ffd9a0" });
    lamps.push([hx, hz]);
    pools.push([hx, hz]);
  }

  // a pair of bollards on each pavement at every zebra crossing, so a car does not mount the kerb there
  for (const k of crossingSpots(layout, streets)) {
    for (const side of [-1, 1]) {
      for (const e of [-1, 1]) {
        const off = k.half + PAVEMENT * 0.45;
        const x = k.x + k.nx * off * side + k.dx * 1.6 * e;
        const z = k.z + k.nz * off * side + k.dz * 1.6 * e;
        if (streets.clearance(x, z, k.street) < 0.2) continue;
        const y = surface(x, z);
        b.cyl(x, y, z, 0.1, 0.09, 0.8, 6, IRON);
        b.cyl(x, y + 0.8, z, 0.1, 0.1, 0.06, 6, "#c9c4b0");
      }
    }
  }

  // benches round the squares, facing in
  for (const q of layout.squares) {
    const n = q.kind === "green" ? 6 : 5;
    const rad = q.kind === "green" ? q.r * 0.52 + 2.6 : q.r * 0.68;
    const a0 = r() * Math.PI * 2;
    for (let k = 0; k < n; k++) {
      const a = a0 + (k / n) * Math.PI * 2;
      const x = q.x + Math.cos(a) * rad;
      const z = q.z + Math.sin(a) * rad;
      if (q.kind !== "green" && streets.clearance(x, z) < 0.8) continue;
      b.frame(0, 0.1, 0, 0, () => bench(b, x, z, Math.atan2(-Math.cos(a), -Math.sin(a)), k % 2 ? TIMBER : "#5a6a4a"));
    }
  }

  // parked cars along the kerb
  const parked: [number, number][] = [];
  /** where each parked car's corners are in the merged mesh's position array: [from, to) */
  const carVerts: [number, number][] = [];
  const CARS: Record<string, number> = { avenue: 0.3, street: 0.34, lane: 0.22, ring: 0.18 };
  for (const st of layout.streets) {
    const chance = CARS[st.kind];
    if (!chance || polylineLength(st.pts) < 30) continue;
    const off = st.width / 2 - 1.3;
    for (const p of along(st.pts, 16, 9)) {
      if (r() > chance) continue;
      if (streets.clearance(p.x, p.z, st.id) < 7 || streets.inSquare(p.x, p.z, 6)) continue;
      const side = r() < 0.5 ? 1 : -1;
      const x = p.x + p.nx * off * side;
      const z = p.z + p.nz * off * side;
      // face the way the traffic on that side goes
      const rot = Math.atan2(p.dx * side, p.dz * side);
      // decided after every random draw, so the cars that remain are exactly where they always were
      if (room.nearLane?.(x, z, 2.7)) continue;
      const from = b.triangles * 9;
      car(ctx, x, z, rot, undefined, false);
      carVerts.push([from, b.triangles * 9]);
      parked.push([x, z]);
    }
  }
  for (const g of ctx.glows) glows.push(g);
  placeFurniture(layout, streets, surface, b, [...lamps, ...(room.avoid ?? [])]);
  placeHarbour(layout, streets, surface, b);

  const geo = b.geometry();
  // frost settles on the parked cars and the benches on a cold clear morning
  const solidMat = frostedSolid();
  const furniture = new THREE.Mesh(geo, solidMat);
  furniture.castShadow = true;
  furniture.receiveShadow = true;
  group.add(furniture);
  disposables.push(geo, solidMat);

  const glowMat = glow();
  const bulbs = glowMesh(glows, glowMat);
  group.add(bulbs);
  disposables.push(bulbs.geometry, glowMat, bulbs);

  // light pools under the lamps
  if (pools.length) {
    const disc = own(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
    const poolMat = own(lightPool());
    const mesh = new THREE.InstancedMesh(disc, poolMat, pools.length);
    pools.forEach(([x, z], i) => mesh.setMatrixAt(i, m4.compose(P.set(x, 0.1, z), qq.identity(), S.set(11, 1, 11))));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    mesh.renderOrder = 5;
    mesh.frustumCulled = true;
    group.add(mesh);
    disposables.push(mesh);
  }

  // trees taken out and parked cars taken away: their instances squashed to nothing, their corners pulled into one point
  const hiddenTrees = new Set<number>();
  const zero = new THREE.Matrix4().makeScale(0, 0, 0);
  const kept = new Map<string, THREE.Matrix4>();
  const slotKey = (m: THREE.InstancedMesh, k: number) => `${m.uuid}:${k}`;
  const carGone = new Uint8Array(parked.length);
  let carSaved: Float32Array | null = null;

  return {
    group,
    lamps,
    parked,
    treeLook: (i) => looks[i] ?? null,
    hideTrees(hidden) {
      const touched = new Set<THREE.InstancedMesh>();
      const flip = (i: number, hide: boolean) => {
        for (const [m, k] of slots[i] ?? []) {
          const key = slotKey(m, k);
          if (hide) {
            const was = new THREE.Matrix4();
            m.getMatrixAt(k, was);
            kept.set(key, was);
            m.setMatrixAt(k, zero);
          } else {
            const was = kept.get(key);
            if (was) m.setMatrixAt(k, was);
            kept.delete(key);
          }
          touched.add(m);
        }
      };
      for (const i of [...hiddenTrees]) if (!hidden.has(i)) {
        flip(i, false);
        hiddenTrees.delete(i);
      }
      for (const i of hidden) if (slots[i] && !hiddenTrees.has(i)) {
        flip(i, true);
        hiddenTrees.add(i);
      }
      for (const m of touched) m.instanceMatrix.needsUpdate = true;
    },
    hideParked(gone) {
      const pos = geo.getAttribute("position") as THREE.BufferAttribute;
      const arr = pos.array as Float32Array;
      let changed = false;
      parked.forEach(([x, z], i) => {
        const hide = gone(x, z) ? 1 : 0;
        if (hide === carGone[i]) return;
        const [from, to] = carVerts[i];
        if (!carSaved) carSaved = arr.slice();
        if (hide) for (let k = from; k < to; k += 3) arr.set(arr.subarray(from, from + 3), k);
        else arr.set(carSaved.subarray(from, to), from);
        carGone[i] = hide;
        changed = true;
      });
      if (changed) pos.needsUpdate = true;
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
