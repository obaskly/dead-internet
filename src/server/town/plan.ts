import type { DistrictId, HomeStyle, PlaceKind, PlaceShape, StreetKind, TownDistrict, TownSquare } from "@/lib/town";
import { SETBACK, WORLD } from "@/lib/town";
import { ring, type V } from "./geometry";

/**
 * The plan of Port Vesper, as data: eight districts in a grid inside three walls, the streets between them, and where each haunt and
 * workplace stands. Nothing here depends on who lives in the town, so adding a resident never moves a road or a building.
 *
 * Conventions: x runs east, z runs south. East-west streets are listed west to east and north-south streets north to south, so
 * side "a" is the west / south side and side "b" the east / north side. A closed ring has "a" on the inside and "b" on the outside.
 */

export const SHORE = WORLD.shore;

export interface DistrictDef extends TownDistrict {
  match: RegExp;
  style: HomeStyle;
  walls: string[];
  roofs: string[];
  /** empty houses, building sites and garden plots always kept ready */
  minSpare: number;
  /** wild trees per 1000 square units */
  wood: number;
}

export const DISTRICTS: DistrictDef[] = [
  { id: "harbour", name: "Harbour Quarter", match: /harbou?r/i, x: 23, z: 38, r: 28, tint: "#2c4652", rect: [-8, 14, 54, 62], style: "townhouse", walls: ["#d9c7a7", "#c9d6d8", "#e0b89a", "#b9cfc4"], roofs: ["#3f5d6b", "#6b4a3f", "#2f4b57"], minSpare: 3, wood: 0.5 },
  { id: "oldtown", name: "Old Town", match: /old town/i, x: -8, z: -14, r: 30, tint: "#4a3f35", rect: [-72, -42, 54, 14], style: "townhouse", walls: ["#e3d3b5", "#d8b99a", "#cdbfa8", "#e8c9a0"], roofs: ["#8a4b3a", "#6e3d32", "#7b5a3d"], minSpare: 3, wood: 0.6 },
  { id: "orlin", name: "Orlin Row", match: /orlin/i, x: 77, z: 14, r: 26, tint: "#45354d", rect: [54, -42, 100, 62], style: "terrace", walls: ["#c47a6a", "#7a8fb5", "#d8b25c", "#8bb59a", "#b98ac9"], roofs: ["#34303f", "#3d2f35"], minSpare: 3, wood: 0.4 },
  { id: "civic", name: "Civic Quarter", match: /civic/i, x: -40, z: 38, r: 26, tint: "#38404c", rect: [-72, 14, -8, 62], style: "flat", walls: ["#bfc6cf", "#a9b4bf", "#cfc8bb"], roofs: ["#4b525c", "#5a5f66"], minSpare: 2, wood: 0.6 },
  { id: "calder", name: "Calder Heights", match: /calder/i, x: -40, z: -71, r: 32, tint: "#334c38", rect: [-140, -100, -8, -42], style: "cottage", walls: ["#efe6d2", "#d9e2cf", "#e6d6c0", "#c9d8e0"], roofs: ["#5c6e46", "#7a4f3a", "#4d5c6b"], minSpare: 3, wood: 1.6 },
  { id: "marrow", name: "New Marrow", match: /marrow/i, x: 40, z: -71, r: 32, tint: "#4a4231", rect: [-8, -100, 100, -42], style: "terrace", walls: ["#b5735a", "#a8846a", "#c09a74", "#9a6a55"], roofs: ["#3b3330", "#4a3b33"], minSpare: 3, wood: 0.9 },
  { id: "brightwater", name: "Brightwater", match: /brightwater/i, x: -100, z: 38, r: 26, tint: "#2d4b45", rect: [-140, 14, -72, 62], style: "villa", walls: ["#f4f1ea", "#e9eef0", "#f0e6d8"], roofs: ["#2e4a5c", "#3b5a50", "#5b6b78"], minSpare: 2, wood: 1.2 },
  { id: "westfield", name: "Westfield", match: /westfield/i, x: -100, z: -14, r: 30, tint: "#3b4a2f", rect: [-140, -42, -72, 14], style: "modern", walls: ["#f2efe9", "#d7dde0", "#e4d9c8", "#c3ccd2"], roofs: ["#4a4f55", "#3a3f44", "#6a5a4a"], minSpare: 16, wood: 4 },
];

