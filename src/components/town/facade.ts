import { Batch, colour, mix, rng, shade, type Col } from "./batch";

/**
 * What every building shares: a place to record its windows (they are drawn as one instanced mesh so they can light up at night), its
 * glowing bits (porch lamps, neon), its chimneys, and the small parts that make a front look lived in (frames, sills, doors, sign lettering).
 * A building is drawn in a local frame (front = +z, see Batch.frame); the world position of a window is taken from the frame it is drawn in.
 */

export interface WinRec {
  x: number;
  y: number;
  z: number;
  rot: number;
  w: number;
  h: number;
  /** a resident's username, or a place / lot id */
  owner: string;
  group: "home" | "place" | "lot";
  floor: number;
  /** 0..1, fixed: decides whether this window is lit, curtained or flickering */
  rand: number;
  /** the main window of the ground floor (where the television is) */
  living: boolean;
}

export interface GlowRec {
  x: number;
  y: number;
  z: number;
  rot: number;
  sx: number;
  sy: number;
  sz: number;
  col: string;
}

export interface ChimneyRec {
  x: number;
  y: number;
  z: number;
  owner: string;
}

/** A piece of lettering to be drawn for real: where it hangs, how big, what it says. The signs of the whole town are drawn on one texture (see signs.ts). */
export interface SignRec {
  /** world position of the middle of the text, and which way the sign faces (rotation about Y, as for a window) */
  x: number;
  y: number;
  z: number;
  rot: number;
  w: number;
  h: number;
  text: string;
  /** the colour of the letters; the board behind them is drawn by the building (null = letters only) */
  fg: string;
  /** a board colour to paint behind the letters (a small plate that is not a box of its own), or null */
  bg: string | null;
  /** lit from within at night */
  lit: boolean;
  /** old-fashioned letters (serif) rather than modern ones */
  serif: boolean;
}

/** A front door: where its foot is (the middle of the threshold, on the face of the wall), which way it faces, and how big it is. */
export interface DoorRec {
  x: number;
  y: number;
  z: number;
  rot: number;
  w: number;
  h: number;
  owner: string;
  group: WinRec["group"];
}

export interface Ctx {
  b: Batch;
  wins: WinRec[];
  glows: GlowRec[];
  chimneys: ChimneyRec[];
  owner: string;
  group: WinRec["group"];
  r: () => number;
  trim: string;
  /** an empty, neglected building: windows boarded, door shut up */
  worn: boolean;
  /** what a place is called (its name board says so); homes have none */
  title?: string;
  /** every piece of real lettering, in world coordinates */
  signs: SignRec[];
  /** every door drawn, in world coordinates (the first one is the front door) */
  doors: DoorRec[];
}

/** Places whose lettering is old-fashioned. */
const OLD_LETTERS = new Set(["anchor", "bakery", "ledger", "museum", "bank", "chapel", "playhouse", "hall", "court", "library", "hotel", "capital"]);

export const DOOR_COLOURS = ["#2f4f6f", "#7a2f2f", "#2f5a3f", "#23232a", "#a86a2c", "#4a3a6a", "#b0893a", "#3b6b6b"];
export const BRICK = "#9a5a44";
export const STONE = "#bdb6a4";
export const IRON = "#2b2d31";
export const TIMBER = "#7a5a3a";

export function makeCtx(b: Batch, owner: string, group: WinRec["group"], wall: string, worn = false): Ctx {
  return { b, wins: [], glows: [], chimneys: [], signs: [], doors: [], owner, group, r: rng(`bld:${owner}`), trim: "#" + mix(wall, "#f4efe4", 0.72).getHexString(), worn };
}

export interface WinOpts {
  /** the centre of the window sits at y; sill, lintel and shutters are optional */
  sill?: boolean;
  lintel?: boolean;
  shutters?: Col;
  bars?: boolean;
  floor?: number;
  living?: boolean;
  trim?: Col;
  /** a flower box under it */
  box?: boolean;
}

