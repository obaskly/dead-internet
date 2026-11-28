import * as THREE from "three";
import { PAVEMENT, WORLD, type TownLayout, type TownSquare } from "@/lib/town";
import { Batch, rng } from "./batch";
import { SEA_PLANE_Y, bump, sandY, vnoise } from "./beach";
import { asphalt, grass, ground, pavement, sea, solid } from "./materials";
import { kerbGeometry, tarGeometry } from "./surfaces";
import { along, crossingSpots, polylineLength } from "./roads";
import type { StreetIndex } from "./roads";

/**
 * The ground: grass, the roads and pavements, the squares, the beach and the sea. Roads are layered strips (pavement, then asphalt, then
 * paint) a few centimetres apart; the squares sit on top so a road runs into a square and stops.
 */

/** Height of the sea surface; the sand slopes down under it. */
export const SEA_Y = -0.2;
export { SEA_PLANE_Y };
export const PIER_Y = 0.55;

export type Surface = (x: number, z: number) => number;

/** How high the ground (or the pier deck) is at a point: what people and things stand on. */
export function makeSurface(layout: TownLayout): Surface {
  const pier = layout.places.find((p) => p.shape === "pier");
  return (x, z) => {
    if (pier) {
      const dx = Math.abs(x - pier.x);
      const dz = z - (pier.z - pier.d / 2);
      if (dx < pier.w / 2 + 0.2 && dz > -4 && dz < pier.d + 0.2) {
        // a short ramp up onto the deck
        if (dz < 0) return Math.max(0, PIER_Y * (1 + dz / 4));
        return PIER_Y;
      }
    }
    return sandY(z);
  };
}

const STONE = "#c9c1ae";
const STONE_DARK = "#9d968a";
const BRONZE = "#6f8f80";
const WATER = "#5aa6bd";

export interface Ground {
  group: THREE.Group;
  surface: Surface;
  sea: THREE.Mesh;
}

