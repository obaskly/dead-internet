import * as THREE from "three";
import type { TownLayout, TownStreet } from "@/lib/town";
import type { StreetIndex } from "./roads";
import { Batch } from "./batch";

/**
 * The carriageway and the kerb, built for wear. The asphalt strip follows a street exactly as `Batch.ribbon` does (same mitred corners, same
 * height), but is cut every metre or so and carries, per vertex, what the road shader needs to draw wear: which side of the middle it is, how wide the
 * road is there, how much wear to show (none at a junction, where the lines would run across a side street) and how far along it is.
 * The kerb is a pale stone line laid on the edge where tar meets pavement, left out wherever another street's mouth opens.
 */

export const TAR_Y = 0.07;
export const KERB_Y = 0.078;
/** a kerbstone strip: from just inside the tar edge to this far out onto the pavement */
const KERB_IN = 0.03;
const KERB_OUT = 0.19;
/** the strip is centred this far out from the tar edge, and is this much either side of that line */
const KERB_MID = (KERB_OUT - KERB_IN) / 2;
const KERB_HALF = (KERB_OUT + KERB_IN) / 2;
/** the kerb stops this far into another street's pavement band (the band is PAVEMENT wide; the tar of that street starts at -PAVEMENT) */
const KERB_STOP = -1.1;

export interface RoadSample {
  x: number;
  z: number;
  /** the unit right-hand normal and the mitre stretch (1 on a straight, more on a bend) */
  ux: number;
  uz: number;
  k: number;
  /** distance along the street */
  s: number;
}

/** Points along a street at most `step` apart, keeping every original corner, each with its mitred normal. A ring road repeats its first point at the end. */
export function roadSamples(pts: [number, number][], step: number): RoadSample[] {
  const n = pts.length;
  if (n < 2) return [];
  const closed = n > 2 && Math.hypot(pts[0][0] - pts[n - 1][0], pts[0][1] - pts[n - 1][1]) < 0.01;
  const m = closed ? n - 1 : n;
  const dir: [number, number][] = [];
  for (let i = 0; i < (closed ? m : n - 1); i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n === 0 && closed ? 0 : i + 1];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    dir.push([(b[0] - a[0]) / l, (b[1] - a[1]) / l]);
  }
  const mitre: { ux: number; uz: number; k: number }[] = [];
  for (let i = 0; i < m; i++) {
    const dn = dir[Math.min(i, dir.length - 1)];
    const dp = closed ? dir[(i + m - 1) % m] : i > 0 ? dir[i - 1] : dn;
    const nx = -dn[1] - dp[1];
    const nz = dn[0] + dp[0];
    const nl = Math.hypot(nx, nz) || 1;
    const ux = nx / nl;
    const uz = nz / nl;
    mitre.push({ ux, uz, k: Math.min(2.6, 1 / Math.max(0.35, ux * -dn[1] + uz * dn[0])) });
  }
  const out: RoadSample[] = [];
  let s = 0;
  const segs = closed ? m : m - 1;
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % m;
    const a = pts[i];
    const b = pts[j];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const sub = Math.max(1, Math.ceil(len / step));
    for (let q = 0; q < sub; q++) {
      const t = q / sub;
      // the offset vector (normal times stretch) is blended between the two corners, as the plain ribbon does by drawing a quad between them
      const ox = mitre[i].ux * mitre[i].k * (1 - t) + mitre[j].ux * mitre[j].k * t;
      const oz = mitre[i].uz * mitre[i].k * (1 - t) + mitre[j].uz * mitre[j].k * t;
      const k = Math.hypot(ox, oz) || 1;
      out.push({ x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, ux: ox / k, uz: oz / k, k, s: s + len * t });
    }
    s += len;
  }
  const lastIdx = closed ? 0 : m - 1;
  out.push({ x: pts[lastIdx][0], z: pts[lastIdx][1], ux: mitre[lastIdx].ux, uz: mitre[lastIdx].uz, k: mitre[lastIdx].k, s });
  return out;
}

const isRoad = (st: TownStreet) => st.kind !== "path";