/** A window set into the wall at z = zf (local): frame, optional sill / lintel / shutters, and a pane that is recorded for instancing. */
export function windowAt(c: Ctx, x: number, y: number, ww: number, wh: number, zf: number, o: WinOpts = {}) {
  const b = c.b;
  const trim = o.trim ?? c.trim;
  const floor = o.floor ?? 0;
  b.box(x, y - wh / 2 - 0.11, zf + 0.04, ww + 0.22, wh + 0.22, 0.1, trim);
  if (o.sill !== false) b.box(x, y - wh / 2 - 0.2, zf + 0.12, ww + 0.42, 0.1, 0.24, shade(trim, 0.92));
  if (o.lintel) b.box(x, y + wh / 2 + 0.1, zf + 0.1, ww + 0.5, 0.18, 0.2, shade(trim, 0.85));
  if (o.shutters) {
    const sw = Math.max(0.3, ww * 0.42);
    b.box(x - ww / 2 - sw / 2 - 0.1, y - wh / 2, zf + 0.05, sw, wh, 0.06, o.shutters);
    b.box(x + ww / 2 + sw / 2 + 0.1, y - wh / 2, zf + 0.05, sw, wh, 0.06, o.shutters);
  }
  if (o.box) {
    b.box(x, y - wh / 2 - 0.42, zf + 0.22, ww + 0.1, 0.22, 0.26, TIMBER);
    const flowers = ["#e0566b", "#f2c14e", "#b57edc", "#f08a5d", "#f4efe4"];
    for (let i = 0; i < 4; i++) b.ball(x - ww / 2 + 0.15 + (i * (ww - 0.3)) / 3, y - wh / 2 - 0.2, zf + 0.22, 0.13, 0.12, 0.13, flowers[Math.floor(c.r() * flowers.length)]);
  }
  if (c.worn && c.r() < 0.6) {
    // boarded up
    b.box(x, y - wh / 2, zf + 0.12, ww, wh, 0.05, "#6b5d49");
    b.box(x, y - wh * 0.1, zf + 0.15, ww + 0.1, 0.12, 0.03, "#8a7a5e");
    return;
  }
  const p = b.world(x, y, zf + 0.096);
  c.wins.push({ x: p[0], y: p[1], z: p[2], rot: b.heading(), w: ww, h: wh, owner: c.owner, group: c.group, floor, rand: c.r(), living: !!o.living });
  if (o.bars !== false && ww > 0.7) {
    b.box(x, y - wh / 2, zf + 0.115, 0.06, wh, 0.03, trim);
    b.box(x, y - 0.03, zf + 0.115, ww, 0.06, 0.03, trim);
  }
}

/** A door in the wall at z = zf: frame, leaf, handle, optionally a fanlight above. */
export function doorAt(c: Ctx, x: number, w: number, h: number, col: Col, zf: number, fan = false) {
  const b = c.b;
  const at = b.world(x, 0, zf);
  c.doors.push({ x: at[0], y: at[1], z: at[2], rot: b.heading(), w, h, owner: c.owner, group: c.group });
  b.box(x, 0, zf + 0.04, w + 0.3, h + 0.15, 0.1, c.trim);
  if (c.worn) {
    b.box(x, 0, zf + 0.1, w, h, 0.06, "#6b5d49");
    b.box(x, h * 0.35, zf + 0.14, w + 0.05, 0.12, 0.03, "#8a7a5e");
    b.box(x, h * 0.65, zf + 0.14, w + 0.05, 0.12, 0.03, "#8a7a5e");
    return;
  }
  b.box(x, 0, zf + 0.09, w, h, 0.07, col);
  b.box(x - w * 0.22, h * 0.12, zf + 0.13, w * 0.34, h * 0.34, 0.02, shade(col, 0.82));
  b.box(x + w * 0.22, h * 0.12, zf + 0.13, w * 0.34, h * 0.34, 0.02, shade(col, 0.82));
  b.box(x - w * 0.22, h * 0.54, zf + 0.13, w * 0.34, h * 0.34, 0.02, shade(col, 0.82));
  b.box(x + w * 0.22, h * 0.54, zf + 0.13, w * 0.34, h * 0.34, 0.02, shade(col, 0.82));
  b.ball(x + w * 0.38, h * 0.48, zf + 0.15, 0.05, 0.05, 0.05, "#d9b45a");
  if (fan) {
    const p = b.world(x, h + 0.32, zf + 0.096);
    c.wins.push({ x: p[0], y: p[1], z: p[2], rot: b.heading(), w: w * 0.9, h: 0.38, owner: c.owner, group: c.group, floor: 0, rand: c.r(), living: false });
  }
}

/** A small lamp that is dark by day and bright at night. */
export function glowAt(c: Ctx, x: number, y: number, z: number, sx: number, sy: number, sz: number, col: string) {
  const p = c.b.world(x, y, z);
  c.glows.push({ x: p[0], y: p[1], z: p[2], rot: c.b.heading(), sx, sy, sz, col });
}

