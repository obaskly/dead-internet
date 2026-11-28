import * as THREE from "three";
import type { DistrictId, TownLayout } from "@/lib/town";
import { Batch, colour } from "./batch";
import { makeCtx, type ChimneyRec, type Ctx, type DoorRec, type GlowRec, type SignRec, type WinRec } from "./facade";
import { buildSigns } from "./signs";
import { drawHome, drawPlot, drawSite, homeCtx, type Plot } from "./homes";
import { glow, ground, solid, weathered, windows } from "./materials";
import { drawPlace, placeWall } from "./places";

/**
 * Every building in the town, built once from the layout. The geometry is merged per district (a handful of draw calls for thousands of
 * walls), the window panes are one instanced mesh whose per-pane state says whether the light is on, and the lit details (lamps, neon,
 * bulbs) are another. `setLights` is the only thing that changes after the build: who is awake, which workplaces have people in them.
 */

export interface PickBox {
  kind: "home" | "place";
  id: string;
  x: number;
  z: number;
  rot: number;
  hw: number;
  hd: number;
  h: number;
}

export interface Buildings {
  group: THREE.Group;
  picks: PickBox[];
  chimneys: ChimneyRec[];
  /** every piece of real lettering (name boards, plates), in world coordinates; what is drawn from them is one mesh in `group` */
  signs: SignRec[];
  /** every window pane and every door, in world coordinates (what the seasonal dressing hangs things on) */
  wins: WinRec[];
  doors: DoorRec[];
  /** triangles in the merged meshes (for the performance report) */
  triangles: number;
  /** how much the lights are wanted 0..1 (night, or a dark wet day); owners of homes where someone is up; how many people are in each place */
  setLights(night: number, awake: ReadonlySet<string>, busy: ReadonlyMap<string, number>): void;
  dispose(): void;
}

const FH = 2.9;

/** All the lit details as one instanced mesh of boxes; each box has its own colour and the material makes it glow at night. */
export function glowMesh(glows: GlowRec[], mat: THREE.Material): THREE.InstancedMesh {
  const m = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, Math.max(1, glows.length));
  m.count = glows.length;
  m.name = "lights";
  const mtx = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const sc = new THREE.Vector3();
  glows.forEach((l, i) => {
    q.setFromAxisAngle(up, l.rot);
    mtx.compose(pos.set(l.x, l.y, l.z), q, sc.set(l.sx, l.sy, l.sz));
    m.setMatrixAt(i, mtx);
    m.setColorAt(i, colour(l.col));
  });
  m.instanceMatrix.needsUpdate = true;
  if (m.instanceColor) m.instanceColor.needsUpdate = true;
  m.computeBoundingSphere();
  return m;
}

interface Cluster {
  b: Batch;
  g: Batch;
}

