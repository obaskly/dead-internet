/** The shape of the town as the browser receives it (`/api/town`). Built in `src/server/town/`; shared here so the page and the scene agree. */

export type DistrictId = "harbour" | "oldtown" | "orlin" | "civic" | "calder" | "marrow" | "brightwater";

export interface TownDistrict {
  id: DistrictId;
  name: string;
  x: number;
  z: number;
  r: number;
  tint: string;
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
  /** which way the front door faces, radians around Y */
  rot: number;
  color: string;
}

export type HomeStyle = "townhouse" | "terrace" | "flat" | "cottage" | "villa";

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
}

export interface TownLayout {
  districts: TownDistrict[];
  /** road segments between district squares: [x1, z1, x2, z2] */
  roads: [number, number, number, number][];
  /** which district squares are joined by a road (walking routes follow these) */
  links: [DistrictId, DistrictId][];
  places: TownPlace[];
  homes: TownHome[];
  trees: [number, number, number][];
  /** z beyond which the sea starts */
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
  postId: string;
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
  x: number;
  z: number;
  bubble: TownBubble | null;
}

export interface TownPeopleView {
  now: number;
  people: TownPerson[];
}

export interface TownView extends TownPeopleView {
  layout: TownLayout;
}
