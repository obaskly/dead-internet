import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { ENCLOSED_SHAPES, WORLD, type TownCompanion, type TownGrave, type TownLayout, type TownMarks, type TownPerson, type TownWork } from "@/lib/town";
import { CATS, type CatId, type CatInfo } from "@/lib/townCats";
import { TIDE_HIGH, TIDE_LOW, surfFor, tideFor } from "@/lib/tide";
import { isWeatherKind, lampLevel, presetWeather, weatherFor, wetnessFor, type Weather } from "@/lib/weather";
import { boxesAround, labelFade, placeReach, roomiestAzimuth, shortenBoom, type Footprint } from "@/lib/townCamera";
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
import { Works } from "./town/works";
import { buildFerry, type Ferry } from "./town/ferry";
import { buildProps, type Props } from "./town/props";
import { buildRain, type Rain } from "./town/rain";
import { StreetIndex } from "./town/roads";
import { planTraffic } from "./town/route";
import { Rides } from "./town/rides";
import { Sky, SUN_TARGET } from "./town/sky";
import { TownSound, type SoundFeed, type SoundState } from "./town/sound";
import { buildTraffic, type BusNear, type Traffic } from "./town/traffic";
import { Router } from "./town/walk";
import { Festive } from "./town/festive";
import { frostFor } from "@/lib/townSeason";

/**
 * The town in 3D, drawn entirely from code (no image files). This file only puts the pieces together: the ground and sea, the buildings,
 * the street furniture, the sky, the people; and runs the camera, the picking, the labels and the clock. The page hands it the layout
 * once and the people every few seconds; the people walk to wherever they are now, along the roads.
 */

export type Pick = { type: "person"; username: string } | { type: "cat"; id: CatId } | { type: "place"; id: string } | { type: "home"; owner: string } | null;

export interface SceneEvents {
  onPick: (p: Pick) => void;
  onHover: (p: Pick) => void;
  /** walking with a resident has started (their username) or ended (null) */
  onWalk?: (username: string | null) => void;
  /** the sound went off, is waiting for the first tap, or came on */
  onSound?: (state: SoundState) => void;
}

/** What the camera may look at: the town, with a little room (and a stretch of the sea in front). */
const BOUNDS = { x0: -135, x1: 98, z0: -104, z1: 120 };
/** Where the camera itself may be: inside the three walls and under their tops, out over the water as far as the open end. */
const EYE = { x0: WORLD.west + 4, x1: WORLD.east - 4, z0: WORLD.north + 4, z1: 360, y1: 150 };

/** The ordinary camera: how low it may go, how close it may come, and the lowest the eye may sit. */
const LOOK = { polar: 1.45, minDist: 8, catMinDist: 4, eyeY: 2.0 };
/** Walking with a resident: the chase camera's limits and where it starts (all in metres, the town's units). */
const WALKCAM = { polar: 1.52, minDist: 2.5, maxDist: 30, near: 0.2, head: 1.5, back: 6.5, rise: 1.2, eyeAbove: 1.0, minBoom: 0.8, driftAfterMs: 1500 };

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
  /** over how many units of distance the label fades in and out at its near/far edge (0 = it just switches) */
  band: number;
  owner?: string;
  on: boolean;
  tx: string;
  /** the opacity last written to the page */
  op: number;
  /** half the label's width and its height in pixels, measured the first time it is on screen (and again after a resize) */
  half?: number;
  tall?: number;
  /** a place name: these are thinned out (the nearest win) so that a street-level view is not papered with far-off names */
  place?: boolean;
  /** how far the label is from the eye, and how visible it should be, worked out each frame for place names */
  eye?: number;
  fade?: number;
}