export const OVERFLOW_DISTRICT: DistrictId = "westfield";

export interface LotStyle {
  /** the house across the street frontage */
  w: number;
  /** the house's depth */
  d: number;
  /** open ground between neighbours (0 = a joined terrace) */
  gap: number;
  /** from the edge of the pavement to the house front */
  setback: number;
  floors: [number, number];
}

export const LOT_STYLES: Record<HomeStyle, LotStyle> = {
  townhouse: { w: 5.6, d: 7, gap: 0.6, setback: SETBACK.townhouse, floors: [2, 3] },
  terrace: { w: 4.6, d: 7, gap: 0, setback: SETBACK.terrace, floors: [2, 2] },
  flat: { w: 9, d: 8.5, gap: 2.2, setback: SETBACK.flat, floors: [3, 4] },
  cottage: { w: 6, d: 7, gap: 2.4, setback: SETBACK.cottage, floors: [1, 2] },
  villa: { w: 8.5, d: 8, gap: 3, setback: SETBACK.villa, floors: [2, 2] },
  modern: { w: 8, d: 7.5, gap: 2.5, setback: SETBACK.modern, floors: [2, 2] },
};

export interface StreetDef {
  id: string;
  name: string;
  kind: StreetKind;
  width: number;
  pts: V[];
  /** which sides get houses: "a", "b" or "ab" */
  lots?: "a" | "b" | "ab";
}

const W = -140;
const E = 100;
const N = -100;
const S = 62;

/** Interior streets first (they claim the plots), then the arterials. */
export const STREETS: StreetDef[] = [
  // Calder Heights: a crescent of cottages round a green, spokes out to the avenues, and a college road
  { id: "crescent", name: "Calder Crescent", kind: "street", width: 5, pts: ring(-40, -71, 21, 17, 32), lots: "b" },
  { id: "heights-n", name: "Heights Rise", kind: "lane", width: 4, pts: [[-40, -100], [-40, -88]] },
  { id: "heights-s", name: "Heights Rise", kind: "lane", width: 4, pts: [[-40, -54], [-40, -42]] },
  { id: "heights-w", name: "Crescent Link", kind: "lane", width: 4, pts: [[-72, -71], [-61, -71]] },
  { id: "heights-e", name: "Crescent Link", kind: "lane", width: 4, pts: [[-19, -71], [-8, -71]] },
  { id: "college-road", name: "College Road", kind: "street", width: 6, pts: [[-106, -100], [-106, -42]], lots: "ab" },
  // New Marrow: terraced streets on a grid
  { id: "marrow-street", name: "Marrow Street", kind: "street", width: 5, pts: [[-8, -71], [100, -71]], lots: "ab" },
  { id: "union-street", name: "Union Street", kind: "street", width: 5, pts: [[23, -100], [23, -42]], lots: "ab" },
  { id: "mill-lane", name: "Mill Lane", kind: "lane", width: 4, pts: [[77, -100], [77, -42]], lots: "ab" },
  // Old Town: shops on Vesper Avenue, lanes and a park
  { id: "bell-street", name: "Bell Street", kind: "street", width: 5, pts: [[-72, -14], [54, -14]], lots: "ab" },
  { id: "anchor-lane", name: "Anchor Lane", kind: "lane", width: 4, pts: [[-40, -42], [-40, 14]], lots: "ab" },
  { id: "market-row", name: "Market Row", kind: "lane", width: 4, pts: [[23, -42], [23, 14]], lots: "ab" },
  // Orlin Row: the long terraced street and its lanes
  { id: "orlin-row", name: "Orlin Row", kind: "street", width: 6, pts: [[77, -42], [77, 62]], lots: "ab" },
  { id: "fade-lane", name: "Fade Lane", kind: "lane", width: 4, pts: [[54, -14], [100, -14]], lots: "ab" },
  { id: "studio-lane", name: "Studio Lane", kind: "lane", width: 4, pts: [[54, 38], [100, 38]], lots: "ab" },
  // Civic Quarter and Harbour: one street across, with a different name each side of Vesper Avenue
  { id: "civic-blvd", name: "Civic Boulevard", kind: "street", width: 6, pts: [[-72, 38], [-8, 38]], lots: "ab" },
  { id: "quay-street", name: "Quay Street", kind: "street", width: 5, pts: [[-8, 38], [54, 38]], lots: "ab" },
  { id: "pier-walk", name: "Pier Walk", kind: "path", width: 5, pts: [[14, 62], [14, SHORE]] },
  // Brightwater
  { id: "brightwater-drive", name: "Brightwater Drive", kind: "street", width: 5, pts: [[-130, 38], [-72, 38]], lots: "ab" },
  { id: "beach-steps", name: "Beach Steps", kind: "path", width: 4, pts: [[-104, 62], [-104, SHORE - 3]] },
  // Westfield: the new estate
  { id: "westfield-road", name: "Westfield Road", kind: "street", width: 5, pts: [[-128, -14], [-72, -14]], lots: "ab" },
  { id: "larch-close", name: "Larch Close", kind: "lane", width: 4, pts: [[-98, -42], [-98, -14]], lots: "ab" },
  { id: "alder-close", name: "Alder Close", kind: "lane", width: 4, pts: [[-98, -14], [-98, 14]], lots: "ab" },
  // the avenues
  { id: "vesper", name: "Vesper Avenue", kind: "avenue", width: 7, pts: [[-8, N], [-8, S]], lots: "ab" },
  { id: "eastgate", name: "Eastgate", kind: "avenue", width: 7, pts: [[54, N], [54, S]], lots: "ab" },
  { id: "westgate", name: "Westgate", kind: "avenue", width: 7, pts: [[-72, N], [-72, S]], lots: "ab" },
  { id: "north-ave", name: "North Avenue", kind: "avenue", width: 7, pts: [[W, -42], [E, -42]], lots: "ab" },
  { id: "middle-ave", name: "Middle Avenue", kind: "avenue", width: 7, pts: [[W, 14], [E, 14]], lots: "ab" },
  // the ring road that runs along the walls, and the promenade along the sea
  { id: "wall", name: "Wall Road", kind: "ring", width: 6, pts: [[W, S], [W, N], [E, N], [E, S]] },
  { id: "promenade", name: "Harbour Promenade", kind: "promenade", width: 6, pts: [[W, S], [E, S]], lots: "b" },
];

