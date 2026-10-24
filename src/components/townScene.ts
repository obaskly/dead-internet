import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { DistrictId, TownHome, TownLayout, TownPerson, TownPlace } from "@/lib/town";

/**
 * The town in 3D: low-poly houses, places and people, drawn entirely from code (no image files). The page hands it the layout once and the
 * people every few seconds; it walks everybody to wherever they are now, along the roads.
 */

export type Pick = { type: "person"; username: string } | { type: "place"; id: string } | { type: "home"; owner: string } | null;

export interface SceneEvents {
  onPick: (p: Pick) => void;
  onHover: (p: Pick) => void;
}

interface Body {
  person: TownPerson;
  root: THREE.Group;
  legL: THREE.Object3D;
  legR: THREE.Object3D;
  armL: THREE.Object3D;
  armR: THREE.Object3D;
  path: THREE.Vector2[];
  pos: THREE.Vector2;
  heading: number;
  phase: number;
  idleAt: number;
  idleTarget: THREE.Vector2 | null;
  visible: boolean;
}

interface Overlay {
  el: HTMLElement;
  at: THREE.Vector3;
  /** shown only when the camera is closer than this (0 = always), or farther than `far` */
  near: number;
  far: number;
}

const mats = new Map<string, THREE.MeshStandardMaterial>();
function mat(color: string, o: { emissive?: string; rough?: number; transparent?: number } = {}): THREE.MeshStandardMaterial {
  const key = `${color}|${o.emissive ?? ""}|${o.rough ?? ""}|${o.transparent ?? ""}`;
  let m = mats.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness: o.rough ?? 0.85, metalness: 0, flatShading: true });
    if (o.emissive) m.emissive = new THREE.Color(o.emissive);
    if (o.transparent !== undefined) {
      m.transparent = true;
      m.opacity = o.transparent;
    }
    mats.set(key, m);
  }
  return m;
}

const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const geoCache = new Map<string, THREE.BufferGeometry>();
function geo(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
  let g = geoCache.get(key);
  if (!g) geoCache.set(key, (g = make()));
  return g;
}

function mesh(g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0, shadow = true): THREE.Mesh {
  const me = new THREE.Mesh(g, m);
  me.position.set(x, y, z);
  me.castShadow = shadow;
  me.receiveShadow = true;
  return me;
}

/** A triangular prism lying along X (a gable roof). */
function gable(w: number, h: number, d: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-d / 2, 0);
  s.lineTo(d / 2, 0);
  s.lineTo(0, h);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: w, bevelEnabled: false });
  g.translate(0, 0, -w / 2);
  g.rotateY(Math.PI / 2);
  return g;
}

const SKY = {
  night: new THREE.Color("#101c33"),
  dawn: new THREE.Color("#e59a6b"),
  day: new THREE.Color("#9cc7de"),
};
const WINDOW_ON = "#ffd88a";