/** The carriageway of every street with a tar surface, as one geometry with the `aRoad` wear attribute. Same outline as the plain ribbon, and the same height. */
export function tarGeometry(layout: TownLayout, streets: StreetIndex): THREE.BufferGeometry {
  const pos: number[] = [];
  const road: number[] = [];
  let index = 0;
  for (const st of layout.streets) {
    if (!isRoad(st)) continue;
    index++;
    const hw = st.width / 2;
    const smp = roadSamples(st.pts, 1.5);
    const fade = smp.map((p) => {
      const c = streets.clearance(p.x, p.z, st.id);
      const t = Math.min(1, Math.max(0, (c - 1) / 3));
      return t * t * (3 - 2 * t);
    });
    // each street starts its distance somewhere else, so the seams and patches of two streets never line up
    const off = index * 53.7;
    const left = (i: number): number[] => [smp[i].x - smp[i].ux * hw * smp[i].k, TAR_Y, smp[i].z - smp[i].uz * hw * smp[i].k, -hw * smp[i].k, hw * smp[i].k, fade[i], smp[i].s + off];
    const right = (i: number): number[] => [smp[i].x + smp[i].ux * hw * smp[i].k, TAR_Y, smp[i].z + smp[i].uz * hw * smp[i].k, hw * smp[i].k, hw * smp[i].k, fade[i], smp[i].s + off];
    const put = (v: number[]) => {
      pos.push(v[0], v[1], v[2]);
      road.push(v[3], v[4], v[5], v[6]);
    };
    for (let i = 0; i + 1 < smp.length; i++) {
      const l0 = left(i);
      const r0 = right(i);
      const r1 = right(i + 1);
      const l1 = left(i + 1);
      // the same two triangles as `Batch.quad(left, right, right', left')`
      put(l0);
      put(r0);
      put(r1);
      put(l0);
      put(r1);
      put(l1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("aRoad", new THREE.Float32BufferAttribute(road, 4));
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return g;
}

/** One piece of kerb: its two ends on the outer edge, which side of the street it is, and which street. */
export interface KerbSegment {
  street: string;
  side: 1 | -1;
  /** inner and outer edge at each end: [x, z] */
  a: [number, number];
  b: [number, number];
  /** the middle of the piece */
  x: number;
  z: number;
}

/** Where the kerb is: along the edge of every tar road, in one-metre pieces, except at the mouth of a side street, in a plaza, and out on the sand. */
export function kerbSegments(layout: TownLayout, streets: StreetIndex): KerbSegment[] {
  const out: KerbSegment[] = [];
  for (const st of layout.streets) {
    if (!isRoad(st)) continue;
    const hw = st.width / 2;
    const smp = roadSamples(st.pts, 1);
    const edge = (p: RoadSample, side: number, d: number): [number, number] => [p.x + p.ux * side * (hw * p.k + d), p.z + p.uz * side * (hw * p.k + d)];
    const keep = (x: number, z: number) => streets.clearance(x, z, st.id) >= KERB_STOP && !streets.inSquare(x, z, 0.5) && !(z > 60 && st.kind !== "promenade");
    for (const side of [1, -1] as const) {
      for (let i = 0; i + 1 < smp.length; i++) {
        const p = edge(smp[i], side, KERB_MID);
        const q = edge(smp[i + 1], side, KERB_MID);
        if (!keep(p[0], p[1]) || !keep(q[0], q[1])) continue;
        out.push({ street: st.id, side, a: p, b: q, x: (p[0] + q[0]) / 2, z: (p[1] + q[1]) / 2 });
      }
    }
  }
  return out;
}

/** The kerb as a mesh geometry: a pale strip along each kept piece, a little above the tar. Stone colour varies a little from piece to piece. */
export function kerbGeometry(layout: TownLayout, streets: StreetIndex): THREE.BufferGeometry {
  const b = new Batch();
  b.ao = 0;
  b.jitter = 0;
  for (const seg of kerbSegments(layout, streets)) {
    // the piece runs along the street; the strip is KERB_HALF either side of its line
    const dx = seg.b[0] - seg.a[0];
    const dz = seg.b[1] - seg.a[1];
    const l = Math.hypot(dx, dz) || 1;
    const nx = (-dz / l) * KERB_HALF;
    const nz = (dx / l) * KERB_HALF;
    const a0 = [seg.a[0] - nx, KERB_Y, seg.a[1] - nz];
    const a1 = [seg.a[0] + nx, KERB_Y, seg.a[1] + nz];
    const b0 = [seg.b[0] - nx, KERB_Y, seg.b[1] - nz];
    const b1 = [seg.b[0] + nx, KERB_Y, seg.b[1] + nz];
    // wound like the carriageway ribbon: the street's direction runs a to b on either side
    b.quad(a0, a1, b1, b0, tone(seg), 1);
  }
  return b.geometry();
}

function tone(seg: KerbSegment): string {
  // a handful of pale stones, picked by position so two builds agree
  const h = Math.abs(Math.sin(seg.x * 12.9898 + seg.z * 78.233) * 43758.5453) % 1;
  return h < 0.3 ? "#aaa496" : h < 0.8 ? "#bdb6a6" : "#c9c2b0";
}

