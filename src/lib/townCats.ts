import type { TownLayout, TownPlace } from "./town";
import { weatherFor } from "./weather";

/**
 * The three strays of Port Vesper. Like the weather, where they are is a pure function of the date: nothing is stored, nothing is asked of
 * the server, and every visitor sees the same cat in the same place at the same moment.
 *
 * Each cat lives by a slow rhythm of "slots" (twelve minutes for the ginger tom, forty for the old grey). At the start of a slot the cat is
 * either somewhere else (not seen) or at one of its haunts, chosen by a seeded draw weighted by the time of day; if the haunt differs from
 * the last slot's the cat sets off a little way into the slot and walks there. Rain sends them under cover or out of sight. No THREE here,
 * so it is easy to test; the browser draws them in `components/town/cats.ts`.
 */

export type CatId = "marmalade" | "soot" | "pewter";
export const CAT_IDS: CatId[] = ["marmalade", "soot", "pewter"];

export type CatPose = "sit" | "wash" | "loaf" | "curl" | "look";

export interface P {
  x: number;
  z: number;
}

export type Band = "night" | "morning" | "midday" | "afternoon" | "evening";
export const BANDS: Band[] = ["night", "morning", "midday", "afternoon", "evening"];

/** The part of the day, by the UTC clock the sky and the residents keep. */
export function bandOf(ms: number): Band {
  const h = (((ms / 3600_000) % 24) + 24) % 24;
  if (h >= 20 || h < 5) return "night";
  if (h < 11) return "morning";
  if (h < 15) return "midday";
  if (h < 18) return "afternoon";
  return "evening";
}

export interface Haunt {
  key: string;
  x: number;
  z: number;
  /** which way the cat faces when settled, as a heading: atan2(dx, dz) */
  heading: number;
  /** how far above the ground it sits (a bench seat, a sack, a log) */
  lift: number;
  /** what the sidebar says: "on a bench in the park" */
  label: string;
  /** what it does while it is there */
  poses: CatPose[];
  /** it may curl up and sleep here in the warm hours */
  naps: boolean;
  /** points to pass on the way in (and, reversed, on the way out): a gap in a fence, the corner of a building */
  via: P[];
  /** the road node in front of the place it belongs to, if any: where it joins the pavement */
  node?: number;
  /** out of the rain */
  dry: boolean;
  /** how likely, in each part of the day */
  weight: Record<Band, number>;
}

export interface CatDef {
  id: CatId;
  name: string;
  /** a few words for the card */
  blurb: string;
  slotMs: number;
  phaseMs: number;
  /** units a second on foot */
  speed: number;
  /** the chance the cat is out of sight, by part of the day */
  hidden: Record<Band, number>;
  /** and in the rain */
  rainHidden: number;
}

const MIN = 60_000;

export const CATS: Record<CatId, CatDef> = {
  marmalade: {
    id: "marmalade",
    name: "Marmalade",
    blurb: "A bold ginger tom with white socks. Out in the daytime, on everybody's step.",
    slotMs: 12 * MIN,
    phaseMs: 0,
    speed: 2.1,
    hidden: { night: 1, morning: 0.1, midday: 0.15, afternoon: 0.25, evening: 0.4 },
    rainHidden: 1,
  },
  soot: {
    id: "soot",
    name: "Soot",
    blurb: "A small black cat who keeps to the dark and to herself. Her eyes catch the light.",
    slotMs: 15 * MIN,
    phaseMs: 4 * MIN,
    speed: 2,
    hidden: { night: 0.12, morning: 0.6, midday: 0.9, afternoon: 0.85, evening: 0.3 },
    rainHidden: 0.85,
  },
  pewter: {
    id: "pewter",
    name: "Pewter",
    blurb: "An old grey cat in no hurry. Likes a bench with a view of the water.",
    slotMs: 40 * MIN,
    phaseMs: 11 * MIN,
    speed: 1.05,
    hidden: { night: 1, morning: 0.25, midday: 0.3, afternoon: 0.3, evening: 0.6 },
    rainHidden: 0.1,
  },
};

// ------------------------------------------------------------------ places

/** Where the cats' haunts are, outside the layout: the ferry terminal and the doorway in the north wall (drawn by other modules). */
export interface CatAnchors {
  /** the foot of the steps up to the bricked-up door */
  wallDoor: P;
  ferry: null | {
    /** x of the gate in the fence, and z of the fence */
    gateX: number;
    fenceZ: number;
    /** the cat steps off the promenade here */
    approachZ: number;
    /** the step in front of the hall door */
    hallStep: P;
    /** the two benches under the canopy */
    benches: [P, P];
    /** x of the way past either end of the hall, to get round to the canopy */
    westLane: number;
    eastLane: number;
    /** z of the way round, between the fence and the hall */
    northLane: number;
    /** z of the walk under the canopy */
    southLane: number;
    /** the mole: where it begins, and a place to sit out on it */
    moleStart: P;
    moleSeat: P;
  };
}