export function buildGround(layout: TownLayout, streets: StreetIndex): Ground {
  const group = new THREE.Group();
  const surface = makeSurface(layout);

  // --- grass, from wall to wall (a little way into each, so there is no seam); nothing is drawn past the walls ---
  const gx0 = WORLD.west - 2;
  const gx1 = WORLD.east + 2;
  const gz0 = WORLD.north - 2;
  const grassMesh = new THREE.Mesh(new THREE.PlaneGeometry(gx1 - gx0, 58 - gz0, 1, 1), grass());
  grassMesh.rotation.x = -Math.PI / 2;
  grassMesh.position.set((gx0 + gx1) / 2, 0, (gz0 + 58) / 2);
  grassMesh.receiveShadow = true;
  group.add(grassMesh);

  // --- the beach: a strip that shelves gently into the sea and is a little uneven along the shore, darker where the water wets it ---
  {
    const x0 = WORLD.west - 2;
    const x1 = WORLD.east + 2;
    const nx = Math.ceil((x1 - x0) / 4);
    const xs: number[] = [];
    for (let i = 0; i <= nx; i++) xs.push(x0 + ((x1 - x0) * i) / nx);
    const zs: number[] = [];
    for (let z = 58; z <= 150; z += z < 76 ? 3 : z < 120 ? 1.5 : 10) zs.push(z);
    zs.push(400);
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const dry = new THREE.Color("#f0deaa");
    const damp = new THREE.Color("#e2cd94");
    const wet = new THREE.Color("#bba070");
    const deep = new THREE.Color("#72796a");
    const wrack = new THREE.Color("#6e6046");
    const c = new THREE.Color();
    for (const z of zs) {
      for (const x of xs) {
        pos.push(x, sandY(z) + bump(x, z), z);
        // dry above the highest the tide reaches, wet sand between the tides, then the dark of the bed; mottled so it is not one flat colour
        const mott = 0.97 + 0.08 * vnoise(x / 3.2, z / 2.4, 11) + 0.05 * vnoise(x / 0.9, z / 0.9, 12);
        c.copy(dry).lerp(damp, THREE.MathUtils.smoothstep(z, 70, 80)).lerp(wet, THREE.MathUtils.smoothstep(z, 81, 90)).lerp(deep, THREE.MathUtils.smoothstep(z, 104, 142));
        // the line of weed and shell the last high tide left, a little above where the water reaches now
        const line = z + (vnoise(x / 9, 0.5, 13) - 0.5) * 3.4;
        c.lerp(wrack, 0.32 * Math.max(0, 1 - Math.abs(line - 82.3) / 0.9) * (0.4 + 0.6 * vnoise(x / 2.2, 3.5, 14)));
        c.multiplyScalar(mott);
        col.push(c.r, c.g, c.b);
      }
    }
    const row = xs.length;
    for (let j = 0; j < zs.length - 1; j++) {
      for (let i = 0; i < row - 1; i++) {
        const a = j * row + i;
        idx.push(a, a + row, a + 1, a + 1, a + row, a + row + 1);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, ground("#ffffff", 1, 0.16, "soak", 0));
    m.receiveShadow = true;
    group.add(m);
  }

  // --- roads ---
  const pave = new Batch();
  const gravel = new Batch();
  const paint = new Batch();
  for (const b of [pave, gravel, paint]) {
    b.ao = 0;
    b.jitter = 0;
  }
  for (const s of layout.streets) {
    if (s.kind === "path") {
      gravel.ribbon(s.pts, s.width / 2 + 0.5, 0.07, "#b9ab8d");
      continue;
    }
    pave.ribbon(s.pts, s.width / 2 + PAVEMENT, 0.04, "#ffffff");
    // (the carriageway and its kerb are built in `surfaces.ts`, below)
    // centre dashes, only where nothing crosses
    if (s.kind === "lane") continue;
    const dashLen = s.kind === "avenue" ? 2.2 : 1.6;
    const gap = s.kind === "avenue" ? 3.2 : 3.6;
    const pts = along(s.pts, dashLen + gap, 1);
    for (const p of pts) {
      if (streets.clearance(p.x, p.z, s.id) < 1.2 + dashLen / 2) continue;
      if (streets.inSquare(p.x, p.z, dashLen / 2)) continue;
      if (p.z > 60 && s.kind !== "promenade") continue;
      const hw = 0.09;
      const a: [number, number] = [p.x - p.dx * dashLen * 0.5, p.z - p.dz * dashLen * 0.5];
      const b: [number, number] = [p.x + p.dx * dashLen * 0.5, p.z + p.dz * dashLen * 0.5];
      paint.floor([a[0] - p.nx * hw, a[1] - p.nz * hw], [a[0] + p.nx * hw, a[1] + p.nz * hw], [b[0] + p.nx * hw, b[1] + p.nz * hw], [b[0] - p.nx * hw, b[1] - p.nz * hw], 0.085, "#d9d4b8");
    }
  }
  // zebra crossings, a few metres before and after each junction: white bars lying along the street, side by side across it
  for (const k of crossingSpots(layout, streets)) {
    const bars = Math.floor((k.half * 2 - 1) / 1.0);
    for (let j = 0; j < bars; j++) {
      const off = (j - (bars - 1) / 2) * 1.0;
      const cx = k.x + k.nx * off;
      const cz = k.z + k.nz * off;
      const hl = 1.5;
      const hw = 0.28;
      paint.floor(
        [cx - k.dx * hl - k.nx * hw, cz - k.dz * hl - k.nz * hw],
        [cx - k.dx * hl + k.nx * hw, cz - k.dz * hl + k.nz * hw],
        [cx + k.dx * hl + k.nx * hw, cz + k.dz * hl + k.nz * hw],
        [cx + k.dx * hl - k.nx * hw, cz + k.dz * hl - k.nz * hw],
        0.085,
        "#e6e2cf",
      );
    }
  }
  const road = (b: Batch, mat: THREE.Material) => {
    if (b.empty) return;
    const m = new THREE.Mesh(b.geometry(), mat);
    m.receiveShadow = true;
    group.add(m);
  };
  road(pave, pavement(1));
  // the carriageway carries its wear in a vertex attribute; the kerb is a pale stone line along its edge, left out at the mouth of a side street
  const tarMesh = new THREE.Mesh(tarGeometry(layout, streets), asphalt());
  tarMesh.receiveShadow = true;
  group.add(tarMesh);
  const kerbMesh = new THREE.Mesh(kerbGeometry(layout, streets), ground("#ffffff", 3, 0.1, "soak"));
  kerbMesh.receiveShadow = true;
  group.add(kerbMesh);
  road(gravel, ground("#ffffff", 3, 0.2));
  road(paint, new THREE.MeshStandardMaterial({ color: "#ffffff", vertexColors: true, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));

  // --- squares ---
  const plazaFloor = new Batch();
  const plazaDeco = new Batch();
  plazaFloor.ao = 0;
  plazaFloor.jitter = 0;
  plazaDeco.ao = 0.2;
  for (const q of layout.squares) square(q, plazaFloor, plazaDeco);
  road(plazaFloor, pavement(3));
  const deco = new THREE.Mesh(plazaDeco.geometry(), solid());
  deco.castShadow = true;
  deco.receiveShadow = true;
  group.add(deco);

  // --- the sea ---
  const seaMesh = new THREE.Mesh(new THREE.PlaneGeometry(3000, 1500, 1, 1), sea(layout.shore));
  seaMesh.rotation.x = -Math.PI / 2;
  seaMesh.position.set(-20, SEA_PLANE_Y, 62 + 750);
  seaMesh.renderOrder = 5;
  group.add(seaMesh);

  return { group, surface, sea: seaMesh };
}

/** The floor of a square and what stands in the middle of it. */
function square(q: TownSquare, floor: Batch, deco: Batch) {
  const r = rng(`square:${q.name}`);
  if (q.kind === "green") {
    // a lawn, paths crossing it, a bandstand in the middle and flower beds round the path
    floor.disc(q.x, 0.1, q.z, q.r, 40, "#ffffff");
    deco.disc(q.x, 0.115, q.z, q.r - 0.8, 40, "#5f8f45");
    deco.annulus(q.x, 0.125, q.z, q.r * 0.52, q.r * 0.52 + 1.4, 36, "#cdbf9f");
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2 + 0.4;
      deco.ribbon(
        [
          [q.x + Math.cos(a) * q.r * 0.2, q.z + Math.sin(a) * q.r * 0.2],
          [q.x + Math.cos(a) * (q.r - 0.4), q.z + Math.sin(a) * (q.r - 0.4)],
        ],
        0.8,
        0.127,
        "#cdbf9f",
      );
    }
    bandstand(deco, q.x, q.z, 3.2);
    const flowers = ["#e0566b", "#f2c14e", "#b57edc", "#f08a5d", "#ffffff"];
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * Math.PI * 2 + r() * 0.2;
      const rad = q.r * 0.78 + r() * 1.4;
      deco.ball(q.x + Math.cos(a) * rad, 0.32, q.z + Math.sin(a) * rad, 0.42, 0.3, 0.42, flowers[Math.floor(r() * flowers.length)], r() * 3);
    }
    return;
  }
  floor.disc(q.x, 0.1, q.z, q.r, 40, "#ffffff");
  // two thin rings of darker stone make the paving read as a designed square
  deco.annulus(q.x, 0.118, q.z, q.r * 0.9, q.r * 0.9 + 0.35, 40, STONE_DARK);
  deco.annulus(q.x, 0.118, q.z, q.r * 0.46, q.r * 0.46 + 0.28, 36, STONE_DARK);
  switch (q.name) {
    case "Vesper Square":
      fountain(deco, q.x, q.z, 3.2);
      break;
    case "Civic Plaza":
      statue(deco, q.x, q.z);
      break;
    case "Pier Plaza":
      flagpole(deco, q.x, q.z, 9);
      break;
    case "Bell Square":
      bell(deco, q.x, q.z);
      break;
    default:
      marketCross(deco, q.x, q.z);
  }
}

