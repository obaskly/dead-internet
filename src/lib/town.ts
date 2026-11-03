/** The shape of the town as the browser receives it (`/api/town`). Built in `src/server/town/`; shared here so the page and the scene agree. */

/** The edges of the world. Three walls (west, east, north) and the open sea to the south: nothing is known about what is beyond them. */
export const WORLD = {
  west: -150,
  east: 110,
  north: -110,
  /** z where the sea starts */
  shore: 74,
  /** how tall the three walls are (nobody has seen the top) */
  wallHeight: 170,
  /** z where the two side walls stop, out in the water */
  wallEnd: 240,
  /** how thick the walls are */
  wallThick: 18,
  /** x of the old doorway in the north wall: the end of the main avenue */
  doorX: -8,
} as const;

export type DistrictId = "harbour" | "oldtown" | "orlin" | "civic" | "calder" | "marrow" | "brightwater" | "westfield";

export interface TownDistrict {
  id: DistrictId;
  name: string;
  /** the district's heart: its square, and where its lots are counted from */
  x: number;
  z: number;
  r: number;
  tint: string;
  /** the cell the district owns: [x0, z0, x1, z1] */
  rect: [number, number, number, number];
}

export type StreetKind = "ring" | "avenue" | "street" | "lane" | "promenade" | "path";

export interface TownStreet {
  id: string;
  name: string;
  /** the width of the asphalt; a pavement of PAVEMENT is added each side */
  width: number;
  kind: StreetKind;
  pts: [number, number][];
}

/** The pavement either side of a road. */
export const PAVEMENT = 2;

export interface TownSquare {
  name: string;
  x: number;
  z: number;
  r: number;
  kind: "plaza" | "circle" | "green";
}

export type PlaceKind = "work" | "leisure" | "both";
export type PlaceShape = "block" | "tower" | "hall" | "shop" | "truck" | "pier" | "field" | "market" | "beach" | "park";

export interface TownPlace {
  id: string;
  name: string;
  district: DistrictId;
  kind: PlaceKind;
  shape: PlaceShape;
  x: number;
  z: number;
  /** footprint and height */
  w: number;
  d: number;
  h: number;
  /** which way the front door faces, radians around Y: the front is (sin rot, cos rot) */
  rot: number;
  color: string;
  /** the walking-graph node in front of the door */
  node: number;
}

export type HomeStyle = "townhouse" | "terrace" | "flat" | "cottage" | "villa" | "modern";

/** How far a house front stands back from the edge of the pavement: the front garden (the plan sets the plot, the scene draws the garden). */
export const SETBACK: Record<HomeStyle, number> = { townhouse: 1.4, terrace: 1.2, flat: 1.8, cottage: 2.2, villa: 3, modern: 2.5 };

export interface TownHome {
  /** the resident's username */
  owner: string;
  district: DistrictId;
  x: number;
  z: number;
  rot: number;
  style: HomeStyle;
  wall: string;
  roof: string;
  floors: number;
  /** footprint: w across the front, d deep */
  w: number;
  d: number;
  /** the walking-graph node in front of the door */
  node: number;
  /** "14 Eastgate" */
  address: string;
}

/** A plot nobody lives on (yet): an empty house, a building site, or a garden plot. */
export interface TownLot {
  id: string;
  district: DistrictId;
  x: number;
  z: number;
  rot: number;
  style: HomeStyle;
  wall: string;
  roof: string;
  floors: number;
  w: number;
  d: number;
  use: "vacant" | "site" | "plot";
  address: string;
}

export interface TownLayout {
  /** changes whenever a house moves or a road is added: a browser holding another one must fetch the layout again */
  rev: string;
  districts: TownDistrict[];
  streets: TownStreet[];
  squares: TownSquare[];
  /** the walking graph: points on the middle of the roads, and which pairs are joined [a, b, width of the road] */
  nodes: [number, number][];
  edges: [number, number, number][];
  places: TownPlace[];
  homes: TownHome[];
  spare: TownLot[];
  /** [x, z, size] */
  trees: [number, number, number][];
  shore: number;
}

export interface BodyLook {
  skin: string;
  hair: string;
  hairStyle: 0 | 1 | 2 | 3;
  top: string;
  bottom: string;
  height: number;
  build: number;
  /** walking pace multiplier (older people stroll) */
  pace: number;
}

export type Doing = "asleep" | "working" | "out" | "home" | "away";

export interface TownBubble {
  /** the post it is from; null for a few words overheard in passing (nothing to open) */
  postId: string | null;
  text: string;
  /** minutes since it was posted */
  ago: number;
  replyTo: string | null;
}

export interface TownPerson {
  username: string;
  name: string;
  occupation: string;
  seed: string;
  district: DistrictId;
  look: BodyLook;
  doing: Doing;
  /** place id, or "home" */
  at: string;
  label: string;
  /** where they stand (a spot at the door of the place, or on an open place) */
  x: number;
  z: number;
  /** the walking-graph node nearest that spot */
  node: number;
  bubble: TownBubble | null;
  /** inside a house or an enclosed building (home, work, a shop, a hall): not drawn in the street; x/z is then the door they use */
  indoors: boolean;
  /** the way the building they use faces (its `rot`), so a body coming out of the door faces the street */
  facing: number;
  /** how far above the ground they stand: 0 in the street, the floor height of a food truck for whoever is cooking in it */
  lift: number;
}

/**
 * The food truck's kitchen, in the truck's own frame (x across, z towards the street): the serving hatch is at `hatchX`, the cook
 * stands `cookZ` in from the middle, on a floor `floor` above the ground. Drawn in `components/town/open.ts`, used for where the cook stands.
 */
export const TRUCK = { hatchX: 0.9, hatchHalf: 0.85, cookZ: 0.3, floor: 0.6, sillY: 0.95, headY: 2.3 } as const;

/** A point given in a place's own frame (x across its front, z towards the front) as a world point. */
export function placeToWorld(b: { x: number; z: number; rot: number }, lx: number, lz: number): { x: number; z: number } {
  return { x: b.x + Math.cos(b.rot) * lx + Math.sin(b.rot) * lz, z: b.z - Math.sin(b.rot) * lx + Math.cos(b.rot) * lz };
}

/** Places a person goes INTO. The rest (park, market, pier, beach, field, a food truck) are open air. */
export const ENCLOSED_SHAPES: readonly PlaceShape[] = ["block", "tower", "hall", "shop"];

/** The spot just outside a front door: `d` is the depth of the building, `rot` the way it faces. */
export function doorPoint(b: { x: number; z: number; rot: number; d: number }): { x: number; z: number } {
  return { x: b.x + Math.sin(b.rot) * (b.d / 2 + 0.25), z: b.z + Math.cos(b.rot) * (b.d / 2 + 0.25) };
}

/** An ordinary thing going on at a place right now (the bakery has run out of rye, a busker is playing). */
export interface TownHappening {
  place: string;
  placeName: string;
  text: string;
}

export interface TownPeopleView {
  now: number;
  /** the `rev` of the layout these people were placed on */
  rev: string;
  people: TownPerson[];
  happenings: TownHappening[];
}

export interface TownView extends TownPeopleView {
  layout: TownLayout;
}
