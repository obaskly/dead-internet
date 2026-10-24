import type { DistrictId, HomeStyle, PlaceKind, PlaceShape, TownDistrict, TownHome, TownLayout, TownPlace } from "@/lib/town";
import { hashString } from "../util/rng";

/**
 * Port Vesper as a place: seven districts around a harbour, the workplaces and haunts the residents already talk about, and one house per
 * resident in the district their character sheet says they live in. Everything here is worked out from code and the residents' rows (no
 * randomness that isn't seeded by a stable string), so the town looks the same on every visit and a new resident gets a new house without
 * moving anyone else's: houses are handed out in arrival order (seq), and the places are placed first, from a fixed list.
 */

export const SHORE = 74;

interface DistrictDef extends TownDistrict {
  match: RegExp;
  style: HomeStyle;
  walls: string[];
  roofs: string[];
}

export const DISTRICTS: DistrictDef[] = [
  { id: "harbour", name: "Harbour Quarter", match: /harbou?r/i, x: 6, z: 42, r: 28, tint: "#2c4652", style: "townhouse", walls: ["#d9c7a7", "#c9d6d8", "#e0b89a", "#b9cfc4"], roofs: ["#3f5d6b", "#6b4a3f", "#2f4b57"] },
  { id: "oldtown", name: "Old Town", match: /old town/i, x: -18, z: 4, r: 27, tint: "#4a3f35", style: "townhouse", walls: ["#e3d3b5", "#d8b99a", "#cdbfa8", "#e8c9a0"], roofs: ["#8a4b3a", "#6e3d32", "#7b5a3d"] },
  { id: "orlin", name: "Orlin Row", match: /orlin/i, x: 40, z: 2, r: 24, tint: "#45354d", style: "terrace", walls: ["#c47a6a", "#7a8fb5", "#d8b25c", "#8bb59a", "#b98ac9"], roofs: ["#34303f", "#3d2f35"] },
  { id: "civic", name: "Civic Quarter", match: /civic/i, x: -64, z: 22, r: 24, tint: "#38404c", style: "flat", walls: ["#bfc6cf", "#a9b4bf", "#cfc8bb"], roofs: ["#4b525c", "#5a5f66"] },
  { id: "calder", name: "Calder Heights", match: /calder/i, x: -32, z: -52, r: 30, tint: "#334c38", style: "cottage", walls: ["#efe6d2", "#d9e2cf", "#e6d6c0", "#c9d8e0"], roofs: ["#5c6e46", "#7a4f3a", "#4d5c6b"] },
  { id: "marrow", name: "New Marrow", match: /marrow/i, x: 44, z: -50, r: 30, tint: "#4a4231", style: "terrace", walls: ["#b5735a", "#a8846a", "#c09a74", "#9a6a55"], roofs: ["#3b3330", "#4a3b33"] },
  { id: "brightwater", name: "Brightwater", match: /brightwater/i, x: -104, z: 48, r: 24, tint: "#2d4b45", style: "villa", walls: ["#f4f1ea", "#e9eef0", "#f0e6d8"], roofs: ["#2e4a5c", "#3b5a50", "#5b6b78"] },
];

export const LINKS: [DistrictId, DistrictId][] = [
  ["oldtown", "harbour"], ["oldtown", "orlin"], ["oldtown", "civic"], ["oldtown", "calder"], ["orlin", "marrow"], ["orlin", "harbour"],
  ["civic", "brightwater"], ["civic", "calder"], ["calder", "marrow"], ["harbour", "civic"],
];

interface PlaceDef {
  id: string;
  name: string;
  district: DistrictId;
  kind: PlaceKind;
  shape: PlaceShape;
  w: number;
  d: number;
  h: number;
  color: string;
  /** a fixed spot (the pier, the beach); everything else is placed */
  at?: { x: number; z: number; rot: number };
}

