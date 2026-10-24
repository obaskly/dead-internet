import { PAVEMENT, type TownLayout } from "@/lib/town";
import { findPath, roadGraph, type RoadGraph } from "@/lib/townPath";

/**
 * How people get from one place to another: along the roads' own graph, on the right-hand pavement, round the corner of each junction,
 * and round the middle of a square rather than through the fountain. No THREE here, so it is easy to test.
 */

export interface Pt {
  x: number;
  z: number;
}

const unit = (dx: number, dz: number): Pt => {
  const l = Math.hypot(dx, dz) || 1;
  return { x: dx / l, z: dz / l };
};

export class Router {
  readonly graph: RoadGraph;
  private width = new Map<number, number>();
  private n: number;

  constructor(private layout: TownLayout) {
    this.n = layout.nodes.length;
    this.graph = roadGraph(layout.nodes, layout.edges);
    for (const [a, b, w] of layout.edges) {
      this.width.set(a * this.n + b, w);
      this.width.set(b * this.n + a, w);
    }
  }

  /** The node nearest a point. */
  nearest(x: number, z: number): number {
    let best = 0;
    let bd = Infinity;
    const nodes = this.layout.nodes;
    for (let i = 0; i < nodes.length; i++) {
      const d = (nodes[i][0] - x) ** 2 + (nodes[i][1] - z) ** 2;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    return best;
  }

  private half(a: number, b: number): number {
    return (this.width.get(a * this.n + b) ?? 7) / 2 + PAVEMENT * 0.5;
  }

  /** Walking points for a path of nodes, kept to the right-hand side of the road. */
  private pavement(ns: number[]): Pt[] {
    const nodes = this.layout.nodes;
    const out: Pt[] = [];
    for (let i = 0; i < ns.length; i++) {
      const [px, pz] = nodes[ns[i]];
      let ox = 0;
      let oz = 0;
      if (i === 0 || i === ns.length - 1) {
        const [ax, az] = nodes[ns[i === 0 ? 0 : i - 1]];
        const [bx, bz] = nodes[ns[i === 0 ? 1 : i]];
        const d = unit(bx - ax, bz - az);
        const o = this.half(ns[i === 0 ? 0 : i - 1], ns[i === 0 ? 1 : i]);
        ox = -d.z * o;
        oz = d.x * o;
      } else {
        const [ax, az] = nodes[ns[i - 1]];
        const [bx, bz] = nodes[ns[i + 1]];
        const d1 = unit(px - ax, pz - az);
        const d2 = unit(bx - px, bz - pz);
        const o1 = this.half(ns[i - 1], ns[i]);
        const o2 = this.half(ns[i], ns[i + 1]);
        const n1 = { x: -d1.z, z: d1.x };
        const n2 = { x: -d2.z, z: d2.x };
        // where the two offset lines meet; capped so a sharp corner can't throw the walker far out
        const k = Math.max(0.35, 1 + n1.x * n2.x + n1.z * n2.z);
        ox = (n1.x * o1 + n2.x * o2) / k;
        oz = (n1.z * o1 + n2.z * o2) / k;
        const cap = Math.max(o1, o2) * 2.2;
        const l = Math.hypot(ox, oz);
        if (l > cap) {
          ox *= cap / l;
          oz *= cap / l;
        }
      }
      out.push(this.clear(px + ox, pz + oz));
    }
    return out;
  }

  /** Keep a point out of the middle of a square, where the fountain, the statue or the bandstand stand. */
  clear(x: number, z: number): Pt {
    for (const q of this.layout.squares) {
      const keep = Math.max(3.8, q.r * 0.34);
      const dx = x - q.x;
      const dz = z - q.z;
      const d = Math.hypot(dx, dz);
      if (d < keep) {
        const s = d < 1e-3 ? { x: 1, z: 0 } : { x: dx / d, z: dz / d };
        return { x: q.x + s.x * keep, z: q.z + s.z * keep };
      }
    }
    return { x, z };
  }

  /**
   * The way from a spot to another. `fromNode` is the road node in front of where they are, if known (the door they just came out of);
   * `toNode` the one in front of where they are going. Always ends exactly at `to`.
   */
  route(from: Pt, fromNode: number | null, to: Pt, toNode: number): Pt[] {
    const a = fromNode ?? this.nearest(from.x, from.z);
    if (a === toNode || Math.hypot(from.x - to.x, from.z - to.z) < 6) return [to];
    let ns = findPath(this.graph, a, toNode);
    if (ns.length === 0) return [to];
    if (ns.length > 1 && fromNode == null) {
      // already some way along the first stretch? don't walk back to its start
      const [ax, az] = this.layout.nodes[ns[0]];
      const [bx, bz] = this.layout.nodes[ns[1]];
      const dx = bx - ax;
      const dz = bz - az;
      const l2 = dx * dx + dz * dz || 1;
      const t = ((from.x - ax) * dx + (from.z - az) * dz) / l2;
      if (t > 0.3) ns = ns.slice(1);
    }
    const pts = this.pavement(ns);
    // drop points that sit on top of each other
    const out: Pt[] = [];
    for (const p of pts) {
      const last = out[out.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.z - last.z) > 0.35) out.push(p);
    }
    out.push(to);
    return out;
  }
}