/** A chimney stack with a pot; remembered so smoke can come out of it. */
export function chimneyAt(c: Ctx, x: number, z: number, y0: number, h: number, col: Col = BRICK, w = 0.62) {
  const b = c.b;
  b.box(x, y0, z, w, h, w * 0.8, col);
  b.box(x, y0 + h, z, w + 0.16, 0.14, w * 0.8 + 0.16, STONE);
  b.cyl(x - w * 0.18, y0 + h + 0.14, z, 0.11, 0.1, 0.3, 6, "#a8613f");
  b.cyl(x + w * 0.18, y0 + h + 0.14, z, 0.11, 0.1, 0.3, 6, "#a8613f");
  const p = b.world(x, y0 + h + 0.5, z);
  c.chimneys.push({ x: p[0], y: p[1], z: p[2], owner: c.owner });
}

/** Real lettering: one line or two of text, centred at (x, y) at depth z in the current frame, `w` by `h` metres. Facing local +z. Does nothing without a text. */
export function signText(c: Ctx, x: number, y: number, z: number, w: number, h: number, fg: string, o: { text?: string; lit?: boolean; bg?: string | null } = {}) {
  const text = o.text ?? c.title;
  if (!text) return;
  const p = c.b.world(x, y, z);
  c.signs.push({ x: p[0], y: p[1], z: p[2], rot: c.b.heading(), w, h, text, fg, bg: o.bg ?? null, lit: !!o.lit, serif: OLD_LETTERS.has(c.owner) });
}

const colHex = (c: Col): string => "#" + colour(c).getHexString();

/** Where there is no canvas to draw letters on (a test, a server), the stand-in bars are drawn instead of the real lettering. */
export const noCanvas = () => typeof document === "undefined";

/** Lettering on a sign: the text it says (the place's name unless `text` is given), or, with no canvas, short bars of random length along the board. `y` is the top of the letters. */
export function lettering(c: Ctx, cx: number, y: number, z: number, width: number, height: number, col: Col, text?: string) {
  const b = c.b;
  if (text ?? c.title) signText(c, cx, y - height / 2, z + 0.01, width, height * 1.5, colHex(col), { text });
  if (!noCanvas() && (text ?? c.title)) return;
  let x = cx - width / 2 + 0.1;
  const end = cx + width / 2 - 0.1;
  while (x < end - 0.12) {
    const wd = Math.min(end - x, 0.12 + c.r() * 0.42);
    b.box(x + wd / 2, y - height / 2, z, wd, height, 0.04, col);
    x += wd + 0.08 + c.r() * 0.14;
    if (c.r() < 0.18) x += 0.25;
  }
}

/** A railing: posts along a line and a rail on top. Along x at depth z, from x0 to x1; gaps leaves openings [from, to]. */
export function railing(b: Batch, x0: number, x1: number, z: number, y0: number, h: number, col: Col, gaps: [number, number][] = [], step = 0.34) {
  const open = (x: number) => gaps.some(([a, c]) => x > a && x < c);
  const n = Math.max(1, Math.round((x1 - x0) / step));
  for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n;
    if (open(x)) continue;
    b.box(x, y0, z, 0.05, h, 0.05, col);
  }
  // the top rail, in pieces between gaps
  const cuts = [x0, ...gaps.flat(), x1].sort((a, c) => a - c);
  for (let i = 0; i + 1 < cuts.length; i += 2) {
    const a = cuts[i];
    const c = cuts[i + 1];
    if (c - a > 0.05) b.box((a + c) / 2, y0 + h - 0.05, z, c - a, 0.06, 0.08, col);
  }
}

/** Picket fence: wooden slats along x. */
export function pickets(b: Batch, x0: number, x1: number, z: number, h: number, col: Col, gaps: [number, number][] = []) {
  const n = Math.round((x1 - x0) / 0.26);
  for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n;
    if (gaps.some(([a, c]) => x > a - 0.05 && x < c + 0.05)) continue;
    b.box(x, 0, z, 0.1, h + (i % 2 ? 0 : 0.04), 0.03, col);
  }
  const cuts = [x0, ...gaps.flat(), x1].sort((a, c) => a - c);
  for (let i = 0; i + 1 < cuts.length; i += 2) {
    if (cuts[i + 1] - cuts[i] > 0.05) {
      b.box((cuts[i] + cuts[i + 1]) / 2, h * 0.28, z - 0.03, cuts[i + 1] - cuts[i], 0.07, 0.04, shade(col as string, 0.88));
      b.box((cuts[i] + cuts[i + 1]) / 2, h * 0.7, z - 0.03, cuts[i + 1] - cuts[i], 0.07, 0.04, shade(col as string, 0.88));
    }
  }
}