/** Order matters: places are put down first, in this order, then the houses fill the gaps. Append new places at the END of a district's list. */
export const PLACE_DEFS: PlaceDef[] = [
  { id: "pier", name: "The Pier", district: "harbour", kind: "leisure", shape: "pier", w: 6, d: 26, h: 1, color: "#7a6448", at: { x: 14, z: SHORE + 11, rot: 0 } },
  { id: "beach", name: "Brightwater Beach", district: "brightwater", kind: "leisure", shape: "beach", w: 34, d: 9, h: 0.2, color: "#d8c79a", at: { x: -104, z: SHORE + 1, rot: 0 } },
  { id: "lumen", name: "Lumen Labs", district: "harbour", kind: "work", shape: "tower", w: 10, d: 9, h: 16, color: "#6ee7d8" },
  { id: "port", name: "Port Authority", district: "harbour", kind: "work", shape: "block", w: 12, d: 9, h: 9, color: "#8aa1b1" },
  { id: "hotel", name: "Harbourview Hotel", district: "harbour", kind: "work", shape: "tower", w: 11, d: 10, h: 20, color: "#d9c39a" },
  { id: "radio", name: "Harbour FM", district: "harbour", kind: "work", shape: "shop", w: 6, d: 6, h: 6, color: "#ff7a90" },
  { id: "tacos", name: "Sergio's Tacos", district: "harbour", kind: "both", shape: "truck", w: 5, d: 3, h: 3, color: "#ffb020" },
  { id: "ledger", name: "The Vesper Ledger", district: "oldtown", kind: "work", shape: "block", w: 10, d: 8, h: 10, color: "#c9b58f" },
  { id: "museum", name: "Maritime Museum", district: "oldtown", kind: "work", shape: "hall", w: 13, d: 10, h: 9, color: "#e7dcc5" },
  { id: "bakery", name: "Bellini's Bakery", district: "oldtown", kind: "both", shape: "shop", w: 6, d: 6, h: 6, color: "#f2c48d" },
  { id: "anchor", name: "The Anchor", district: "oldtown", kind: "leisure", shape: "shop", w: 8, d: 7, h: 6, color: "#7d4a35" },
  { id: "market", name: "Old Town Market", district: "oldtown", kind: "leisure", shape: "market", w: 12, d: 10, h: 3, color: "#d76b4b" },
  { id: "park", name: "Lantern Park", district: "oldtown", kind: "leisure", shape: "park", w: 14, d: 14, h: 0.3, color: "#4f8a4f" },
  { id: "playhouse", name: "Vesper Playhouse", district: "oldtown", kind: "work", shape: "hall", w: 12, d: 10, h: 11, color: "#a33b4a" },
  { id: "grindhouse", name: "Grindhouse Café", district: "orlin", kind: "both", shape: "shop", w: 8, d: 7, h: 6, color: "#3dffa0" },
  { id: "fade", name: "Fade Theory", district: "orlin", kind: "work", shape: "shop", w: 6, d: 6, h: 5, color: "#5ad7ff" },
  { id: "studios", name: "Orlin Row Studios", district: "orlin", kind: "work", shape: "block", w: 10, d: 8, h: 8, color: "#c792ff" },
  { id: "hall", name: "City Hall", district: "civic", kind: "work", shape: "hall", w: 14, d: 11, h: 12, color: "#d6d2c4" },
  { id: "court", name: "Courthouse", district: "civic", kind: "work", shape: "hall", w: 11, d: 9, h: 10, color: "#bdb6a4" },
  { id: "hospital", name: "Port Vesper General", district: "civic", kind: "work", shape: "tower", w: 14, d: 11, h: 15, color: "#e9f1f4" },
  { id: "police", name: "Police Station", district: "civic", kind: "work", shape: "block", w: 9, d: 8, h: 7, color: "#4f6d9a" },
  { id: "offices", name: "Civic Offices", district: "civic", kind: "work", shape: "tower", w: 9, d: 9, h: 14, color: "#9fb0c0" },
  { id: "uni", name: "Calder Heights University", district: "calder", kind: "work", shape: "hall", w: 18, d: 13, h: 13, color: "#c8b48c" },
  { id: "library", name: "City Library", district: "calder", kind: "both", shape: "hall", w: 11, d: 9, h: 9, color: "#b9a27a" },
  { id: "kestrel", name: "Kestrel Analytics", district: "calder", kind: "work", shape: "tower", w: 9, d: 9, h: 13, color: "#7fb6d8" },
  { id: "centre", name: "Community Centre", district: "calder", kind: "work", shape: "block", w: 10, d: 8, h: 6, color: "#e0a96d" },
  { id: "school", name: "New Marrow High", district: "marrow", kind: "work", shape: "hall", w: 14, d: 10, h: 9, color: "#b56b52" },
  { id: "pitch", name: "New Marrow FC Pitch", district: "marrow", kind: "both", shape: "field", w: 18, d: 12, h: 0.2, color: "#3f8f45" },
  { id: "depot", name: "Marrow Metro Depot", district: "marrow", kind: "work", shape: "block", w: 14, d: 9, h: 7, color: "#e3b341" },
  { id: "workshops", name: "Union Hall & Workshops", district: "marrow", kind: "work", shape: "block", w: 11, d: 8, h: 7, color: "#8d8d86" },
  { id: "gardens", name: "Market Gardens", district: "marrow", kind: "work", shape: "field", w: 16, d: 12, h: 0.2, color: "#6b8f3a" },
  { id: "capital", name: "Brightwater Capital", district: "brightwater", kind: "work", shape: "tower", w: 9, d: 9, h: 12, color: "#2e3b4e" },
  { id: "vets", name: "Brightwater Vets", district: "brightwater", kind: "work", shape: "shop", w: 7, d: 6, h: 5, color: "#9cf26b" },
  { id: "estates", name: "Seaview Estates", district: "brightwater", kind: "work", shape: "shop", w: 7, d: 6, h: 5, color: "#ffd36e" },
];

