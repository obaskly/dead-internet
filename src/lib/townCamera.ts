/**
 * Small pure helpers for the town camera: how far a label should fade, and how short a "walk with" boom has to be so the eye never ends up
 * inside a building. Nothing here touches three.js, so it can be tested in node.
 */

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/**
 * How visible a label is at a given distance from the camera, 0..1. It is shown between `lo` and `hi` and fades over `band` units INSIDE each
 * edge: gone at the edge itself, fully there `band` units further in. A `lo` of 0 means there is no inner edge (visible right up to the
 * camera), and a `hi` of Infinity means no outer edge.
 */
export function labelFade(dist: number, lo: number, hi: number, band: number): number {
  if (!Number.isFinite(dist)) return 0;
  const b = Math.max(1e-6, band);
  const inner = lo > 0 ? clamp01((dist - lo) / b) : 1;
  const outer = Number.isFinite(hi) ? clamp01((hi - dist) / b) : 1;
  const t = Math.min(inner, outer);
  return t * t * (3 - 2 * t);
}

/**
 * How far from the eye a place name is still worth showing, given how far the camera is from what it looks at. Close in (a street-level view)
 * only the names round about are shown; pulled back, the whole town's are.
 */
export function placeReach(dist: number): number {
  if (!Number.isFinite(dist)) return 40;
  return Math.max(40, dist * 1.7 + 20);
}

/** A rotated rectangle standing on the ground (the same shape the picker uses for a building). */
export interface Footprint {
  x: number;
  z: number;
  rot: number;
  hw: number;
  hd: number;
  h: number;
}

/** Is the point (x, y, z) inside the box, with `pad` of room all round? */
export function insideFootprint(f: Footprint, x: number, y: number, z: number, pad = 0): boolean {
  if (y > f.h + pad) return false;
  const px = x - f.x;
  const pz = z - f.z;
  const c = Math.cos(f.rot);
  const s = Math.sin(f.rot);
  const lx = px * c - pz * s;
  const lz = px * s + pz * c;
  return Math.abs(lx) < f.hw + pad && Math.abs(lz) < f.hd + pad;
}

/**
 * Keep only the boxes that could matter to something within `r` of (x, z): a cheap cull, so the per-frame boom test looks at a handful of
 * buildings instead of the whole town. Fills `out` (emptied first) and returns it.
 */
export function boxesNear(out: Footprint[], all: readonly Footprint[], x: number, z: number, r: number): Footprint[] {
  out.length = 0;
  for (let i = 0; i < all.length; i++) {
    const b = all[i];
    if (Math.hypot(b.x - x, b.z - z) <= r + Math.hypot(b.hw, b.hd)) out.push(b);
  }
  return out;
}

/**
 * The boxes that could matter to a boom starting at (x, y, z): the near ones, without any box the start point is itself inside (someone
 * standing on a stage, a step or a deck that counts as part of a building is not blocked by it).
 */
export function boxesAround(out: Footprint[], all: readonly Footprint[], x: number, y: number, z: number, r: number): Footprint[] {
  boxesNear(out, all, x, z, r);
  let k = 0;
  for (let i = 0; i < out.length; i++) if (!insideFootprint(out[i], x, y, z, 0)) out[k++] = out[i];
  out.length = k;
  return out;
}

/**
 * How long a boom can be before it runs into a building. The boom starts at the target (x, z, height `ty`) and runs along the horizontal
 * direction (dx, dz) while rising to height `ey`; it is checked all the way along, so a wall between the target and the eye counts as well
 * as an eye inside a house. Returns the longest length up to `want` whose whole run is clear, but never less than `min`.
 */
export function shortenBoom(
  boxes: readonly Footprint[],
  tx: number,
  tz: number,
  dx: number,
  dz: number,
  ty: number,
  ey: number,
  want: number,
  min: number,
  pad = 0.6,
): number {
  const len = Math.hypot(dx, dz);
  if (!(len > 1e-9) || !(want > 0)) return Math.max(min, 0);
  const ux = dx / len;
  const uz = dz / len;
  const step = 0.5;
  let best = want;
  for (let d = step; d <= want + 1e-9; d += step) {
    const y = ty + (ey - ty) * (d / want);
    const x = tx + ux * d;
    const z = tz + uz * d;
    let hit = false;
    for (let i = 0; i < boxes.length; i++) {
      if (insideFootprint(boxes[i], x, y, z, pad)) {
        hit = true;
        break;
      }
    }
    if (hit) {
      best = d - step;
      break;
    }
  }
  return Math.max(min, Math.min(want, best));
}

/**
 * The direction a boom should take. Prefer the one asked for (`az`, an angle where 0 points along +z and it grows toward +x); if that is
 * cramped (clear for less than `enough`), look round both ways in `turn` steps and take the roomiest, nearest the asked one on a tie.
 * Returns the angle and the clear length in that direction.
 */
export function roomiestAzimuth(
  boxes: readonly Footprint[],
  tx: number,
  tz: number,
  az: number,
  ty: number,
  ey: number,
  want: number,
  enough: number,
  turn = Math.PI / 12,
): { az: number; len: number } {
  const clear = (a: number) => shortenBoom(boxes, tx, tz, Math.sin(a), Math.cos(a), ty, ey, want, 0);
  const first = clear(az);
  if (first >= Math.min(enough, want) || boxes.length === 0) return { az, len: first };
  let bestAz = az;
  let bestLen = first;
  for (let k = 1; k * turn <= Math.PI + 1e-9; k++) {
    for (const sgn of [1, -1]) {
      const a = az + sgn * k * turn;
      const l = clear(a);
      if (l > bestLen + 1e-6) {
        bestLen = l;
        bestAz = a;
      }
    }
    if (bestLen >= Math.min(enough, want)) break;
  }
  return { az: bestAz, len: bestLen };
}