export function buildBuildings(layout: TownLayout): Buildings {
  const clusters = new Map<DistrictId, Cluster>();
  const cluster = (id: DistrictId): Cluster => {
    let k = clusters.get(id);
    if (!k) {
      const g = new Batch();
      g.ao = 0;
      g.jitter = 0;
      k = { b: new Batch(), g };
      clusters.set(id, k);
    }
    return k;
  };

  const wins: WinRec[] = [];
  const glows: GlowRec[] = [];
  const chimneys: ChimneyRec[] = [];
  const signs: SignRec[] = [];
  const doors: DoorRec[] = [];
  const picks: PickBox[] = [];
  const take = (c: Ctx) => {
    for (const w of c.wins) wins.push(w);
    for (const l of c.glows) glows.push(l);
    for (const k of c.chimneys) chimneys.push(k);
    for (const sg of c.signs) signs.push(sg);
    for (const d of c.doors) doors.push(d);
  };

  for (const h of layout.homes) {
    const { b, g } = cluster(h.district);
    const pl: Plot = { style: h.style, w: h.w, d: h.d, floors: h.floors, wall: h.wall, roof: h.roof };
    const c = homeCtx(b, h.owner, "home", pl);
    drawHome(b, g, c, h.x, h.z, h.rot, pl);
    take(c);
    picks.push({ kind: "home", id: h.owner, x: h.x, z: h.z, rot: h.rot, hw: h.w / 2, hd: h.d / 2, h: h.floors * FH + 2 });
  }

  for (const l of layout.spare) {
    const { b, g } = cluster(l.district);
    const pl: Plot = { style: l.style, w: l.w, d: l.d, floors: l.floors, wall: l.wall, roof: l.roof };
    if (l.use === "site") {
      const c = makeCtx(b, l.id, "lot", l.wall, true);
      drawSite(b, g, c, l.x, l.z, l.rot, pl);
      take(c);
    } else if (l.use === "plot") {
      const c = makeCtx(b, l.id, "lot", l.wall, false);
      drawPlot(b, g, c, l.x, l.z, l.rot, pl);
      take(c);
    } else {
      const c = homeCtx(b, l.id, "lot", pl, true);
      drawHome(b, g, c, l.x, l.z, l.rot, pl);
      take(c);
    }
  }

  for (const p of layout.places) {
    const { b, g } = cluster(p.district);
    const c = makeCtx(b, p.id, "place", placeWall(p.id, p.color));
    drawPlace(b, g, c, p);
    take(c);
    picks.push({ kind: "place", id: p.id, x: p.x, z: p.z, rot: p.rot, hw: p.w / 2, hd: p.d / 2, h: Math.max(p.h, 2.5) + (p.h < 2.5 ? 0.5 : 0) });
  }

  const group = new THREE.Group();
  group.name = "buildings";
  const solidMat = weathered();
  const flatMat = ground("#ffffff", 4, 0.08);
  const geometries: THREE.BufferGeometry[] = [];
  let triangles = 0;
  for (const [id, k] of clusters) {
    if (!k.b.empty) {
      const geo = k.b.geometry();
      geometries.push(geo);
      triangles += k.b.triangles;
      const m = new THREE.Mesh(geo, solidMat);
      m.name = `solid:${id}`;
      m.castShadow = true;
      m.receiveShadow = true;
      group.add(m);
    }
    if (!k.g.empty) {
      const geo = k.g.geometry();
      geometries.push(geo);
      triangles += k.g.triangles;
      const m = new THREE.Mesh(geo, flatMat);
      m.name = `flat:${id}`;
      m.receiveShadow = true;
      m.renderOrder = 1;
      group.add(m);
    }
  }

  // --- window panes: one instanced plane, state per pane ---
  const paneGeo = new THREE.PlaneGeometry(1, 1);
  const winState = new Float32Array(wins.length * 2);
  const winAttr = new THREE.InstancedBufferAttribute(winState, 2);
  winAttr.setUsage(THREE.DynamicDrawUsage);
  paneGeo.setAttribute("aWin", winAttr);
  const paneMat = windows();
  const panes = new THREE.InstancedMesh(paneGeo, paneMat, Math.max(1, wins.length));
  panes.count = wins.length;
  panes.name = "panes";
  const mtx = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const sc = new THREE.Vector3();
  wins.forEach((w, i) => {
    q.setFromAxisAngle(up, w.rot);
    mtx.compose(pos.set(w.x, w.y, w.z), q, sc.set(w.w, w.h, 1));
    panes.setMatrixAt(i, mtx);
    winState[i * 2 + 1] = w.rand;
  });
  panes.instanceMatrix.needsUpdate = true;
  panes.computeBoundingSphere();
  group.add(panes);

  // --- lit details: lamps, neon, bulbs ---
  const glowMat = glow();
  const lights = glowMesh(glows, glowMat);
  group.add(lights);

  // --- lettering: every name and notice, drawn onto one atlas and shown as one mesh ---
  const lettering = buildSigns(signs);
  if (lettering) group.add(lettering.mesh);

  // --- which pane is lit ---
  // A pane's own random number keeps it the same pane all night: the same bedroom light, the same television.
  const last = new Float32Array(wins.length).fill(-1);
  function setLights(night: number, awake: ReadonlySet<string>, busy: ReadonlyMap<string, number>) {
    let changed = false;
    for (let i = 0; i < wins.length; i++) {
      const w = wins[i];
      let s = 0;
      if (w.group === "home") {
        if (night > 0.2) {
          if (awake.has(w.owner)) {
            if (w.floor === 0) s = w.living && w.rand < 0.4 ? 2 : w.rand < 0.9 ? 1 : 0;
            else s = w.rand < 0.45 ? 1 : 0;
          } else s = w.rand < 0.35 ? 3 : 0;
        } else s = w.rand < 0.3 ? 3 : 0;
      } else if (w.group === "place") {
        if (night > 0.35) s = w.rand < ((busy.get(w.owner) ?? 0) > 0 ? 0.9 : 0.5) ? 1 : 0;
      }
      if (last[i] !== s) {
        last[i] = s;
        winState[i * 2] = s;
        changed = true;
      }
    }
    if (changed) winAttr.needsUpdate = true;
  }
  setLights(0, new Set(), new Map());

  return {
    group,
    picks,
    chimneys,
    signs,
    wins,
    doors,
    triangles,
    setLights,
    dispose() {
      for (const g of geometries) g.dispose();
      paneGeo.dispose();
      lights.geometry.dispose();
      solidMat.dispose();
      flatMat.dispose();
      paneMat.dispose();
      glowMat.dispose();
      panes.dispose();
      lights.dispose();
      lettering?.dispose();
    },
  };
}