/** Where a job is done, from the words of the job title. First match wins, so the specific ones come first. Retired people have no workplace. */
const WORK_RULES: [RegExp, string][] = [
  [/\bretired\b/i, ""],
  [/lumen labs/i, "lumen"],
  [/ledger|reporter|journalis/i, "ledger"],
  [/grindhouse|barista/i, "grindhouse"],
  [/harbourview|hotel|pastry|chef/i, "hotel"],
  [/port authority|ferry|deckhand|harbou?r ?master|dock/i, "port"],
  [/radio|\bdj\b/i, "radio"],
  [/museum|curator/i, "museum"],
  [/playhouse|stage|theatre|theater/i, "playhouse"],
  [/bakery|baker/i, "bakery"],
  [/taco|food[- ]truck/i, "tacos"],
  [/nurse|paramedic|medic|doctor|hospital|surgeon/i, "hospital"],
  [/police/i, "police"],
  [/defender|lawyer|attorney|judge|court|solicitor/i, "court"],
  [/council|policy|city hall|mayor|planning/i, "hall"],
  [/librar/i, "library"],
  [/student|undergraduate|\bphd\b|university|professor|lecturer|astrophysic|researcher/i, "uni"],
  [/kestrel|analytics|software|engineer|analyst|developer/i, "kestrel"],
  [/teacher|coach|school/i, "school"],
  [/barber/i, "fade"],
  [/tattoo|design|photograph|singer|guitar|musician|creator|zine|stream|architect|artist|writer/i, "studios"],
  [/capital|investor|venture|accountant|banker|finance/i, "capital"],
  [/real[- ]estate|realtor|estate agent/i, "estates"],
  [/\bvet/i, "vets"],
  [/garden|farm/i, "gardens"],
  [/bus|driver|delivery|courier|metro/i, "depot"],
  [/electric|weld|union|plumb|mechanic|carpent|builder/i, "workshops"],
  [/social worker|therapist|nonprofit|fundrais|organi[sz]er|columnist|counsel/i, "centre"],
];

export function workplaceFor(occupation: string): string | null {
  for (const [re, id] of WORK_RULES) if (re.test(occupation)) return id || null;
  return "offices";
}

export function districtFor(location: string): DistrictDef {
  return DISTRICTS.find((d) => d.match.test(location)) ?? DISTRICTS[1];
}

const SIZE: Record<HomeStyle, number> = { townhouse: 5, terrace: 5, flat: 6, cottage: 5.5, villa: 7 };

interface Placed {
  x: number;
  z: number;
  size: number;
}

const roadSegments = (): [number, number, number, number][] =>
  LINKS.map(([a, b]) => {
    const A = DISTRICTS.find((d) => d.id === a)!;
    const B = DISTRICTS.find((d) => d.id === b)!;
    return [A.x, A.z, B.x, B.z];
  });

function segDist(px: number, pz: number, [x1, z1, x2, z2]: [number, number, number, number]): number {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (pz - z1) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(px - (x1 + t * dx), pz - (z1 + t * dz));
}

/** True when (x, z) belongs to `own` more than to any other district (each district's pull is scaled by its radius). */
function ownedBy(x: number, z: number, own: DistrictDef): boolean {
  const mine = Math.hypot(x - own.x, z - own.z) / own.r;
  return DISTRICTS.every((o) => o.id === own.id || Math.hypot(x - o.x, z - o.z) / o.r > mine + 0.08);
}

/** Candidate spots in a district, nearest the square first: rings around it, starting at an angle of its own. */
function* spots(d: DistrictDef, reach = 2.2): Generator<{ x: number; z: number; rot: number }> {
  const start = (hashString(d.id) % 628) / 100;
  for (let R = 10; R < d.r * reach; R += 5.5) {
    const n = Math.max(6, Math.floor((2 * Math.PI * R) / 6.5));
    for (let i = 0; i < n; i++) {
      const a = start + (i / n) * Math.PI * 2;
      const x = d.x + Math.cos(a) * R;
      const z = d.z + Math.sin(a) * R;
      // the front faces the district square
      yield { x: Math.round(x * 10) / 10, z: Math.round(z * 10) / 10, rot: Math.atan2(d.x - x, d.z - z) };
    }
  }
}

