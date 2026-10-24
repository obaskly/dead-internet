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
