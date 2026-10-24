import type { PickBox } from "./buildings";

/**
 * Picking a building: a ray against each building's footprint box, turned to match the way the building faces. The merged meshes can't
 * say which building a triangle belongs to, and testing a few hundred boxes by hand is cheaper than raycasting a hundred thousand triangles.
 */

export interface RayLike {
  ox: number;
  oy: number;
  oz: number;
  dx: number;
  dy: number;
  dz: number;
}

/** Distance along the ray to where it enters the box, or null. */
export function hitBox(r: RayLike, b: PickBox): number | null {
  const c = Math.cos(b.rot);
  const s = Math.sin(b.rot);
  const px = r.ox - b.x;
  const pz = r.oz - b.z;
  const o = [px * c - pz * s, r.oy, px * s + pz * c];
  const d = [r.dx * c - r.dz * s, r.dy, r.dx * s + r.dz * c];
  const lo = [-b.hw, 0, -b.hd];
  const hi = [b.hw, b.h, b.hd];
  let t0 = 0;
  let t1 = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) {
      if (o[i] < lo[i] || o[i] > hi[i]) return null;
      continue;
    }
    let a = (lo[i] - o[i]) / d[i];
    let z = (hi[i] - o[i]) / d[i];
    if (a > z) [a, z] = [z, a];
    if (a > t0) t0 = a;
    if (z < t1) t1 = z;
    if (t0 > t1) return null;
  }
  return t0;
}

/** The nearest building under a ray. */
export function pickBuilding(r: RayLike, boxes: readonly PickBox[], maxDist = 900): { box: PickBox; t: number } | null {
  let best: { box: PickBox; t: number } | null = null;
  for (const b of boxes) {
    // far-off boxes can't be hit: skip them before the trigonometry
    const reach = Math.hypot(b.hw, b.hd) + 2;
    const dx = b.x - r.ox;
    const dz = b.z - r.oz;
    const along = dx * r.dx + dz * r.dz;
    const flat = Math.hypot(r.dx, r.dz);
    if (flat > 1e-6) {
      const cross = Math.abs(dx * r.dz - dz * r.dx) / flat;
      if (cross > reach) continue;
    }
    if (along < -reach * flat - 1) continue;
    const t = hitBox(r, b);
    if (t != null && t <= maxDist && (!best || t < best.t)) best = { box: b, t };
  }
  return best;
}