function fountain(b: Batch, x: number, z: number, rad: number) {
  b.cyl(x, 0.1, z, rad, rad, 0.55, 20, STONE);
  b.annulus(x, 0.66, z, rad - 0.45, rad, 20, STONE_DARK);
  b.disc(x, 0.5, z, rad - 0.45, 20, WATER);
  b.cyl(x, 0.1, z, 0.9, 0.7, 1.3, 10, STONE);
  b.cyl(x, 1.4, z, 1.5, 1.5, 0.18, 14, STONE_DARK);
  b.disc(x, 1.52, z, 1.35, 14, WATER);
  b.cyl(x, 1.4, z, 0.3, 0.22, 1.7, 8, STONE);
  b.ball(x, 3.2, z, 0.28, 0.32, 0.28, "#dff3fb");
}

function statue(b: Batch, x: number, z: number) {
  b.box(x, 0.1, z, 3.4, 0.4, 3.4, STONE);
  b.box(x, 0.5, z, 2.4, 0.5, 2.4, STONE);
  b.box(x, 1, z, 1.4, 1.8, 1.4, STONE_DARK);
  // a figure with an arm raised
  b.box(x, 2.8, z, 0.7, 1.5, 0.45, BRONZE);
  b.ball(x, 4.5, z, 0.3, 0.34, 0.3, BRONZE);
  b.box(x + 0.5, 3.8, z, 0.18, 1.0, 0.18, BRONZE);
}