const wrap = (a: number) => ((((a + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI;

/** A point in a place's own frame (a: along its width, b: towards its front) in world coordinates. */
export function placeLocal(p: { x: number; z: number; rot: number }, a: number, b: number): P {
  return { x: p.x + Math.cos(p.rot) * a + Math.sin(p.rot) * b, z: p.z - Math.sin(p.rot) * a + Math.cos(p.rot) * b };
}

const W = (night: number, morning: number, midday: number, afternoon: number, evening: number): Record<Band, number> => ({ night, morning, midday, afternoon, evening });

type Spec = Omit<Haunt, "via" | "dry" | "naps"> & Partial<Pick<Haunt, "via" | "dry" | "naps">>;
const haunt = (s: Spec): Haunt => ({ via: [], dry: false, naps: false, ...s });

/** A spot on the pavement in front of a shop, off to one side of its door. */
function stoop(p: TownPlace, side: number, out = 1): { x: number; z: number; heading: number } {
  const fx = Math.sin(p.rot);
  const fz = Math.cos(p.rot);
  const sx = Math.cos(p.rot);
  const sz = -Math.sin(p.rot);
  return { x: p.x + fx * (p.d / 2 + out) + sx * side, z: p.z + fz * (p.d / 2 + out) + sz * side, heading: wrap(p.rot) };
}

/** Every haunt of every cat. A place the layout does not have is simply left out. */
export function buildHaunts(layout: TownLayout, anchors: CatAnchors): Record<CatId, Haunt[]> {
  const by = new Map(layout.places.map((p) => [p.id, p]));
  const m: Haunt[] = [];
  const s: Haunt[] = [];
  const o: Haunt[] = [];

  const bakery = by.get("bakery");
  if (bakery) {
    const a = stoop(bakery, bakery.w / 2 - 0.7);
    m.push(haunt({ key: "bakery", node: bakery.node, ...a, lift: 0, label: `on the pavement outside ${bakery.name}`, poses: ["sit", "wash", "look", "loaf"], weight: W(0, 5, 3, 2, 1) }));
  }

  const park = by.get("park");
  if (park) {
    // the rail round the park has one gap, on its front; every haunt inside is reached through it
    const gap: P[] = [placeLocal(park, 0, park.d / 2 + 1), placeLocal(park, 0, park.d / 2 - 1)];
    const bench = placeLocal(park, -2.4, 1.6);
    m.push(haunt({ key: "park-bench", node: park.node, via: gap, ...bench, heading: wrap(park.rot + Math.PI / 2), lift: 0.48, label: "on a bench in the park", poses: ["loaf", "sit", "look"], naps: true, weight: W(0, 1, 4, 5, 2) }));
    const sand = placeLocal(park, 0.6, -park.d / 2 + 1.6);
    m.push(haunt({ key: "sandpit", node: park.node, via: gap, ...sand, heading: wrap(park.rot + 0.7), lift: 0.22, label: "in the sandpit", poses: ["sit", "wash", "look"], weight: W(0, 1, 2, 2, 1) }));
    const pond = placeLocal(park, 0.6, -1.4);
    m.push(haunt({ key: "pond", node: park.node, via: gap, ...pond, heading: wrap(park.rot + Math.atan2(3.2 - 0.6, -2.4 + 1.4)), lift: 0, label: "by the pond in the park", poses: ["sit", "look", "look"], weight: W(0, 2, 2, 2, 3) }));
  }

  const market = by.get("market");
  if (market) {
    const sack = placeLocal(market, -market.w / 2 + 1.6, market.d / 2 - 0.9);
    m.push(haunt({ key: "market-sacks", node: market.node, ...sack, heading: wrap(market.rot), lift: 0.68, label: "on the sacks at the market", poses: ["loaf", "sit", "wash"], naps: true, weight: W(0, 3, 4, 2, 0) }));
  }

  const pub = by.get("anchor");
  if (pub) {
    const a = stoop(pub, -(pub.w / 2 - 1));
    m.push(haunt({ key: "pub", node: pub.node, ...a, lift: 0, label: `outside ${pub.name}`, poses: ["sit", "look", "wash"], weight: W(1, 0, 1, 2, 5) }));
  }

  const truck = by.get("tacos");
  if (truck) {
    const a = stoop(truck, 0, 1.4);
    m.push(haunt({ key: "tacos", node: truck.node, ...a, lift: 0, label: `by ${truck.name}`, poses: ["sit", "look"], weight: W(0, 0, 0, 1, 4) }));
  }

  // ---- Soot
  s.push(haunt({ key: "wall-door", x: anchors.wallDoor.x, z: anchors.wallDoor.z, heading: Math.PI, lift: 0, label: "by the old door in the north wall", poses: ["sit", "look", "look"], weight: W(6, 1, 0, 0, 3) }));

  const beach = by.get("beach");
  if (beach) {
    const log = placeLocal(beach, beach.w / 2 - 9, beach.d / 2 - 1.2);
    s.push(haunt({ key: "driftwood", node: beach.node, ...log, heading: wrap(beach.rot), lift: 0.3, label: "on the driftwood on the beach", poses: ["sit", "loaf", "look"], weight: W(2, 2, 1, 2, 3) }));
  }

  const pier = by.get("pier");
  if (pier) {
    const foot = placeLocal(pier, -pier.w / 2 - 1.6, -pier.d / 2 - 1);
    s.push(haunt({ key: "pier-foot", ...foot, heading: wrap(pier.rot + Math.PI / 2), lift: 0, label: "at the foot of the pier", poses: ["sit", "wash", "look"], weight: W(3, 0, 0, 1, 3) }));
    const seat = placeLocal(pier, 0, pier.d / 2 - 1.1);
    o.push(haunt({ key: "pier-bench", ...seat, heading: wrap(pier.rot), lift: 0.48, label: "on the bench at the end of the pier", poses: ["sit", "loaf", "look"], naps: true, weight: W(0, 3, 3, 2, 3) }));
  }

  const f = anchors.ferry;
  if (f) {
    const gate: P[] = [
      { x: f.gateX, z: f.approachZ },
      { x: f.gateX, z: f.fenceZ },
      { x: f.gateX, z: f.fenceZ + 1.6 },
    ];
    s.push(haunt({ key: "ferry-gate", x: f.gateX, z: f.approachZ - 0.5, heading: 0, lift: 0, label: "at the ferry gate", poses: ["sit", "look", "look"], weight: W(4, 1, 0, 0, 3) }));
    const round = (bench: P): P[] => {
      const lane = bench.x < f.gateX ? f.westLane : f.eastLane;
      return [...gate, { x: lane, z: f.northLane }, { x: lane, z: f.southLane }, { x: bench.x, z: f.southLane }];
    };
    f.benches.forEach((bench, i) => {
      const key = `canopy-${i}`;
      const base = { key, x: bench.x, z: bench.z, heading: 0, lift: 0.48, label: "under the canopy at the ferry hall", poses: ["curl", "loaf", "curl"] as CatPose[], via: round(bench), dry: true };
      s.push(haunt({ ...base, weight: W(1, 1, 1, 1, 1) }));
      o.push(haunt({ ...base, naps: true, weight: W(1, 2, 2, 3, 3) }));
    });
    o.push(haunt({ key: "hall-step", x: f.hallStep.x, z: f.hallStep.z, heading: Math.PI, lift: 0, label: "on the step of the ferry hall", poses: ["sit", "look", "wash"], via: gate, weight: W(0, 1, 1, 1, 1) }));
    o.push(haunt({ key: "mole", x: f.moleSeat.x, z: f.moleSeat.z, heading: 0, lift: 0, label: "out on the mole", poses: ["sit", "look", "look"], via: [{ x: f.moleStart.x, z: f.moleStart.z }], weight: W(0, 2, 2, 2, 2) }));
  }

  return { marmalade: m, soot: s, pewter: o };
}

// ------------------------------------------------------------------ the draw

/** A well-mixed number in [0, 1) from a few words. */
export function hash01(...parts: (string | number)[]): number {
  let h = 2166136261;
  for (const c of parts.join(":")) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export interface CatCtx {
  haunts: Record<CatId, Haunt[]>;
  /** is it raining at this moment? */
  rainy: (ms: number) => boolean;
  /** the draw for a slot never changes (unless the sky is changed by hand), so a frame does not have to make it again */
  memo: Map<string, Haunt | null>;
}

export function makeCtx(layout: TownLayout, anchors: CatAnchors, rainy?: (ms: number) => boolean): CatCtx {
  return { haunts: buildHaunts(layout, anchors), rainy: rainy ?? ((ms) => weatherFor(ms).rain > 0.12), memo: new Map() };
}

function slotOf(def: CatDef, now: number): { n: number; start: number } {
  const n = Math.floor((now + def.phaseMs) / def.slotMs);
  return { n, start: n * def.slotMs - def.phaseMs };
}

/** Where the cat is for a whole slot: at a haunt, or not seen at all (null). */
export function haunting(def: CatDef, n: number, ctx: CatCtx): Haunt | null {
  const key = `${def.id}:${n}`;
  if (ctx.memo.has(key)) return ctx.memo.get(key) ?? null;
  const h = draw(def, n, ctx);
  if (ctx.memo.size > 256) ctx.memo.clear();
  ctx.memo.set(key, h);
  return h;
}

function draw(def: CatDef, n: number, ctx: CatCtx): Haunt | null {
  const start = n * def.slotMs - def.phaseMs;
  const mid = start + def.slotMs / 2;
  const rain = ctx.rainy(mid);
  const band = bandOf(mid);
  if (hash01(def.id, n, "out") < (rain ? def.rainHidden : def.hidden[band])) return null;
  const options = ctx.haunts[def.id].filter((h) => (!rain || h.dry) && h.weight[band] > 0);
  if (!options.length) return null;
  let total = 0;
  for (const h of options) total += h.weight[band];
  let pick = hash01(def.id, n, "where") * total;
  for (const h of options) {
    pick -= h.weight[band];
    if (pick < 0) return h;
  }
  return options[options.length - 1];
}

/** How far into a slot the cat waits before it moves: up to a quarter of the slot. */
export function delayMs(def: CatDef, n: number): number {
  return hash01(def.id, n, "go") * 0.25 * def.slotMs;
}

/** What it does at a haunt: a pose held for about 45 seconds, then another. */
export function poseFor(id: CatId, h: Haunt, now: number): CatPose {
  const bout = Math.floor((now + hash01(id, h.key) * 45_000) / 45_000);
  const r = hash01(id, h.key, bout);
  const band = bandOf(now);
  if (h.naps && (band === "midday" || band === "afternoon") && r < 0.45) return "curl";
  return h.poses[Math.floor(hash01(id, h.key, bout, "pose") * h.poses.length)] ?? "sit";
}

/** What the sidebar and the card show about a cat. */
export interface CatInfo {
  id: CatId;
  name: string;
  blurb: string;
  /** where it is right now, or null when it is not about */
  where: string | null;
}

export type Leg = "gone" | "stay" | "walk" | "in" | "out";

export interface CatNow {
  id: CatId;
  leg: Leg;
  /** walking: where it set off from; staying, fading in or out: where it is */
  from: Haunt | null;
  /** walking: where it is going */
  to: Haunt | null;
  /** seconds since the leg began */
  t: number;
  pose: CatPose;
}

/** The cat at a moment. */
export function catAt(id: CatId, now: number, ctx: CatCtx): CatNow {
  const def = CATS[id];
  const { n, start } = slotOf(def, now);
  const cur = haunting(def, n, ctx);
  const prev = haunting(def, n - 1, ctx);
  const go = start + delayMs(def, n);
  const base = { id, from: null as Haunt | null, to: null as Haunt | null, t: 0, pose: "sit" as CatPose };
  if (!cur) {
    if (!prev) return { ...base, leg: "gone" };
    if (now < go) return { ...base, leg: "stay", from: prev, pose: poseFor(id, prev, now) };
    if (now < go + 1500) return { ...base, leg: "out", from: prev, t: (now - go) / 1000, pose: poseFor(id, prev, go) };
    return { ...base, leg: "gone" };
  }
  if (!prev) {
    if (now < go) return { ...base, leg: "gone" };
    if (now < go + 1500) return { ...base, leg: "in", from: cur, t: (now - go) / 1000, pose: poseFor(id, cur, now) };
    return { ...base, leg: "stay", from: cur, pose: poseFor(id, cur, now) };
  }
  if (prev.key === cur.key) return { ...base, leg: "stay", from: cur, pose: poseFor(id, cur, now) };
  if (now < go) return { ...base, leg: "stay", from: prev, pose: poseFor(id, prev, now) };
  return { ...base, leg: "walk", from: prev, to: cur, t: (now - go) / 1000, pose: poseFor(id, cur, now) };
}

export function catsAt(now: number, ctx: CatCtx): CatNow[] {
  return CAT_IDS.map((id) => catAt(id, now, ctx));
}

/** For the sidebar: where the cat is, in a few words, or null when it is not about. */
export function whereIs(c: CatNow): string | null {
  if (c.leg === "gone") return null;
  if (c.leg === "walk") return c.to ? `on its way to ${c.to.label.replace(/^(on|at|by|in|under|out|outside) /, "")}` : "on the move";
  return c.from?.label ?? null;
}