export class TownScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private sun: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private water!: THREE.Mesh;
  private bodies = new Map<string, Body>();
  private homeWindows = new Map<string, THREE.Mesh[]>();
  private placeWindows: THREE.Mesh[] = [];
  private lamps: THREE.Mesh[] = [];
  private overlays: Overlay[] = [];
  private bubbleEls = new Map<string, Overlay>();
  private nameTag: HTMLElement;
  private pickables: THREE.Object3D[] = [];
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private hubs = new Map<DistrictId, THREE.Vector2>();
  private graph = new Map<DistrictId, DistrictId[]>();
  private frame = 0;
  private last = performance.now();
  private disposed = false;
  private selected: Pick = null;
  private hovered: Pick = null;
  private follow: string | null = null;
  private night = 0;
  private reduced: boolean;
  private resize: ResizeObserver;
  private downAt: { x: number; y: number; t: number } | null = null;

  constructor(private host: HTMLElement, private overlayRoot: HTMLElement, private layout: TownLayout, people: TownPerson[], now: number, private ev: SceneEvents) {
    this.reduced = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const coarse = typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
    this.renderer = new THREE.WebGLRenderer({ antialias: !coarse, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, coarse ? 1.5 : 2));
    this.renderer.shadowMap.enabled = !coarse;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.touchAction = "none";
    host.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(38, 1, 0.5, 900);
    this.camera.position.set(40, 120, 175);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(-28, 0, 4);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = 1.32;
    this.controls.minDistance = 14;
    this.controls.maxDistance = 300;
    this.controls.screenSpacePanning = false;
    this.controls.addEventListener("start", () => (this.follow = null));

    this.hemi = new THREE.HemisphereLight("#cfe6ff", "#4a5a3a", 0.9);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight("#fff1d6", 2.2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -170;
    sc.right = 170;
    sc.top = 140;
    sc.bottom = -140;
    sc.near = 10;
    sc.far = 520;
    this.sun.shadow.bias = -0.0006;
    this.scene.add(this.sun, this.sun.target);
    this.sun.target.position.set(-25, 0, 5);

    this.nameTag = document.createElement("div");
    this.nameTag.className = "town-tag";
    this.nameTag.style.display = "none";
    overlayRoot.appendChild(this.nameTag);

    for (const d of layout.districts) this.hubs.set(d.id, new THREE.Vector2(d.x, d.z));
    for (const [a, b] of layout.links) {
      this.graph.set(a, [...(this.graph.get(a) ?? []), b]);
      this.graph.set(b, [...(this.graph.get(b) ?? []), a]);
    }

    this.buildGround();
    for (const p of layout.places) this.buildPlace(p);
    for (const h of layout.homes) this.buildHome(h);
    this.buildTrees();
    this.setPeople(people, now, true);

    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(host);
    this.fit();
    // a tall phone screen sees less of the town side to side: start further back
    if (this.camera.aspect < 1) this.camera.position.sub(this.controls.target).multiplyScalar(1.25 / this.camera.aspect).add(this.controls.target);
    const el = this.renderer.domElement;
    el.addEventListener("pointermove", this.onMove);
    el.addEventListener("pointerdown", this.onDown);
    el.addEventListener("pointerup", this.onUp);
    el.addEventListener("pointerleave", this.onLeave);
    this.loop();
  }

  // ---------- building the town ----------

  private buildGround() {
    const L = this.layout;
    const grass = mesh(new THREE.PlaneGeometry(900, 900), mat("#6f8f57", { rough: 1 }), -20, 0, 0, false);
    grass.rotation.x = -Math.PI / 2;
    this.scene.add(grass);

    for (const d of L.districts) {
      const paving = new THREE.Color(d.tint).lerp(new THREE.Color("#b3ab9b"), 0.62);
      const disc = mesh(new THREE.CircleGeometry(d.r * 1.05, 40), mat(`#${paving.getHexString()}`, { rough: 1 }), d.x, 0.03, d.z, false);
      disc.rotation.x = -Math.PI / 2;
      this.scene.add(disc);
      const plaza = mesh(new THREE.CircleGeometry(6.2, 24), mat("#cfc6b4", { rough: 1 }), d.x, 0.08, d.z, false);
      plaza.rotation.x = -Math.PI / 2;
      this.scene.add(plaza);
      // a lamp post on every square: it glows at night
      this.scene.add(mesh(geo("lamp-pole", () => new THREE.CylinderGeometry(0.12, 0.16, 4.2, 6)), mat("#2b2f36"), d.x + 2.5, 2.1, d.z + 2.5));
      const bulb = mesh(geo("lamp-bulb", () => new THREE.SphereGeometry(0.42, 8, 6)), new THREE.MeshStandardMaterial({ color: "#fff1c4", emissive: new THREE.Color("#ffcf6b"), emissiveIntensity: 0 }), d.x + 2.5, 4.4, d.z + 2.5, false);
      this.lamps.push(bulb);
      this.scene.add(bulb);
      this.addLabel(d.name, new THREE.Vector3(d.x, 3, d.z), "town-district", 0, 95);
    }

    for (const [x1, z1, x2, z2] of L.roads) {
      const len = Math.hypot(x2 - x1, z2 - z1);
      const road = mesh(box(3.4, 0.1, len), mat("#55585e", { rough: 1 }), (x1 + x2) / 2, 0.06, (z1 + z2) / 2, false);
      road.rotation.y = Math.atan2(x2 - x1, z2 - z1);
      this.scene.add(road);
    }

    const sand = mesh(box(420, 0.3, 6), mat("#d9c89c", { rough: 1 }), -20, 0.02, L.shore + 1, false);
    this.scene.add(sand);
    this.water = mesh(new THREE.PlaneGeometry(900, 420, 1, 1), new THREE.MeshStandardMaterial({ color: "#2f7392", roughness: 0.35, metalness: 0.1, transparent: true, opacity: 0.93 }), -20, 0.12, L.shore + 3 + 210, false);
    this.water.rotation.x = -Math.PI / 2;
    this.scene.add(this.water);
  }

  private buildHome(h: TownHome) {
    const g = new THREE.Group();
    const wall = mat(h.wall);
    const roof = mat(h.roof);
    const wide = h.style === "villa" ? 6 : h.style === "flat" ? 5 : 4.2;
    const deep = h.style === "villa" ? 5 : h.style === "flat" ? 5 : 4.2;
    const fh = 2.5;
    const H = h.floors * fh;
    g.add(mesh(geo(`hb${wide}${deep}${H}`, () => box(wide, H, deep)), wall, 0, H / 2, 0));
    if (h.style === "flat" || h.style === "villa") {
      g.add(mesh(geo(`hr${wide}${deep}`, () => box(wide + 0.4, 0.35, deep + 0.4)), roof, 0, H + 0.17, 0));
    } else if (h.style === "cottage") {
      const c = mesh(geo("cottage-roof", () => new THREE.ConeGeometry(wide * 0.82, 2.4, 4)), roof, 0, H + 1.2, 0);
      c.rotation.y = Math.PI / 4;
      g.add(c);
    } else {
      g.add(mesh(geo(`gable${wide}${deep}`, () => gable(wide + 0.3, 1.9, deep + 0.5)), roof, 0, H, 0));
    }
    // door and windows on the front (+z)
    g.add(mesh(geo("door", () => box(0.9, 1.7, 0.12)), mat("#3a2a20"), 0, 0.85, deep / 2 + 0.03, false));
    const wins: THREE.Mesh[] = [];
    for (let f = 0; f < h.floors; f++) {
      for (const side of f === 0 ? [-1, 1] : [-1, 0, 1]) {
        const w = mesh(geo("window", () => box(0.75, 0.8, 0.1)), mat("#33414d"), side * (wide / 3.2), f * fh + 1.4, deep / 2 + 0.04, false);
        wins.push(w);
        g.add(w);
      }
    }
    this.homeWindows.set(h.owner, wins);
    g.position.set(h.x, 0, h.z);
    g.rotation.y = h.rot;
    g.userData.pick = { type: "home", owner: h.owner } satisfies Pick;
    g.traverse((o) => (o.userData.pick = g.userData.pick));
    this.pickables.push(g);
    this.scene.add(g);
    const zz = this.addLabel("z z", new THREE.Vector3(h.x, H + 3, h.z), "town-zzz", 70, 0);
    zz.el.dataset.owner = h.owner;
  }

  private buildPlace(p: TownPlace) {
    const g = new THREE.Group();
    const accent = mat(p.color);
    const cream = mat("#e9e1cf");
    const dark = mat("#2b2f36");
    const glass = (x: number, y: number, z: number, w: number, h: number) => {
      const m = mesh(box(w, h, 0.1), mat("#33414d"), x, y, z, false);
      this.placeWindows.push(m);
      g.add(m);
    };
    switch (p.shape) {
      case "tower": {
        g.add(mesh(box(p.w, p.h, p.d), mat("#d5d8d6"), 0, p.h / 2, 0));
        for (let y = 2.4; y < p.h - 1; y += 2.6) glass(0, y, p.d / 2 + 0.05, p.w - 1.4, 1.2);
        g.add(mesh(box(p.w + 0.3, 0.6, p.d + 0.3), accent, 0, p.h + 0.3, 0));
        g.add(mesh(box(2, 2.2, 0.15), mat("#22303a"), 0, 1.1, p.d / 2 + 0.06, false));
        break;
      }
      case "block": {
        g.add(mesh(box(p.w, p.h, p.d), cream, 0, p.h / 2, 0));
        g.add(mesh(box(p.w + 0.3, 0.4, p.d + 0.3), dark, 0, p.h + 0.2, 0));
        g.add(mesh(box(p.w * 0.7, 0.9, 0.2), accent, 0, p.h - 1.2, p.d / 2 + 0.1, false));
        for (let y = 2; y < p.h - 2; y += 2.6) glass(0, y, p.d / 2 + 0.05, p.w - 2, 1);
        break;
      }
      case "hall": {
        g.add(mesh(box(p.w, p.h, p.d), mat(p.color), 0, p.h / 2, 0));
        g.add(mesh(gable(p.w + 0.6, 2.6, p.d + 0.6), mat("#6b6255"), 0, p.h, 0));
        g.add(mesh(box(p.w + 1, 0.6, 3), cream, 0, 0.3, p.d / 2 + 1.5));
        for (let i = 0; i < 4; i++) g.add(mesh(geo("col", () => new THREE.CylinderGeometry(0.3, 0.3, p.h * 0.75, 8)), cream, (i - 1.5) * (p.w / 4.2), p.h * 0.375 + 0.6, p.d / 2 + 2.3));
        g.add(mesh(box(p.w * 0.9, 0.7, 1.6), cream, 0, p.h * 0.75 + 0.95, p.d / 2 + 2.3));
        glass(-p.w / 4, p.h / 2, p.d / 2 + 0.05, 1.4, 2);
        glass(p.w / 4, p.h / 2, p.d / 2 + 0.05, 1.4, 2);
        break;
      }
      case "shop": {
        g.add(mesh(box(p.w, p.h, p.d), cream, 0, p.h / 2, 0));
        g.add(mesh(box(p.w + 0.3, 0.35, p.d + 0.3), dark, 0, p.h + 0.17, 0));
        const awn = mesh(box(p.w, 0.15, 1.8), accent, 0, 2.7, p.d / 2 + 0.8);
        awn.rotation.x = 0.35;
        g.add(awn);
        glass(0, 1.4, p.d / 2 + 0.05, p.w - 1.6, 1.6);
        if (p.id === "radio") g.add(mesh(new THREE.CylinderGeometry(0.08, 0.14, 7, 5), dark, 1.5, p.h + 3.5, -1));
        break;
      }
      case "truck": {
        g.add(mesh(box(p.w, 2.2, p.d), accent, 0, 1.6, 0));
        g.add(mesh(box(1.4, 1.6, p.d), mat("#f4efe6"), p.w / 2 + 0.7, 1.3, 0));
        for (const [x, z] of [[-1.6, 1.5], [1.6, 1.5], [-1.6, -1.5], [1.6, -1.5]]) {
          const wh = mesh(geo("wheel", () => new THREE.CylinderGeometry(0.5, 0.5, 0.4, 10)), dark, x, 0.5, z);
          wh.rotation.x = Math.PI / 2;
          g.add(wh);
        }
        glass(0, 1.9, p.d / 2 + 0.05, p.w - 1.4, 0.9);
        break;
      }
      case "pier": {
        g.add(mesh(box(p.w, 0.4, p.d), mat("#8a6f4d"), 0, 0.9, 0));
        for (let z = -p.d / 2 + 1; z < p.d / 2; z += 3.5) for (const x of [-p.w / 2 + 0.3, p.w / 2 - 0.3]) g.add(mesh(geo("post", () => box(0.35, 2, 0.35)), mat("#5b4732"), x, 0, z));
        break;
      }
      case "field": {
        const f = mesh(box(p.w, 0.1, p.d), mat(p.color, { rough: 1 }), 0, 0.08, 0, false);
        g.add(f);
        if (p.id === "pitch") {
          g.add(mesh(box(0.2, 0.12, p.d - 1), mat("#f2f2f2"), 0, 0.1, 0, false));
          for (const s of [-1, 1]) g.add(mesh(box(0.2, 1.6, 3), mat("#f2f2f2"), s * (p.w / 2 - 0.4), 0.8, 0));
        } else {
          for (let i = -2; i <= 2; i++) g.add(mesh(box(p.w - 2, 0.35, 0.6), mat("#4d6b2a"), 0, 0.2, i * (p.d / 5.5), false));
        }
        break;
      }
      case "market": {
        const cols = ["#d76b4b", "#ffd36e", "#5ad7ff", "#9cf26b", "#ff7a90", "#c792ff"];
        for (let i = 0; i < 6; i++) {
          const x = ((i % 3) - 1) * 3.8;
          const z = (Math.floor(i / 3) - 0.5) * 4.2;
          g.add(mesh(geo("stall", () => box(2.6, 1, 1.4)), mat("#8a6f4d"), x, 0.5, z));
          g.add(mesh(geo("stall-roof", () => box(3, 0.15, 2)), mat(cols[i]), x, 2.2, z));
          for (const s of [-1, 1]) g.add(mesh(geo("stall-pole", () => box(0.12, 2.2, 0.12)), dark, x + s * 1.3, 1.1, z + 0.8, false));
        }
        break;
      }
      case "beach": {
        for (let i = 0; i < 4; i++) {
          const x = (i - 1.5) * 7;
          g.add(mesh(geo("umb-pole", () => new THREE.CylinderGeometry(0.07, 0.07, 2.6, 5)), dark, x, 1.3, -1));
          g.add(mesh(geo("umb", () => new THREE.ConeGeometry(1.6, 0.8, 8)), mat(["#ff7a90", "#5ad7ff", "#ffd36e", "#3dffa0"][i]), x, 2.7, -1));
        }
        break;
      }
      case "park": {
        const lawn = mesh(new THREE.CircleGeometry(p.w / 2, 28), mat("#5f9a55", { rough: 1 }), 0, 0.09, 0, false);
        lawn.rotation.x = -Math.PI / 2;
        g.add(lawn);
        const pond = mesh(new THREE.CircleGeometry(2.2, 20), mat("#3f87a6", { rough: 0.3 }), 2, 0.12, -1.5, false);
        pond.rotation.x = -Math.PI / 2;
        g.add(pond);
        for (const [x, z] of [[-4, -3], [-4.5, 2.5], [4, 4], [-1, 5], [5, -4]]) this.addTree(g, x, z, 1.1);
        for (const [x, z] of [[-1.5, 0], [1.5, 2.5]]) g.add(mesh(geo("bench", () => box(1.8, 0.5, 0.6)), mat("#7a5a3a"), x, 0.35, z));
        break;
      }
    }
    g.position.set(p.x, 0, p.z);
    g.rotation.y = p.rot;
    g.userData.pick = { type: "place", id: p.id } satisfies Pick;
    g.traverse((o) => (o.userData.pick = g.userData.pick));
    this.pickables.push(g);
    this.scene.add(g);
    const top = p.shape === "hall" ? p.h + 3.2 : p.h + 1.8;
    this.addLabel(p.name, new THREE.Vector3(p.x, top, p.z), "town-place", 85, 0);
  }

  private addTree(parent: THREE.Object3D, x: number, z: number, s: number) {
    parent.add(mesh(geo("trunk", () => new THREE.CylinderGeometry(0.2, 0.28, 1.6, 5)), mat("#6b4a32"), x, 0.8 * s, z));
    const crown = mesh(geo("crown", () => new THREE.IcosahedronGeometry(1.5, 0)), mat("#4f7d42"), x, 2.4 * s, z);
    crown.scale.setScalar(s);
    parent.add(crown);
  }

  private buildTrees() {
    const trees = this.layout.trees;
    const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.22, 0.3, 1.8, 5), mat("#6b4a32"), trees.length);
    const crown = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1.7, 0), mat("#4a7a3f"), trees.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const greens = ["#4a7a3f", "#5a8a45", "#3f6e3a", "#6b8f45"].map((c) => new THREE.Color(c));
    trees.forEach(([x, z, s], i) => {
      m.compose(new THREE.Vector3(x, 0.9 * s, z), q, new THREE.Vector3(s, s, s));
      trunk.setMatrixAt(i, m);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), (x * 7 + z) % 6);
      m.compose(new THREE.Vector3(x, 2.7 * s, z), q, new THREE.Vector3(s, s * 1.15, s));
      crown.setMatrixAt(i, m);
      crown.setColorAt(i, greens[Math.abs(Math.round(x + z)) % greens.length]);
      q.identity();
    });
    for (const t of [trunk, crown]) {
      t.castShadow = true;
      t.receiveShadow = true;
      this.scene.add(t);
    }
  }

  private addLabel(text: string, at: THREE.Vector3, cls: string, near: number, far: number): Overlay {
    const el = document.createElement("div");
    el.className = cls;
    el.textContent = text;
    this.overlayRoot.appendChild(el);
    const o = { el, at, near, far };
    this.overlays.push(o);
    return o;
  }

  // ---------- people ----------

  private makeBody(p: TownPerson): Body {
    const L = p.look;
    const root = new THREE.Group();
    const inner = new THREE.Group();
    inner.scale.set(0.62 * L.build, 0.62 * L.height, 0.62 * L.build);
    root.add(inner);
    const skin = mat(L.skin);
    const top = mat(L.top);
    const bottom = mat(L.bottom);
    const hair = mat(L.hair);
    const limb = (m: THREE.Material, w: number, h: number, x: number, y: number) => {
      const pivot = new THREE.Group();
      pivot.position.set(x, y, 0);
      pivot.add(mesh(geo(`limb${w}${h}`, () => box(w, h, w)), m, 0, -h / 2, 0));
      inner.add(pivot);
      return pivot;
    };
    const legL = limb(bottom, 0.32, 1.05, -0.2, 1.05);
    const legR = limb(bottom, 0.32, 1.05, 0.2, 1.05);
    inner.add(mesh(geo("torso", () => box(0.82, 1.0, 0.46)), top, 0, 1.55, 0));
    const armL = limb(top, 0.24, 0.95, -0.54, 1.98);
    const armR = limb(top, 0.24, 0.95, 0.54, 1.98);
    inner.add(mesh(geo("head", () => box(0.58, 0.58, 0.56)), skin, 0, 2.38, 0));
    inner.add(mesh(geo("nose", () => box(0.1, 0.12, 0.08)), skin, 0, 2.34, 0.31, false));
    for (const s of [-1, 1]) inner.add(mesh(geo("eye", () => box(0.08, 0.09, 0.04)), mat("#1a1a1f"), s * 0.13, 2.45, 0.29, false));
    if (L.hairStyle !== 3) {
      inner.add(mesh(geo("hair-top", () => box(0.64, 0.2, 0.62)), hair, 0, 2.72, -0.01));
      inner.add(mesh(geo(L.hairStyle === 1 ? "hair-long" : "hair-back", () => (L.hairStyle === 1 ? box(0.64, 0.75, 0.16) : box(0.64, 0.38, 0.14))), hair, 0, L.hairStyle === 1 ? 2.3 : 2.5, -0.3));
      if (L.hairStyle === 2) inner.add(mesh(geo("bun", () => box(0.28, 0.24, 0.26)), hair, 0, 2.92, -0.12));
    }
    const pick = { type: "person", username: p.username } satisfies Pick;
    root.traverse((o) => (o.userData.pick = pick));
    root.position.set(p.x, 0, p.z);
    this.scene.add(root);
    this.pickables.push(root);
    return {
      person: p, root, legL, legR, armL, armR, path: [], pos: new THREE.Vector2(p.x, p.z), heading: Math.random() * Math.PI * 2,
      phase: Math.random() * 10, idleAt: performance.now() + 3000 + Math.random() * 8000, idleTarget: null, visible: true,
    };
  }

  private doorstep(username: string): THREE.Vector2 | null {
    const h = this.layout.homes.find((x) => x.owner === username);
    return h ? new THREE.Vector2(h.x + Math.sin(h.rot) * 3, h.z + Math.cos(h.rot) * 3) : null;
  }

  private districtAt(v: THREE.Vector2): DistrictId {
    let best: DistrictId = "oldtown";
    let bd = Infinity;
    for (const d of this.layout.districts) {
      const s = Math.hypot(v.x - d.x, v.y - d.z) / d.r;
      if (s < bd) {
        bd = s;
        best = d.id;
      }
    }
    return best;
  }

  /** Walking route: to the district square, along the roads (fewest hops), then to the spot. */
  private route(from: THREE.Vector2, to: THREE.Vector2): THREE.Vector2[] {
    const a = this.districtAt(from);
    const b = this.districtAt(to);
    if (a === b) return from.distanceTo(to) < 14 ? [to.clone()] : [this.hubs.get(a)!.clone(), to.clone()];
    const prev = new Map<DistrictId, DistrictId | null>([[a, null]]);
    const queue: DistrictId[] = [a];
    while (queue.length) {
      const cur = queue.shift()!;
      if (cur === b) break;
      for (const n of this.graph.get(cur) ?? []) if (!prev.has(n)) {
        prev.set(n, cur);
        queue.push(n);
      }
    }
    const hops: DistrictId[] = [];
    for (let c: DistrictId | null | undefined = b; c; c = prev.get(c)) hops.unshift(c);
    return [...hops.map((h) => this.hubs.get(h)!.clone()), to.clone()];
  }

  setPeople(people: TownPerson[], now: number, first = false) {
    this.setTime(now);
    const seen = new Set<string>();
    for (const p of people) {
      seen.add(p.username);
      let b = this.bodies.get(p.username);
      if (!b) {
        b = this.makeBody(p);
        this.bodies.set(p.username, b);
      }
      const target = new THREE.Vector2(p.x, p.z);
      const prev = b.person;
      const hiddenNow = p.doing === "asleep" || p.doing === "away";
      const hiddenBefore = prev.doing === "asleep" || prev.doing === "away";
      const moved = prev.at !== p.at || prev.x !== p.x || prev.z !== p.z || prev.doing !== p.doing;
      b.person = p;
      const door = this.doorstep(p.username);
      if (first || this.reduced) {
        b.pos.copy(target);
        b.path = [];
        b.visible = !hiddenNow;
      } else if (hiddenNow) {
        // going to bed (or away): walk home if they were out, and vanish indoors on arrival
        if (!hiddenBefore && b.visible && door) {
          b.path = this.route(b.pos, door);
          b.visible = true;
        } else if (!b.path.length) b.visible = false;
      } else if (hiddenBefore) {
        // up and about: out of the front door, then off to wherever they're going
        if (door) b.pos.copy(door);
        b.path = this.route(b.pos, target);
        b.visible = true;
      } else if (moved) b.path = this.route(b.pos, target);
      b.root.visible = b.visible;

      const wins = this.homeWindows.get(p.username) ?? [];
      const lit = p.doing === "home" && this.night > 0.15;
      for (const w of wins) w.material = lit ? mat(WINDOW_ON, { emissive: "#ffb347" }) : mat("#33414d");

      this.syncBubble(b);
    }
    for (const [u, b] of this.bodies) if (!seen.has(u)) {
      this.scene.remove(b.root);
      this.bodies.delete(u);
    }
  }

  private syncBubble(b: Body) {
    const p = b.person;
    let o = this.bubbleEls.get(p.username);
    if (!p.bubble) {
      if (o) {
        o.el.remove();
        this.bubbleEls.delete(p.username);
      }
      return;
    }
    if (!o) {
      const el = document.createElement("a");
      el.className = "town-bubble";
      this.overlayRoot.appendChild(el);
      o = { el, at: new THREE.Vector3(), near: 0, far: 0 };
      this.bubbleEls.set(p.username, o);
    }
    const a = o.el as HTMLAnchorElement;
    a.href = `/p/${p.bubble.postId}`;
    a.textContent = p.bubble.text;
    a.dataset.ago = String(p.bubble.ago);
  }

  setTime(now: number) {
    const d = new Date(now);
    const h = d.getUTCHours() + d.getUTCMinutes() / 60;
    const elev = Math.sin(((h - 6) / 12) * Math.PI); // 1 at noon, -1 at midnight
    const day = THREE.MathUtils.smoothstep(elev, -0.15, 0.35);
    const dawn = Math.max(0, 1 - Math.abs(elev) * 4) * 0.8;
    this.night = 1 - day;
    const sky = SKY.night.clone().lerp(SKY.day, day).lerp(SKY.dawn, dawn * 0.55);
    this.scene.background = sky;
    this.scene.fog = new THREE.Fog(sky, 260, 620);
    const az = ((h - 6) / 24) * Math.PI * 2;
    this.sun.position.set(-25 + Math.cos(az) * 220, 40 + Math.max(0.15, elev) * 220, 5 - Math.sin(az) * 120 - 60);
    this.sun.intensity = 0.55 + day * 1.8;
    this.sun.color.set(dawn > 0.3 ? "#ffc58a" : day > 0.5 ? "#fff1d6" : "#9fb4ff");
    this.hemi.intensity = 0.75 + day * 0.35;
    this.hemi.color.set(day > 0.5 ? "#cfe6ff" : "#8fa6d8");
    (this.water.material as THREE.MeshStandardMaterial).color.set(day > 0.5 ? "#2f7392" : "#1f4a68");
    for (const l of this.lamps) (l.material as THREE.MeshStandardMaterial).emissiveIntensity = this.night > 0.4 ? 2.2 : 0;
    const on = mat(WINDOW_ON, { emissive: "#ffb347" });
    const off = mat("#33414d");
    this.placeWindows.forEach((w, i) => (w.material = this.night > 0.4 && i % 3 !== 0 ? on : off));
  }

  // ---------- interaction ----------

  private pickAt(ev: PointerEvent): Pick {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.pickables.filter((o) => o.visible), true);
    // people first: they are small and usually standing in front of something bigger
    const person = hits.find((h) => h.object.userData.pick?.type === "person" && h.distance < 400);
    return (person ?? hits[0])?.object.userData.pick ?? null;
  }

  private onMove = (ev: PointerEvent) => {
    if (ev.pointerType === "touch") return;
    const p = this.pickAt(ev);
    const key = (x: Pick) => (x ? JSON.stringify(x) : "");
    if (key(p) !== key(this.hovered)) {
      this.hovered = p;
      this.renderer.domElement.style.cursor = p ? "pointer" : "";
      this.ev.onHover(p);
    }
  };
  private onDown = (ev: PointerEvent) => {
    this.downAt = { x: ev.clientX, y: ev.clientY, t: performance.now() };
  };
  private onUp = (ev: PointerEvent) => {
    const d = this.downAt;
    this.downAt = null;
    if (!d || Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 6 || performance.now() - d.t > 600) return;
    const p = this.pickAt(ev);
    this.ev.onPick(p);
  };
  private onLeave = () => {
    this.hovered = null;
    this.ev.onHover(null);
  };

  /** Highlight and (optionally) fly to something. */
  select(p: Pick, fly = true) {
    this.selected = p;
    this.follow = p?.type === "person" ? p.username : null;
    if (!p || !fly) return;
    const at = this.positionOf(p);
    if (!at) return;
    let offset = this.camera.position.clone().sub(this.controls.target);
    offset.setLength(Math.min(offset.length(), p.type === "person" ? 48 : 70));
    // look at a person from the side they're standing on (the door side of a building), not from behind the building
    const user = p.type === "person" ? p.username : null;
    const b = user ? this.bodies.get(user) : null;
    if (b?.visible) {
      const pl = this.layout.places.find((x) => x.id === b.person.at);
      const home = this.layout.homes.find((x) => x.owner === user);
      const from = pl ? new THREE.Vector2(pl.x, pl.z) : home ? new THREE.Vector2(home.x, home.z) : null;
      const dir = from ? b.pos.clone().sub(from) : null;
      if (dir && dir.length() > 0.5) {
        dir.normalize();
        offset = new THREE.Vector3(dir.x * 30, 24, dir.y * 30);
      }
    }
    this.flyTo(new THREE.Vector3(at.x, 0, at.y), offset);
  }

  private flight: { from: THREE.Vector3; to: THREE.Vector3; camFrom: THREE.Vector3; camTo: THREE.Vector3; t0: number } | null = null;
  private flyTo(target: THREE.Vector3, offset: THREE.Vector3) {
    this.flight = { from: this.controls.target.clone(), to: target, camFrom: this.camera.position.clone(), camTo: target.clone().add(offset), t0: performance.now() };
  }

  positionOf(p: Pick): THREE.Vector2 | null {
    if (!p) return null;
    if (p.type === "person") {
      const b = this.bodies.get(p.username);
      if (!b) return null;
      if (!b.visible) {
        const h = this.layout.homes.find((x) => x.owner === p.username);
        return h ? new THREE.Vector2(h.x, h.z) : null;
      }
      return b.pos.clone();
    }
    if (p.type === "home") {
      const h = this.layout.homes.find((x) => x.owner === p.owner);
      return h ? new THREE.Vector2(h.x, h.z) : null;
    }
    const pl = this.layout.places.find((x) => x.id === p.id);
    return pl ? new THREE.Vector2(pl.x, pl.z) : null;
  }

  private fit() {
    const w = this.host.clientWidth || 1;
    const h = this.host.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = `${w}px`;
    this.renderer.domElement.style.height = `${h}px`;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // ---------- the loop ----------

  private loop = () => {
    if (this.disposed) return;
    this.frame = requestAnimationFrame(this.loop);
    const t = performance.now();
    const dt = Math.min(0.1, (t - this.last) / 1000);
    this.last = t;

    if (this.flight) {
      const k = Math.min(1, (t - this.flight.t0) / 900);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      this.controls.target.lerpVectors(this.flight.from, this.flight.to, e);
      this.camera.position.lerpVectors(this.flight.camFrom, this.flight.camTo, e);
      if (k >= 1) this.flight = null;
    } else if (this.follow) {
      const b = this.bodies.get(this.follow);
      if (b?.visible && b.path.length) {
        const dx = b.pos.x - this.controls.target.x;
        const dz = b.pos.y - this.controls.target.z;
        this.controls.target.x += dx * 0.08;
        this.controls.target.z += dz * 0.08;
        this.camera.position.x += dx * 0.08;
        this.camera.position.z += dz * 0.08;
      }
    }
    // keep the camera over the town
    const tg = this.controls.target;
    tg.x = THREE.MathUtils.clamp(tg.x, -150, 110);
    tg.z = THREE.MathUtils.clamp(tg.z, -110, 100);
    tg.y = 0;
    this.controls.update();

    for (const b of this.bodies.values()) this.step(b, dt, t);
    this.renderer.render(this.scene, this.camera);
    this.place();
  };

  private step(b: Body, dt: number, t: number) {
    let walking = false;
    if (b.path.length) {
      const next = b.path[0];
      const d = next.clone().sub(b.pos);
      const len = d.length();
      const speed = 7.5 * b.person.look.pace;
      if (len < 0.3) {
        b.path.shift();
        if (!b.path.length) {
          b.idleAt = t + 4000 + Math.random() * 6000;
          if (b.person.doing === "asleep" || b.person.doing === "away") {
            b.visible = false;
            b.root.visible = false;
          }
        }
      } else {
        d.multiplyScalar(Math.min(len, speed * dt) / len);
        b.pos.add(d);
        b.heading = Math.atan2(d.x, d.y);
        walking = true;
      }
    } else if (!this.reduced && b.visible && t > b.idleAt) {
      // shuffle a little while standing around: people don't stand perfectly still
      const p = b.person;
      b.idleTarget = new THREE.Vector2(p.x + (Math.random() - 0.5) * 2.4, p.z + (Math.random() - 0.5) * 2.4);
      b.path = [b.idleTarget];
      b.idleAt = t + 6000 + Math.random() * 12000;
    }
    if (!b.visible) return;
    b.root.position.set(b.pos.x, b.person.at === "pier" ? 1.1 : 0, b.pos.y);
    let face = b.heading;
    if (!walking) {
      // stand facing the nearest person at the same place (looks like a conversation), else keep the last heading
      let best: Body | null = null;
      let bd = 5;
      for (const o of this.bodies.values()) if (o !== b && o.visible && o.person.at === b.person.at && b.person.at !== "home") {
        const dd = o.pos.distanceTo(b.pos);
        if (dd < bd) {
          bd = dd;
          best = o;
        }
      }
      if (best) face = Math.atan2(best.pos.x - b.pos.x, best.pos.y - b.pos.y);
    }
    let diff = face - b.root.rotation.y;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    b.root.rotation.y += diff * Math.min(1, dt * 8);
    b.phase += dt * (walking ? 9 * b.person.look.pace : 1.4);
    const swing = walking ? Math.sin(b.phase) * 0.7 : 0;
    b.legL.rotation.x = swing;
    b.legR.rotation.x = -swing;
    const onPhone = !walking && !!b.person.bubble && b.person.bubble.ago <= 4;
    b.armL.rotation.x = -swing * 0.8;
    b.armR.rotation.x = onPhone ? -1.6 : swing * 0.8 + (walking || this.reduced ? 0 : Math.sin(b.phase) * 0.04);
    b.root.children[0].position.y = walking ? Math.abs(Math.sin(b.phase)) * 0.08 : 0;
  }

  /** Move the HTML labels and bubbles to where their things are on screen. */
  private place() {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    const dist = this.camera.position.distanceTo(this.controls.target);
    const v = new THREE.Vector3();
    const show = (el: HTMLElement, at: THREE.Vector3) => {
      v.copy(at).project(this.camera);
      if (v.z > 1 || v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1) {
        el.style.display = "none";
        return false;
      }
      el.style.display = "";
      el.style.transform = `translate(-50%, -100%) translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px)`;
      return true;
    };
    for (const o of this.overlays) {
      const ok = (o.near === 0 || dist < o.near) && (o.far === 0 || dist > o.far);
      if (!ok) {
        o.el.style.display = "none";
        continue;
      }
      const owner = o.el.dataset.owner;
      if (owner && this.bodies.get(owner)?.person.doing !== "asleep") {
        o.el.style.display = "none";
        continue;
      }
      show(o.el, o.at);
    }

    // speech bubbles: the selected person's always, otherwise the freshest few that are on screen
    const sel = this.selected?.type === "person" ? this.selected.username : null;
    const fresh = [...this.bubbleEls.entries()]
      .map(([u, o]) => ({ u, o, b: this.bodies.get(u)! }))
      .filter((x) => x.b?.visible)
      .sort((a, b) => Number(a.o.el.dataset.ago) - Number(b.o.el.dataset.ago));
    let shown = 0;
    const max = dist < 90 ? 5 : 3;
    for (const x of fresh) {
      const head = new THREE.Vector3(x.b.pos.x, x.b.root.position.y + 2.2 * x.b.person.look.height, x.b.pos.y);
      const want = x.u === sel || (shown < max && Number(x.o.el.dataset.ago) <= 15);
      if (!want || !show(x.o.el, head)) {
        x.o.el.style.display = "none";
        continue;
      }
      x.o.el.classList.toggle("is-selected", x.u === sel);
      if (x.u !== sel) shown++;
    }

    // a name over whoever is hovered or selected
    const tagFor = this.hovered?.type === "person" ? this.hovered.username : sel;
    const tb = tagFor ? this.bodies.get(tagFor) : null;
    if (tb?.visible && !(this.bubbleEls.has(tagFor!) && this.bubbleEls.get(tagFor!)!.el.style.display !== "none")) {
      this.nameTag.textContent = tb.person.name;
      show(this.nameTag, new THREE.Vector3(tb.pos.x, tb.root.position.y + 2.2 * tb.person.look.height, tb.pos.y));
    } else this.nameTag.style.display = "none";
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    const el = this.renderer.domElement;
    el.removeEventListener("pointermove", this.onMove);
    el.removeEventListener("pointerdown", this.onDown);
    el.removeEventListener("pointerup", this.onUp);
    el.removeEventListener("pointerleave", this.onLeave);
    this.controls.dispose();
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.InstancedMesh) o.geometry.dispose();
    });
    for (const m of mats.values()) m.dispose();
    mats.clear();
    geoCache.clear();
    this.renderer.dispose();
    el.remove();
    this.overlayRoot.replaceChildren();
  }
}
