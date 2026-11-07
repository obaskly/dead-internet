import * as THREE from "three";
import { WORLD } from "@/lib/town";

/**
 * The shape of the beach: how high the sand is at any point. One profile that shelves gently into the sea (so a tide of half a metre moves
 * the water's edge by many metres), and a slow unevenness along the shore (cusps, bars and runnels) so the edge is never a straight line.
 * The sand mesh is built from `sandHeight`, the water shader reads the very same numbers from a small texture, so where the water stops is
 * exactly where the sand starts.
 */

/** The sea\'s plane sits just above the highest the water ever gets; the shader decides where there is really water under it. */
export const SEA_PLANE_Y = -0.04;

/**
 * [z, height of the sand]. Like a real beach: a long, nearly level berm of dry sand behind the promenade (where people sit, play and walk),
 * a steeper foreshore where the high tide and the swash work, and a gentle low-tide terrace beyond it that the sea uncovers twice a day.
 */
export const SAND: [number, number][] = [
  [58, 0],
  [76, -0.03],
  [80, -0.12],
  [84, -0.4],
  [90, -0.62],
  [96, -1.0],
  [110, -1.9],
  [140, -3.4],
  [400, -5],
];

/** The furthest seaward a person or a towel is put: dry sand even in a big swell at high tide. */
export const DRY_EDGE = 77.4;

export function sandY(z: number): number {
  if (z <= SAND[0][0]) return 0;
  for (let i = 1; i < SAND.length; i++) {
    if (z <= SAND[i][0]) {
      const [z0, y0] = SAND[i - 1];
      const [z1, y1] = SAND[i];
      return y0 + ((y1 - y0) * (z - z0)) / (z1 - z0);
    }
  }
  return SAND[SAND.length - 1][1];
}

/** The same table as shader code: `float sandProfile(float z)`. */
export function sandGLSL(): string {
  let s = "float sandProfile(float z) {\n";
  s += `  if (z <= ${SAND[0][0].toFixed(1)}) return ${SAND[0][1].toFixed(3)};\n`;
  for (let i = 1; i < SAND.length; i++) {
    const [z0, y0] = SAND[i - 1];
    const [z1, y1] = SAND[i];
    s += `  if (z <= ${z1.toFixed(1)}) return mix(${y0.toFixed(3)}, ${y1.toFixed(3)}, (z - ${z0.toFixed(1)}) / ${(z1 - z0).toFixed(1)});\n`;
  }
  s += `  return ${SAND[SAND.length - 1][1].toFixed(3)};\n}\n`;
  return s;
}

// ---- the unevenness -----------------------------------------------------------------------------------------------------------------

function hash(ix: number, iz: number, salt: number): number {
  let h = (Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iz | 0, 0x165667b1) ^ Math.imul(salt | 0, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function vnoise(x: number, z: number, salt: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ex = fx * fx * (3 - 2 * fx);
  const ez = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz, salt) * (1 - ex) + hash(ix + 1, iz, salt) * ex;
  const b = hash(ix, iz + 1, salt) * (1 - ex) + hash(ix + 1, iz + 1, salt) * ex;
  return a * (1 - ez) + b * ez;
}

const sm = (x: number, a: number, b: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Where the unevenness is allowed: none on the promenade or where people stand, full on the wet shore, none again far out. */
export function bumpWeight(z: number): number {
  return sm(z, 79, 86) * (1 - sm(z, 106, 116));
}

/** How much higher (+) or lower (-) than the plain profile the sand is at a point, in metres (about +-0.3 at the most). */
export function bump(x: number, z: number): number {
  const w = bumpWeight(z);
  if (w <= 0) return 0;
  const big = (vnoise(x / 46, z / 17, 1) - 0.5) * 0.34;
  const mid = (vnoise(x / 15, z / 7, 2) - 0.5) * 0.2;
  // long low bars running along the shore, a little wavy
  const bars = Math.sin(z * 0.42 + vnoise(x / 60, 0.5, 3) * 5) * 0.05;
  return (big + mid + bars) * w;
}

export function sandHeight(x: number, z: number): number {
  return sandY(z) + bump(x, z);
}

// ---- the texture the water reads ------------------------------------------------------------------------------------------------------

export const BUMP_MAP = { x0: WORLD.west - 2, x1: WORLD.east + 2, z0: 76, z1: 124, w: 512, h: 128, range: 0.8 } as const;

/** The unevenness as a one-channel picture: 128 is "none", the range is `range` metres end to end. */
export function bumpTexture(): THREE.DataTexture {
  const { x0, x1, z0, z1, w, h, range } = BUMP_MAP;
  const data = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const x = x0 + ((i + 0.5) / w) * (x1 - x0);
      const z = z0 + ((j + 0.5) / h) * (z1 - z0);
      data[j * w + i] = Math.round(Math.min(1, Math.max(0, bump(x, z) / range + 0.5)) * 255);
    }
  }
  const t = new THREE.DataTexture(data, w, h, THREE.RedFormat, THREE.UnsignedByteType);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}