/** A low wall along x at depth z, with gaps. */
export function lowWall(b: Batch, x0: number, x1: number, z: number, h: number, thick: number, col: Col, gaps: [number, number][] = []) {
  const cuts = [x0, ...gaps.flat(), x1].sort((a, c) => a - c);
  for (let i = 0; i + 1 < cuts.length; i += 2) {
    const a = cuts[i];
    const c = cuts[i + 1];
    if (c - a < 0.05) continue;
    b.box((a + c) / 2, 0, z, c - a, h, thick, col);
    b.box((a + c) / 2, h, z, c - a + 0.04, 0.07, thick + 0.1, shade(col as string, 1.12));
  }
}

/** A striped awning sloping down from the wall at height y to y - drop, projecting `depth`. */
export function awning(b: Batch, cx: number, y: number, z: number, w: number, depth: number, drop: number, c1: Col, c2: Col, stripes = 6) {
  const sw = w / stripes;
  for (let i = 0; i < stripes; i++) {
    const x0 = cx - w / 2 + i * sw;
    const x1 = x0 + sw;
    const col = i % 2 ? c2 : c1;
    b.quad([x0, y, z], [x1, y, z], [x1, y - drop, z + depth], [x0, y - drop, z + depth], col);
    // the front lip and the underside
    b.quad([x0, y - drop, z + depth], [x1, y - drop, z + depth], [x1, y - drop - 0.18, z + depth], [x0, y - drop - 0.18, z + depth], shade(col as string, 0.85));
    b.quad([x0, y - 0.02, z], [x0, y - drop - 0.02, z + depth], [x1, y - drop - 0.02, z + depth], [x1, y - 0.02, z], shade(col as string, 0.5));
  }
}

/** A bench seen from the front: two legs, a seat, a back. */
export function bench(b: Batch, x: number, z: number, rot: number, col: Col = TIMBER) {
  b.frame(x, 0, z, rot, () => {
    b.box(-0.7, 0, 0, 0.1, 0.42, 0.42, IRON);
    b.box(0.7, 0, 0, 0.1, 0.42, 0.42, IRON);
    b.box(0, 0.42, 0, 1.6, 0.06, 0.45, col);
    b.box(0, 0.62, -0.2, 1.6, 0.36, 0.05, col);
  });
}

/** Lettering that glows at night: the same as `lettering`, but lit. */
export function neon(c: Ctx, cx: number, y: number, z: number, width: number, height: number, col: string, text?: string) {
  if (text ?? c.title) signText(c, cx, y, z + 0.03, width, height * 1.3, col, { text, lit: true });
  if (!noCanvas() && (text ?? c.title)) return;
  let x = cx - width / 2 + 0.1;
  const end = cx + width / 2 - 0.1;
  while (x < end - 0.12) {
    const wd = Math.min(end - x, 0.14 + c.r() * 0.4);
    glowAt(c, x + wd / 2, y, z, wd, height, 0.05, col);
    x += wd + 0.1 + c.r() * 0.14;
    if (c.r() < 0.18) x += 0.28;
  }
}

/** A piece of cloth seen from both sides (a flag, a banner): a quad in the local XY plane at depth z, from (x, y) up and across. */
export function cloth(b: Batch, x: number, y: number, z: number, w: number, h: number, col: Col, bands?: Col) {
  const x1 = x + w;
  const y1 = y + h;
  b.quad([x, y, z], [x1, y, z], [x1, y1, z], [x, y1, z], col, 1);
  b.quad([x, y, z], [x, y1, z], [x1, y1, z], [x1, y, z], col, 1);
  if (bands) {
    b.quad([x, y + h * 0.36, z + 0.01], [x1, y + h * 0.36, z + 0.01], [x1, y + h * 0.66, z + 0.01], [x, y + h * 0.66, z + 0.01], bands, 1);
    b.quad([x, y + h * 0.36, z - 0.01], [x, y + h * 0.66, z - 0.01], [x1, y + h * 0.66, z - 0.01], [x1, y + h * 0.36, z - 0.01], bands, 1);
  }
}

/** A flag on a pole standing at (x, z) from y0 to y0 + h. */
export function flagpole(b: Batch, x: number, y0: number, z: number, h: number, col: Col, bands?: Col) {
  b.cyl(x, y0, z, 0.05, 0.03, h, 5, "#c9c9c4");
  b.ball(x, y0 + h + 0.05, z, 0.07, 0.07, 0.07, "#d9b45a");
  cloth(b, x + 0.05, y0 + h - 0.85, z, 1.3, 0.8, col, bands);
}