export interface PlaceDef {
  id: string;
  name: string;
  district: DistrictId;
  kind: PlaceKind;
  shape: PlaceShape;
  w: number;
  d: number;
  h: number;
  color: string;
  /** stands beside `street`, as near to `at` as it fits, on side `side` */
  anchor?: { street: string; at: V; side: "a" | "b" };
  /** a fixed position, entered by a path */
  fixed?: { x: number; z: number; rot: number; via: string };
}

/** Order matters: places are put down first, in this order. Append new places at the END. */
export const PLACE_DEFS: PlaceDef[] = [
  { id: "pier", name: "The Pier", district: "harbour", kind: "leisure", shape: "pier", w: 6, d: 26, h: 1, color: "#7a6448", fixed: { x: 14, z: SHORE + 13, rot: 0, via: "pier-walk" } },
  { id: "beach", name: "Brightwater Beach", district: "brightwater", kind: "leisure", shape: "beach", w: 34, d: 9, h: 0.2, color: "#d8c79a", fixed: { x: -104, z: SHORE + 0.5, rot: 0, via: "beach-steps" } },
  { id: "lumen", name: "Lumen Labs", district: "harbour", kind: "work", shape: "tower", w: 10, d: 9, h: 16, color: "#6ee7d8", anchor: { street: "promenade", at: [34, S], side: "b" } },
  { id: "port", name: "Port Authority", district: "harbour", kind: "work", shape: "block", w: 12, d: 9, h: 9, color: "#8aa1b1", anchor: { street: "promenade", at: [44, S], side: "b" } },
  { id: "hotel", name: "Harbourview Hotel", district: "harbour", kind: "work", shape: "tower", w: 11, d: 10, h: 20, color: "#d9c39a", anchor: { street: "vesper", at: [-8, 50], side: "b" } },
  { id: "radio", name: "Harbour FM", district: "harbour", kind: "work", shape: "shop", w: 6, d: 6, h: 6, color: "#ff7a90", anchor: { street: "promenade", at: [0, S], side: "b" } },
  { id: "tacos", name: "Sergio's Tacos", district: "harbour", kind: "both", shape: "truck", w: 5, d: 3, h: 3, color: "#ffb020", anchor: { street: "promenade", at: [27, S], side: "a" } },
  { id: "ledger", name: "The Vesper Ledger", district: "oldtown", kind: "work", shape: "block", w: 10, d: 8, h: 10, color: "#c9b58f", anchor: { street: "bell-street", at: [-55, -14], side: "b" } },
  { id: "museum", name: "Maritime Museum", district: "oldtown", kind: "work", shape: "hall", w: 13, d: 10, h: 9, color: "#e7dcc5", anchor: { street: "bell-street", at: [-24, -14], side: "a" } },
  { id: "bakery", name: "Bellini's Bakery", district: "oldtown", kind: "both", shape: "shop", w: 6, d: 6, h: 6, color: "#f2c48d", anchor: { street: "vesper", at: [-8, -4], side: "a" } },
  { id: "anchor", name: "The Anchor", district: "oldtown", kind: "leisure", shape: "shop", w: 8, d: 7, h: 6, color: "#7d4a35", anchor: { street: "vesper", at: [-8, -26], side: "b" } },
  { id: "market", name: "Old Town Market", district: "oldtown", kind: "leisure", shape: "market", w: 12, d: 10, h: 3, color: "#d76b4b", anchor: { street: "market-row", at: [23, -29], side: "b" } },
  { id: "park", name: "Lantern Park", district: "oldtown", kind: "leisure", shape: "park", w: 13, d: 12, h: 0.3, color: "#4f8a4f", anchor: { street: "anchor-lane", at: [-40, -28], side: "a" } },
  { id: "playhouse", name: "Vesper Playhouse", district: "oldtown", kind: "work", shape: "hall", w: 12, d: 10, h: 11, color: "#a33b4a", anchor: { street: "bell-street", at: [14, -14], side: "b" } },
  { id: "grindhouse", name: "Grindhouse Café", district: "orlin", kind: "both", shape: "shop", w: 8, d: 7, h: 6, color: "#3dffa0", anchor: { street: "orlin-row", at: [77, 6], side: "a" } },
  { id: "fade", name: "Fade Theory", district: "orlin", kind: "work", shape: "shop", w: 6, d: 6, h: 5, color: "#5ad7ff", anchor: { street: "orlin-row", at: [77, -30], side: "a" } },
  { id: "studios", name: "Orlin Row Studios", district: "orlin", kind: "work", shape: "block", w: 10, d: 8, h: 8, color: "#c792ff", anchor: { street: "studio-lane", at: [74, 38], side: "b" } },
  { id: "hall", name: "City Hall", district: "civic", kind: "work", shape: "hall", w: 14, d: 11, h: 12, color: "#d6d2c4", anchor: { street: "civic-blvd", at: [-40, 38], side: "b" } },
  { id: "court", name: "Courthouse", district: "civic", kind: "work", shape: "hall", w: 11, d: 9, h: 10, color: "#bdb6a4", anchor: { street: "civic-blvd", at: [-62, 38], side: "b" } },
  { id: "hospital", name: "Port Vesper General", district: "civic", kind: "work", shape: "tower", w: 14, d: 11, h: 15, color: "#e9f1f4", anchor: { street: "civic-blvd", at: [-58, 38], side: "a" } },
  { id: "police", name: "Police Station", district: "civic", kind: "work", shape: "block", w: 9, d: 8, h: 7, color: "#4f6d9a", anchor: { street: "vesper", at: [-8, 24], side: "a" } },
  { id: "offices", name: "Civic Offices", district: "civic", kind: "work", shape: "tower", w: 9, d: 9, h: 14, color: "#9fb0c0", anchor: { street: "westgate", at: [-72, 52], side: "b" } },
  { id: "uni", name: "Calder Heights University", district: "calder", kind: "work", shape: "hall", w: 18, d: 13, h: 13, color: "#c8b48c", anchor: { street: "college-road", at: [-106, -72], side: "a" } },
  { id: "library", name: "City Library", district: "calder", kind: "both", shape: "hall", w: 11, d: 9, h: 9, color: "#b9a27a", anchor: { street: "north-ave", at: [-58, -42], side: "b" } },
  { id: "kestrel", name: "Kestrel Analytics", district: "calder", kind: "work", shape: "tower", w: 9, d: 9, h: 13, color: "#7fb6d8", anchor: { street: "vesper", at: [-8, -62], side: "a" } },
  { id: "centre", name: "Community Centre", district: "calder", kind: "work", shape: "block", w: 10, d: 8, h: 6, color: "#e0a96d", anchor: { street: "north-ave", at: [-24, -42], side: "b" } },
  { id: "school", name: "New Marrow High", district: "marrow", kind: "work", shape: "hall", w: 14, d: 10, h: 9, color: "#b56b52", anchor: { street: "eastgate", at: [54, -86], side: "b" } },
  { id: "pitch", name: "New Marrow FC Pitch", district: "marrow", kind: "both", shape: "field", w: 16, d: 11, h: 0.2, color: "#3f8f45", anchor: { street: "mill-lane", at: [77, -88], side: "b" } },
  { id: "depot", name: "Marrow Metro Depot", district: "marrow", kind: "work", shape: "block", w: 14, d: 9, h: 7, color: "#e3b341", anchor: { street: "wall", at: [100, -60], side: "a" } },
  { id: "workshops", name: "Union Hall & Workshops", district: "marrow", kind: "work", shape: "block", w: 11, d: 8, h: 7, color: "#8d8d86", anchor: { street: "north-ave", at: [66, -42], side: "b" } },
  { id: "gardens", name: "Market Gardens", district: "marrow", kind: "work", shape: "field", w: 16, d: 12, h: 0.2, color: "#6b8f3a", anchor: { street: "union-street", at: [23, -88], side: "b" } },
  { id: "capital", name: "Brightwater Capital", district: "brightwater", kind: "work", shape: "tower", w: 9, d: 9, h: 12, color: "#2e3b4e", anchor: { street: "westgate", at: [-72, 28], side: "a" } },
  { id: "vets", name: "Brightwater Vets", district: "brightwater", kind: "work", shape: "shop", w: 7, d: 6, h: 5, color: "#9cf26b", anchor: { street: "brightwater-drive", at: [-104, 38], side: "b" } },
  { id: "estates", name: "Seaview Estates", district: "brightwater", kind: "work", shape: "shop", w: 7, d: 6, h: 5, color: "#ffd36e", anchor: { street: "middle-ave", at: [-98, 14], side: "a" } },
  { id: "bank", name: "Vesper Savings Bank", district: "harbour", kind: "work", shape: "hall", w: 11, d: 9, h: 10, color: "#d9d2bd", anchor: { street: "middle-ave", at: [-32, 14], side: "a" } },
  { id: "chapel", name: "St Aldric's Chapel", district: "calder", kind: "both", shape: "hall", w: 9, d: 12, h: 9, color: "#e6dfcf", anchor: { street: "college-road", at: [-106, -56], side: "b" } },
  { id: "cemetery", name: "Calder Hill Cemetery", district: "calder", kind: "leisure", shape: "yard", w: 24, d: 20, h: 0.3, color: "#5a7a52", anchor: { street: "college-road", at: [-106, -92], side: "b" } },
];

export const SQUARES: TownSquare[] = [
  { name: "Vesper Square", x: -8, z: 14, r: 9, kind: "plaza" },
  { name: "Pier Plaza", x: 14, z: S, r: 8, kind: "plaza" },
  { name: "Civic Plaza", x: -40, z: 38, r: 8, kind: "plaza" },
  { name: "Orlin Cross", x: 77, z: 14, r: 7, kind: "plaza" },
  { name: "Marrow Cross", x: 23, z: -71, r: 7, kind: "plaza" },
  { name: "Bell Square", x: -40, z: -14, r: 6, kind: "plaza" },
  { name: "Calder Green", x: -40, z: -71, r: 12, kind: "green" },
];
