import * as THREE from "three";
import { graveSpot, type TownGrave, type TownLayout, type TownPlace } from "@/lib/town";
import { Batch, colour, rng } from "./batch";
import type { Surface } from "./ground";
import { solid } from "./materials";

/**
 * The stones of the cemetery. The ground, fence and trees are drawn once with the rest of the town (open.ts); the stones come and go as
 * the town's deaths do, so they are instanced meshes that are rewritten whenever the list changes. Plot `slot` is where `graveSpot` says
 * (rows from the back wall), the stone stands at the head of the plot and faces the gate, the mound lies in front of it. The newest
 * mounds are bare earth; older ones have grown over. Some plots have flowers. Nothing here is a model call or a stored thing: it is all
 * a pure function of the list the server sends.
 */

const WHITE = "#ffffff";
const gray = (k: number) => new THREE.Color(k, k, k);

function part(fn: (b: Batch) => void): THREE.BufferGeometry {
  const b = new Batch();
  b.ao = 0;
  b.jitter = 0;
  fn(b);
  return b.geometry();
}

/** Shapes of stone, all standing at z -0.55 of their plot and facing +z. Name lines are dark bars on the face. */
const STONES = {
  // a slab with a rounded top
  slab: () =>
    part((b) => {
      b.box(0, 0, -0.55, 0.9, 0.18, 0.4, gray(0.8));
      b.box(0, 0.18, -0.55, 0.7, 0.8, 0.14, WHITE);
      b.ball(0, 0.98, -0.55, 0.35, 0.18, 0.07, WHITE);
      b.box(0, 0.62, -0.47, 0.44, 0.045, 0.02, gray(0.3));
      b.box(0, 0.5, -0.47, 0.32, 0.04, 0.02, gray(0.34));
      b.box(0, 0.32, -0.47, 0.22, 0.04, 0.02, gray(0.34));
    }),
  // a cross on a step
  cross: () =>
    part((b) => {
      b.box(0, 0, -0.55, 0.8, 0.16, 0.5, gray(0.8));
      b.box(0, 0.16, -0.55, 0.2, 1.0, 0.14, WHITE);
      b.box(0, 0.74, -0.55, 0.6, 0.18, 0.14, WHITE);
      b.box(0, 0.4, -0.47, 0.12, 0.04, 0.02, gray(0.3));
    }),
  // a low wide stone, the kind laid for the very old
  low: () =>
    part((b) => {
      b.box(0, 0, -0.55, 1.1, 0.14, 0.4, gray(0.8));
      b.box(0, 0.14, -0.55, 1.0, 0.5, 0.16, WHITE);
      b.box(0, 0.45, -0.46, 0.7, 0.04, 0.02, gray(0.3));
      b.box(0, 0.33, -0.46, 0.5, 0.04, 0.02, gray(0.34));
      b.box(0, 0.22, -0.46, 0.3, 0.04, 0.02, gray(0.34));
    }),
};

const MOUND = () =>
  part((b) => {
    // a long low mound with a stone kerb round it
    b.box(0, 0, 0.42, 0.86, 0.2, 1.3, WHITE);
    b.box(0, 0.2, 0.42, 0.7, 0.05, 1.12, WHITE);
  });

const POSY = () =>
  part((b) => {
    b.ball(-0.12, 0.27, 0.0, 0.09, 0.08, 0.09, WHITE);
    b.ball(0.1, 0.28, 0.08, 0.09, 0.08, 0.09, WHITE);
    b.ball(0.0, 0.3, -0.06, 0.08, 0.08, 0.08, WHITE);
    b.box(0, 0.22, 0.02, 0.34, 0.05, 0.22, "#3f6a40");
  });

/** Flowers laid on a fresh grave: a long bunch across the mound, wrapped (coloured per grave). */
const BUNCH = () =>
  part((b) => {
    b.box(-0.02, 0.25, 0.78, 0.14, 0.05, 0.42, "#e9e4d6");
    for (const [x, z] of [[-0.12, 0.52], [0.08, 0.5], [-0.02, 0.4], [0.12, 0.62], [-0.12, 0.66], [0.0, 0.6]] as const) b.ball(x, 0.32, z, 0.075, 0.065, 0.075, WHITE);
    b.box(0, 0.25, 0.5, 0.3, 0.05, 0.3, "#3f6a40");
  });

/** A wreath leaning against the foot of the stone for the first week: a ring of green with white flowers in it. */
const WREATH = () =>
  part((b) => {
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      b.ball(Math.cos(a) * 0.2, 0.42 + Math.sin(a) * 0.2, -0.36 + Math.sin(a) * 0.04, 0.07, 0.07, 0.05, k % 3 === 0 ? "#f4efe4" : "#2f5a36");
    }
    b.box(0, 0.12, -0.4, 0.05, 0.12, 0.02, "#3a3f6a");
  });

type StoneKind = keyof typeof STONES;
const KINDS: StoneKind[] = ["slab", "cross", "low"];
const STONE_TINTS = ["#bdb8ac", "#a9a69c", "#c9c4b6", "#8f8d86", "#b0aca0"];
const FLOWERS = ["#e0566b", "#f2c14e", "#b57edc", "#f08a5d", "#f4efe4", "#7cc4f2"];

