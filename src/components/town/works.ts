import * as THREE from "three";
import { type TownHome, type TownLayout, type TownMarks, type TownPlace, type TownWork } from "@/lib/town";
import { Batch, colour, rng, shade, type Col } from "./batch";
import type { DoorRec, SignRec, WinRec } from "./facade";
import type { Surface } from "./ground";
import { U, patch, solid } from "./materials";
import type { Props } from "./props";
import { buildSigns, type SignSet } from "./signs";
import { TAR_Y } from "./surfaces";
import { fallDirection, tapeCorners, frontSpot, holeOf, inRoadWorks, local, roadFrame, roadPlan, scaffoldPlan, toLetSpot, toLocal, type P2, type Spot } from "./worksPlan";

/**
 * The town being worked on, and what it shows of it afterwards. A dug-up road (barriers, cones, the hole, a machine, amber lamps that
 * blink at night, a board at each end), a shop shut with paper over its windows and a notice by the door, scaffolding up a house, a tree
 * down with tape round it, and later the new black tarmac, a stump, a letting board, bunting for a wedding, a wreath for a funeral, a
 * chalkboard when the bread has gone. All of it comes from the lists the server sends with every refresh (`/api/town` works and marks)
 * and is rebuilt only when they change: one merged mesh, one mesh of lamps, one of lettering, one of new tarmac.
 */

const RED = "#c8202a";
const WHITE = "#f1eee6";
const BLACK = "#22242a";
const CONE = "#f0641e";
const EARTH = "#5a4130";
const EARTH_DARK = "#33251b";
const PAPER = "#ebe4d2";
const STEEL = "#9aa0a6";
const PLANK = "#b48a52";
const YELLOW = "#e8b21f";
/** Entrances with something built out over them (the chapel's porch, the hotel's canopy): where bunting hangs, in front of the door. */
const ENTRANCES: Record<string, { out: number; span: number; y: number }> = {
  chapel: { out: 1.15, span: 1.2, y: 3.25 },
  hotel: { out: 2.3, span: 3.1, y: 3.02 },
};

/** How far in front of a window pane its covering stands: clear of the shelves of a window display. */
const PAPER_OUT = 0.25;

type V3 = [number, number, number];

