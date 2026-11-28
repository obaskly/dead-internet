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
export type PlaceShape = "block" | "tower" | "hall" | "shop" | "truck" | "pier" | "field" | "market" | "beach" | "park" | "yard";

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

export type LifeStage = "baby" | "child" | "teen" | "adult" | "elder";
export type BodyGender = "f" | "m" | "n";

/** Hair: 0 short, 1 long, 2 bun, 3 bald, 4 ponytail, 5 bob, 6 high puff, 7 buzz cut. */
export type HairStyle = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface BodyLook {
  skin: string;
  hair: string;
  hairStyle: HairStyle;
  top: string;
  bottom: string;
  /** height multiplier; a child is well under 1, a baby a third */
  height: number;
  /** width multiplier (before `gender` shaping, which the drawing applies) */
  build: number;
  /** walking pace multiplier (older people stroll) */
  pace: number;
  gender: BodyGender;
  stage: LifeStage;
  /** 0 trousers, 1 skirt or dress, 2 long coat, 3 shorts */
  outfit: 0 | 1 | 2 | 3;
  beard: boolean;
  glasses: boolean;
  /** a flat cap or a sun hat */
  cap: boolean;
  /** how much bigger the head is than an adult's in proportion (a baby 1.5, a child 1.25, an adult 1) */
  headScale: number;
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
  /** how they get about: their own car, motorbike or bicycle, or nothing (the bus) */
  ride?: Ride;
  /** out for a spin with no destination, right now (a vehicle owner, in the open hours of the day) */
  roam?: boolean;
}

/** What a resident gets about on. `none` = the bus and their own feet. */
export type Ride = "car" | "moto" | "bike" | "none";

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

/** A child or baby of a resident, seen with them on the map. They have no username and take no part in the network. */
export interface TownCompanion {
  /** stable key (a child's id) */
  key: string;
  /** the resident they are with */
  parent: string;
  name: string;
  look: BodyLook;
  /** a baby is carried or pushed; a child walks beside */
  carried: boolean;
}

/** A grave in the cemetery: `slot` is the plot's number (see `graveSpot`). */
export interface TownGrave {
  key: string;
  name: string;
  /** the resident's handle */
  username: string;
  slot: number;
  /** the year they died, shown on the stone */
  year: number;
  /** whole days since they died: a fresh grave has flowers on it */
  days: number;
}

/** Where plot number `i` of a cemetery is, in the world (rows from the back wall, a few paces apart). */
export function graveSpot(p: { x: number; z: number; rot: number; w: number; d: number }, i: number): { x: number; z: number; rot: number } {
  const cols = Math.max(1, Math.floor((p.w - 4) / 2.2));
  const col = i % cols;
  const row = Math.floor(i / cols);
  const lx = -p.w / 2 + 2.6 + col * 2.2;
  const lz = -p.d / 2 + 2.6 + row * 2.6;
  const at = placeToWorld(p, lx, lz);
  return { ...at, rot: p.rot };
}

/** Rooms for how many graves a cemetery of this size holds. */
export function graveCapacity(p: { w: number; d: number }): number {
  return Math.max(1, Math.floor((p.w - 4) / 2.2)) * Math.max(1, Math.floor((p.d - 9) / 2.6));
}

export interface TownPeopleView {
  now: number;
  /** the `rev` of the layout these people were placed on */
  rev: string;
  people: TownPerson[];
  /** children and babies with their parents */
  companions: TownCompanion[];
  /** whoever has died, in the order they were laid to rest */
  graves: TownGrave[];
  happenings: TownHappening[];
  /** what is being done to the town right now (road works, a shop shut for a refit, scaffolding, a fallen tree) */
  works: TownWork[];
  /** what the town still shows of what was done to it (new tarmac, stumps, empty houses) and what it is dressed for (a wedding, a funeral) */
  marks: TownMarks;
}

/**
 * Work going on in the town. `road`: a stretch of road dug up between `a` and `b` (the middle line), closed to traffic, the pavements open.
 * `refit`: a shop or cafe shut to customers with its windows papered over (the staff are in). `closed`: shut, nobody in. `scaffold`: a house
 * with scaffolding up the front (`owner`). `fallen`: a tree (`tree` = its index in the layout's `trees`) down across the ground.
 */
export interface TownWork {
  id: string;
  kind: "road" | "refit" | "closed" | "scaffold" | "fallen";
  a?: [number, number];
  b?: [number, number];
  /** the road's own width (the asphalt) */
  width?: number;
  /** the graph nodes at the two ends of a dug-up road: vehicles keep off the edge between them */
  nodes?: [number, number];
  place?: string;
  owner?: string;
  tree?: number;
  /** when it ends (sim ms) */
  until: number;
  /** a board's few words, upper case: "ROAD CLOSED", "CLOSED FOR REFIT", "OPEN AGAIN FRIDAY" */
  sign: string;
}

export interface TownMarks {
  /** new tarmac where a road was dug up: [ax, az, bx, bz, width, days since it was laid] */
  patches: [number, number, number, number, number, number][];
  /** trees that came down and were cut back to a stump (indices into the layout's `trees`) */
  stumps: number[];
  /** houses with nobody living in them any more: a letting board in the front garden */
  toLet: string[];
  /** places dressed for the day: bunting for a wedding, flowers for a funeral, a "sold out" board */
  dressed: { place: string; kind: "wedding" | "funeral" | "soldout" | "reopened" }[];
}

export interface TownView extends TownPeopleView {
  layout: TownLayout;
}
