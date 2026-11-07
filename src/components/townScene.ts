import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { WORLD, type TownCompanion, type TownGrave, type TownLayout, type TownPerson } from "@/lib/town";
import { CATS, type CatId, type CatInfo } from "@/lib/townCats";
import { TIDE_HIGH, TIDE_LOW, surfFor, tideFor } from "@/lib/tide";
import { isWeatherKind, lampLevel, presetWeather, weatherFor, type Weather } from "@/lib/weather";
import { buildBuildings, type Buildings } from "./town/buildings";
import { buildGround, type Ground } from "./town/ground";
import { buildSmoke, type Smoke } from "./town/smoke";
import { buildWalls, type Walls } from "./town/walls";
import { U } from "./town/materials";
import { pickBuilding } from "./town/pick";
import { People } from "./town/people";
import { buildBirds, type Birds } from "./town/birds";
import { Cats } from "./town/cats";
import { Graves } from "./town/graves";
import { buildFerry, type Ferry } from "./town/ferry";
import { buildProps, type Props } from "./town/props";
import { buildRain, type Rain } from "./town/rain";
import { StreetIndex } from "./town/roads";
import { planTraffic } from "./town/route";
import { Rides } from "./town/rides";
import { Sky, SUN_TARGET } from "./town/sky";
import { buildTraffic, type Traffic } from "./town/traffic";
import { Router } from "./town/walk";

/**
 * The town in 3D, drawn entirely from code (no image files). This file only puts the pieces together: the ground and sea, the buildings,
 * the street furniture, the sky, the people; and runs the camera, the picking, the labels and the clock. The page hands it the layout
 * once and the people every few seconds; the people walk to wherever they are now, along the roads.
 */

export type Pick = { type: "person"; username: string } | { type: "cat"; id: CatId } | { type: "place"; id: string } | { type: "home"; owner: string } | null;

export interface SceneEvents {
  onPick: (p: Pick) => void;
  onHover: (p: Pick) => void;
}

/** What the camera may look at: the town, with a little room (and a stretch of the sea in front). */
const BOUNDS = { x0: -135, x1: 98, z0: -104, z1: 120 };
/** Where the camera itself may be: inside the three walls and under their tops, out over the water as far as the open end. */
const EYE = { x0: WORLD.west + 4, x1: WORLD.east - 4, z0: WORLD.north + 4, z1: 360, y1: 150 };

/** Picture quality, best first. A slow machine steps down by itself and never back up. */
const TIERS = [
  { dpr: 2, shadow: 2048 },
  { dpr: 1.5, shadow: 1024 },
  { dpr: 1.25, shadow: 0 },
  { dpr: 1, shadow: 0 },
] as const;

/** A label in the page that follows something in the world. */
interface Tag {
  el: HTMLElement;
  at: THREE.Vector3;
  /** shown only when the camera is closer than `near` (0 = no limit) and farther than `far` (0 = no limit) */
  near: number;
  far: number;
  owner?: string;
  on: boolean;
  tx: string;
  /** half the label's width in pixels, measured once the first time it is on screen (phone view only) */
  half?: number;
}

const easeInOut = (k: number) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);