function placeIn(d: DistrictDef, size: number, taken: Placed[], roads: [number, number, number, number][]): { x: number; z: number; rot: number } {
  const free = (s: { x: number; z: number }) =>
    s.z + size / 2 <= SHORE - 3 &&
    Math.hypot(s.x - d.x, s.z - d.z) >= 7 + size / 2 &&
    !roads.some((r) => segDist(s.x, s.z, r) < size / 2 + 2.6) &&
    !taken.some((t) => Math.hypot(t.x - s.x, t.z - s.z) < (t.size + size) / 2 + 1.6);
  for (const s of spots(d)) if (ownedBy(s.x, s.z, d) && free(s)) return s;
  // a full district (hundreds of residents): spill over onto its outskirts rather than fail
  for (const s of spots(d, 4)) if (free(s)) return s;
  return { x: d.x, z: d.z - d.r * 4 - taken.length, rot: 0 };
}

export interface HomeOwner {
  seq: number;
  username: string;
  location: string;
}

/** Deterministic pseudo-random numbers from a string. */
export function seeded(s: string): () => number {
  let h = hashString(s) || 1;
  return () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    return ((h >>> 0) % 100000) / 100000;
  };
}

const layoutCache = new Map<string, TownLayout>();

/** The whole town for these residents (pass every resident, in any order: they are sorted by arrival). */
export function buildLayout(owners: HomeOwner[]): TownLayout {
  const sorted = [...owners].sort((a, b) => a.seq - b.seq);
  const key = sorted.map((o) => `${o.username}@${o.location}`).join("|");
  const hit = layoutCache.get(key);
  if (hit) return hit;

  const roads = roadSegments();
  const all: Placed[] = [];

  const places: TownPlace[] = PLACE_DEFS.map((p) => {
    const d = DISTRICTS.find((x) => x.id === p.district)!;
    const size = Math.max(p.w, p.d);
    const at = p.at ?? placeIn(d, size, all, roads);
    all.push({ x: at.x, z: at.z, size });
    return { id: p.id, name: p.name, district: p.district, kind: p.kind, shape: p.shape, x: at.x, z: at.z, w: p.w, d: p.d, h: p.h, rot: at.rot, color: p.color };
  });

  const homes: TownHome[] = sorted.map((o) => {
    const d = districtFor(o.location);
    const size = SIZE[d.style];
    const at = placeIn(d, size, all, roads);
    all.push({ x: at.x, z: at.z, size });
    const r = seeded(`home:${o.username}`);
    const floors = d.style === "flat" ? 3 + Math.floor(r() * 2) : d.style === "townhouse" ? 2 + Math.floor(r() * 2) : d.style === "cottage" ? 1 : 2;
    return { owner: o.username, district: d.id, x: at.x, z: at.z, rot: at.rot, style: d.style, wall: d.walls[Math.floor(r() * d.walls.length)], roof: d.roofs[Math.floor(r() * d.roofs.length)], floors };
  });

  const trees: [number, number, number][] = [];
  const rnd = seeded("trees");
  for (let i = 0; i < 900 && trees.length < 260; i++) {
    const x = -150 + rnd() * 260;
    const z = -100 + rnd() * (SHORE - 4 + 100);
    if (roads.some((r) => segDist(x, z, r) < 3)) continue;
    if (all.some((t) => Math.hypot(t.x - x, t.z - z) < t.size / 2 + 2.2)) continue;
    if (DISTRICTS.some((d) => Math.hypot(d.x - x, d.z - z) < 8)) continue;
    // fewer trees in the middle of a district, more on its edges and in the countryside between them
    const nearest = Math.min(...DISTRICTS.map((d) => Math.hypot(d.x - x, d.z - z) / d.r));
    if (nearest < 0.9 && rnd() < 0.75) continue;
    trees.push([Math.round(x * 10) / 10, Math.round(z * 10) / 10, Math.round((0.8 + rnd() * 0.7) * 100) / 100]);
  }

  const layout: TownLayout = {
    districts: DISTRICTS.map(({ id, name, x, z, r, tint }) => ({ id, name, x, z, r, tint })),
    roads,
    links: LINKS,
    places,
    homes,
    trees,
    shore: SHORE,
  };
  if (layoutCache.size > 20) layoutCache.clear();
  layoutCache.set(key, layout);
  return layout;
}
