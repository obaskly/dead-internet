import { hashString } from "../util/rng";

/** Small 2D helpers for the town plan (x to the east, z to the south). Pure, no state. */

export type V = [number, number];

/** Deterministic pseudo-random numbers from a string. */
export function seeded(s: string): () => number {
  let h = hashString(s) || 1;
  return () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    return ((h >>> 0) % 100000) / 100000;
  };
}

export const r1 = (n: number) => Math.round(n * 10) / 10;
export const r2 = (n: number) => Math.round(n * 100) / 100;

/** A polyline with its cumulative lengths, so a point can be found by distance along it. */
export interface Poly {
  pts: V[];
  cum: number[];
  len: number;
}

export function makePoly(pts: V[]): Poly {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, cum, len: cum[cum.length - 1] };
}

export interface Sample {
  x: number;
  z: number;
  /** unit tangent */
  tx: number;
  tz: number;
}

/** The point `s` along the line, and which way it is heading. */
export function sampleAt(p: Poly, s: number): Sample {
  const c = Math.max(0, Math.min(p.len, s));
  let i = 1;
  while (i < p.pts.length - 1 && p.cum[i] < c) i++;
  const [x1, z1] = p.pts[i - 1];
  const [x2, z2] = p.pts[i];
  const seg = p.cum[i] - p.cum[i - 1] || 1;
  const t = (c - p.cum[i - 1]) / seg;
  return { x: x1 + (x2 - x1) * t, z: z1 + (z2 - z1) * t, tx: (x2 - x1) / seg, tz: (z2 - z1) / seg };
}

export interface Projection {
  s: number;
  /** distance from the line */
  d: number;
  /** +1 on the "a" side (the left-hand normal (-tz, tx)), -1 on the "b" side */
  side: 1 | -1;
}

export function project(p: Poly, x: number, z: number): Projection {
  let best: Projection = { s: 0, d: Infinity, side: 1 };
  for (let i = 1; i < p.pts.length; i++) {
    const [x1, z1] = p.pts[i - 1];
    const [x2, z2] = p.pts[i];
    const dx = x2 - x1;
    const dz = z2 - z1;
    const l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - x1) * dx + (z - z1) * dz) / l2));
    const px = x1 + dx * t;
    const pz = z1 + dz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d < best.d) {
      const len = Math.sqrt(l2);
      const cross = (x - px) * (-dz / len) + (z - pz) * (dx / len);
      best = { s: p.cum[i - 1] + t * len, d, side: cross >= 0 ? 1 : -1 };
    }
  }
  return best;
}

/** An oriented box: centre, a unit axis, and half-extents along that axis and across it. */
export interface Box {
  x: number;
  z: number;
  ax: number;
  az: number;
  h1: number;
  h2: number;
}

/** The ground a house or building covers: w across the front, d deep, front facing (sin rot, cos rot). */
export function footprint(x: number, z: number, rot: number, w: number, d: number): Box {
  return { x, z, ax: Math.cos(rot), az: -Math.sin(rot), h1: w / 2, h2: d / 2 };
}

/** True when the boxes come closer than `pad` to each other (a negative pad lets them overlap a little). */
export function boxesClash(a: Box, b: Box, pad = 0): boolean {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const axes: V[] = [[a.ax, a.az], [-a.az, a.ax], [b.ax, b.az], [-b.az, b.ax]];
  for (const [ux, uz] of axes) {
    const ra = a.h1 * Math.abs(a.ax * ux + a.az * uz) + a.h2 * Math.abs(-a.az * ux + a.ax * uz);
    const rb = b.h1 * Math.abs(b.ax * ux + b.az * uz) + b.h2 * Math.abs(-b.az * ux + b.ax * uz);
    if (Math.abs(dx * ux + dz * uz) - ra - rb >= pad) return false;
  }
  return true;
}

export function boxCircleClash(b: Box, cx: number, cz: number, r: number, pad = 0): boolean {
  const dx = cx - b.x;
  const dz = cz - b.z;
  const u = dx * b.ax + dz * b.az;
  const v = -dx * b.az + dz * b.ax;
  const qx = Math.max(-b.h1, Math.min(b.h1, u));
  const qz = Math.max(-b.h2, Math.min(b.h2, v));
  return Math.hypot(u - qx, v - qz) < r + pad;
}

export function boxCorners(b: Box): V[] {
  const out: V[] = [];
  for (const [s1, s2] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    out.push([b.x + b.ax * b.h1 * s1 - b.az * b.h2 * s2, b.z + b.az * b.h1 * s1 + b.ax * b.h2 * s2]);
  }
  return out;
}

export function pointInBox(b: Box, x: number, z: number, pad = 0): boolean {
  const dx = x - b.x;
  const dz = z - b.z;
  return Math.abs(dx * b.ax + dz * b.az) <= b.h1 + pad && Math.abs(-dx * b.az + dz * b.ax) <= b.h2 + pad;
}

/** A closed ellipse as a polyline. Walking it, the "a" side is the inside and the "b" side the outside. */
export function ring(cx: number, cz: number, rx: number, rz: number, n: number): V[] {
  const out: V[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push([r1(cx + Math.cos(a) * rx), r1(cz + Math.sin(a) * rz)]);
  }
  out.push(out[0]);
  return out;
}