/** A box between two points (its long axis from p to q), `hw` either side across and `hh` up and down. */
function beam(b: Batch, p: V3, q: V3, hw: number, hh: number, col: Col) {
  const d = new THREE.Vector3(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
  const len = d.length();
  if (len < 1e-4) return;
  d.divideScalar(len);
  const side = Math.abs(d.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3().crossVectors(d, new THREE.Vector3(0, 1, 0)).normalize();
  const up = new THREE.Vector3().crossVectors(side, d).normalize();
  const c = (o: V3, s: number, u: number): number[] => [o[0] + side.x * hw * s + up.x * hh * u, o[1] + side.y * hw * s + up.y * hh * u, o[2] + side.z * hw * s + up.z * hh * u];
  const a = [c(p, -1, -1), c(p, 1, -1), c(p, 1, 1), c(p, -1, 1)];
  const e = [c(q, -1, -1), c(q, 1, -1), c(q, 1, 1), c(q, -1, 1)];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    b.quad(a[i], a[j], e[j], e[i], col);
  }
  b.quad(a[3], a[2], a[1], a[0], col);
  b.quad(e[0], e[1], e[2], e[3], col);
}

/** A round log between two points, tapering from r0 to r1. */
function log(b: Batch, p: V3, q: V3, r0: number, r1: number, seg: number, col: Col, end?: Col) {
  const d = new THREE.Vector3(q[0] - p[0], q[1] - p[1], q[2] - p[2]).normalize();
  const side = Math.abs(d.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3().crossVectors(d, new THREE.Vector3(0, 1, 0)).normalize();
  const up = new THREE.Vector3().crossVectors(side, d).normalize();
  const ring = (o: V3, r: number) =>
    Array.from({ length: seg }, (_, i) => {
      const a = (i / seg) * Math.PI * 2;
      const cs = Math.cos(a) * r;
      const sn = Math.sin(a) * r;
      return [o[0] + side.x * cs + up.x * sn, o[1] + side.y * cs + up.y * sn, o[2] + side.z * cs + up.z * sn];
    });
  const A = ring(p, r0);
  const B = ring(q, r1);
  for (let i = 0; i < seg; i++) {
    const j = (i + 1) % seg;
    b.quad(A[i], A[j], B[j], B[i], col);
  }
  for (let i = 1; i + 1 < seg; i++) {
    b.tri(A[0], A[i + 1], A[i], end ?? col);
    if (r1 > 0.01) b.tri(B[0], B[i], B[i + 1], end ?? col);
  }
}

/** A striped rail between two ground points at height y (red and white, `seg` long each). */
function striped(b: Batch, x0: number, z0: number, x1: number, z1: number, y: number, hh: number, hw: number, seg = 0.42, a: Col = RED, c: Col = WHITE) {
  const len = Math.hypot(x1 - x0, z1 - z0);
  const n = Math.max(1, Math.round(len / seg));
  for (let i = 0; i < n; i++) {
    const t0 = i / n;
    const t1 = (i + 1) / n;
    beam(b, [x0 + (x1 - x0) * t0, y, z0 + (z1 - z0) * t0], [x0 + (x1 - x0) * t1, y, z0 + (z1 - z0) * t1], hw, hh, i % 2 ? c : a);
  }
}

/** A board on two legs (and a strut behind, like an easel), facing `rot`. Returns the lettering for its face. */
function easel(b: Batch, s: Spot, y0: number, w: number, h: number, bottom: number, board: Col, text: string, fg: string, bg: string | null, serif = false): SignRec {
  b.frame(s.x, y0, s.z, s.rot, () => {
    for (const sx of [-1, 1]) b.box(sx * (w / 2 - 0.06), 0, 0, 0.05, bottom + h + 0.05, 0.05, "#5a4632");
    beam(b, [0, bottom + h * 0.8, -0.02], [0, 0, -0.45], 0.025, 0.025, "#5a4632");
    b.box(0, bottom, 0, w, h, 0.05, board);
  });
  const [x, z] = local(s, 0, 0.032);
  return { x, y: y0 + bottom + h / 2, z, rot: s.rot, w: w * 0.9, h: h * 0.84, text, fg, bg, lit: false, serif };
}

const isStr = (v: unknown): v is string => typeof v === "string";
const isPt = (v: unknown): v is P2 => Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number" && Number.isFinite(n));

/** The words of a long notice, one clause a line. */
const lines = (text: string) => text.split(/\s*·\s*/).filter(Boolean).join("\n");

export class Works {
  readonly group = new THREE.Group();
  private mat = solid();
  private lampMat: THREE.MeshStandardMaterial;
  private patchMat: THREE.MeshStandardMaterial;
  private lampGeo = new THREE.BoxGeometry(0.14, 0.12, 0.14);
  private mesh: THREE.Mesh | null = null;
  private lamps: THREE.InstancedMesh | null = null;
  private patches: THREE.Mesh | null = null;
  private signs: SignSet | null = null;
  private key = "";
  private places: Map<string, TownPlace>;
  private homes: Map<string, TownHome>;
  private counts = { works: 0, marks: 0, triangles: 0 };

  constructor(
    private layout: TownLayout,
    private surface: Surface,
    private building: { wins: readonly WinRec[]; doors: readonly DoorRec[] },
    private props: Pick<Props, "treeLook" | "hideTrees" | "hideParked">,
  ) {
    this.group.name = "works";
    this.places = new Map(layout.places.map((p) => [p.id, p]));
    this.homes = new Map(layout.homes.map((h) => [h.owner, h]));
    this.mat.side = THREE.DoubleSide;
    // amber lamps on the barriers: dark by day, blinking at night, each a little out of step with the next
    this.lampMat = patch(new THREE.MeshStandardMaterial({ color: "#ffad2e", roughness: 0.4, emissive: "#ffffff", emissiveIntensity: 0 }), {
      key: "town-works-lamp",
      uniforms: { uLamp: U.lamp, uTime: U.time },
      vertexHead: "varying float vPh;",
      vertex: "#ifdef USE_INSTANCING\n vPh = fract(instanceMatrix[3][0] * 0.371 + instanceMatrix[3][2] * 0.213);\n#else\n vPh = 0.0;\n#endif",
      fragHead: "uniform float uLamp; uniform float uTime; varying float vPh;",
      fragEmissive: "float on = step(0.5, fract(uTime * 0.9 + vPh)); totalEmissiveRadiance = diffuseColor.rgb * (0.06 + on * 3.6 * smoothstep(0.12, 0.6, uLamp));",
    });
    // new tarmac: near black, a little glossy, fading into the old road as the months go by (alpha per corner)
    this.patchMat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, depthWrite: false, roughness: 0.62, metalness: 0, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  }

  /** What is on now and what it left; cheap to call on every refresh (nothing is rebuilt unless the lists changed). */
  set(works: readonly TownWork[], marks: TownMarks) {
    const key = JSON.stringify([works.map((w) => [w.id, w.kind, w.a, w.b, w.width, w.place, w.owner, w.tree, w.sign]), marks]);
    if (key === this.key) return;
    this.key = key;
    this.clear();

    const b = new Batch();
    b.ao = 0.1;
    const g = new Batch();
    g.ao = 0;
    g.jitter = 0;
    const lamps: V3[] = [];
    const signs: SignRec[] = [];
    const patchQuads: { pts: P2[]; alpha: number }[] = [];
    const hidden = new Set<number>();
    const dug: { a: P2; b: P2; width: number }[] = [];
    let n = 0;

    for (const w of works) {
      if (w.kind === "road" && isPt(w.a) && isPt(w.b) && typeof w.width === "number" && w.width > 2) {
        this.road(b, w.a, w.b, w.width, isStr(w.sign) && w.sign ? w.sign : "ROAD CLOSED", lamps, signs);
        dug.push({ a: w.a, b: w.b, width: w.width });
        n++;
      } else if ((w.kind === "refit" || w.kind === "closed") && w.place && this.places.has(w.place)) {
        this.shut(b, this.places.get(w.place)!, w.kind, w.sign || "CLOSED", signs);
        n++;
      } else if (w.kind === "scaffold" && w.owner && this.homes.has(w.owner)) {
        this.scaffold(b, this.homes.get(w.owner)!);
        n++;
      } else if (w.kind === "fallen" && typeof w.tree === "number" && this.layout.trees[w.tree]) {
        this.fallen(b, w.tree);
        hidden.add(w.tree);
        n++;
      }
    }

    for (const p of marks.patches ?? []) {
      if (!Array.isArray(p) || p.length < 6 || !p.every((v) => typeof v === "number" && Number.isFinite(v))) continue;
      const [ax, az, bx, bz, width, days] = p;
      const alpha = 0.78 * Math.pow(Math.max(0, 1 - days / 120), 1.3);
      if (alpha < 0.02 || width <= 2) continue;
      patchQuads.push({ pts: holeOf(roadFrame([ax, az], [bx, bz], width)).map(([x, z]) => [x, z] as P2), alpha });
    }
    for (const i of marks.stumps ?? []) {
      if (typeof i !== "number" || !this.layout.trees[i] || hidden.has(i)) continue;
      this.stump(b, i);
      hidden.add(i);
    }
    for (const o of marks.toLet ?? []) {
      const h = this.homes.get(o);
      if (!h) continue;
      const s = toLetSpot(h);
      signs.push(easel(b, s, this.surface(s.x, s.z), 0.86, 0.56, 0.95, WHITE, "TO LET", "#b3121b", null));
    }
    for (const d of marks.dressed ?? []) {
      const p = this.places.get(d.place);
      if (!p) continue;
      if (d.kind === "wedding") this.wedding(b, p);
      else if (d.kind === "funeral") this.funeral(b, p);
      else if (d.kind === "soldout") this.soldOut(b, p, signs);
      else if (d.kind === "reopened") this.reopened(b, p, signs);
    }

    this.props.hideTrees(hidden);
    this.props.hideParked((x, z) => dug.some((d) => inRoadWorks(d.a, d.b, d.width, x, z)));

    if (!b.empty) {
      const geo = b.geometry();
      this.mesh = new THREE.Mesh(geo, this.mat);
      this.mesh.name = "works";
      this.mesh.castShadow = true;
      this.mesh.receiveShadow = true;
      this.group.add(this.mesh);
    }
    if (lamps.length) {
      const m = new THREE.InstancedMesh(this.lampGeo, this.lampMat, lamps.length);
      const mtx = new THREE.Matrix4();
      lamps.forEach(([x, y, z], i) => m.setMatrixAt(i, mtx.makeTranslation(x, y, z)));
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
      m.name = "works:lamps";
      this.lamps = m;
      this.group.add(m);
    }
    if (patchQuads.length) {
      const pos: number[] = [];
      const col: number[] = [];
      const c = colour("#1d1f22");
      for (const q of patchQuads) {
        const [p0, p1, p2, p3] = q.pts;
        for (const p of [p0, p1, p2, p0, p2, p3]) {
          pos.push(p[0], this.surface(p[0], p[1]) + TAR_Y + 0.004, p[1]);
          col.push(c.r, c.g, c.b, q.alpha);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 4));
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
      this.patches = new THREE.Mesh(geo, this.patchMat);
      this.patches.name = "works:tarmac";
      this.patches.receiveShadow = true;
      this.patches.renderOrder = 2;
      this.group.add(this.patches);
    }
    if (signs.length) {
      this.signs = buildSigns(signs);
      if (this.signs) {
        this.signs.mesh.name = "works:signs";
        this.group.add(this.signs.mesh);
      }
    }
    this.counts = { works: n, marks: (marks.patches?.length ?? 0) + (marks.stumps?.length ?? 0) + (marks.toLet?.length ?? 0) + (marks.dressed?.length ?? 0), triangles: b.triangles };
  }

  stats() {
    return { ...this.counts, meshes: this.group.children.length };
  }

  // ------------------------------------------------------------------------------------------------------------------ a dug-up road

  private road(b: Batch, a: P2, z: P2, width: number, text: string, lamps: V3[], signs: SignRec[]) {
    const plan = roadPlan(a, z, width);
    const f = plan.frame;
    const y = this.surface(f.cx, f.cz) + TAR_Y;
    const r = rng(`works:${a[0]}:${a[1]}`);
    const along = Math.atan2(f.dx, f.dz);

    // the hole: broken edges of the old tar, the earth, a trench in it with a pipe at the bottom
    const [h0, h1, h2, h3] = plan.hole;
    const hx = (h0[0] + h2[0]) / 2;
    const hz = (h0[1] + h2[1]) / 2;
    const hl = Math.hypot(h1[0] - h0[0], h1[1] - h0[1]);
    const hw = Math.hypot(h3[0] - h0[0], h3[1] - h0[1]);
    b.frame(hx, y, hz, along, () => {
      b.box(0, 0, 0, hw, 0.035, hl, EARTH);
      b.box(0, 0.035, 0, hw * 0.62, 0.012, hl * 0.86, EARTH_DARK);
      for (const s of [-1, 1]) {
        b.box(s * (hw / 2 + 0.06), 0, 0, 0.14, 0.05, hl + 0.2, "#3b3d40");
        b.box(0, 0, s * (hl / 2 + 0.06), hw + 0.26, 0.05, 0.14, "#3b3d40");
      }
      // the pipe they are after, and a few lumps of broken tar
      log(b, [hw * 0.08, 0.07, -hl * 0.4], [hw * 0.08, 0.07, hl * 0.4], 0.1, 0.1, 7, r() < 0.5 ? "#3d6fb0" : "#d8a21c");
      for (let i = 0; i < 6; i++) b.box((r() - 0.5) * hw * 0.8, 0.035, (r() - 0.5) * hl * 0.9, 0.18 + r() * 0.2, 0.06, 0.14 + r() * 0.2, r() < 0.5 ? "#2e3033" : "#6b6258");
    });
    // the dug earth in heaps beside it
    for (const s of plan.spoil) {
      b.ball(s.x, y, s.z, s.r, s.r * 0.6, s.r * 1.15, r() < 0.5 ? EARTH : shade(EARTH, 1.15), along);
      b.ball(s.x + (r() - 0.5) * 0.3, y + s.r * 0.2, s.z + (r() - 0.5) * 0.3, s.r * 0.55, s.r * 0.45, s.r * 0.6, shade(EARTH, 0.9), along);
    }

    // barriers: units of about two metres, feet across, two striped boards, a lamp on every corner
    for (const [x0, z0, x1, z1] of plan.barriers) {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const units = Math.max(1, Math.round(len / 2));
      const dx = (x1 - x0) / len;
      const dz = (z1 - z0) / len;
      for (let i = 0; i <= units; i++) {
        const t = (i / units) * len;
        const px = x0 + dx * t;
        const pz = z0 + dz * t;
        b.frame(px, y, pz, Math.atan2(dx, dz), () => {
          b.box(0, 0, 0, 0.5, 0.07, 0.12, BLACK);
          b.box(0, 0.07, 0, 0.05, 0.98, 0.05, BLACK);
        });
      }
      striped(b, x0, z0, x1, z1, y + 0.98, 0.075, 0.025);
      striped(b, x0, z0, x1, z1, y + 0.42, 0.06, 0.025, 0.42, WHITE, RED);
    }
    for (const [lx, lz] of plan.lamps) {
      b.box(lx, y + 1.055, lz, 0.1, 0.05, 0.1, BLACK);
      lamps.push([lx, y + 1.16, lz]);
    }

    // cones
    for (const [cx, cz] of plan.cones) {
      b.box(cx, y, cz, 0.36, 0.04, 0.36, BLACK);
      b.cyl(cx, y + 0.04, cz, 0.15, 0.03, 0.62, 8, CONE);
      b.cyl(cx, y + 0.3, cz, 0.1, 0.088, 0.1, 8, WHITE, false);
    }

    // a "road closed" board at each end, on two legs, facing whoever drives up to it
    for (const s of plan.boards) {
      b.frame(s.x, y, s.z, s.rot, () => {
        for (const sx of [-0.6, 0.6]) {
          b.box(sx, 0, 0, 0.05, 1.5, 0.05, BLACK);
          b.box(sx, 0, 0, 0.12, 0.05, 0.5, BLACK);
        }
        b.box(0, 0.95, 0, 1.46, 0.58, 0.04, RED);
      });
      const [sx, sz] = local(s, 0, 0.028);
      signs.push({ x: sx, y: y + 1.24, z: sz, rot: s.rot, w: 1.34, h: 0.48, text, fg: "#b3121b", bg: WHITE, lit: false, serif: false });
    }

    // the machine
    const m = plan.machine;
    b.frame(m.x, y, m.z, m.rot, () => (m.kind === "digger" ? this.digger(b) : this.compactor(b)));
    const gen = plan.generator;
    b.frame(gen.x, y, gen.z, gen.rot, () => {
      b.box(0, 0, 0, 0.62, 0.08, 0.9, "#3a3d41");
      b.box(0, 0.08, 0, 0.55, 0.5, 0.82, "#3f7a4f");
      b.box(0, 0.58, 0, 0.5, 0.04, 0.6, shade("#3f7a4f", 0.8));
      b.cyl(0.12, 0.62, 0.25, 0.035, 0.035, 0.16, 5, BLACK);
      for (const sx of [-1, 1]) b.box(sx * 0.29, 0.1, 0, 0.03, 0.5, 0.86, STEEL);
    });
  }

  /** A small tracked digger, facing +z, its arm reaching out over the hole. */
  private digger(b: Batch) {
    for (const sx of [-1, 1]) {
      b.box(sx * 0.52, 0, 0, 0.3, 0.36, 1.55, "#2a2b2e");
      b.box(sx * 0.52, 0.1, 0, 0.32, 0.16, 1.2, "#3d3f43");
    }
    b.box(0, 0.36, 0, 0.7, 0.12, 0.7, "#2a2b2e");
    b.box(0, 0.48, -0.1, 1.15, 0.5, 1.15, YELLOW);
    b.box(0, 0.48, -0.72, 1.1, 0.42, 0.2, shade(YELLOW, 0.8));
    // the cab: a frame of posts round dark glass, and a roof
    b.box(-0.22, 0.98, -0.2, 0.62, 0.84, 0.7, "#26333d");
    for (const sx of [-0.52, 0.08]) for (const sz of [-0.54, 0.14]) b.box(sx, 0.98, sz, 0.05, 0.86, 0.05, YELLOW);
    b.box(-0.22, 1.82, -0.2, 0.72, 0.06, 0.8, YELLOW);
    // boom, dipper and the digging scoop
    const x = 0.3;
    beam(b, [x, 0.85, 0.35], [x, 1.75, 1.25], 0.09, 0.11, YELLOW);
    beam(b, [x, 1.75, 1.25], [x, 0.55, 2.0], 0.07, 0.09, YELLOW);
    beam(b, [x, 0.95, 0.45], [x, 1.5, 1.05], 0.04, 0.04, STEEL);
    b.frame(x, 0.18, 2.05, 0, () => {
      b.box(0, 0, 0, 0.5, 0.4, 0.34, "#2a2b2e");
      b.box(0, 0, 0.19, 0.5, 0.06, 0.06, STEEL);
    });
    // a blade at the front of the tracks
    b.box(0, 0.05, 0.9, 1.3, 0.3, 0.08, YELLOW);
  }

  /** A plate compactor, its handle back towards whoever pushes it. */
  private compactor(b: Batch) {
    b.box(0, 0, 0, 0.5, 0.07, 0.62, "#3a3d41");
    b.box(0, 0.07, 0.05, 0.36, 0.3, 0.34, "#c9402e");
    b.box(0, 0.37, 0.05, 0.28, 0.08, 0.22, BLACK);
    beam(b, [-0.14, 0.3, -0.12], [-0.14, 0.92, -0.62], 0.02, 0.02, BLACK);
    beam(b, [0.14, 0.3, -0.12], [0.14, 0.92, -0.62], 0.02, 0.02, BLACK);
    beam(b, [-0.2, 0.92, -0.62], [0.2, 0.92, -0.62], 0.025, 0.025, BLACK);
  }

  // ------------------------------------------------------------------------------------------------------------------ a shut shop

  /** The panes on the ground floor of a place's front, and its front door (from what the buildings recorded). */
  private front(p: TownPlace): { wins: WinRec[]; door: DoorRec | null } {
    const facing = (rot: number) => Math.abs(Math.atan2(Math.sin(rot - p.rot), Math.cos(rot - p.rot))) < 0.3;
    const wins = this.building.wins.filter((w) => w.owner === p.id && w.floor === 0 && facing(w.rot));
    const door = this.building.doors.find((d) => d.owner === p.id && facing(d.rot)) ?? null;
    return { wins, door };
  }

  /** The widest pane of a place's front, in its own frame: [left edge, right edge, bottom, top, depth]. */
  private mainWindow(p: TownPlace): { x0: number; x1: number; y0: number; y1: number; z: number } | null {
    const { wins } = this.front(p);
    const w = wins.slice().sort((a, c) => c.w * c.h - a.w * a.h)[0];
    if (!w) return null;
    const [lx, lz] = toLocal(p, w.x, w.z);
    return { x0: lx - w.w / 2, x1: lx + w.w / 2, y0: w.y - w.h / 2, y1: w.y + w.h / 2, z: lz };
  }

  private shut(b: Batch, p: TownPlace, kind: "refit" | "closed", text: string, signs: SignRec[]) {
    const { wins } = this.front(p);
    const r = rng(`shut:${p.id}`);
    // every ground-floor pane covered with pale sheets, taped at the corners: nothing of the shop shows through and no light gets out. They
    // stand just proud of the window, in front of the window display (which the shop front draws a little out from the glass)
    for (const w of wins) {
      b.frame(w.x, w.y, w.z, w.rot, () => {
        const z = PAPER_OUT;
        b.box(0, -w.h / 2 - 0.05, z, w.w + 0.12, w.h + 0.1, 0.03, kind === "refit" ? PAPER : shade(PAPER, 0.94));
        // the seam between two sheets
        if (w.w > 1.4) b.box(0, -w.h / 2 - 0.05, z + 0.017, 0.02, w.h + 0.1, 0.005, shade(PAPER, 0.85));
        for (const [tx, ty] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) b.box(tx * (w.w / 2 - 0.06), ty * (w.h / 2 - 0.02) - 0.025, z + 0.017, 0.22, 0.05, 0.006, "#d9c99a");
        // the odd strip of paper gone crooked
        if (r() < 0.6) beam(b, [-w.w * 0.3, -w.h * 0.1, z + 0.018], [w.w * 0.1, w.h * 0.25, z + 0.018], 0.06, 0.003, shade(PAPER, 1.06));
      });
    }
    const mw = this.mainWindow(p);
    const lx = mw ? Math.min(mw.x1 - 0.55, mw.x0 + 0.7) : 0.9;
    const s = frontSpot(p, lx, 0.95);
    signs.push(easel(b, s, this.surface(s.x, s.z), 0.82, 0.66, 0.5, WHITE, lines(text), "#2b2f36", null));
  }

  // ------------------------------------------------------------------------------------------------------------------ scaffolding

  private scaffold(b: Batch, h: TownHome) {
    const s = scaffoldPlan(h);
    const r = rng(`scaffold:${h.owner}`);
    const y0 = this.surface(h.x, h.z);
    const pole = (x: number, z: number, ya: number, yb: number) => b.box(x, ya, z, 0.06, yb - ya, 0.06, STEEL);
    b.frame(s.x, y0, s.z, s.rot, () => {
      s.runs.forEach(([x0, x1], ri) => {
        const xs = s.standards[ri];
        for (const x of xs) {
          for (const z of [s.zin, s.zout]) {
            b.box(x, 0, z, 0.16, 0.03, 0.16, "#6b5d49");
            pole(x, z, 0.03, s.top);
          }
        }
        for (const ly of s.lifts) {
          // ledgers along the front, transoms back to the wall, three planks and a toe board, rails on the outside
          for (const z of [s.zin, s.zout]) b.box((x0 + x1) / 2, ly - 0.05, z, x1 - x0 + 0.1, 0.05, 0.05, STEEL);
          for (const x of xs) b.box(x, ly - 0.05, (s.zin + s.zout) / 2, 0.05, 0.05, s.zout - s.zin + 0.12, STEEL);
          const dz = (s.zout - s.zin) / 3;
          for (let k = 0; k < 3; k++) b.box((x0 + x1) / 2, ly, s.zin + dz * (k + 0.5), x1 - x0 - 0.04, 0.045, dz - 0.03, shade(PLANK, 0.85 + r() * 0.25));
          b.box((x0 + x1) / 2, ly, s.zout - 0.02, x1 - x0, 0.16, 0.025, shade(PLANK, 0.8));
          for (const dy of [0.5, 1.0]) b.box((x0 + x1) / 2, ly + dy, s.zout, x1 - x0 + 0.1, 0.045, 0.045, STEEL);
          // something left on the boards: a paint tin or a pail
          if (r() < 0.7) b.cyl(x0 + 0.4 + r() * (x1 - x0 - 0.8), ly + 0.045, s.zin + dz * 1.5, 0.11, 0.11, 0.2, 8, r() < 0.5 ? "#dcd8cc" : "#4f6f8f");
        }
        // diagonal braces on the outside face
        for (let i = 0; i + 1 < xs.length; i += 2) beam(b, [xs[i], 0.15, s.zout + 0.05], [xs[i + 1], Math.min(s.top - 0.2, s.lifts[0] + 2.0), s.zout + 0.05], 0.02, 0.02, STEEL);
      });
      // a ladder up to the first boards, at the end away from the door
      const [lx0, lx1] = s.runs[s.runs.length - 1];
      const lx = lx1 - 0.45 > lx0 ? lx1 - 0.45 : (lx0 + lx1) / 2;
      const zm = (s.zin + s.zout) / 2;
      const top = s.lifts[0] + 0.9;
      for (const sx of [-0.2, 0.2]) beam(b, [lx + sx, 0, zm + 0.28], [lx + sx, top, zm - 0.12], 0.022, 0.022, "#8a6a3a");
      for (let y = 0.3; y < top - 0.1; y += 0.3) {
        const t = y / top;
        beam(b, [lx - 0.2, y, zm + 0.28 - 0.4 * t], [lx + 0.2, y, zm + 0.28 - 0.4 * t], 0.015, 0.015, "#8a6a3a");
      }
    });
  }

  // ------------------------------------------------------------------------------------------------------------------ trees

  private fallen(b: Batch, i: number) {
    const [x, z, size] = this.layout.trees[i];
    const look = this.props.treeLook(i);
    const pine = look?.pine ?? false;
    const dir = fallDirection(this.layout, i, pine);
    const dx = Math.sin(dir.angle);
    const dz = Math.cos(dir.angle);
    const y = this.surface(x, z);
    const th = look?.trunk ?? 1.3 + size * 1.1;
    const cr = look?.crown ?? 1.35 * size + 0.5;
    const leaf = look ? shade(look.colour, 0.85) : colour("#55703a");
    const r0 = 0.22 * size + 0.04;
    const r1 = 0.13 * size + 0.03;
    // the hole the roots came out of, and the root plate standing up on its edge
    b.disc(x - dx * 0.2, y + 0.035, z - dz * 0.2, 0.75 * size + 0.25, 9, EARTH_DARK);
    b.ball(x, y + 0.55 * size, z, 0.85 * size + 0.2, 0.7 * size + 0.2, 0.22, EARTH, -dir.angle);
    const end: V3 = [x + dx * th, y + r1, z + dz * th];
    log(b, [x, y + r0, z], end, r0, r1, 7, "#5a4330", "#c8a878");
    // the crown on the ground, flattened where it came down, a broken branch or two
    if (pine) {
      log(b, [end[0] - dx * 0.2, y + cr * 0.7, end[2] - dz * 0.2], [end[0] + dx * cr * 2.6, y + 0.2, end[2] + dz * cr * 2.6], cr * 0.95, 0.05, 7, leaf);
    } else {
      const mx = end[0] + dx * cr * 0.8;
      const mz = end[2] + dz * cr * 0.8;
      b.ball(mx, y + cr * 0.5, mz, cr * 0.95, cr * 0.62, cr * 0.95, leaf, -dir.angle);
      b.ball(mx + dx * cr * 0.6 - dz * cr * 0.4, y + cr * 0.4, mz + dz * cr * 0.6 + dx * cr * 0.4, cr * 0.6, cr * 0.45, cr * 0.6, shade(leaf, 1.08), -dir.angle);
    }
    const bx = x + dx * th * 0.6;
    const bz = z + dz * th * 0.6;
    beam(b, [bx, y + 0.1, bz], [bx - dz * 1.1 + dx * 0.4, y + 0.06, bz + dx * 1.1 + dz * 0.4], 0.04, 0.04, "#5a4330");
    beam(b, [x + dx * th * 0.35, y + 0.08, z + dz * th * 0.35], [x + dx * th * 0.35 + dz * 0.9, y + 0.05, z + dz * th * 0.35 - dx * 0.9], 0.035, 0.035, "#5a4330");
    // tape round the lot, on a few posts
    const len = dir.len;
    const half = Math.max(1.0, cr) + 0.45;
    const corners = tapeCorners(this.layout, x, z, dir.angle, len, half);
    for (let k = 0; k < 4; k++) {
      const [px, pz] = corners[k];
      const [qx, qz] = corners[(k + 1) % 4];
      const py = this.surface(px, pz);
      b.box(px, py, pz, 0.06, 1.0, 0.06, "#e8e2d2");
      b.box(px, py, pz, 0.22, 0.04, 0.22, BLACK);
      striped(b, px, pz, qx, qz, py + 0.88, 0.035, 0.004, 0.3);
    }
  }

  private stump(b: Batch, i: number) {
    const [x, z, size] = this.layout.trees[i];
    const y = this.surface(x, z);
    const r = 0.24 * size + 0.06;
    b.disc(x, y + 0.03, z, r * 2.4, 9, "#7a6a50");
    for (let k = 0; k < 4; k++) {
      const a = k * 1.7 + i;
      b.ball(x + Math.cos(a) * r * 0.9, y + 0.05, z + Math.sin(a) * r * 0.9, r * 0.55, r * 0.35, r * 0.4, "#4f3b2a", a);
    }
    b.cyl(x, y, z, r * 1.08, r, 0.42, 8, "#5a4330", false);
    b.disc(x, y + 0.42, z, r, 8, "#cfae7c");
    b.disc(x, y + 0.425, z, r * 0.45, 8, "#b48f5c");
  }

  // ------------------------------------------------------------------------------------------------------------------ dressed for the day

  /** Where a place's entrance is: its door in the world (from the drawing), or the middle of its front. */
  private entrance(p: TownPlace): { x: number; z: number; rot: number; w: number; h: number; lx: number } {
    const { door } = this.front(p);
    if (door) {
      const [lx] = toLocal(p, door.x, door.z);
      return { x: door.x, z: door.z, rot: door.rot, w: door.w, h: door.h, lx };
    }
    const [x, z] = local(p, 0, p.d / 2);
    return { x, z, rot: p.rot, w: 1.4, h: 2.4, lx: 0 };
  }

  /** Two urns of flowers either side of a door, `out` in front of it. */
  private urns(b: Batch, e: { x: number; z: number; rot: number; w: number }, out: number, gap: number, flowers: Col[]) {
    b.frame(e.x, this.surface(e.x, e.z), e.z, e.rot, () => {
      for (const sx of [-1, 1]) {
        const x = sx * (e.w / 2 + gap);
        b.cyl(x, 0, out, 0.2, 0.26, 0.55, 8, "#d8d2c4");
        b.ball(x, 0.75, out, 0.32, 0.26, 0.32, "#3f6a40");
        for (let k = 0; k < 6; k++) {
          const a = k * 1.05 + sx;
          b.ball(x + Math.cos(a) * 0.2, 0.82 + (k % 2) * 0.1, out + Math.sin(a) * 0.2, 0.09, 0.08, 0.09, flowers[k % flowers.length]);
        }
      }
    });
  }

  private wedding(b: Batch, p: TownPlace) {
    const e = this.entrance(p);
    const chapel = p.id === "chapel";
    // bunting across the entrance: under the chapel's porch roof, along the front of the hotel's canopy, or over a door
    const at = ENTRANCES[p.id];
    const out = at?.out ?? 0.22;
    const span = at?.span ?? e.w / 2 + 1.3;
    const yb = at?.y ?? Math.min(e.h + 0.6, p.h - 0.4);
    const flags = ["#f4efe4", "#f2b8c6", "#bcd9ee", "#f4efe4", "#f6dc8a"];
    b.frame(e.x, this.surface(e.x, e.z), e.z, e.rot, () => {
      for (const swag of chapel ? [0] : [-1, 0, 1]) {
        const x0 = chapel ? -span : swag * span * 0.66 - span * 0.33;
        const x1 = chapel ? span : x0 + span * 0.66;
        const n = chapel ? 9 : 5;
        const sag = chapel ? 0.3 : 0.22;
        const at = (t: number): V3 => [x0 + (x1 - x0) * t, yb - Math.sin(Math.PI * t) * sag, out];
        for (let k = 0; k < n; k++) {
          const p0 = at(k / n);
          const p1 = at((k + 1) / n);
          beam(b, p0, p1, 0.006, 0.006, "#e8e4da");
          const m = at((k + 0.5) / n);
          b.tri([p0[0] + 0.03, p0[1], out], [p1[0] - 0.03, p1[1], out], [m[0], m[1] - 0.24, out], flags[k % flags.length]);
        }
      }
    });
    this.urns(b, e, chapel ? 1.6 : 0.5, chapel ? 1.2 : 0.45, ["#f4efe4", "#f2b8c6", "#ffffff"]);
  }

  private funeral(b: Batch, p: TownPlace) {
    const e = this.entrance(p);
    // a wreath on the door, a ring of green with white flowers in it
    b.frame(e.x, this.surface(e.x, e.z), e.z, e.rot, () => {
      const cy = Math.min(1.6, e.h * 0.62);
      for (let k = 0; k < 14; k++) {
        const a = (k / 14) * Math.PI * 2;
        b.ball(Math.cos(a) * 0.24, cy + Math.sin(a) * 0.24, 0.19, 0.085, 0.085, 0.06, k % 3 === 0 ? "#f4efe4" : "#2f5a36");
      }
      b.box(0, cy - 0.34, 0.2, 0.06, 0.16, 0.02, "#3a3f6a");
    });
    this.urns(b, e, p.id === "chapel" ? 1.6 : 0.5, p.id === "chapel" ? 1.2 : 0.45, ["#f4efe4", "#b9a7d6", "#ffffff"]);
  }

  private soldOut(b: Batch, p: TownPlace, signs: SignRec[]) {
    const e = this.entrance(p);
    const mw = this.mainWindow(p);
    // beside the door, on the shop window's side
    const lx = mw ? (mw.x0 > e.lx ? e.lx + e.w / 2 + 0.75 : e.lx - e.w / 2 - 0.75) : e.lx + 1.2;
    const s = frontSpot(p, lx, 0.8);
    signs.push(easel(b, s, this.surface(s.x, s.z), 0.7, 0.62, 0.45, "#2a2f2c", "SOLD\nOUT", "#f1eee6", null));
    b.frame(s.x, this.surface(s.x, s.z), s.z, s.rot, () => b.box(0, 0.42, 0.01, 0.78, 0.05, 0.08, "#5a4632"));
  }

  private reopened(b: Batch, p: TownPlace, signs: SignRec[]) {
    const mw = this.mainWindow(p);
    if (!mw) return;
    // a banner along the top of the shop window, under the name board, in front of the window display
    const w = Math.min(2.6, (mw.x1 - mw.x0) * 0.85);
    const cx = (mw.x0 + mw.x1) / 2;
    const cy = mw.y1 - 0.26;
    const z = mw.z + PAPER_OUT + 0.03;
    b.frame(p.x, 0, p.z, p.rot, () => b.box(cx, cy - 0.24, z, w + 0.06, 0.48, 0.02, WHITE));
    const [x, wz] = local(p, cx, z + 0.012);
    signs.push({ x, y: cy, z: wz, rot: p.rot, w: w * 0.92, h: 0.4, text: "NOW OPEN", fg: RED, bg: null, lit: false, serif: false });
    // and a balloon or two tied to the door frame
    const e = this.entrance(p);
    b.frame(e.x, this.surface(e.x, e.z), e.z, e.rot, () => {
      for (const [sx, col] of [[-1, "#e0566b"], [1, "#f2c14e"]] as const) {
        const bx = sx * (e.w / 2 + 0.25);
        beam(b, [bx, 1.2, 0.12], [bx + sx * 0.1, e.h + 0.3, 0.2], 0.005, 0.005, "#e8e4da");
        b.ball(bx + sx * 0.1, e.h + 0.55, 0.2, 0.2, 0.25, 0.2, col);
      }
    });
  }

  // ------------------------------------------------------------------------------------------------------------------ housekeeping

  private clear() {
    if (this.mesh) {
      this.group.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh = null;
    }
    if (this.lamps) {
      this.group.remove(this.lamps);
      this.lamps.dispose();
      this.lamps = null;
    }
    if (this.patches) {
      this.group.remove(this.patches);
      this.patches.geometry.dispose();
      this.patches = null;
    }
    if (this.signs) {
      this.group.remove(this.signs.mesh);
      this.signs.dispose();
      this.signs = null;
    }
  }

  dispose() {
    this.clear();
    this.mat.dispose();
    this.lampMat.dispose();
    this.patchMat.dispose();
    this.lampGeo.dispose();
  }
}