export class TownScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private sun: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private fog = new THREE.Fog("#9cc7de", 260, 640);
  private ground: Ground;
  private walls: Walls;
  private buildings: Buildings;
  private smoke: Smoke;
  private traffic: Traffic;
  private birds: Birds;
  private ferry: Ferry;
  private rain: Rain;
  /** the sky over the town right now (from the date, unless the address asks for a particular one) */
  private wx: Weather = weatherFor(0);
  private wxForced: Weather | null = null;
  /** a particular tide (0 low .. 1 high) and surf (0 flat .. 1 big) to look at, for the address bar and the tests */
  private seaForced: { tide: number | null; surf: number | null; sea: number | null } = { tide: null, surf: null, sea: null };
  private lastDamp = -1;
  private props: Props;
  private sky = new Sky();
  private router: Router;
  private people: People;
  private rides: Rides;
  private graves: Graves;
  private cats: Cats;
  private ring: THREE.Mesh;

  private tags: Tag[] = [];
  private bubbles = new Map<string, Tag>();
  private nameTag: Tag;
  private persons = new Map<string, TownPerson>();

  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private downAt: { x: number; y: number; t: number } | null = null;
  private selected: Pick = null;
  private hovered: Pick = null;
  private follow: string | null = null;
  private followCat: CatId | null = null;
  private flight: { from: THREE.Vector3; to: THREE.Vector3; camFrom: THREE.Vector3; camTo: THREE.Vector3; t0: number } | null = null;

  private now: number;
  private nowAt = performance.now();
  private clockAt = -1e9;
  private lastNight = -1;
  private lightsDirty = true;
  private lastSet = performance.now();
  private sunDir = new THREE.Vector3(0.4, 0.8, 0.3);
  private shadowAt = { x: NaN, z: NaN, half: 0, sun: new THREE.Vector3() };

  private frame = 0;
  private last = performance.now();
  private started = performance.now();
  private running = false;
  private onScreen = true;
  private disposed = false;
  private reduced: boolean;
  private coarse: boolean;
  private tier: number;
  private locked: boolean;
  private slow = 0;
  private avg = { n: 0, sum: 0, at: performance.now() };
  private resize: ResizeObserver;
  /** a phone-width view: fewer, narrower speech bubbles so the town stays visible */
  private compact = false;
  /** screen positions (x, y pairs) of the speech bubbles already up this frame */
  private up: number[] = [];
  private seen: IntersectionObserver | null = null;
  private tmp = new THREE.Vector3();
  private tmp2 = new THREE.Vector3();

  constructor(private host: HTMLElement, private overlayRoot: HTMLElement, private layout: TownLayout, people: TownPerson[], now: number, private ev: SceneEvents) {
    this.now = now;
    this.reduced = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.coarse = typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
    const q = new URLSearchParams(location.search).get("q");
    this.locked = q !== null && /^[0-3]$/.test(q);
    this.tier = this.locked ? Number(q) : this.coarse ? 2 : 0;
    const wq = new URLSearchParams(location.search).get("weather");
    if (isWeatherKind(wq)) this.wxForced = presetWeather(wq);
    const num = (k: string): number | null => {
      const v = new URLSearchParams(location.search).get(k);
      const n = v === null || v === "" ? NaN : Number(v);
      return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
    };
    this.seaForced = { tide: num("tide"), surf: num("surf"), sea: num("sea") };

    this.renderer = new THREE.WebGLRenderer({ antialias: !this.coarse, powerPreference: "high-performance" });
    this.renderer.shadowMap.enabled = TIERS[this.tier].shadow > 0;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const el = this.renderer.domElement;
    el.style.display = "block";
    el.style.touchAction = "none";
    host.appendChild(el);

    this.camera = new THREE.PerspectiveCamera(38, 1, 0.5, 1800);
    this.camera.position.set(30, 125, 160);
    this.controls = new OrbitControls(this.camera, el);
    this.controls.target.set(-22, 0, -4);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = 1.32;
    this.controls.minDistance = 14;
    this.controls.maxDistance = 280;
    this.controls.screenSpacePanning = false;
    this.controls.addEventListener("start", () => {
      this.follow = null;
      this.followCat = null;
      this.flight = null;
    });

    this.scene.fog = this.fog;
    this.scene.background = this.fog.color;
    this.hemi = new THREE.HemisphereLight("#cfe6ff", "#4a5a3a", 0.9);
    this.sun = new THREE.DirectionalLight("#fff1d6", 2.2);
    this.sun.castShadow = TIERS[this.tier].shadow > 0;
    this.sun.shadow.mapSize.set(TIERS[this.tier].shadow || 1024, TIERS[this.tier].shadow || 1024);
    this.sun.shadow.camera.near = 10;
    this.sun.shadow.camera.far = 760;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.35;
    this.sun.target.position.copy(SUN_TARGET);
    this.scene.add(this.hemi, this.sun, this.sun.target, this.sky.mesh);

    // --- the world ---
    const streets = new StreetIndex(layout);
    this.ground = buildGround(layout, streets);
    this.buildings = buildBuildings(layout);
    this.smoke = buildSmoke(this.buildings.chimneys);
    this.rain = buildRain();
    // the buses and cars first: the parked cars and the street furniture keep out of their way
    const plan = planTraffic(layout, streets);
    this.traffic = buildTraffic(plan);
    this.traffic.step(now);
    this.props = buildProps(layout, streets, this.ground.surface, now, { avoid: plan.posts, nearLane: plan.nearLane });
    this.birds = buildBirds(layout, this.ground.surface);
    this.ferry = buildFerry({ reduced: this.reduced });
    this.router = new Router(layout);
    this.people = new People(layout, this.ground.surface, this.router, this.reduced);
    // the residents' own cars, motorbikes and bicycles: only the ones whose owner is out in them
    this.rides = new Rides(this.router, plan.car, this.reduced ? 0 : 1);
    this.people.setRides(this.reduced ? null : this.rides);
    this.graves = new Graves(layout, this.ground.surface);
    this.cats = new Cats(layout, this.ground.surface, this.router, this.reduced);
    // the strays shelter from the same sky the town is showing (a forced one included)
    this.cats.rainy = (ms) => (this.wxForced ?? weatherFor(ms)).rain > 0.12;
    this.walls = buildWalls();
    this.scene.add(this.ground.group, this.walls.group, this.buildings.group, this.smoke.mesh, this.props.group, this.traffic.group, this.birds.group, this.ferry.group, this.people.group, this.rides.group, this.graves.group, this.cats.group, this.rain.mesh);

    // the ring under whoever is selected
    const ringGeo = new THREE.RingGeometry(0.85, 1.12, 40).rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({ color: "#ffd36b", transparent: true, opacity: 0.9, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8, fog: false });
    this.ring = new THREE.Mesh(ringGeo, ringMat);
    this.ring.visible = false;
    this.ring.renderOrder = 30;
    this.scene.add(this.ring);

    // --- labels ---
    this.nameTag = this.addTag("div", "town-tag", "", new THREE.Vector3(), 0, 0);
    this.nameTag.el.style.display = "none";
    for (const d of layout.districts) this.addTag("div", "town-district", d.name, new THREE.Vector3(d.x, 6, d.z), 0, 95);
    for (const p of layout.places) {
      const top = this.ground.surface(p.x, p.z) + (p.shape === "hall" ? p.h + 3.2 : Math.max(p.h, 1.5) + 1.8);
      this.addTag("div", "town-place", p.name, new THREE.Vector3(p.x, top, p.z), 85, 0);
    }
    for (const h of layout.homes) {
      const z = this.addTag("div", "town-zzz", "z z", new THREE.Vector3(h.x, this.ground.surface(h.x, h.z) + h.floors * 2.9 + 3.4, h.z), 70, 0);
      z.owner = h.owner;
    }

    this.applyTier();
    this.fit();
    this.applyClock(true);
    this.setPeople(people, now, true);
    // a tall phone screen sees less of the town side to side: start further back
    if (this.camera.aspect < 1) {
      const k = Math.min(1.25 / this.camera.aspect, 1.85);
      const off = this.camera.position.clone().sub(this.controls.target);
      // further out sideways, but not higher than the walls allow
      this.camera.position.set(this.controls.target.x + off.x * k, this.controls.target.y + off.y * Math.min(k, 1.2), this.controls.target.z + off.z * k);
    }

    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(host);
    if (typeof IntersectionObserver !== "undefined") {
      this.seen = new IntersectionObserver((e) => {
        this.onScreen = e[e.length - 1].isIntersecting;
        this.onScreen ? this.start() : this.stop();
      });
      this.seen.observe(host);
    }
    el.addEventListener("pointermove", this.onMove);
    el.addEventListener("pointerdown", this.onDown);
    el.addEventListener("pointerup", this.onUp);
    el.addEventListener("pointerleave", this.onLeave);
    el.addEventListener("webglcontextlost", this.onLost);
    document.addEventListener("visibilitychange", this.onVisible);
    if (new URLSearchParams(location.search).has("stats")) (window as unknown as { __town?: TownScene }).__town = this;
    this.start();
  }

  // ---------- labels ----------

  private addTag(tagName: string, cls: string, text: string, at: THREE.Vector3, near: number, far: number): Tag {
    const el = document.createElement(tagName);
    el.className = cls;
    el.textContent = text;
    el.style.display = "none";
    this.overlayRoot.appendChild(el);
    const t: Tag = { el, at, near, far, on: false, tx: "" };
    this.tags.push(t);
    return t;
  }

  private syncBubble(p: TownPerson) {
    let t = this.bubbles.get(p.username);
    if (!p.bubble) {
      if (t) {
        t.el.remove();
        this.bubbles.delete(p.username);
      }
      return;
    }
    if (!t) {
      const el = document.createElement("a");
      el.className = "town-bubble";
      el.style.display = "none";
      this.overlayRoot.appendChild(el);
      t = { el, at: new THREE.Vector3(), near: 0, far: 0, on: false, tx: "" };
      this.bubbles.set(p.username, t);
    }
    const a = t.el as HTMLAnchorElement;
    // a few words overheard in passing have no post behind them: a plain bubble, not a link
    if (p.bubble.postId) a.href = `/p/${p.bubble.postId}`;
    else a.removeAttribute("href");
    if (a.textContent !== p.bubble.text) a.textContent = p.bubble.text;
    a.dataset.ago = String(p.bubble.ago);
  }

  // ---------- people and time ----------

  setPeople(people: TownPerson[], now: number, first = false) {
    const t = performance.now();
    // a tab that was in the background has missed a lot: don't make everyone walk it all at once
    const stale = t - this.lastSet > 90_000;
    this.lastSet = t;
    this.setTime(now);
    this.persons = new Map(people.map((p) => [p.username, p]));
    this.people.set(people, first || stale);
    for (const p of people) this.syncBubble(p);
    for (const u of [...this.bubbles.keys()]) if (!this.persons.has(u)) this.syncBubble({ username: u, bubble: null } as TownPerson);
    this.lightsDirty = true;
  }

  /** The little ones who are with a resident, and the stones in the cemetery. */
  setLife(companions: TownCompanion[], graves: TownGrave[]) {
    this.people.setCompanions(companions);
    this.graves.set(graves);
  }

  /** The server's clock; between calls the scene keeps time itself. */
  setTime(now: number) {
    this.now = now;
    this.nowAt = performance.now();
    this.clockAt = -1e9;
  }

  /** Sky, light and fog for the time of day, once a second (it changes slowly). */
  private applyClock(force = false) {
    const t = performance.now();
    if (!force && t - this.clockAt < 1000) return;
    this.clockAt = t;
    const at = this.now + (t - this.nowAt);
    const wx = (this.wx = this.wxForced ?? weatherFor(at));
    const L = this.sky.update(at, wx);
    U.gloom.value = Math.max(wx.gloom, wx.mist * 0.6);
    this.applySea(at);
    const lamp = lampLevel(L.night, Math.max(wx.gloom, wx.mist * 0.6));
    U.lamp.value = lamp;
    this.smoke.tint(L.night);
    this.people.setRain(wx.rain);
    this.fog.color.copy(L.horizon);
    this.sun.color.copy(L.sunColour);
    this.sun.intensity = L.sunIntensity;
    this.sunDir.copy(L.sunPos).sub(SUN_TARGET).normalize();
    this.hemi.color.copy(L.hemiSky);
    this.hemi.groundColor.copy(L.hemiGround);
    this.hemi.intensity = L.hemiIntensity;
    if (this.lightsDirty || Math.abs(lamp - this.lastNight) > 0.01 || Math.abs(wx.gloom - this.lastDamp) > 0.03) {
      this.lastNight = lamp;
      this.lastDamp = wx.gloom;
      this.lightsDirty = false;
      const lit = this.people.lights();
      this.buildings.setLights(lamp, lit.awake, lit.busy);
      this.smoke.setActive(at, L.night, lit.awake, lit.busy, wx.gloom);
    }
  }

  /** The water: how high the tide stands and how much surf is running, from the date unless the address asks for something particular. */
  private applySea(at: number) {
    const u = (this.ground.sea.material as THREE.ShaderMaterial).uniforms;
    const f = this.seaForced;
    const tide = tideFor(at);
    const surf = surfFor(at);
    u.uLevel.value = f.tide === null ? tide.level : TIDE_LOW + (TIDE_HIGH - TIDE_LOW) * f.tide;
    u.uSea.value = f.sea ?? surf.sea;
    u.uSurf.value = f.surf ?? (f.sea !== null ? f.sea * (0.1 + 0.9 * surf.set) : surf.now);
  }

  /** What the water is doing now, for the corner of the screen. */
  seaNow(): { label: string; level: number; surf: number } {
    const at = this.now + (performance.now() - this.nowAt);
    const t = tideFor(at);
    const u = (this.ground.sea.material as THREE.ShaderMaterial).uniforms;
    return { label: t.label, level: u.uLevel.value, surf: u.uSurf.value };
  }

  /** Keep the sun's shadow box over what the camera is looking at: the closer in, the sharper. */
  private fitShadow(dist: number) {
    if (!this.sun.castShadow) return;
    const tg = this.controls.target;
    const cx = Math.round(tg.x / 8) * 8;
    const cz = Math.round(tg.z / 8) * 8;
    const half = Math.min(175, Math.max(70, Math.ceil((dist * 0.8) / 20) * 20));
    const s = this.shadowAt;
    if (cx === s.x && cz === s.z && half === s.half && s.sun.distanceToSquared(this.sunDir) < 1e-6) return;
    s.x = cx;
    s.z = cz;
    s.half = half;
    s.sun.copy(this.sunDir);
    const c = this.sun.shadow.camera;
    c.left = -half;
    c.right = half;
    c.top = half * 0.85;
    c.bottom = -half * 0.85;
    c.updateProjectionMatrix();
    this.sun.target.position.set(cx, 0, cz);
    this.sun.position.set(cx, 0, cz).addScaledVector(this.sunDir, 330);
    this.sun.target.updateMatrixWorld();
  }

  // ---------- quality ----------

  private applyTier() {
    const T = TIERS[this.tier];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, T.dpr));
    this.sun.castShadow = T.shadow > 0;
    if (T.shadow > 0 && this.sun.shadow.mapSize.x !== T.shadow) {
      this.sun.shadow.mapSize.set(T.shadow, T.shadow);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    this.shadowAt.x = NaN;
    this.rain.setLayers(this.tier >= 2 ? 2 : 3);
  }

  /** Look at one kind of weather instead of the real one (for the address bar and the tests); null goes back to the date's. */
  setWeather(kind: string | null) {
    this.wxForced = isWeatherKind(kind) ? presetWeather(kind) : null;
    this.clockAt = -1e9;
    this.applyClock(true);
  }

  private govern(ms: number, t: number) {
    if (this.locked || this.tier >= TIERS.length - 1) return;
    const a = this.avg;
    // the first seconds are spent compiling shaders and uploading: not a measure of anything
    if (t - this.started < 4000 || ms > 400) return;
    a.n++;
    a.sum += ms;
    if (t - a.at < 2000) return;
    const mean = a.sum / a.n;
    a.n = 0;
    a.sum = 0;
    a.at = t;
    this.slow = mean > 30 ? this.slow + 1 : 0;
    if (this.slow >= 2) {
      this.slow = 0;
      this.tier++;
      this.applyTier();
      this.fit();
    }
  }

  stats() {
    const i = this.renderer.info;
    return { calls: i.render.calls, triangles: i.render.triangles, geometries: i.memory.geometries, textures: i.memory.textures, tier: this.tier, buildingTriangles: this.buildings.triangles, smoking: this.smoke.lit(), vehicles: this.traffic.vehicles(), trafficTriangles: this.traffic.triangles, rides: this.rides.stats(), birds: this.birds.counts, birdTriangles: this.birds.triangles, ferryTriangles: this.ferry.triangles, catTriangles: this.cats.triangles, companions: this.people.companionStats(), graves: this.graves.count(), weather: this.wx.kind, raining: this.wx.rain >= 0.01, veil: this.rain.mesh.visible };
  }

  // ---------- interaction ----------

  private pickAt(ev: PointerEvent): Pick {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const ray = this.raycaster.ray;
    const o = ray.origin;
    const d = ray.direction;
    const person = this.people.pick(ray, ev.pointerType === "touch" || this.coarse ? 0.9 : 0.25);
    const cat = this.cats.pick(ray, ev.pointerType === "touch" || this.coarse ? 0.7 : 0.1);
    const b = pickBuilding({ ox: o.x, oy: o.y, oz: o.z, dx: d.x, dy: d.y, dz: d.z }, this.buildings.picks);
    // people and cats are small and usually stand in front of something bigger; but not through a wall
    const mine = cat && (!person || cat.t < person.t) ? cat : null;
    if (mine && (!b || mine.t < b.t + 3)) return { type: "cat", id: mine.id };
    if (person && (!b || person.t < b.t + 3)) return { type: "person", username: person.username };
    if (b) return b.box.kind === "home" ? { type: "home", owner: b.box.id } : { type: "place", id: b.box.id };
    return null;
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
    this.ev.onPick(this.pickAt(ev));
  };
  private onLeave = () => {
    this.hovered = null;
    this.ev.onHover(null);
  };
  private onLost = (e: Event) => e.preventDefault();
  private onVisible = () => (document.hidden ? this.stop() : this.start());

  /** Highlight and (optionally) fly to something. */
  select(p: Pick, fly = true) {
    this.selected = p;
    this.follow = p?.type === "person" ? p.username : null;
    this.followCat = p?.type === "cat" ? p.id : null;
    // a cat is small: let the camera come in close for one, and back out for anything else
    if (p) this.controls.minDistance = p.type === "cat" ? 4 : 14;
    if (!p || !fly) return;
    const at = this.positionOf(p);
    if (!at) return;
    let offset = this.camera.position.clone().sub(this.controls.target);
    offset.setLength(Math.min(offset.length(), p.type === "person" ? 48 : p.type === "cat" ? 12 : 70));
    // look from the side that has the door, not from behind the building
    const front = (rot: number, dist: number, high: number) => new THREE.Vector3(Math.sin(rot) * dist, high, Math.cos(rot) * dist);
    if (p.type === "person") {
      const person = this.persons.get(p.username);
      if (this.people.visible(p.username) && person) {
        const pl = this.layout.places.find((x) => x.id === person.at);
        const home = this.layout.homes.find((x) => x.owner === p.username);
        const from = pl ?? home;
        if (from) {
          const dx = at.x - from.x;
          const dz = at.z - from.z;
          const l = Math.hypot(dx, dz);
          if (l > 0.5) offset = new THREE.Vector3((dx / l) * 30, 24, (dz / l) * 30);
        }
      }
    } else if (p.type === "cat") {
      // from the south, a little above, close enough to see the animal and the spot it chose
      offset = new THREE.Vector3(3.6, 6.2, 9);
    } else if (p.type === "home") {
      const h = this.layout.homes.find((x) => x.owner === p.owner);
      if (h) offset = front(h.rot, 34, 26);
    } else {
      const pl = this.layout.places.find((x) => x.id === p.id);
      if (pl) offset = front(pl.rot, Math.min(80, Math.max(40, Math.max(pl.w, pl.d) * 1.5 + 20)), 30);
    }
    this.flyTo(new THREE.Vector3(at.x, 0, at.z), offset);
  }

  private flyTo(target: THREE.Vector3, offset: THREE.Vector3) {
    target.x = THREE.MathUtils.clamp(target.x, BOUNDS.x0, BOUNDS.x1);
    target.z = THREE.MathUtils.clamp(target.z, BOUNDS.z0, BOUNDS.z1);
    this.flight = { from: this.controls.target.clone(), to: target, camFrom: this.camera.position.clone(), camTo: target.clone().add(offset), t0: performance.now() };
    if (this.reduced) this.flight.t0 -= 1e6;
  }

  /** The three strays and where each is at this moment (for the sidebar). */
  catList(): CatInfo[] {
    return this.cats.list(this.now + (performance.now() - this.nowAt));
  }

  /** Where something is in the world, ground level (the door of a house for a sleeper). */
  positionOf(p: Pick): { x: number; z: number } | null {
    if (!p) return null;
    if (p.type === "person") return this.people.focus(p.username);
    if (p.type === "cat") return this.cats.focus(p.id);
    if (p.type === "home") {
      const h = this.layout.homes.find((x) => x.owner === p.owner);
      return h ? { x: h.x, z: h.z } : null;
    }
    const pl = this.layout.places.find((x) => x.id === p.id);
    return pl ? { x: pl.x, z: pl.z } : null;
  }

  private fit() {
    const w = this.host.clientWidth || 1;
    const h = this.host.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = `${w}px`;
    this.renderer.domElement.style.height = `${h}px`;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.compact = w < 560;
    this.overlayRoot.classList.toggle("town-compact", this.compact);
    // a tall screen sees less of the town side to side, so it may stand further back
    this.controls.maxDistance = this.camera.aspect < 1 ? 400 : 280;
  }

  // ---------- the loop ----------

  private start() {
    if (this.running || this.disposed || !this.onScreen || document.hidden) return;
    this.running = true;
    this.last = performance.now();
    this.avg.at = this.last;
    this.frame = requestAnimationFrame(this.loop);
  }

  private stop() {
    this.running = false;
    cancelAnimationFrame(this.frame);
  }

  private loop = () => {
    if (!this.running || this.disposed) return;
    this.frame = requestAnimationFrame(this.loop);
    const t = performance.now();
    const raw = t - this.last;
    const dt = Math.min(0.1, raw / 1000);
    this.last = t;
    this.govern(raw, t);
    const sec = t / 1000;
    U.time.value = sec;
    // a wetter sky is a windier one
    U.wind.value = 0.4 + 0.18 * Math.sin(sec * 0.13) + 0.1 * Math.sin(sec * 0.41) + this.wx.rain * 0.35 + this.wx.cover * 0.1;

    if (this.flight) {
      const k = Math.min(1, (t - this.flight.t0) / 900);
      const e = easeInOut(k);
      this.controls.target.lerpVectors(this.flight.from, this.flight.to, e);
      this.camera.position.lerpVectors(this.flight.camFrom, this.flight.camTo, e);
      if (k >= 1) this.flight = null;
    } else if (this.follow && this.people.walking(this.follow) && this.people.position(this.follow, this.tmp)) {
      const k = 1 - Math.exp(-dt * 5);
      const dx = (this.tmp.x - this.controls.target.x) * k;
      const dz = (this.tmp.z - this.controls.target.z) * k;
      this.controls.target.x += dx;
      this.controls.target.z += dz;
      this.camera.position.x += dx;
      this.camera.position.z += dz;
    } else if (this.followCat && this.cats.position(this.followCat, this.tmp)) {
      const k = 1 - Math.exp(-dt * 5);
      const dx = (this.tmp.x - this.controls.target.x) * k;
      const dz = (this.tmp.z - this.controls.target.z) * k;
      this.controls.target.x += dx;
      this.controls.target.z += dz;
      this.camera.position.x += dx;
      this.camera.position.z += dz;
    }
    // keep the camera over the town
    const tg = this.controls.target;
    tg.x = THREE.MathUtils.clamp(tg.x, BOUNDS.x0, BOUNDS.x1);
    tg.z = THREE.MathUtils.clamp(tg.z, BOUNDS.z0, BOUNDS.z1);
    tg.y = 0;
    this.controls.update();
    const cp = this.camera.position;
    cp.x = THREE.MathUtils.clamp(cp.x, EYE.x0, EYE.x1);
    cp.z = THREE.MathUtils.clamp(cp.z, EYE.z0, EYE.z1);
    cp.y = THREE.MathUtils.clamp(cp.y, 2.5, EYE.y1);
    const dist = this.camera.position.distanceTo(tg);
    // the nearer the camera, the nearer the near plane can be; this keeps the depth buffer honest from far away
    const near = THREE.MathUtils.clamp(dist / 60, 0.4, 6);
    // haze starts behind what the camera is looking at, so the town is clear from far away and the distance still fades
    // mist and rain bring the haze in close
    const { mist, rain } = this.wx;
    this.fog.near = Math.max(8, dist + 120 - mist * 190 - rain * 70);
    this.fog.far = Math.max(this.fog.near + 60, dist + 560 - mist * 390 - rain * 170);
    this.rain.set(rain, THREE.MathUtils.clamp(1.3 - dist / 300, 0.35, 1), this.camera.aspect, Math.min(0.3, this.wx.gloom * 0.17 + mist * 0.12));
    if (Math.abs(near - this.camera.near) > 0.05) {
      this.camera.near = near;
      this.camera.updateProjectionMatrix();
    }

    this.applyClock();
    this.fitShadow(dist);
    this.sky.follow(this.camera);
    this.people.step(dt, sec);
    this.cats.step(dt, sec, this.now + (t - this.nowAt));
    this.smoke.step(dt);
    if (!this.reduced) this.traffic.step(this.now + (t - this.nowAt));
    this.rides.step(dt, this.now + (t - this.nowAt));
    if (this.lightsDirty) this.applyClock(true);
    this.updateRing(sec);
    this.renderer.render(this.scene, this.camera);
    this.place(dist);
  };

  private updateRing(sec: number) {
    const sel = this.selected?.type === "person" ? this.selected.username : null;
    const cat = this.selected?.type === "cat" ? this.selected.id : null;
    const found = sel ? this.people.position(sel, this.tmp2) : cat ? this.cats.position(cat, this.tmp2) : false;
    if (found) {
      this.ring.visible = true;
      // a cat is smaller than a person, and sits on whatever it sits on: the ring goes on the ground under it
      const k = (1 + 0.07 * Math.sin(sec * 4)) * (cat ? 0.6 : 1);
      this.ring.position.set(this.tmp2.x, (cat ? this.cats.ground(cat) : this.tmp2.y) + 0.1, this.tmp2.z);
      this.ring.scale.set(k, 1, k);
    } else this.ring.visible = false;
  }

  /** Move the HTML labels and bubbles to where their things are on screen. */
  private place(dist: number) {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    const v = this.tmp;
    // `edge`: keep this many pixels clear at the sides, so a bubble never runs off the screen
    const show = (t: Tag, at: THREE.Vector3, edge = 0): boolean => {
      v.copy(at).project(this.camera);
      if (v.z > 1 || v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1) {
        hide(t);
        return false;
      }
      if (edge) {
        const px = ((v.x + 1) / 2) * w;
        if (px < edge || px > w - edge) {
          hide(t);
          return false;
        }
      }
      if (!t.on) {
        t.el.style.display = "";
        t.on = true;
      }
      const tx = `translate(-50%, -100%) translate(${Math.round(((v.x + 1) / 2) * w)}px, ${Math.round(((1 - v.y) / 2) * h)}px)`;
      if (tx !== t.tx) {
        t.tx = tx;
        t.el.style.transform = tx;
      }
      return true;
    };
    const hide = (t: Tag) => {
      if (t.on) {
        t.el.style.display = "none";
        t.on = false;
      }
    };

    for (const t of this.tags) {
      if (t === this.nameTag) continue;
      if ((t.near !== 0 && dist >= t.near) || (t.far !== 0 && dist <= t.far)) {
        hide(t);
        continue;
      }
      if (t.owner && this.persons.get(t.owner)?.doing !== "asleep") {
        hide(t);
        continue;
      }
      // on a phone a name that would be cut off by the screen edge is left out until it is panned into view
      if (this.compact && t.on && t.half === undefined) t.half = t.el.offsetWidth / 2;
      show(t, t.at, this.compact ? (t.half ?? 0) + 4 : 0);
    }

    // speech bubbles: the selected person's always, otherwise the freshest few that are on screen
    const sel = this.selected?.type === "person" ? this.selected.username : null;
    // the selected person's bubble is placed first, then the freshest; one never sits on top of another
    const fresh = [...this.bubbles.entries()]
      .filter(([u]) => this.people.voice(u))
      .sort((a, b) => (a[0] === sel ? -1 : b[0] === sel ? 1 : Number(a[1].el.dataset.ago) - Number(b[1].el.dataset.ago)));
    for (const [u, t] of this.bubbles) if (!this.people.voice(u)) hide(t);
    let shown = 0;
    const max = this.compact ? 2 : dist < 90 ? 5 : 3;
    const edge = this.compact ? 84 : 0;
    const clearX = this.compact ? 156 : 220;
    const clearY = this.compact ? 62 : 58;
    const up = this.up;
    up.length = 0;
    for (const [u, t] of fresh) {
      this.people.head(u, t.at, 0.35);
      const want = u === sel || (shown < max && Number(t.el.dataset.ago) <= 15);
      if (!want) {
        hide(t);
        continue;
      }
      const v = this.tmp.copy(t.at).project(this.camera);
      const sx = ((v.x + 1) / 2) * w;
      const sy = ((1 - v.y) / 2) * h;
      let free = true;
      if (u !== sel) for (let i = 0; i < up.length; i += 2) if (Math.abs(up[i] - sx) < clearX && Math.abs(up[i + 1] - sy) < clearY) free = false;
      if (!free || !show(t, t.at, u === sel ? 0 : edge)) {
        hide(t);
        continue;
      }
      up.push(sx, sy);
      if (u !== sel) shown++;
      t.el.classList.toggle("is-selected", u === sel);
    }

    // a name over whoever is hovered or selected
    const tagFor = this.hovered?.type === "person" ? this.hovered.username : sel;
    const named = tagFor ? this.persons.get(tagFor) : null;
    const bubbleUp = tagFor ? this.bubbles.get(tagFor)?.on : false;
    const stray = this.hovered?.type === "cat" ? this.hovered.id : this.selected?.type === "cat" ? this.selected.id : null;
    if (named && !bubbleUp && this.people.head(named.username, this.nameTag.at, 0.35)) {
      if (this.nameTag.el.textContent !== named.name) this.nameTag.el.textContent = named.name;
      show(this.nameTag, this.nameTag.at);
    } else if (!named && stray && this.cats.head(stray, this.nameTag.at, 0.25)) {
      if (this.nameTag.el.textContent !== CATS[stray].name) this.nameTag.el.textContent = CATS[stray].name;
      show(this.nameTag, this.nameTag.at);
    } else hide(this.nameTag);
  }

  // ---------- the end ----------

  dispose() {
    this.disposed = true;
    this.stop();
    this.resize.disconnect();
    this.seen?.disconnect();
    document.removeEventListener("visibilitychange", this.onVisible);
    const el = this.renderer.domElement;
    el.removeEventListener("pointermove", this.onMove);
    el.removeEventListener("pointerdown", this.onDown);
    el.removeEventListener("pointerup", this.onUp);
    el.removeEventListener("pointerleave", this.onLeave);
    el.removeEventListener("webglcontextlost", this.onLost);
    this.controls.dispose();
    this.people.dispose();
    this.rides.dispose();
    this.graves.dispose();
    this.cats.dispose();
    this.buildings.dispose();
    this.smoke.dispose();
    this.traffic.dispose();
    this.birds.dispose();
    this.ferry.dispose();
    this.rain.dispose();
    this.props.dispose();
    this.sky.dispose();
    this.walls.dispose();
    this.ground.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
    this.ring.geometry.dispose();
    (this.ring.material as THREE.Material).dispose();
    this.sun.shadow.map?.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    el.remove();
    this.overlayRoot.replaceChildren();
    const w = window as unknown as { __town?: TownScene };
    if (w.__town === this) delete w.__town;
  }
}