/** 2 in the first week after a death (a wreath and flowers), 1 for the first two months (flowers), 0 after. Unknown = old. */
export function freshness(days: number | undefined): 0 | 1 | 2 {
  if (typeof days !== "number" || !Number.isFinite(days) || days < 0) return 0;
  return days < 7 ? 2 : days < 60 ? 1 : 0;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export class Graves {
  readonly group = new THREE.Group();
  private mat = solid();
  private geos: Record<StoneKind | "mound" | "posy" | "bunch" | "wreath", THREE.BufferGeometry>;
  private meshes: Record<StoneKind | "mound" | "posy" | "bunch" | "wreath", THREE.InstancedMesh> | null = null;
  private yard: TownPlace | null;
  private cap = 0;
  private list: TownGrave[] = [];
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private up = new THREE.Vector3(0, 1, 0);
  private v = new THREE.Vector3();
  private s = new THREE.Vector3(1, 1, 1);
  private key = "";

  constructor(layout: TownLayout, private surface: Surface) {
    this.group.name = "graves";
    this.yard = layout.places.find((p) => p.shape === "yard") ?? null;
    this.geos = { slab: STONES.slab(), cross: STONES.cross(), low: STONES.low(), mound: MOUND(), posy: POSY(), bunch: BUNCH(), wreath: WREATH() };
  }

  private build(cap: number) {
    if (this.meshes) {
      for (const k of Object.keys(this.meshes) as (keyof typeof this.geos)[]) {
        this.group.remove(this.meshes[k]);
        this.meshes[k].dispose();
      }
    }
    this.cap = cap;
    const mk = (k: keyof typeof this.geos, shadow: boolean) => {
      const m = new THREE.InstancedMesh(this.geos[k], this.mat, cap);
      m.frustumCulled = false;
      m.castShadow = shadow;
      m.receiveShadow = true;
      m.name = `graves:${k}`;
      m.count = 0;
      this.group.add(m);
      return m;
    };
    this.meshes = { slab: mk("slab", true), cross: mk("cross", true), low: mk("low", true), mound: mk("mound", false), posy: mk("posy", false), bunch: mk("bunch", false), wreath: mk("wreath", false) };
    this.key = "";
  }

  /** Lay the stones for whoever has died. Cheap to call every poll: nothing changes unless the list does. */
  set(graves: TownGrave[]) {
    // a grave changes when its flowers do: a wreath for the first week, flowers for the first two months
    const key = graves.map((g) => `${g.key}:${g.slot}:${freshness(g.days)}`).join("|");
    if (key === this.key && this.meshes) return;
    this.list = graves;
    const yard = this.yard;
    if (!yard) {
      this.key = key;
      return;
    }
    if (!this.meshes || graves.length > this.cap) this.build(Math.max(48, Math.ceil(graves.length * 1.5)));
    const meshes = this.meshes!;
    const n: Record<StoneKind | "mound" | "posy" | "bunch" | "wreath", number> = { slab: 0, cross: 0, low: 0, mound: 0, posy: 0, bunch: 0, wreath: 0 };
    const total = graves.length;
    graves.forEach((g, order) => {
      const h = hash(g.key);
      const kind = KINDS[h % KINDS.length];
      const at = graveSpot(yard, g.slot);
      const y = this.surface(at.x, at.z);
      this.q.setFromAxisAngle(this.up, at.rot);
      // each stone leans a hair differently so the rows are not ruled
      const lean = ((h >>> 8) % 100) / 100 - 0.5;
      this.m.compose(this.v.set(at.x, y, at.z), this.q, this.s);
      const tilt = new THREE.Matrix4().makeRotationZ(lean * 0.05);
      const stoneM = this.m.clone().multiply(tilt);
      meshes[kind].setMatrixAt(n[kind], stoneM);
      meshes[kind].setColorAt(n[kind], colour(STONE_TINTS[(h >>> 4) % STONE_TINTS.length]));
      n[kind]++;
      // the newest few mounds are bare earth, the rest have grown over
      const fresh = total - order <= 3;
      meshes.mound.setMatrixAt(n.mound, this.m);
      meshes.mound.setColorAt(n.mound, colour(fresh ? "#6b4d38" : "#587a4e"));
      n.mound++;
      const fr = freshness(g.days);
      if (fr > 0 || (h >>> 12) % 100 < 45) {
        meshes.posy.setMatrixAt(n.posy, this.m);
        meshes.posy.setColorAt(n.posy, colour(FLOWERS[(h >>> 16) % FLOWERS.length]));
        n.posy++;
      }
      if (fr > 0) {
        meshes.bunch.setMatrixAt(n.bunch, this.m);
        meshes.bunch.setColorAt(n.bunch, colour(FLOWERS[(h >>> 20) % FLOWERS.length]));
        n.bunch++;
      }
      if (fr > 1) {
        meshes.wreath.setMatrixAt(n.wreath, this.m);
        meshes.wreath.setColorAt(n.wreath, colour("#ffffff"));
        n.wreath++;
      }
    });
    for (const k of Object.keys(meshes) as (keyof typeof meshes)[]) {
      meshes[k].count = n[k];
      meshes[k].instanceMatrix.needsUpdate = true;
      if (meshes[k].instanceColor) meshes[k].instanceColor!.needsUpdate = true;
    }
    this.key = key;
  }

  /** How many stones are standing (for the tests and `stats()`). */
  count(): number {
    return this.list.length;
  }

  /** Where plot `slot` is, for pointing a camera at it. */
  spotOf(username: string): { x: number; z: number } | null {
    const g = this.list.find((x) => x.username === username);
    if (!g || !this.yard) return null;
    const at = graveSpot(this.yard, g.slot);
    return { x: at.x, z: at.z };
  }

  dispose() {
    if (this.meshes) for (const k of Object.keys(this.meshes) as (keyof typeof this.geos)[]) this.meshes[k].dispose();
    for (const k of Object.keys(this.geos) as (keyof typeof this.geos)[]) this.geos[k].dispose();
    this.mat.dispose();
  }
}

// keeps `rng` referenced for stone-name seeding in later work without a lint error
void rng;