function flagpole(b: Batch, x: number, z: number, h: number) {
  b.cyl(x, 0.1, z, 0.5, 0.5, 0.3, 8, STONE_DARK);
  b.cyl(x, 0.4, z, 0.09, 0.07, h, 6, "#d8dadc");
  b.ball(x, h + 0.5, z, 0.16, 0.16, 0.16, "#e8c85a");
  const y = h - 0.2;
  b.quad([x + 0.07, y, z], [x + 2.6, y - 0.1, z + 0.5], [x + 2.6, y - 1.4, z + 0.5], [x + 0.07, y - 1.4, z], "#c94a4a");
  b.quad([x + 0.07, y, z], [x + 0.07, y - 1.4, z], [x + 2.6, y - 1.4, z + 0.5], [x + 2.6, y - 0.1, z + 0.5], "#a83c3c");
}

function bell(b: Batch, x: number, z: number) {
  b.box(x, 0.1, z, 3, 0.35, 3, STONE);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(x + sx * 1.1, 0.45, z + sz * 1.1, 0.34, 3.4, 0.34, "#6b5a46");
  b.frustum(x, 3.85, z, 1.8, 1.8, 1.3, 0.12, 0.12, "#7a4a3a");
  b.cyl(x, 2.3, z, 0.55, 0.15, 0.8, 8, "#b89146");
  b.ball(x, 2.25, z, 0.1, 0.1, 0.1, "#6b5a46");
}

function marketCross(b: Batch, x: number, z: number) {
  b.box(x, 0.1, z, 3, 0.3, 3, STONE);
  b.box(x, 0.4, z, 2.2, 0.3, 2.2, STONE);
  b.box(x, 0.7, z, 1.4, 0.3, 1.4, STONE_DARK);
  b.box(x, 1, z, 0.5, 3.4, 0.5, STONE);
  b.box(x, 3.2, z, 1.6, 0.4, 0.4, STONE);
  b.frustum(x, 4.4, z, 0.5, 0.5, 0.6, 0.02, 0.02, STONE_DARK);
}

function bandstand(b: Batch, x: number, z: number, rad: number) {
  b.cyl(x, 0.12, z, rad, rad, 0.6, 8, "#d9d0bb");
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    b.box(x + Math.cos(a) * (rad - 0.35), 0.72, z + Math.sin(a) * (rad - 0.35), 0.22, 2.5, 0.22, "#f3efe4");
  }
  b.cyl(x, 3.2, z, rad + 0.5, rad + 0.5, 0.2, 8, "#8d3b3b");
  b.cyl(x, 3.4, z, rad + 0.4, 0.2, 1.8, 8, "#a64545");
  b.ball(x, 5.3, z, 0.18, 0.18, 0.18, "#e8c85a");
}

/** Total length of road, for the sizing of things. */
export function roadLength(layout: TownLayout): number {
  return layout.streets.reduce((s, st) => s + polylineLength(st.pts), 0);
}