/** the room the clock box takes in the top left corner of the picture, in pixels: no place name goes under it */
const CORNER = { w: 236, h: 68 };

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
  /** the December lights, the tree, wreaths and garlands (nothing at all outside the season) */
  private festive: Festive;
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
  /** road works, shut shops, scaffolding, fallen trees and what they leave behind */
  private works: Works;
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
  /** walking with a resident: the chase camera's own state (null = the ordinary camera) */
  private walk: {
    user: string;
    /** where the visitor wants the eye, round the head: angle (0 looks along +z), distance and angle from straight up */
    az: number;
    r: number;
    phi: number;
    /** what was written to the camera last frame, to tell the visitor's own dragging and zooming from ours */
    wrote: { az: number; r: number; phi: number } | null;
    /** the horizontal boom as last drawn (it shrinks at once near a building and grows back slowly) */
    h: number;
    dragAt: number;
    /** the ordinary limits, put back exactly when the walk ends */
    saved: { polar: number; min: number; max: number; pan: boolean };
  } | null = null;
  private dragging = false;
  /** the footprints of every home and place, and the few of them near the walker this frame */
  private boxes: Footprint[];
  private nearBoxes: Footprint[] = [];
  private flight: { from: THREE.Vector3; to: THREE.Vector3; camFrom: THREE.Vector3; camTo: THREE.Vector3; t0: number } | null = null;

  /** the town's sound (off until the visitor asks; `window.__town.sound.levels()` shows what it is doing under `?stats`) */
  readonly sound: TownSound;
  private night = 0;
  private busNear: BusNear = { x: 0, z: 0, dist: Infinity, moving: false };
  private soundIn: SoundFeed = {
    input: { earX: 0, earZ: 0, camHeight: 30, zoomOut: 0.5, night: 0, hour: 12, wind: 0.3, rain: 0, surf: 0, crowd: 0, pubFolk: 0, busDist: Infinity, busMoving: false, walking: false },
    fx: 0,
    fz: 1,
    busX: 0,
    busZ: 0,
    stride: -1,
    wet: false,
  };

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
  /** place names that may show this frame (nearest first), and the screen boxes of the ones that do */
  private nearPlaces: Tag[] = [];
  private placedBoxes: number[] = [];
  private seen: IntersectionObserver | null = null;
  private tmp = new THREE.Vector3();
  private tmp2 = new THREE.Vector3();

  constructor(private host: HTMLElement, private overlayRoot: HTMLElement, private layout: TownLayout, people: TownPerson[], now: number, private ev: SceneEvents) {
    this.now = now;
    this.sound = new TownSound(
      () => this.soundFeed(),
      () => this.now + (performance.now() - this.nowAt),
      (st) => this.ev.onSound?.(st),
      typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches,
    );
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

    this.camera = new THREE.PerspectiveCamera(38, 1, 0.3, 1800);
    this.camera.position.set(30, 125, 160);
    this.controls = new OrbitControls(this.camera, el);
    this.controls.target.set(-22, 0, -4);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = LOOK.polar;
    this.controls.minDistance = LOOK.minDist;
    this.controls.maxDistance = 280;
    this.controls.screenSpacePanning = false;
    this.controls.addEventListener("start", () => {
      this.dragging = true;
      // a drag while walking only turns the view: the chase goes on
      if (this.walk) {
        this.walk.dragAt = performance.now();
        return;
      }
      this.follow = null;
      this.followCat = null;
      this.flight = null;
    });
    this.controls.addEventListener("end", () => {
      this.dragging = false;
      if (this.walk) this.walk.dragAt = performance.now();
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
    // only what a camera cannot pass through: homes and the enclosed places (an open place such as the park or the pier is no obstacle)
    const solid = new Set(layout.places.filter((p) => ENCLOSED_SHAPES.includes(p.shape)).map((p) => p.id));
    this.boxes = this.buildings.picks.filter((b) => b.kind === "home" || solid.has(b.id));
    this.smoke = buildSmoke(this.buildings.chimneys);
    this.rain = buildRain();
    // the buses and cars first: the parked cars and the street furniture keep out of their way
    const plan = planTraffic(layout, streets);
    this.traffic = buildTraffic(plan);
    this.traffic.step(now);
    this.props = buildProps(layout, streets, this.ground.surface, now, { avoid: plan.posts, nearLane: plan.nearLane });
    this.works = new Works(layout, this.ground.surface, this.buildings, this.props);
    this.scene.add(this.works.group);
    this.birds = buildBirds(layout, this.ground.surface);
    this.ferry = buildFerry({ reduced: this.reduced });
    this.router = new Router(layout);
    this.people = new People(layout, this.ground.surface, this.router, this.reduced);
    // the residents' own cars, motorbikes and bicycles: only the ones whose owner is out in them
    this.rides = new Rides(this.router, plan.car, this.reduced ? 0 : 1);
    this.people.setRides(this.reduced ? null : this.rides);
    // the bus stops and the timetable the buses run to: someone without a vehicle can take the bus a long way
    this.people.setTransit(this.reduced ? null : { stops: plan.stops, schedule: plan.schedule, offsets: plan.buses.map((x) => x.offset) });
    this.graves = new Graves(layout, this.ground.surface);
    this.cats = new Cats(layout, this.ground.surface, this.router, this.reduced);
    // the strays shelter from the same sky the town is showing (a forced one included)
    this.cats.rainy = (ms) => (this.wxForced ?? weatherFor(ms)).rain > 0.12;
    this.walls = buildWalls();
    this.festive = new Festive(layout, streets, this.ground.surface, this.buildings, plan.posts);
    this.scene.add(this.festive.group);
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
    // district names fade in as the camera pulls back; place names and sleepers' marks fade out as it comes in
    for (const d of layout.districts) this.addTag("div", "town-district", d.name, new THREE.Vector3(d.x, 6, d.z), 0, 80, 40);
    for (const p of layout.places) {
      const top = this.ground.surface(p.x, p.z) + (p.shape === "hall" ? p.h + 3.2 : Math.max(p.h, 1.5) + 1.8);
      this.addTag("div", "town-place", p.name, new THREE.Vector3(p.x, top, p.z), 85, 0, 35).place = true;
    }
    for (const h of layout.homes) {
      const z = this.addTag("div", "town-zzz", "z z", new THREE.Vector3(h.x, this.ground.surface(h.x, h.z) + h.floors * 2.9 + 3.4, h.z), 70, 0, 30);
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
    document.addEventListener("keydown", this.onKey);
    if (new URLSearchParams(location.search).has("stats")) (window as unknown as { __town?: TownScene }).__town = this;
    this.start();
  }

  // ---------- labels ----------

  private addTag(tagName: string, cls: string, text: string, at: THREE.Vector3, near: number, far: number, band = 0): Tag {
    const el = document.createElement(tagName);
    el.className = cls;
    el.textContent = text;
    el.style.display = "none";
    this.overlayRoot.appendChild(el);
    const t: Tag = { el, at, near, far, band, on: false, tx: "", op: -1 };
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
      t = { el, at: new THREE.Vector3(), near: 0, far: 0, band: 0, on: false, tx: "", op: -1 };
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

  /** What is being done to the town (road works, refits, scaffolding, fallen trees) and what it shows of it; sent with every refresh. */
  private town: { works: TownWork[]; marks: TownMarks } = { works: [], marks: { patches: [], stumps: [], toLet: [], dressed: [] } };

  setTown(works: TownWork[], marks: TownMarks) {
    this.town = { works, marks };
    // vehicles go round a dug-up road; people walk past it on the pavement
    this.router.setBlocked(works.filter((w) => w.kind === "road" && w.nodes).map((w) => w.nodes!));
    this.works.set(works, marks);
    this.festive.setEmpty(marks.toLet);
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
    this.night = L.night;
    U.gloom.value = Math.max(wx.gloom, wx.mist * 0.6);
    U.rain.value = wx.rain;
    U.wet.value = this.wxForced ? Math.min(1, wx.rain * 2.5) : wetnessFor(at);
    this.applySea(at);
    const lamp = lampLevel(L.night, Math.max(wx.gloom, wx.mist * 0.6));
    U.lamp.value = lamp;
    this.smoke.tint(L.night);
    // frost on a cold clear morning (never under a rain sky, a forced one included); the decorations look at the clock once a minute
    U.frost.value = wx.rain > 0.12 ? 0 : frostFor(at);
    this.festive.update(at);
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

  /** What the listener hears from where the camera is: asked a few times a second by the sound, never by the picture. */
  private soundFeed(): SoundFeed {
    const f = this.soundIn;
    const i = f.input;
    const c = this.controls.target;
    const cp = this.camera.position;
    const dist = cp.distanceTo(c);
    const zoomOut = THREE.MathUtils.clamp((dist - 20) / 260, 0, 1);
    // zoomed in, the ear is at what the camera looks at; zoomed out it drifts back toward the camera
    const k = this.walk ? 0 : 0.6 * zoomOut;
    i.earX = c.x + (cp.x - c.x) * k;
    i.earZ = c.z + (cp.z - c.z) * k;
    i.camHeight = Math.max(0, cp.y - this.ground.surface(cp.x, cp.z));
    i.zoomOut = zoomOut;
    i.night = this.night;
    const at = this.now + (performance.now() - this.nowAt);
    const d = new Date(at);
    i.hour = d.getUTCHours() + d.getUTCMinutes() / 60;
    i.wind = THREE.MathUtils.clamp((U.wind.value - 0.2) / 0.9, 0, 1);
    i.rain = this.wx.rain;
    i.surf = this.seaNow().surf;
    i.crowd = this.people.crowdNear(i.earX, i.earZ, 40);
    i.pubFolk = this.people.countAt("anchor");
    const bus = this.traffic.nearestBus(i.earX, i.earZ, this.busNear);
    i.busDist = bus ? this.busNear.dist : Infinity;
    i.busMoving = bus && this.busNear.moving;
    i.walking = this.walk !== null;
    f.busX = this.busNear.x;
    f.busZ = this.busNear.z;
    const fx = c.x - cp.x;
    const fz = c.z - cp.z;
    f.fx = Math.abs(fx) + Math.abs(fz) < 1e-6 ? 0 : fx;
    f.fz = Math.abs(fx) + Math.abs(fz) < 1e-6 ? 1 : fz;
    f.stride = this.walk ? this.people.stride(this.walk.user) : -1;
    f.wet = this.wx.rain > 0.1;
    return f;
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
    return { calls: i.render.calls, triangles: i.render.triangles, geometries: i.memory.geometries, textures: i.memory.textures, tier: this.tier, buildingTriangles: this.buildings.triangles, smoking: this.smoke.lit(), vehicles: this.traffic.vehicles(), trafficTriangles: this.traffic.triangles, rides: this.rides.stats(), birds: this.birds.counts, birdTriangles: this.birds.triangles, ferryTriangles: this.ferry.triangles, catTriangles: this.cats.triangles, companions: this.people.companionStats(), graves: this.graves.count(), weather: this.wx.kind, raining: this.wx.rain >= 0.01, veil: this.rain.mesh.visible, festive: this.festive.stats(), frost: U.frost.value };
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

  /** Escape ends a walk (and says so, so the page does not also close something else with the same key). */
  private onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !this.walk) return;
    e.preventDefault();
    this.endWalk(true);
  };

  /** Highlight and (optionally) fly to something. */
  select(p: Pick, fly = true) {
    // choosing someone else (or closing the card) ends a walk; choosing the walker again changes nothing
    if (this.walk) {
      if (p?.type === "person" && p.username === this.walk.user) return;
      this.endWalk(false);
    }
    this.selected = p;
    this.follow = p?.type === "person" ? p.username : null;
    this.followCat = p?.type === "cat" ? p.id : null;
    // a cat is small: let the camera come in close for one, and back out for anything else
    if (p) this.controls.minDistance = p.type === "cat" ? LOOK.catMinDist : LOOK.minDist;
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

  // ---------- walking with a resident ----------

  /** Is this resident out on foot right now, so the camera could walk with them? */
  canWalk(username: string): boolean {
    return this.people.onFoot(username);
  }

  /** Who the camera is walking with, if anyone. */
  walkingWith(): string | null {
    return this.walk?.user ?? null;
  }

  /**
   * Walk with a resident (a chase camera just behind and above them), or stop with null. Returns whether the walk is on. The walk ends
   * by itself when they go indoors, to sleep or away.
   */
  walkWith(username: string | null): boolean {
    if (username === null) {
      if (this.walk) this.endWalk(true);
      return false;
    }
    if (this.walk?.user === username) return true;
    if (!this.people.onFoot(username) || !this.people.position(username, this.tmp)) return false;
    if (this.walk) this.endWalk(false);
    const heading = this.people.heading(username) ?? 0;
    this.selected = { type: "person", username };
    this.follow = username;
    this.followCat = null;
    const c = this.controls;
    this.walk = {
      user: username,
      az: heading + Math.PI,
      r: Math.hypot(WALKCAM.back, WALKCAM.rise),
      phi: Math.atan2(WALKCAM.back, WALKCAM.rise),
      wrote: null,
      h: WALKCAM.back,
      dragAt: -1e9,
      saved: { polar: c.maxPolarAngle, min: c.minDistance, max: c.maxDistance, pan: c.enablePan },
    };
    c.maxPolarAngle = WALKCAM.polar;
    c.minDistance = WALKCAM.minDist;
    c.maxDistance = WALKCAM.maxDist;
    c.enablePan = false;
    // swing in from wherever the camera was; the loop keeps the far end of the flight on the walker as they move
    this.flight = { from: c.target.clone(), to: c.target.clone(), camFrom: this.camera.position.clone(), camTo: this.camera.position.clone(), t0: performance.now() };
    this.chaseEnds(this.flight, 0);
    if (this.reduced) this.flight.t0 -= 1e6;
    this.ev.onWalk?.(username);
    return true;
  }

  /** Where the target and the eye should be for the chase right now (the walker's head, and a boom behind them). */
  private chaseEnds(f: NonNullable<TownScene["flight"]>, dt: number) {
    const w = this.walk;
    if (!w || !this.people.position(w.user, this.tmp2)) return;
    const tg = f.to.set(this.tmp2.x, this.tmp2.y + WALKCAM.head, this.tmp2.z);
    const h = WALKCAM.back;
    const near = boxesAround(this.nearBoxes, this.boxes, tg.x, tg.y, tg.z, h + 2);
    const pick = roomiestAzimuth(near, tg.x, tg.z, w.az, tg.y, tg.y + WALKCAM.rise, h, Math.min(h, 4));
    const len = Math.max(WALKCAM.minBoom, shortenBoom(near, tg.x, tg.z, Math.sin(pick.az), Math.cos(pick.az), tg.y, tg.y + WALKCAM.rise, h, 0));
    const s = len / h;
    f.camTo.set(tg.x + Math.sin(pick.az) * len, tg.y + WALKCAM.rise * s, tg.z + Math.cos(pick.az) * len);
    void dt;
  }

  /** Leave the walk: put every ordinary limit back and, if asked, lift the camera out to a view over the town. */
  private endWalk(flyOut: boolean) {
    const w = this.walk;
    if (!w) return;
    const c = this.controls;
    c.maxPolarAngle = w.saved.polar;
    c.minDistance = w.saved.min;
    c.maxDistance = w.saved.max;
    c.enablePan = w.saved.pan;
    this.walk = null;
    this.camera.near = Math.max(this.camera.near, 0.3);
    this.camera.updateProjectionMatrix();
    if (flyOut) {
      const at = this.people.focus(w.user) ?? { x: c.target.x, z: c.target.z };
      // out and up, on the side the camera was already on
      const ox = this.camera.position.x - c.target.x;
      const oz = this.camera.position.z - c.target.z;
      const l = Math.hypot(ox, oz) || 1;
      this.flyTo(new THREE.Vector3(at.x, 0, at.z), new THREE.Vector3((ox / l) * 30, 24, (oz / l) * 30));
    }
    this.ev.onWalk?.(null);
  }

  /** Keep the chase going: move with the walker, turn behind them when they move, and keep the eye clear of buildings. Runs before the controls. */
  private walkPre(dt: number) {
    const w = this.walk;
    if (!w) return;
    if (!this.people.onFoot(w.user) || !this.people.position(w.user, this.tmp2)) {
      this.endWalk(true);
      return;
    }
    const tg = this.controls.target;
    const k = 1 - Math.exp(-dt * 12);
    const dx = (this.tmp2.x - tg.x) * k;
    const dy = (this.tmp2.y + WALKCAM.head - tg.y) * k;
    const dz = (this.tmp2.z - tg.z) * k;
    tg.x += dx;
    tg.y += dy;
    tg.z += dz;
    this.camera.position.x += dx;
    this.camera.position.y += dy;
    this.camera.position.z += dz;
  }

  /** After the controls have taken the visitor's drag and zoom: read what they changed, settle the eye, keep it out of buildings. */
  private walkPost(dt: number, now: number) {
    const w = this.walk;
    if (!w) return;
    const tg = this.controls.target;
    const cp = this.camera.position;
    const ox = cp.x - tg.x;
    const oy = cp.y - tg.y;
    const oz = cp.z - tg.z;
    const hor = Math.hypot(ox, oz);
    const r = Math.hypot(hor, oy);
    const az = hor > 1e-3 ? Math.atan2(ox, oz) : (w.wrote?.az ?? w.az);
    const phi = Math.atan2(hor, oy);
    const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    // what the visitor did since last frame: turned, tilted or zoomed
    if (w.wrote) {
      w.az += wrap(az - w.wrote.az);
      w.phi += phi - w.wrote.phi;
      w.r *= r / Math.max(1e-6, w.wrote.r);
    }
    w.phi = THREE.MathUtils.clamp(w.phi, 0.2, WALKCAM.polar);
    w.r = THREE.MathUtils.clamp(w.r, WALKCAM.minDist, WALKCAM.maxDist);
    // when they stride off, swing round to stay behind them; when they stand, hold (and never under reduced motion)
    const heading = this.people.heading(w.user);
    if (!this.reduced && heading !== null && this.people.striding(w.user) && !this.dragging && now - w.dragAt > WALKCAM.driftAfterMs) {
      const d = wrap(heading + Math.PI - w.az);
      const step = THREE.MathUtils.clamp(d * (1 - Math.exp(-dt * 0.9)), -1.2 * dt, 1.2 * dt);
      w.az += step;
    }
    const wantH = w.r * Math.sin(w.phi);
    const wantV = w.r * Math.cos(w.phi);
    const near = boxesAround(this.nearBoxes, this.boxes, tg.x, tg.y, tg.z, wantH + 2);
    const pick = roomiestAzimuth(near, tg.x, tg.z, w.az, tg.y, tg.y + wantV, wantH, Math.min(wantH, 4));
    // turn toward the roomiest side at a gentle speed (at once under reduced motion)
    const turn = this.reduced ? Math.PI : 3 * dt;
    const a = az + THREE.MathUtils.clamp(wrap(pick.az - az), -turn, turn);
    const clear = shortenBoom(near, tg.x, tg.z, Math.sin(a), Math.cos(a), tg.y, tg.y + wantV, wantH, WALKCAM.minBoom);
    // shrink at once, grow back slowly
    w.h = clear < w.h ? clear : w.h + (clear - w.h) * (1 - Math.exp(-dt * 3));
    const s = w.h / Math.max(1e-6, wantH);
    cp.set(tg.x + Math.sin(a) * w.h, tg.y + wantV * s, tg.z + Math.cos(a) * w.h);
  }

  /** Remember where the camera really ended up (after the limits), to tell next frame what the visitor changed. */
  private walkRecord() {
    const w = this.walk;
    if (!w) return;
    const tg = this.controls.target;
    const cp = this.camera.position;
    const ox = cp.x - tg.x;
    const oz = cp.z - tg.z;
    const hor = Math.hypot(ox, oz);
    w.wrote = { az: hor > 1e-3 ? Math.atan2(ox, oz) : (w.wrote?.az ?? w.az), r: Math.hypot(hor, cp.y - tg.y), phi: Math.atan2(hor, cp.y - tg.y) };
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
    if (!this.walk) this.controls.maxDistance = this.camera.aspect < 1 ? 400 : 280;
    // label sizes are measured again at the new width
    for (const t of this.tags) {
      t.half = undefined;
      t.tall = undefined;
    }
  }

  // ---------- the loop ----------

  private start() {
    if (this.running || this.disposed || !this.onScreen || document.hidden) return;
    this.running = true;
    this.sound.resume();
    this.last = performance.now();
    this.avg.at = this.last;
    this.frame = requestAnimationFrame(this.loop);
  }

  private stop() {
    this.running = false;
    this.sound.pause();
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

    if (this.walk && !this.people.onFoot(this.walk.user)) this.endWalk(true);
    if (this.flight) {
      // a flight in to a walker aims at where they are now, not where they were
      if (this.walk) this.chaseEnds(this.flight, dt);
      const k = Math.min(1, (t - this.flight.t0) / 900);
      const e = easeInOut(k);
      this.controls.target.lerpVectors(this.flight.from, this.flight.to, e);
      this.camera.position.lerpVectors(this.flight.camFrom, this.flight.camTo, e);
      if (k >= 1) this.flight = null;
    } else if (this.walk) {
      this.walkPre(dt);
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
    if (!this.walk) tg.y = 0;
    this.controls.update();
    const cp = this.camera.position;
    const chasing = this.walk !== null && this.flight === null;
    // the visitor's own drag and zoom are read here, and the eye is kept out of buildings
    if (chasing) this.walkPost(dt, t);
    cp.x = THREE.MathUtils.clamp(cp.x, EYE.x0, EYE.x1);
    cp.z = THREE.MathUtils.clamp(cp.z, EYE.z0, EYE.z1);
    cp.y = THREE.MathUtils.clamp(cp.y, this.walk ? Math.max(1.2, this.ground.surface(cp.x, cp.z) + WALKCAM.eyeAbove) : LOOK.eyeY, EYE.y1);
    if (chasing) this.walkRecord();
    const dist = this.camera.position.distanceTo(tg);
    // the nearer the camera, the nearer the near plane can be; this keeps the depth buffer honest from far away
    const near = this.walk ? WALKCAM.near : THREE.MathUtils.clamp(dist / 60, 0.3, 6);
    // haze starts behind what the camera is looking at, so the town is clear from far away and the distance still fades
    // mist and rain bring the haze in close
    const { mist, rain } = this.wx;
    this.fog.near = Math.max(8, dist + 120 - mist * 190 - rain * 70);
    this.fog.far = Math.max(this.fog.near + 60, dist + 560 - mist * 390 - rain * 170);
    this.rain.set(rain, THREE.MathUtils.clamp(1.3 - dist / 300, 0.35, 1), this.camera.aspect, Math.min(0.3, this.wx.gloom * 0.17 + mist * 0.12));
    if (Math.abs(near - this.camera.near) > (this.walk ? 0.01 : 0.05)) {
      this.camera.near = near;
      this.camera.updateProjectionMatrix();
    }

    this.applyClock();
    this.fitShadow(dist);
    this.sky.follow(this.camera);
    this.people.step(dt, sec, this.now + (t - this.nowAt));
    this.cats.step(dt, sec, this.now + (t - this.nowAt));
    this.smoke.step(dt);
    if (!this.reduced) this.traffic.step(this.now + (t - this.nowAt));
    this.rides.step(dt, this.now + (t - this.nowAt));
    this.sound.stride(this.walk ? this.people.stride(this.walk.user) : -1, this.wx.rain > 0.1);
    this.sound.frame();
    if (this.lightsDirty) this.applyClock(true);
    this.updateRing(sec);
    this.renderer.render(this.scene, this.camera);
    this.place(dist);
  };

  private updateRing(sec: number) {
    const sel = this.selected?.type === "person" ? this.selected.username : null;
    const cat = this.selected?.type === "cat" ? this.selected.id : null;
    const found = sel ? this.people.position(sel, this.tmp2) : cat ? this.cats.position(cat, this.tmp2) : false;
    if (found && !this.walk) {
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
    // the size of any label that has just appeared, read now, before this frame writes anything (so the page lays out once, not per label)
    for (const t of this.tags) {
      if (t.on && t.half === undefined && t.band > 0) {
        t.half = t.el.offsetWidth / 2;
        t.tall = t.el.offsetHeight;
      }
    }
    // `edge`: keep this many pixels clear at the sides, so a bubble never runs off the screen.
    // `fitBox`: a label that would be cut by any edge of the picture is left out until it fits.
    const show = (t: Tag, at: THREE.Vector3, edge = 0, fade = 1, fitBox = false): boolean => {
      v.copy(at).project(this.camera);
      if (v.z > 1 || v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1) {
        hide(t);
        return false;
      }
      const px = ((v.x + 1) / 2) * w;
      const py = ((1 - v.y) / 2) * h;
      if (edge && (px < edge || px > w - edge)) {
        hide(t);
        return false;
      }
      if (fitBox) {
        const half = (t.half ?? 0) + 4;
        if (px < half || px > w - half || py - (t.tall ?? 0) < 0 || py > h) {
          hide(t);
          return false;
        }
      }
      const q = Math.round(fade * 50) / 50;
      if (q <= 0) {
        hide(t);
        return false;
      }
      if (q !== t.op) {
        t.op = q;
        t.el.style.opacity = q >= 1 ? "" : String(q);
      }
      if (!t.on) {
        t.el.style.display = "";
        t.on = true;
      }
      const tx = `translate(-50%, -100%) translate(${Math.round(px)}px, ${Math.round(py)}px)`;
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

    const eye = this.camera.position;
    const reach = placeReach(dist);
    const names = this.nearPlaces;
    names.length = 0;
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
      // districts and place names fade in and out with distance; on every width one that would be cut by the edge waits until it fits
      const fade = t.band > 0 ? labelFade(dist, t.far, t.near === 0 ? Infinity : t.near, t.band) : 1;
      if (t.place) {
        // a place name is for what is around the eye: the further ones fade away, so a low view down a street is not covered in names
        t.eye = eye.distanceTo(t.at);
        t.fade = Math.min(fade, labelFade(t.eye, 0, reach, 14));
        if (t.fade <= 0) hide(t);
        else names.push(t);
        continue;
      }
      show(t, t.at, 0, fade, t.band > 0);
    }
    // the nearest name wins: one never sits on top of another, or under the clock in the corner
    names.sort((a, b) => (a.eye ?? 0) - (b.eye ?? 0));
    const taken = this.placedBoxes;
    taken.length = 0;
    for (const t of names) {
      v.copy(t.at).project(this.camera);
      const px = ((v.x + 1) / 2) * w;
      const py = ((1 - v.y) / 2) * h;
      const half = (t.half ?? 44) + 4;
      const tall = (t.tall ?? 22) + 4;
      let free = !(px - half < CORNER.w && py - tall < CORNER.h);
      for (let i = 0; free && i < taken.length; i += 4) {
        if (Math.abs(taken[i] - px) < taken[i + 2] + half && Math.abs(taken[i + 1] - py) < Math.max(taken[i + 3], tall)) free = false;
      }
      if (!free || !show(t, t.at, 0, t.fade, true)) {
        hide(t);
        continue;
      }
      taken.push(px, py, half, tall);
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
    if (named && !bubbleUp && tagFor !== this.walk?.user && this.people.head(named.username, this.nameTag.at, 0.35)) {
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
    document.removeEventListener("keydown", this.onKey);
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
    this.works.dispose();
    this.cats.dispose();
    this.buildings.dispose();
    this.smoke.dispose();
    this.traffic.dispose();
    this.sound.dispose();
    this.birds.dispose();
    this.ferry.dispose();
    this.rain.dispose();
    this.props.dispose();
    this.festive.dispose();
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
