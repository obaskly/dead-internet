import * as THREE from "three";

/**
 * Builds big meshes out of many small solids. Everything is one vertex-coloured triangle soup, so a whole district of houses, fences,
 * chimneys and window frames is a single draw call. Solids are drawn in a local frame (`frame`), so a house is written once, facing +z,
 * and stood anywhere. Faces are wound counter-clockwise seen from outside, so back-face culling and flat shading both work.
 *
 * Conventions: x east, z south, y up. A box is given by its centre on the ground (cx, cz), its base height y0 and its size.
 */

const colours = new Map<string, THREE.Color>();
export function colour(hex: string | THREE.Color): THREE.Color {
  if (typeof hex !== "string") return hex;
  let c = colours.get(hex);
  if (!c) colours.set(hex, (c = new THREE.Color(hex)));
  return c;
}

export type Col = string | THREE.Color;

/** A cheap deterministic generator, for the little differences between one house and the next. */
export function rng(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  let s = h >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

export function mix(a: Col, b: Col, t: number): THREE.Color {
  return colour(a).clone().lerp(colour(b), t);
}

export function shade(a: Col, k: number): THREE.Color {
  const c = colour(a).clone();
  c.r = Math.min(1, c.r * k);
  c.g = Math.min(1, c.g * k);
  c.b = Math.min(1, c.b * k);
  return c;
}

export interface BoxOpts {
  top?: Col;
  bottom?: boolean;
  /** leave these faces out (a wall that touches another) */
  skip?: ("front" | "back" | "left" | "right")[];
}

let ico: Float32Array | null = null;
function icoVerts(): Float32Array {
  if (!ico) ico = new Float32Array((new THREE.IcosahedronGeometry(1, 0).getAttribute("position") as THREE.BufferAttribute).array);
  return ico;
}

export class Batch {
  private p: number[] = [];
  private c: number[] = [];
  private stack: THREE.Matrix4[] = [];
  private m = new THREE.Matrix4();
  private e = this.m.elements;
  private r = rng("batch");
  /** how much the base of a wall is darkened (ambient occlusion by height, baked) */
  ao = 0.24;
  aoHeight = 2.4;
  /** a little brightness variation from face to face, so big flat walls are not dead */
  jitter = 0.035;

  /** number of triangles so far */
  get triangles() {
    return this.p.length / 9;
  }

  /** Draw things in a local frame: moved to (x, y, z), turned ry radians about Y, optionally scaled. */
  frame(x: number, y: number, z: number, ry: number, fn: () => void, sx = 1, sy = 1, sz = 1) {
    this.stack.push(this.m.clone());
    const t = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry), new THREE.Vector3(sx, sy, sz));
    this.m.multiply(t);
    fn();
    this.m.copy(this.stack.pop()!);
  }

  /** local to world */
  world(x: number, y: number, z: number): [number, number, number] {
    const e = this.e;
    return [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]];
  }

  /** the angle the local +z points at in the world, about Y */
  heading(): number {
    return Math.atan2(this.e[8], this.e[10]);
  }

  private vtx(x: number, y: number, z: number, c: THREE.Color, k: number) {
    const e = this.e;
    const wx = e[0] * x + e[4] * y + e[8] * z + e[12];
    const wy = e[1] * x + e[5] * y + e[9] * z + e[13];
    const wz = e[2] * x + e[6] * y + e[10] * z + e[14];
    this.p.push(wx, wy, wz);
    const a = this.ao > 0 ? 1 - this.ao * Math.max(0, 1 - wy / this.aoHeight) : 1;
    this.c.push(c.r * a * k, c.g * a * k, c.b * a * k);
  }

  tri(a: number[], b: number[], c: number[], col: Col, k = 1) {
    const cc = colour(col);
    this.vtx(a[0], a[1], a[2], cc, k);
    this.vtx(b[0], b[1], b[2], cc, k);
    this.vtx(c[0], c[1], c[2], cc, k);
  }

  quad(a: number[], b: number[], c: number[], d: number[], col: Col, k?: number) {
    const kk = k ?? 1 + (this.r() - 0.5) * 2 * this.jitter;
    this.tri(a, b, c, col, kk);
    this.tri(a, c, d, col, kk);
  }

  /** An upright box, no underside unless asked (it stands on something). */
  box(cx: number, y0: number, cz: number, w: number, h: number, d: number, col: Col, o: BoxOpts = {}) {
    const hx = w / 2;
    const hz = d / 2;
    const x0 = cx - hx;
    const x1 = cx + hx;
    const z0 = cz - hz;
    const z1 = cz + hz;
    const y1 = y0 + h;
    const skip = o.skip;
    if (!skip?.includes("front")) this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], col);
    if (!skip?.includes("back")) this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], col);
    if (!skip?.includes("right")) this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], col);
    if (!skip?.includes("left")) this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], col);
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], o.top ?? col);
    if (o.bottom) this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], col);
  }

  /** A box between two corners (x0..x1, z0..z1). */
  slab(x0: number, z0: number, x1: number, z1: number, y0: number, h: number, col: Col, o?: BoxOpts) {
    this.box((x0 + x1) / 2, y0, (z0 + z1) / 2, Math.abs(x1 - x0), h, Math.abs(z1 - z0), col, o);
  }

  /**
   * A tapered box: the base is (±hx, ±hz) at y0, the top (±tx, ±tz) at y0 + h. A pyramid when tx = tz = 0, a hip roof when one of them is
   * 0, a chimney pot or a pillar base otherwise.
   */
  frustum(cx: number, y0: number, cz: number, hx: number, hz: number, h: number, tx: number, tz: number, col: Col, cap?: Col) {
    const y1 = y0 + h;
    const f = (x: number, z: number) => [cx + x, 0, cz + z];
    const v = (p: number[], y: number) => [p[0], y, p[2]];
    const bfl = v(f(-hx, hz), y0);
    const bfr = v(f(hx, hz), y0);
    const bbr = v(f(hx, -hz), y0);
    const bbl = v(f(-hx, -hz), y0);
    const tfl = v(f(-tx, tz), y1);
    const tfr = v(f(tx, tz), y1);
    const tbr = v(f(tx, -tz), y1);
    const tbl = v(f(-tx, -tz), y1);
    this.quad(bfl, bfr, tfr, tfl, col);
    this.quad(bbr, bbl, tbl, tbr, col);
    this.quad(bfr, bbr, tbr, tfr, col);
    this.quad(bbl, bfl, tfl, tbl, col);
    if (tx > 0 && tz > 0) this.quad(tfl, tfr, tbr, tbl, cap ?? col);
  }

  /**
   * A gable roof over a w x d plan, ridge along x (turn the frame for the other way). `over` is how far the roof hangs past the walls,
   * `slope` colours the two roof faces, `end` the triangles at either end.
   */
  gable(cx: number, y0: number, cz: number, w: number, d: number, h: number, slope: Col, end: Col, over = 0.25, overEnd = 0.12) {
    const hx = w / 2 + overEnd;
    const hd = d / 2 + over;
    const x0 = cx - hx;
    const x1 = cx + hx;
    const y1 = y0 + h;
    // y0 is the top of the walls; the roof carries on down past them at the same slope
    const ye = y0 - (h * over) / (d / 2);
    this.quad([x0, ye, cz + hd], [x1, ye, cz + hd], [x1, y1, cz], [x0, y1, cz], slope);
    this.quad([x1, ye, cz - hd], [x0, ye, cz - hd], [x0, y1, cz], [x1, y1, cz], slope);
    // the underside of the overhang, seen from a low camera
    if (over > 0.01) {
      this.quad([x0, ye, cz + hd], [x0, y0, cz + d / 2], [x1, y0, cz + d / 2], [x1, ye, cz + hd], shade(slope, 0.55));
      this.quad([x1, ye, cz - hd], [x1, y0, cz - d / 2], [x0, y0, cz - d / 2], [x0, ye, cz - hd], shade(slope, 0.55));
    }
    const e = (x: number, flip: boolean) => {
      const a = [x, y0, cz + d / 2];
      const b = [x, y0, cz - d / 2];
      const t = [x, y1, cz];
      if (flip) this.tri(b, a, t, end);
      else this.tri(a, b, t, end);
    };
    e(cx + w / 2, false);
    e(cx - w / 2, true);
  }

  /** A cylinder, or a cone when r1 = 0. */
  cyl(cx: number, y0: number, cz: number, r0: number, r1: number, h: number, seg: number, col: Col, cap = true) {
    const y1 = y0 + h;
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2;
      const a1 = ((i + 1) / seg) * Math.PI * 2;
      const b0 = [cx + Math.cos(a0) * r0, y0, cz + Math.sin(a0) * r0];
      const b1 = [cx + Math.cos(a1) * r0, y0, cz + Math.sin(a1) * r0];
      const t0 = [cx + Math.cos(a0) * r1, y1, cz + Math.sin(a0) * r1];
      const t1 = [cx + Math.cos(a1) * r1, y1, cz + Math.sin(a1) * r1];
      const k = 1 + (this.r() - 0.5) * 2 * this.jitter;
      if (r1 > 0) {
        this.tri(b1, b0, t0, col, k);
        this.tri(b1, t0, t1, col, k);
      } else this.tri(b1, b0, t0, col, k);
      if (cap && r1 > 0) this.tri([cx, y1, cz], t1, t0, col);
    }
  }

  /** A low-poly ball (an icosahedron), squashed to rx, ry, rz. */
  ball(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, col: Col, spin = 0) {
    const v = icoVerts();
    const cs = Math.cos(spin);
    const sn = Math.sin(spin);
    const cc = colour(col);
    for (let i = 0; i < v.length; i += 9) {
      const k = 1 + (this.r() - 0.5) * 2 * this.jitter * 2;
      for (let j = 0; j < 9; j += 3) {
        const x = v[i + j] * rx;
        const z = v[i + j + 2] * rz;
        this.vtx(cx + x * cs - z * sn, cy + v[i + j + 1] * ry, cz + x * sn + z * cs, cc, k);
      }
    }
  }

  /** A flat disc facing up. */
  disc(cx: number, y: number, cz: number, r: number, seg: number, col: Col, rz = r) {
    const cc = colour(col);
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2;
      const a1 = ((i + 1) / seg) * Math.PI * 2;
      this.tri([cx, y, cz], [cx + Math.cos(a1) * r, y, cz + Math.sin(a1) * rz], [cx + Math.cos(a0) * r, y, cz + Math.sin(a0) * rz], cc, 1);
    }
  }

  /** A flat ring facing up. */
  annulus(cx: number, y: number, cz: number, r0: number, r1: number, seg: number, col: Col) {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2;
      const a1 = ((i + 1) / seg) * Math.PI * 2;
      const c0 = Math.cos(a0);
      const s0 = Math.sin(a0);
      const c1 = Math.cos(a1);
      const s1 = Math.sin(a1);
      this.quad([cx + c0 * r1, y, cz + s0 * r1], [cx + c1 * r1, y, cz + s1 * r1], [cx + c1 * r0, y, cz + s1 * r0], [cx + c0 * r0, y, cz + s0 * r0], col, 1);
    }
  }

  /** A strip along a polyline, `hw` either side of it, lying at height y facing up. Closed when the first and last points are the same. */
  ribbon(pts: [number, number][], hw: number, y: number, col: Col, y1 = y) {
    const n = pts.length;
    if (n < 2) return;
    const closed = n > 2 && Math.hypot(pts[0][0] - pts[n - 1][0], pts[0][1] - pts[n - 1][1]) < 0.01;
    const m = closed ? n - 1 : n;
    const dir: [number, number][] = [];
    for (let i = 0; i < (closed ? m : n - 1); i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n === 0 && closed ? 0 : i + 1];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      dir.push([(b[0] - a[0]) / l, (b[1] - a[1]) / l]);
    }
    const left: number[][] = [];
    const right: number[][] = [];
    for (let i = 0; i < m; i++) {
      // the last point of an open line has no segment of its own: it keeps the heading of the one that ends there
      const dn = dir[Math.min(i, dir.length - 1)];
      const dp = closed ? dir[(i + m - 1) % m] : i > 0 ? dir[i - 1] : dn;
      // right-hand normals (x east, z south): (-dz, dx)
      const nx = -dn[1] - dp[1];
      const nz = dn[0] + dp[0];
      const nl = Math.hypot(nx, nz) || 1;
      const ux = nx / nl;
      const uz = nz / nl;
      const k = Math.min(2.6, 1 / Math.max(0.35, ux * -dn[1] + uz * dn[0]));
      const yy = y + ((y1 - y) * i) / Math.max(1, m - 1);
      right.push([pts[i][0] + ux * hw * k, yy, pts[i][1] + uz * hw * k]);
      left.push([pts[i][0] - ux * hw * k, yy, pts[i][1] - uz * hw * k]);
    }
    const last = closed ? m : m - 1;
    for (let i = 0; i < last; i++) {
      const j = (i + 1) % m;
      this.quad(left[i], right[i], right[j], left[j], col, 1);
    }
  }

  /** A strip of ground between two edges of a polygon is not needed: a flat quad facing up from four corner points. */
  floor(a: [number, number], b: [number, number], c: [number, number], d: [number, number], y: number, col: Col) {
    this.quad([a[0], y, a[1]], [b[0], y, b[1]], [c[0], y, c[1]], [d[0], y, d[1]], col, 1);
  }

  get empty() {
    return this.p.length === 0;
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.c, 3));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}
