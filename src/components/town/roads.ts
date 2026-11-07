import { PAVEMENT, type TownLayout, type TownStreet } from "@/lib/town";

/** Where the streets are, for the things that must stay off them (lamps, dashes, trees) and the things that follow them (lamps along a kerb). */

export function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

export function distToStreet(x: number, z: number, s: TownStreet): number {
  let best = Infinity;
  for (let i = 1; i < s.pts.length; i++) best = Math.min(best, distToSegment(x, z, s.pts[i - 1][0], s.pts[i - 1][1], s.pts[i][0], s.pts[i][1]));
  return best;
}

export class StreetIndex {
  constructor(private layout: TownLayout) {}

  /** Distance from a point to the middle of the nearest street other than `except`, minus that street's half width with its pavements. <0 means inside one. */
  clearance(x: number, z: number, except?: string): number {
    let best = Infinity;
    for (const s of this.layout.streets) {
      if (s.id === except) continue;
      best = Math.min(best, distToStreet(x, z, s) - (s.width / 2 + PAVEMENT));
    }
    return best;
  }

  /** Inside any plaza (with a margin)? */
  inSquare(x: number, z: number, margin = 0): boolean {
    for (const q of this.layout.squares) if (Math.hypot(x - q.x, z - q.z) < q.r + margin) return true;
    return false;
  }

  /** Inside a street, a pavement or a square? */
  onRoad(x: number, z: number, margin = 0): boolean {
    return this.clearance(x, z) < margin || this.inSquare(x, z, margin);
  }
}

export interface AlongPoint {
  x: number;
  z: number;
  /** direction of travel */
  dx: number;
  dz: number;
  /** the right-hand side normal: (-dz, dx) */
  nx: number;
  nz: number;
  /** distance from the start of the street */
  s: number;
}

/** Points every `step` along a polyline (the first at `offset`), with the direction at each. */
export function along(pts: [number, number][], step: number, offset = 0): AlongPoint[] {
  const out: AlongPoint[] = [];
  let carried = 0;
  let next = offset;
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1];
    const [bx, bz] = pts[i];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 1e-6) continue;
    const dx = (bx - ax) / len;
    const dz = (bz - az) / len;
    while (next <= carried + len) {
      const u = next - carried;
      out.push({ x: ax + dx * u, z: az + dz * u, dx, dz, nx: -dz, nz: dx, s: next });
      next += step;
    }
    carried += len;
  }
  return out;
}

export function polylineLength(pts: [number, number][]): number {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return l;
}

/** A street lamp: where its pole stands, and which way its arm reaches (over the road). */
export interface LampSpot {
  x: number;
  z: number;
  ax: number;
  az: number;
}

/** Metres between lamps along each kind of street (0 = none). */
export const LAMP_GAP: Record<string, number> = { ring: 24, avenue: 22, promenade: 20, street: 28, lane: 38, path: 0 };

/** Every street lamp in the town. Lamps alternate sides and keep out of junctions and squares; the scene draws them, the bus stops keep clear of them. */
export function lampSpots(layout: TownLayout, streets: StreetIndex): LampSpot[] {
  const out: LampSpot[] = [];
  for (const st of layout.streets) {
    const gap = LAMP_GAP[st.kind] ?? 0;
    if (gap <= 0) continue;
    const off = st.width / 2 + PAVEMENT * 0.3;
    along(st.pts, gap, gap / 2).forEach((p, i) => {
      if (streets.clearance(p.x, p.z, st.id) < 2.8 || streets.inSquare(p.x, p.z, 3)) return;
      const side = i % 2 ? 1 : -1;
      out.push({ x: p.x + p.nx * off * side, z: p.z + p.nz * off * side, ax: -p.nx * side, az: -p.nz * side });
    });
  }
  return out;
}

/** A zebra crossing: where it lies across a street, and which way that street runs there. */
export interface CrossingSpot {
  x: number;
  z: number;
  /** direction of the street at the crossing */
  dx: number;
  dz: number;
  nx: number;
  nz: number;
  /** half the width of the asphalt */
  half: number;
  street: string;
}

const CROSSING_KINDS = new Set(["avenue", "street", "promenade"]);

/** Zebra crossings: a few metres before and after every junction on the streets that carry traffic. Pure: same layout, same crossings. */
export function crossingSpots(layout: TownLayout, streets: StreetIndex): CrossingSpot[] {
  const out: CrossingSpot[] = [];
  for (const st of layout.streets) {
    if (!CROSSING_KINDS.has(st.kind) || polylineLength(st.pts) < 40) continue;
    const pts = along(st.pts, 1, 0);
    const inside = pts.map((p) => streets.clearance(p.x, p.z, st.id) < 0 || streets.inSquare(p.x, p.z, 1));
    const lead = 6 + st.width / 2;
    const want = new Set<number>();
    for (let i = 1; i < pts.length; i++) {
      if (!inside[i - 1] && inside[i] && i - lead >= 0) want.add(Math.round(i - lead));
      if (inside[i - 1] && !inside[i] && i + lead < pts.length) want.add(Math.round(i + lead));
    }
    for (const i of want) {
      const p = pts[i];
      if (inside[i] || streets.clearance(p.x, p.z, st.id) < 4 || streets.inSquare(p.x, p.z, 4)) continue;
      // keep clear of the bends: the street must run straight over the whole crossing
      const a = pts[Math.max(0, i - 3)];
      const b = pts[Math.min(pts.length - 1, i + 3)];
      if (Math.abs(a.dx * b.dz - a.dz * b.dx) > 0.05) continue;
      if (out.some((o) => Math.hypot(o.x - p.x, o.z - p.z) < 8)) continue;
      out.push({ x: p.x, z: p.z, dx: p.dx, dz: p.dz, nx: p.nx, nz: p.nz, half: st.width / 2, street: st.id });
    }
  }
  return out;
}
