import type { TownPlace } from "@/lib/town";
import { mix, shade, type Batch } from "./batch";
import { DOOR_COLOURS, IRON, STONE, TIMBER, awning, chimneyAt, cloth, doorAt, flagpole, glowAt, lettering, neon, noCanvas, railing, signText, windowAt, type Ctx, type WinOpts } from "./facade";
import { bus, car, drawOpenPlace } from "./open";

/**
 * The town's public buildings, shops and workplaces. Every one is drawn in its own frame (centre of the footprint at the origin, front
 * toward +z, see `Batch.frame`); they share a few builders (a walled body with window grids, a portico, a storefront) and add what makes
 * each one itself: a clock, a barber pole, a helipad, a lamp that is always blue.
 */

const FLOOR = 3.3;
const hex = (a: string, b: string, t: number) => "#" + mix(a, b, t).getHexString();
const sh = (a: string, k: number) => "#" + shade(a, k).getHexString();

/** Wall colour per place (the accent colour on the place itself is for signs, awnings and lights). */
const WALL: Record<string, string> = {
  lumen: "#1f2b33",
  port: "#6f7f8a",
  hotel: "#e2d4b8",
  radio: "#d9c3c0",
  ledger: "#b59f7b",
  museum: "#e7dcc5",
  bakery: "#f2dcb8",
  anchor: "#7d4a35",
  playhouse: "#8d3340",
  grindhouse: "#2b3a34",
  fade: "#d8e4ea",
  studios: "#4a4058",
  hall: "#d6d2c4",
  court: "#bdb6a4",
  hospital: "#e9f1f4",
  police: "#6a7480",
  offices: "#7d8a98",
  uni: "#b8a074",
  library: "#c4b08a",
  kestrel: "#5d7a92",
  centre: "#d9b88a",
  school: "#a85f48",
  depot: "#8a8f94",
  workshops: "#8d6a52",
  capital: "#2e3b4e",
  vets: "#e8efe0",
  estates: "#e8d7a8",
  bank: "#d9d2bd",
  chapel: "#e6dfcf",
};

export function placeWall(id: string, fallback: string): string {
  return WALL[id] ?? fallback;
}

// ---------------------------------------------------------------------------------------------------------------------
// shared pieces

type Face = "front" | "back" | "right" | "left";

/** Run `fn(width, zf)` as if the given face were the front: width of that face, and the depth of its wall in the face's own frame. */
function onFace(b: Batch, face: Face, w: number, d: number, fn: (width: number, zf: number) => void) {
  if (face === "front") fn(w, d / 2);
  else if (face === "back") b.frame(0, 0, 0, Math.PI, () => fn(w, d / 2));
  else if (face === "right") b.frame(0, 0, 0, Math.PI / 2, () => fn(d, w / 2));
  else b.frame(0, 0, 0, -Math.PI / 2, () => fn(d, w / 2));
}

const FACES: Face[] = ["front", "back", "right", "left"];

interface WinGrid {
  ww: number;
  wh: number;
  gap: number;
  /** force this many columns (the window width is then worked out) */
  cols?: number;
  edge?: number;
  /** where in the floor the window's centre sits, 0..1 */
  yf?: number;
  first?: number;
  door?: { x: number; w: number } | null;
  win?: WinOpts;
}

function grid(c: Ctx, width: number, zf: number, floors: number, fh: number, g: WinGrid) {
  const edge = g.edge ?? 0.9;
  const cols = g.cols ?? Math.max(1, Math.floor((width - edge * 2 + g.gap) / (g.ww + g.gap)));
  const ww = g.cols ? (width - edge * 2 - (cols - 1) * g.gap) / cols : g.ww;
  const span = cols * ww + (cols - 1) * g.gap;
  for (let f = g.first ?? 0; f < floors; f++) {
    for (let i = 0; i < cols; i++) {
      const x = -span / 2 + ww / 2 + i * (ww + g.gap);
      if (f === 0 && g.door && Math.abs(x - g.door.x) < g.door.w / 2 + ww / 2 + 0.15) continue;
      windowAt(c, x, f * fh + fh * (g.yf ?? 0.58), ww, g.wh, zf, { floor: f, ...g.win });
    }
  }
}

interface Body {
  wall: string;
  floors?: number;
  win?: Partial<WinGrid>;
  front?: Partial<WinGrid> | false;
  side?: Partial<WinGrid> | false;
  door?: { x: number; w: number; h: number; col?: string; fan?: boolean } | null;
  plinth?: string | false;
  bands?: boolean;
  cornice?: number;
  roof?: "flat" | "gable" | "none";
  roofCol?: string;
  rise?: number;
  /** clutter on a flat roof */
  kit?: number;
  lintel?: boolean;
  shutters?: string;
  bars?: boolean;
  parapet?: number;
}

/** The walls of a building: plinth, floor bands, cornice, windows on every face, a front door, a roof. */
function body(c: Ctx, w: number, d: number, h: number, o: Body) {
  const b = c.b;
  const floors = o.floors ?? Math.max(1, Math.round(h / FLOOR));
  const fh = h / floors;
  b.box(0, 0, 0, w, h, d, o.wall);
  if (o.plinth !== false) b.box(0, 0, 0, w + 0.14, 0.55, d + 0.14, o.plinth ?? sh(o.wall, 0.62));
  if (o.bands !== false) for (let f = 1; f < floors; f++) b.box(0, f * fh - 0.08, 0, w + 0.1, 0.16, d + 0.1, c.trim);
  const co = o.cornice ?? 0.28;
  b.box(0, h - co * 0.5, 0, w + 0.34, co, d + 0.34, c.trim);
  const base: WinGrid = { ww: 1.1, wh: Math.min(1.5, fh * 0.52), gap: 1.1, win: { lintel: o.lintel, shutters: o.shutters, bars: o.bars ?? false }, ...o.win };
  if (o.front !== false) grid(c, w, d / 2, floors, fh, { ...base, ...o.front, door: o.door ? { x: o.door.x, w: o.door.w } : null });
  if (o.side !== false) {
    const sideWin: WinOpts = { ...base.win, sill: false, bars: false, lintel: false, shutters: undefined };
    for (const f of ["back", "right", "left"] as Face[]) onFace(b, f, w, d, (width, zf) => grid(c, width, zf, floors, fh, { ...base, ...o.side, win: sideWin, door: null }));
  }
  if (o.door) {
    const x = o.door.x;
    doorAt(c, x, o.door.w, o.door.h, o.door.col ?? DOOR_COLOURS[Math.floor(c.r() * DOOR_COLOURS.length)], d / 2, o.door.fan);
  }
  if (o.roof === "gable") {
    const rh = o.rise ?? Math.min(2.4, w / 3.2);
    b.gable(0, h, 0, w, d, rh, o.roofCol ?? "#6b4a3a", hex(o.wall, "#8a8478", 0.1), 0.35, 0.16);
  } else if (o.roof !== "none") {
    parapet(b, w, d, h, c.trim, 0.3, o.parapet ?? 0.8);
    if (o.kit) roofKit(c, w, d, h, o.kit);
  }
  return { floors, fh, H: h };
}

function parapet(b: Batch, w: number, d: number, y: number, col: string, t = 0.3, h = 0.8) {
  b.box(0, y, d / 2 - t / 2, w, h, t, col);
  b.box(0, y, -d / 2 + t / 2, w, h, t, col);
  b.box(w / 2 - t / 2, y, 0, t, h, d - t * 2, col);
  b.box(-w / 2 + t / 2, y, 0, t, h, d - t * 2, col);
}

/** What stands on a flat roof: units, vents, skylights. */
function roofKit(c: Ctx, w: number, d: number, y: number, n: number) {
  const b = c.b;
  for (let i = 0; i < n; i++) {
    const x = (c.r() - 0.5) * (w - 3.2);
    const z = (c.r() - 0.5) * (d - 3.2);
    const k = c.r();
    if (k < 0.4) {
      b.box(x, y, z, 1.2, 0.8, 0.9, "#9aa0a4");
      b.cyl(x, y + 0.8, z, 0.34, 0.34, 0.06, 8, "#4a4f55");
    } else if (k < 0.7) {
      b.cyl(x, y, z, 0.12, 0.12, 1.4, 6, "#7d8590");
      b.cyl(x, y + 1.4, z, 0.24, 0, 0.3, 6, "#7d8590");
    } else {
      b.box(x, y, z, 1.4, 0.45, 1.0, "#6f7a80");
      b.frustum(x, y + 0.45, z, 0.6, 0.4, 0.4, 0.2, 0.15, "#88b4c8");
    }
  }
}

function tank(b: Batch, x: number, y: number, z: number) {
  for (const sx of [-0.55, 0.55]) for (const sz of [-0.55, 0.55]) b.box(x + sx, y, z + sz, 0.1, 1.0, 0.1, "#5a4a3a");
  b.cyl(x, y + 1.0, z, 0.85, 0.85, 1.4, 9, "#8a6a52");
  b.cyl(x, y + 2.4, z, 0.9, 0, 0.5, 9, "#5a4a3a");
}

function canopy(b: Batch, x: number, y: number, zf: number, w: number, depth: number, col: string, posts = true) {
  b.box(x, y, zf + depth / 2, w, 0.16, depth, col);
  b.box(x, y - 0.18, zf + depth - 0.04, w, 0.18, 0.08, sh(col, 0.8));
  if (posts) for (const s of [-1, 1]) b.box(x + s * (w / 2 - 0.12), 0, zf + depth - 0.18, 0.14, y, 0.14, "#d9d6cf");
}

function column(b: Batch, x: number, z: number, h: number, r: number, col: string) {
  b.box(x, 0, z, r * 2.7, 0.32, r * 2.7, sh(col, 0.92));
  b.cyl(x, 0.32, z, r, r * 0.86, h - 0.8, 9, col);
  b.box(x, h - 0.48, z, r * 2.9, 0.48, r * 2.9, sh(col, 1.05));
}

interface Portico {
  n: number;
  depth: number;
  ch: number;
  r?: number;
  pediment?: boolean;
  col: string;
  /** the colour of the entablature and pediment; defaults to the column colour */
  top?: string;
  /** false where the building already carries its name elsewhere */
  name?: boolean;
}

/** A small painted plate on a wall: a board in `bg`, with the name (or `text`) on it. */
function plate(c: Ctx, x: number, y: number, zf: number, w: number, h: number, bg: string, fg: string, text?: string) {
  c.b.box(x, y, zf + 0.03, w, h, 0.06, bg);
  c.b.box(x, y - 0.05, zf + 0.025, w + 0.1, h + 0.1, 0.03, sh(bg, 0.6));
  signText(c, x, y + h / 2, zf + 0.075, w - 0.16, h - 0.14, fg, { text });
}

/** Columns in front of the wall at zf: a raised floor, steps, an entablature, optionally a pediment. */
function portico(c: Ctx, w: number, zf: number, p: Portico) {
  const b = c.b;
  const pw = w - 1.4;
  const r = p.r ?? 0.34;
  const lift = 0.5;
  b.box(0, 0, zf + p.depth / 2, pw + 0.8, lift, p.depth, sh(STONE, 0.95));
  b.box(0, 0, zf + p.depth + 0.2, pw + 1.2, 0.33, 0.4, STONE);
  b.box(0, 0, zf + p.depth + 0.6, pw + 1.6, 0.17, 0.4, STONE);
  b.frame(0, lift, 0, 0, () => {
    for (let i = 0; i < p.n; i++) column(b, -pw / 2 + 0.5 + (i * (pw - 1)) / Math.max(1, p.n - 1), zf + p.depth - 0.55, p.ch, r, p.col);
  });
  const top = p.top ?? p.col;
  b.box(0, lift + p.ch, zf + p.depth / 2, pw + 0.9, 0.8, p.depth, top);
  // the name, cut into the entablature
  if (p.name !== false && c.title) signText(c, 0, lift + p.ch + 0.4, zf + p.depth + 0.03, Math.min(pw * 0.8, 9), 0.5, "#41392d");
  b.box(0, lift + p.ch + 0.8, zf + p.depth / 2, pw + 1.1, 0.18, p.depth + 0.2, sh(top, 1.08));
  if (p.pediment) {
    b.frame(0, 0, zf + p.depth / 2, Math.PI / 2, () => {
      b.gable(0, lift + p.ch + 0.98, 0, p.depth + 0.2, pw + 1.1, Math.min(1.9, pw / 4), sh(top, 0.82), top, 0.05, 0.05);
    });
  }
}

/** A name board: dark or coloured, with lettering (or lit lettering). */
function sign(c: Ctx, x: number, y: number, zf: number, w: number, h: number, bg: string, fg: string, lit?: string) {
  c.b.box(x, y, zf + 0.04, w, h, 0.14, bg);
  c.b.box(x, y, zf + 0.04, w + 0.14, 0.06, 0.18, sh(bg, 0.7));
  c.b.box(x, y + h - 0.06, zf + 0.04, w + 0.14, 0.06, 0.18, sh(bg, 0.7));
  // the name, drawn for real; where there is no canvas the stand-in bars are used
  if (c.title) signText(c, x, y + h / 2, zf + 0.125, w - 0.4, h * 0.66, lit ?? fg, { lit: !!lit });
  if (c.title && !noCanvas()) return;
  if (lit) neon(c, x, y + h / 2, zf + 0.15, w - 0.4, Math.max(0.16, h * 0.4), lit, "");
  else lettering(c, x, y + h / 2, zf + 0.13, w - 0.4, Math.max(0.14, h * 0.34), fg, "");
}

/** Something on all four faces (lit bands, clock faces). */
function ring(c: Ctx, w: number, d: number, y: number, h: number, col: string, inset = 0.4) {
  for (const f of FACES) onFace(c.b, f, w, d, (wd, zf) => glowAt(c, 0, y, zf + 0.03, wd - inset, h, 0.05, col));
}

function ambulance(c: Ctx, x: number, z: number, rot: number) {
  const b = c.b;
  b.frame(x, 0, z, rot, () => {
    car(c, 0, 0, 0, "#f2f2f2", false);
    b.box(0, 0.9, -0.85, 1.7, 0.8, 1.9, "#f2f2f2");
    b.box(0, 0.62, 0, 1.84, 0.12, 4.0, "#c0392b");
    glowAt(c, 0, 1.78, -0.2, 0.9, 0.1, 0.22, "#ff4a4a");
  });
}

function policeCar(c: Ctx, x: number, z: number, rot: number) {
  const b = c.b;
  b.frame(x, 0, z, rot, () => {
    car(c, 0, 0, 0, "#e9e9ec", false);
    b.box(0, 0.62, 0, 1.84, 0.1, 4.0, "#2f4f8a");
    glowAt(c, 0, 1.52, -0.2, 0.9, 0.1, 0.2, "#4a7bff");
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// shops

interface Shop {
  wall: string;
  accent: string;
  awnings?: [string, string];
  lit?: string;
  signBg?: string;
  signFg?: string;
  roof?: "flat" | "gable";
  roofCol?: string;
  doorX?: number;
  /** the fraction of the lot's depth the building takes, from the back (the rest is a terrace) */
  depth?: number;
  /** what the window shows and the pavement carries */
  dress?: Dress;
  /** the opening hours on the little plate by the door */
  hours?: string;
}

type Dress = "bakery" | "pub" | "cafe" | "barber" | "radio" | "vets" | "estates";

const BLOOM = ["#e0566b", "#f2c14e", "#f4efe4", "#8a5ac8", "#e8884a"];

/** A chalk or painted board on two legs on the pavement, with its words. `x` and `z` are in the shop's frame. */
function aBoard(c: Ctx, x: number, z: number, text: string, col = "#2b3340", ink = "#e8e4da") {
  const b = c.b;
  b.frame(x, 0, z, 0, () => {
    b.box(-0.35, 0, 0, 0.06, 0.95, 0.5, "#4a3a2a");
    b.box(0.35, 0, 0, 0.06, 0.95, 0.5, "#4a3a2a");
    b.box(0, 0.1, 0.12, 0.7, 0.8, 0.05, col);
    signText(c, 0, 0.5, 0.16, 0.56, 0.58, ink, { text });
  });
}

/** A window box: soil and leaves along a ledge, with a few flowers on top. */
function windowBox(c: Ctx, x: number, y: number, z: number, w: number) {
  const b = c.b;
  b.box(x, y, z, w, 0.2, 0.26, "#6a4f36");
  b.box(x, y + 0.18, z, w - 0.06, 0.1, 0.2, "#3f7a4a");
  const n = Math.max(3, Math.round(w / 0.3));
  for (let i = 0; i < n; i++) b.ball(x - w / 2 + 0.15 + (i * (w - 0.3)) / Math.max(1, n - 1), y + 0.34, z + (c.r() - 0.5) * 0.1, 0.13, 0.13, 0.13, BLOOM[Math.floor(c.r() * BLOOM.length)], 0.5);
}

/** A basket of flowers on an iron bracket. */
function hangingBasket(c: Ctx, x: number, y: number, z: number) {
  const b = c.b;
  b.box(x, y + 0.3, z - 0.2, 0.05, 0.05, 0.4, IRON);
  b.cyl(x, y, z, 0.15, 0.1, 0.14, 8, "#5a4a3a");
  b.ball(x, y + 0.1, z, 0.36, 0.24, 0.36, "#4a8a4a", 0.5);
  for (let i = 0; i < 4; i++) b.ball(x + (c.r() - 0.5) * 0.3, y + 0.24, z + (c.r() - 0.5) * 0.3, 0.1, 0.1, 0.1, BLOOM[Math.floor(c.r() * BLOOM.length)], 0.5);
}

/** What a shop shows: things on shelves in the window, a board on the pavement, a plate of hours by the door, flowers. */
function dressShop(c: Ctx, o: Shop, g: { w: number; zf: number; doorX: number; winX: number; winW: number }) {
  const b = c.b;
  const kind = o.dress;
  if (o.hours) plate(c, g.doorX - 0.8, 1.15, g.zf, 0.46, 0.6, "#1d2a36", "#e8e4da", `OPEN\n${o.hours}`);
  if (!kind) return;
  const z = g.zf + 0.13;
  const span = g.winW - 0.9;
  const n = Math.max(2, Math.floor(span / 0.46));
  const at = (i: number) => g.winX - span / 2 + (i * span) / Math.max(1, n - 1);
  const rows = kind === "estates" ? [] : [0.95, 1.5];
  for (const y of rows) {
    b.box(g.winX, y - 0.04, z + 0.06, span + 0.3, 0.04, 0.24, "#6a4f36");
    for (let i = 0; i < n; i++) {
      const x = at(i) + (c.r() - 0.5) * 0.08;
      const pick = c.r();
      if (kind === "bakery") {
        if (pick < 0.55) b.ball(x, y + 0.08, z, 0.38, 0.16, 0.18, pick < 0.2 ? "#c98a46" : "#dba55e", 0.3);
        else {
          b.cyl(x, y, z, 0.19, 0.19, 0.15, 8, pick < 0.8 ? "#f2a7b8" : "#a8754a");
          b.cyl(x, y + 0.15, z, 0.12, 0.12, 0.04, 8, "#fff3d0");
        }
      } else if (kind === "pub") {
        if (pick < 0.6) {
          const col = pick < 0.2 ? "#2f6a3a" : pick < 0.4 ? "#6a3f1f" : "#3a5a7a";
          b.cyl(x, y, z, 0.05, 0.05, 0.28, 6, col);
          b.cyl(x, y + 0.28, z, 0.025, 0.025, 0.1, 6, col);
        } else {
          b.cyl(x, y, z, 0.075, 0.09, 0.2, 7, "#e0b040");
          b.cyl(x, y + 0.2, z, 0.09, 0.09, 0.04, 7, "#f4efe4");
        }
      } else if (kind === "cafe") {
        if (pick < 0.6) b.cyl(x, y, z, 0.07, 0.09, 0.1, 8, "#f4efe4");
        else b.ball(x, y + 0.12, z, 0.34, 0.22, 0.34, "#c9d4d0", 0.5);
      } else if (kind === "barber") {
        const col = ["#2f7ea0", "#3f9a6b", "#f4efe4", "#c0392b"][Math.floor(c.r() * 4)];
        b.cyl(x, y, z, 0.06, 0.06, 0.24 + c.r() * 0.1, 6, col);
      } else if (kind === "radio") {
        b.box(x, y, z, 0.34, 0.2 + (pick < 0.4 ? 0.06 : 0), 0.12, pick < 0.5 ? "#7a4a38" : "#3a3f46");
        b.box(x - 0.07, y + 0.07, z + 0.065, 0.1, 0.1, 0.01, "#d9d6cf");
      } else if (kind === "vets") {
        if (pick < 0.5) b.cyl(x, y, z, 0.12, 0.09, 0.07, 8, "#3f7a4a");
        else b.box(x, y, z, 0.28, 0.4, 0.1, "#b0893a");
      }
    }
  }
  if (kind === "bakery") aBoard(c, g.winX, g.zf + 1.35, "FRESH BREAD\nCAKES\nTODAY");
  if (kind === "pub") aBoard(c, g.winX - 0.2, g.zf + 1.35, "TODAY\nPIE & A PINT", "#1d2a24");
  if (kind === "cafe") aBoard(c, g.winX + 0.8, g.zf + 1.35, "COFFEE\n& CAKE", "#2b3340");
  if (kind === "vets" || kind === "estates" || kind === "barber") windowBox(c, g.winX, 0.62, g.zf + 0.27, Math.min(g.winW - 0.5, 2.2));
  if (kind === "pub") hangingBasket(c, g.doorX + 0.95, 2.45, g.zf + 0.3);
  if (kind === "bakery") hangingBasket(c, g.doorX - 0.2, 2.5, g.zf + 0.3);
}

/** A shopfront: a door, a big lit window, a name board, an awning, upper floors, a roof. Returns where the door and window are. */
function shop(c: Ctx, p: TownPlace, o: Shop, extra?: (g: { w: number; d: number; h: number; zf: number; doorX: number; winX: number; winW: number }) => void) {
  const b = c.b;
  const w = p.w;
  const bd = p.d * (o.depth ?? 1);
  const cz = -(p.d - bd) / 2;
  const doorX = o.doorX ?? -w / 2 + 1.35;
  b.frame(0, 0, cz, 0, () => {
    body(c, w, bd, p.h, {
      wall: o.wall,
      front: { first: 1, ww: 1.1, gap: 1.0 },
      door: { x: doorX, w: 1.0, h: 2.1, col: sh(o.accent, 0.75) },
      roof: o.roof ?? "flat",
      roofCol: o.roofCol,
      kit: 2,
      cornice: 0.24,
      bands: true,
    });
    const zf = bd / 2;
    const x0 = doorX + 1.0;
    const x1 = w / 2 - 0.45;
    const winX = (x0 + x1) / 2;
    const winW = x1 - x0;
    // no lintel here: the name board sits right on top of the shop window and would be half hidden behind one
    windowAt(c, winX, 1.42, winW, 1.7, zf, { floor: 0, lintel: false, sill: true, bars: winW > 3 });
    b.box(winX, 0.2, zf + 0.08, winW + 0.3, 0.5, 0.12, sh(o.wall, 0.6));
    const fh = p.h / Math.max(1, Math.round(p.h / FLOOR));
    // the board goes between the top of the shop window and the floor band; where a low ceiling leaves no room there, just above the band
    const signY = fh - 0.6 >= 2.38 ? Math.min(2.5, fh - 0.6) : fh + 0.1;
    sign(c, w / 2 - 1.9 - (w > 6.5 ? 0.0 : 0.3), signY, zf, Math.min(w - 1.0, 4.2), 0.5, o.signBg ?? sh(o.accent, 0.45), o.signFg ?? "#f4efe4", o.lit);
    if (o.awnings) awning(b, winX, 2.25, zf, winW + 0.4, 1.0, 0.45, o.awnings[0], o.awnings[1], Math.max(4, Math.round(winW / 0.55)));
    glowAt(c, doorX + 0.85, 2.1, zf + 0.18, 0.18, 0.28, 0.18, "#ffe2b0");
    dressShop(c, o, { w, zf, doorX, winX, winW });
    extra?.({ w, d: bd, h: p.h, zf, doorX, winX, winW });
  });
}

function bakery(c: Ctx, p: TownPlace) {
  shop(c, p, { wall: WALL.bakery, accent: p.color, awnings: ["#f4efe4", "#e0a96d"], roof: "gable", roofCol: "#b5654a", dress: "bakery", hours: "6 - 14" }, (g) => {
    const b = c.b;
    chimneyAt(c, g.w / 2 - 1.2, -g.d / 4, p.h + 0.6, 1.8, "#9a5a44", 0.7);
    // a loaf on the sign
    b.ball(-g.w / 2 + 0.9, p.h - 0.2, g.zf + 0.15, 0.55, 0.28, 0.2, "#d9a05a", 0.3);
  });
}

function anchor(c: Ctx, p: TownPlace) {
  shop(c, p, { wall: WALL.anchor, accent: "#d9a05a", roof: "gable", roofCol: "#3a3430", signBg: "#2a1f1a", signFg: "#d9b45a", doorX: -p.w / 2 + 1.6, dress: "pub", hours: "12 - LATE" }, (g) => {
    const b = c.b;
    chimneyAt(c, -g.w / 2 + 1.2, 0, p.h + 0.5, 1.6, "#6f4030", 0.7);
    // the hanging sign: an iron bracket and an anchor
    const x = g.w / 2 - 0.2;
    b.box(x, 3.6, g.zf + 0.4, 0.1, 0.1, 0.9, IRON);
    b.box(x, 2.3, g.zf + 0.85, 0.06, 1.3, 0.06, IRON);
    b.box(x, 2.0, g.zf + 0.85, 0.7, 0.07, 0.07, "#c9a24b");
    b.box(x, 2.0, g.zf + 0.85, 0.07, 0.55, 0.07, "#c9a24b");
    b.ball(x, 1.95, g.zf + 0.85, 0.16, 0.16, 0.16, "#c9a24b");
    glowAt(c, g.doorX + 1.0, 2.3, g.zf + 0.3, 0.22, 0.3, 0.22, "#ffcf8a");
    // barrels and a stool outside
    for (const [bx, bz] of [[g.winX + 0.6, g.zf + 0.7], [g.winX + 1.4, g.zf + 0.6]] as const) {
      b.cyl(bx, 0, bz, 0.4, 0.4, 0.9, 9, "#6b4a2a");
      b.cyl(bx, 0.25, bz, 0.42, 0.42, 0.05, 9, "#2b2d31");
      b.cyl(bx, 0.65, bz, 0.42, 0.42, 0.05, 9, "#2b2d31");
    }
  });
}

function radio(c: Ctx, p: TownPlace) {
  shop(c, p, { wall: WALL.radio, accent: p.color, lit: p.color, signBg: "#2b2d31", roof: "flat", dress: "radio" }, (g) => {
    const b = c.b;
    // mast with its red lamp, and a dish
    b.cyl(-g.w / 4, p.h, 0, 0.1, 0.05, 7, 6, "#7d8590");
    for (let i = 0; i < 4; i++) b.box(-g.w / 4, p.h + 1.2 + i * 1.3, 0, 0.9 - i * 0.18, 0.06, 0.06, "#7d8590");
    glowAt(c, -g.w / 4, p.h + 7.1, 0, 0.22, 0.22, 0.22, "#ff3a3a");
    b.ball(g.w / 4, p.h + 0.7, -0.4, 0.7, 0.7, 0.14, "#d9d6cf", 0.4);
    // the ON AIR light over the door
    b.box(g.doorX, 2.55, g.zf + 0.1, 0.9, 0.34, 0.1, "#2b2d31");
    glowAt(c, g.doorX, 2.55, g.zf + 0.17, 0.7, 0.2, 0.04, "#ff3a3a");
  });
}

function grindhouse(c: Ctx, p: TownPlace) {
  const b = c.b;
  shop(c, p, { wall: WALL.grindhouse, accent: p.color, lit: p.color, signBg: "#16201c", depth: 0.7, doorX: 0, dress: "cafe", hours: "7 - 19" }, (g) => {
    void g;
  });
  // the terrace in the strip in front: tables, chairs and a string of lights
  const zf = -p.d / 2 + p.d * 0.7;
  const tz = zf + (p.d - p.d * 0.7) / 2 + 0.2;
  for (let i = 0; i < 3; i++) {
    const x = -p.w / 2 + 1.6 + i * 2.6;
    b.cyl(x, 0, tz, 0.5, 0.5, 0.05 + 0.7, 8, "#1d1d20");
    b.cyl(x, 0.7, tz, 0.55, 0.55, 0.05, 8, "#c9c9c4");
    for (const a of [0.8, 2.4, 4.0, 5.5]) {
      const cx = x + Math.cos(a) * 0.85;
      const cz2 = tz + Math.sin(a) * 0.7;
      b.box(cx, 0.42, cz2, 0.4, 0.05, 0.4, "#3dffa0");
      b.box(cx, 0, cz2, 0.05, 0.42, 0.05, IRON);
    }
  }
  for (let i = 0; i < 9; i++) glowAt(c, -p.w / 2 + 0.5 + i * ((p.w - 1) / 8), 2.55 - Math.sin((i / 8) * Math.PI) * 0.0 - 0.18 * Math.sin((i / 8) * Math.PI), zf + 1.1, 0.1, 0.1, 0.1, "#ffe2b0");
  for (const s of [-1, 1]) b.cyl(s * (p.w / 2 - 0.2), 0, zf + 1.1, 0.05, 0.05, 2.6, 5, IRON);
}

function fade(c: Ctx, p: TownPlace) {
  shop(c, p, { wall: WALL.fade, accent: p.color, awnings: ["#2f4f8a", "#f4efe4"], lit: p.color, signBg: "#1d2a36", dress: "barber", hours: "9 - 18" }, (g) => {
    const b = c.b;
    // the barber's pole: red, white and blue bands round a glass tube
    const x = g.doorX - 0.9;
    const z = g.zf + 0.25;
    b.box(x, 1.2, z - 0.1, 0.18, 0.1, 0.12, IRON);
    const cols = ["#c0392b", "#f4efe4", "#2f4f8a"];
    for (let i = 0; i < 9; i++) b.cyl(x, 1.3 + i * 0.1, z, 0.1, 0.1, 0.1, 7, cols[i % 3]);
    b.ball(x, 2.3, z, 0.12, 0.12, 0.12, "#f4efe4");
    glowAt(c, x, 1.75, z, 0.14, 0.9, 0.14, "#ffffff");
  });
}

function vets(c: Ctx, p: TownPlace) {
  shop(c, p, { wall: WALL.vets, accent: "#3f9a5a", awnings: ["#3f9a5a", "#f4efe4"], signBg: "#fdfdf8", signFg: "#3f7a4a", dress: "vets", hours: "8 - 17" }, (g) => {
    const b = c.b;
    // a green cross that lights, and a paw
    const x = g.w / 2 - 0.9;
    const y = 3.1;
    glowAt(c, x, y, g.zf + 0.16, 0.22, 0.8, 0.06, "#6bff9a");
    glowAt(c, x, y, g.zf + 0.16, 0.8, 0.22, 0.06, "#6bff9a");
    b.ball(g.winX, 1.2, g.zf + 0.2, 0.22, 0.18, 0.05, "#3f7a4a");
    for (const dx of [-0.28, -0.1, 0.1, 0.28]) b.ball(g.winX + dx, 1.5, g.zf + 0.2, 0.07, 0.09, 0.05, "#3f7a4a");
  });
}

function estates(c: Ctx, p: TownPlace) {
  shop(c, p, { wall: WALL.estates, accent: p.color, awnings: ["#ffd36e", "#f4efe4"], signBg: "#2b3340", signFg: "#ffd36e", dress: "estates", hours: "9 - 17" }, (g) => {
    const b = c.b;
    // listing cards in a board beside the window
    const x = g.doorX + 0.0;
    b.box(x, 0.8, g.zf + 0.08, 1.2, 1.1, 0.06, "#2b3340");
    for (let i = 0; i < 6; i++) b.box(x - 0.4 + (i % 3) * 0.4, 1.35 - Math.floor(i / 3) * 0.5, g.zf + 0.13, 0.32, 0.4, 0.02, i % 2 ? "#e8e4da" : "#f2c14e");
    // a for-sale board in the pavement strip
    b.box(g.winX + 1.0, 0, g.zf + 0.9, 0.06, 1.3, 0.06, "#7a5a3a");
    b.box(g.winX + 1.0, 0.75, g.zf + 0.95, 0.8, 0.55, 0.05, "#e8e4da");
    b.box(g.winX + 1.0, 1.1, g.zf + 0.98, 0.8, 0.2, 0.03, "#b9382f");
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// towers

function lumen(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  const hb = h - 2.4;
  body(c, w, d, hb, { wall: WALL.lumen, bands: false, front: { first: 1, cols: 3, wh: 2.1, gap: 0.3, edge: 0.7, yf: 0.55 }, side: { cols: 3, wh: 2.1, gap: 0.3, edge: 0.7, yf: 0.55 }, door: { x: 0, w: 1.8, h: 2.6, col: "#23333b" }, roof: "none", cornice: 0.4 });
  b.box(0, hb, 0, w - 3, 2.4, d - 3, "#16212a");
  ring(c, w - 3, d - 3, hb + 1.2, 0.3, p.color, 0.3);
  // teal edges up every corner
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) glowAt(c, sx * (w / 2 + 0.02), hb / 2 + 0.6, sz * (d / 2 + 0.02), 0.12, hb - 1.2, 0.12, p.color);
  neon(c, 0, 3.55, d / 2 + 0.15, 4.2, 0.5, p.color);
  canopy(b, 0, 3.0, d / 2, 4.4, 1.6, "#16212a");
  // antenna ring on the very top
  b.cyl(0, h, 0, 0.14, 0.07, 4.6, 6, "#7d8590");
  b.annulus(0, h + 2.6, 0, 1.0, 1.25, 14, "#9aa0a4");
  b.annulus(0, h + 3.4, 0, 0.6, 0.78, 12, "#9aa0a4");
  glowAt(c, 0, h + 4.7, 0, 0.24, 0.24, 0.24, "#ff3a3a");
}

function hotel(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  const m = body(c, w, d, h, { wall: WALL.hotel, cornice: 0.5, door: { x: 0, w: 2.2, h: 2.7, col: "#3a2f26" }, front: { first: 1, ww: 1.0, gap: 0.95, wh: 1.6 }, lintel: true, kit: 3, parapet: 0.9 });
  for (let f = 1; f < m.floors; f++) {
    for (const x of [-w * 0.27, w * 0.27]) {
      b.box(x, f * m.fh, d / 2 + 0.45, 2.2, 0.14, 0.9, c.trim);
      railing(b, x - 1.05, x + 1.05, d / 2 + 0.85, f * m.fh + 0.14, 0.8, IRON, [], 0.3);
    }
  }
  canopy(b, 0, 3.1, d / 2, 6.4, 2.4, "#7a2f2f");
  for (const s of [-1, 1]) flagpole(b, s * 4.0, 0, d / 2 + 1.4, 4.6, s < 0 ? "#b9382f" : "#c9a24b");
  b.box(0, h, d / 2 - 0.3, 6.4, 1.3, 0.3, "#3a2f26");
  neon(c, 0, h + 0.65, d / 2 - 0.1, 5.4, 0.5, "#ffd36e");
  glowAt(c, -1.5, 2.9, d / 2 + 0.2, 0.2, 0.25, 0.2, "#ffe2b0");
  glowAt(c, 1.5, 2.9, d / 2 + 0.2, 0.2, 0.25, 0.2, "#ffe2b0");
}

function hospital(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  body(c, w, d, h, { wall: WALL.hospital, door: { x: -w / 4, w: 2.4, h: 2.7, col: "#cfe1e8" }, front: { first: 1, ww: 1.0, gap: 1.0 }, roof: "flat", kit: 3, cornice: 0.3 });
  plate(c, -w / 4, 3.05, d / 2, 3.8, 0.55, "#f4efe4", "#a3322a");
  // red cross painted on the front, and a lit one on the roof
  const cx = w / 2 - 2.4;
  b.box(cx, h - 3.7, d / 2 + 0.05, 0.55, 1.7, 0.08, "#c0392b");
  b.box(cx, h - 3.15, d / 2 + 0.05, 1.7, 0.55, 0.08, "#c0392b");
  b.box(w / 4, h + 0.8, d / 2 - 0.4, 0.2, 2.2, 0.2, IRON);
  glowAt(c, w / 4, h + 2.0, d / 2 - 0.4, 0.42, 1.4, 0.12, "#ff4a4a");
  glowAt(c, w / 4, h + 2.0, d / 2 - 0.4, 1.4, 0.42, 0.12, "#ff4a4a");
  // the helipad
  b.disc(-w / 5, h + 0.03, -d / 5, 3.0, 20, "#3a4750");
  b.annulus(-w / 5, h + 0.05, -d / 5, 2.55, 2.75, 20, "#f2c14e");
  b.box(-w / 5 - 0.7, h + 0.05, -d / 5, 0.2, 0.03, 1.6, "#f4efe4");
  b.box(-w / 5 + 0.7, h + 0.05, -d / 5, 0.2, 0.03, 1.6, "#f4efe4");
  b.box(-w / 5, h + 0.05, -d / 5, 1.4, 0.03, 0.2, "#f4efe4");
  // the ambulance bay: a red canopy and the van under it
  canopy(b, w / 4 + 1.5, 3.4, d / 2, 4.6, 3.8, "#c0392b");
  ambulance(c, w / 4 + 1.5, d / 2 + 2.2, 0);
  glowAt(c, w / 4 + 1.5, 3.2, d / 2 + 2.0, 1.2, 0.08, 0.3, "#ffffff");
}

function offices(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  const hb = h - 2.2;
  body(c, w, d, hb, { wall: WALL.offices, bands: true, front: { first: 1, cols: 3, wh: 1.7, gap: 0.3, edge: 0.6, yf: 0.55 }, side: { cols: 3, wh: 1.7, gap: 0.3, edge: 0.6, yf: 0.55 }, door: { x: 0, w: 1.8, h: 2.6, col: "#3a4750" }, roof: "none" });
  b.box(0, hb, 0, w - 2, 2.2, d - 2, sh(WALL.offices, 0.8));
  parapet(b, w - 2, d - 2, hb + 2.2, c.trim, 0.3, 0.7);
  tank(b, w / 4, hb + 2.2, -d / 4);
  roofKit(c, w - 2, d - 2, hb + 2.2, 2);
  canopy(b, 0, 3.0, d / 2, 3.6, 1.4, "#3a4750");
  sign(c, 0, 3.4, d / 2, 3.0, 0.5, "#2b3340", "#e8e4da");
}

function kestrel(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  const hb = h - 3.2;
  body(c, w, d, hb, { wall: WALL.kestrel, bands: false, front: { first: 1, cols: 3, wh: 1.9, gap: 0.3, edge: 0.6, yf: 0.55 }, side: { cols: 3, wh: 1.9, gap: 0.3, edge: 0.6, yf: 0.55 }, door: { x: 0, w: 1.8, h: 2.6, col: "#2b3340" }, roof: "none" });
  // the slanted crown
  b.frustum(0, hb, 0, w / 2, d / 2, 3.2, w / 2 - 2.6, d / 2 - 2.6, "#4a6478");
  b.cyl(0, h, 0, 0.12, 0.05, 3.8, 6, "#c9c9c4");
  glowAt(c, 0, h + 3.8, 0, 0.22, 0.22, 0.22, "#ff3a3a");
  ring(c, w, d, hb + 0.2, 0.22, "#7fb6d8", 0.2);
  canopy(b, 0, 3.0, d / 2, 3.6, 1.4, "#2b3340");
  sign(c, 0, 3.4, d / 2, 2.6, 0.45, "#16212a", "#7fb6d8", "#7fb6d8");
}

function capital(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  const dep = 1.8;
  b.frame(0, 0, -dep / 2, 0, () => {
    body(c, w, d - dep, h, { wall: WALL.capital, bands: false, front: { first: 1, ww: 0.95, gap: 1.2, wh: 1.7 }, door: { x: 0, w: 1.7, h: 2.7, col: "#c8a850" }, cornice: 0.5, roof: "flat", kit: 1 });
    b.box(0, h - 1.6, 0, w + 0.2, 0.5, d - dep + 0.2, "#c8a850");
    neon(c, 0, h - 1.35, (d - dep) / 2 + 0.2, 5.4, 0.28, "#ffd36e");
  });
  portico(c, w, d / 2 - dep, { n: 4, depth: dep, ch: 4.6, r: 0.28, col: "#c8b078", top: "#c8a850", name: false });
}

/** The savings bank: a stone front with a pediment, a gilt name board, lamps by the door and a cash machine on the side wall. */
function bank(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  const dep = 2.2;
  const gold = "#c8a850";
  b.frame(0, 0, -dep / 2, 0, () => {
    body(c, w, d - dep, h, { wall: WALL.bank, front: { first: 1, ww: 1.0, gap: 1.4, wh: 1.8 }, door: { x: 0, w: 1.9, h: 2.9, col: "#2b2d31" }, roof: "flat", kit: 1, cornice: 0.5 });
    // a cash machine let into the right-hand wall, lit
    b.frame(w / 2, 0, 1.2, Math.PI / 2, () => {
      b.box(0, 0.9, 0.06, 0.9, 1.5, 0.12, "#3a3f46");
      b.box(0, 1.55, 0.13, 0.6, 0.4, 0.04, "#1b1d21");
      glowAt(c, 0, 1.75, 0.16, 0.5, 0.3, 0.04, "#9fe0ff");
      b.box(0, 1.2, 0.13, 0.4, 0.06, 0.04, "#8a8f96");
    });
  });
  portico(c, w, d / 2 - dep, { n: 4, depth: dep, ch: 5.2, r: 0.3, col: WALL.bank, top: "#cbc2a4", pediment: true, name: false });
  // the name on the architrave, in gilt, and a lamp each side of the door under the columns
  lettering(c, 0, 0.5 + 5.2 + 0.58, d / 2 + 0.04, w * 0.5, 0.3, gold);
  for (const s of [-1, 1]) {
    glowAt(c, s * 1.6, 3.3, d / 2 - dep + 0.2, 0.22, 0.3, 0.2, "#ffe2b0");
    flagpole(b, s * (w / 2 + 0.6), 0, d / 2 - dep + 1.0, 5.6, s < 0 ? "#2f4f8a" : "#b9382f", "#f4efe4");
  }
  // a brass plaque beside the door
  b.box(1.9, 1.3, d / 2 - dep + 0.09, 0.5, 0.35, 0.03, gold);
}

/** The chapel: a stone nave with tall lit windows, a gable running front to back, a bell tower over the door with a spire and a cross. */
function chapel(c: Ctx, p: TownPlace) {
  const { w, d } = p;
  const b = c.b;
  const nave = 5.8;
  const wall = WALL.chapel;
  body(c, w, d, nave, { wall, floors: 1, bands: false, front: false, win: { ww: 0.85, wh: 2.7, gap: 1.7, yf: 0.55, edge: 1.4, win: { sill: true, bars: true } }, roof: "none", cornice: 0.2, plinth: sh(wall, 0.7) });
  // the nave roof runs the length of the building
  b.frame(0, 0, 0, Math.PI / 2, () => b.gable(0, nave, 0, d, w, 3.0, "#5a4a44", sh(wall, 0.97), 0.4, 0.15));
  // buttresses along the sides
  for (const s of [-1, 1]) for (const z of [-d * 0.28, d * 0.02, d * 0.3]) b.box(s * (w / 2 + 0.12), 0, z - 0.7, 0.34, 3.8, 0.4, sh(wall, 0.88), { top: sh(wall, 1.05) });
  // the bell tower, flush with the front of the nave
  const tw = 3.8;
  const td = 3.2;
  const tz = d / 2 - td / 2;
  const th = 10.4;
  b.frame(0, 0, tz, 0, () => {
    b.box(0, 0, 0, tw, th, td, sh(wall, 0.98));
    b.box(0, 0, 0, tw + 0.14, 0.55, td + 0.14, sh(wall, 0.7));
    b.box(0, th - 0.34, 0, tw + 0.4, 0.34, td + 0.4, c.trim);
    b.frustum(0, th, 0, tw / 2, td / 2, 4.4, 0, 0, "#4f5a66");
    b.box(0, th + 4.4, 0, 0.08, 1.0, 0.08, "#c8a850");
    b.box(0, th + 4.85, 0, 0.5, 0.08, 0.08, "#c8a850");
    for (const f of FACES) {
      onFace(b, f, tw, td, (width, zf) => {
        // the belfry opening, dark with a lit slit, and a clock face on the front only
        b.box(0, th - 3.4, zf + 0.03, 1.0, 2.0, 0.08, "#1d2229");
        glowAt(c, 0, th - 2.5, zf + 0.09, 0.4, 1.0, 0.04, "#ffe7b0");
        b.box(0, th - 3.5, zf + 0.06, 1.2, 0.14, 0.12, c.trim);
        if (f === "front") {
          b.box(0, 6.1, zf + 0.03, 1.1, 1.1, 0.06, "#f4efe4");
          glowAt(c, 0, 6.65, zf + 0.08, 0.9, 0.9, 0.04, "#fff3d0");
          b.box(0, 6.62, zf + 0.12, 0.05, 0.4, 0.03, "#2b2d31");
          b.box(0.14, 6.62, zf + 0.12, 0.3, 0.05, 0.03, "#2b2d31");
        }
      });
    }
  });
  // the door in the tower front, under a little gabled porch, with a rose window above it
  doorAt(c, 0, 1.7, 2.8, "#5a3a2a", d / 2, false);
  b.box(0, 0, d / 2 + 0.55, 3.0, 0.2, 1.1, STONE);
  for (const s of [-1, 1]) b.box(s * 1.2, 0, d / 2 + 0.9, 0.16, 3.4, 0.16, "#d9d6cf");
  b.gable(0, 3.4, d / 2 + 0.55, 3.0, 1.6, 0.9, "#5a4a44", sh(wall, 0.97), 0.2, 0.1);
  glowAt(c, 0, 4.7, d / 2 + 0.07, 0.9, 0.9, 0.05, "#e3a46a");
  glowAt(c, 0, 4.7, d / 2 + 0.07, 0.4, 0.4, 0.06, "#8fb8e8");
  // narrow windows either side of the tower, on the front
  for (const x of [-w * 0.34, w * 0.34]) windowAt(c, x, 3.3, 0.8, 2.4, d / 2, { sill: true, bars: true });
  // a notice board on two posts beside the path
  for (const s of [-0.8, 0.8]) b.box(3.4 + s, 0, d / 2 + 2.2, 0.1, 1.5, 0.1, "#4a3a2a");
  plate(c, 3.4, 0.85, d / 2 + 2.2, 1.9, 0.7, "#2f3a33", "#e8e4da");
}

// ---------------------------------------------------------------------------------------------------------------------
// halls and civic buildings

function museum(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  const dep = 2.6;
  b.frame(0, 0, -dep / 2, 0, () => {
    body(c, w, d - dep, h, { wall: WALL.museum, front: { first: 1, ww: 1.2, gap: 1.4 }, door: { x: 0, w: 1.9, h: 3.0, col: "#4a3a2a" }, roof: "flat", kit: 2, cornice: 0.5 });
  });
  portico(c, w, d / 2 - dep, { n: 6, depth: dep, ch: 6.0, col: WALL.museum, pediment: true });
  // banners hang between the columns
  for (const x of [-w * 0.3, w * 0.3]) {
    c.b.box(x, 2.2, d / 2 - dep + 0.12, 1.2, 3.4, 0.04, p.color);
    lettering(c, x, 3.4, d / 2 - dep + 0.16, 0.8, 0.14, "#f4efe4", x < 0 ? "MAPS" : "TIDES");
  }
}

function court(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  const dep = 2.4;
  b.frame(0, 0, -dep / 2, 0, () => {
    body(c, w, d - dep, h, { wall: WALL.court, front: { first: 1, ww: 1.0, gap: 1.6, wh: 2.0 }, door: { x: 0, w: 2.0, h: 3.1, col: "#3a2f26" }, roof: "flat", kit: 1, cornice: 0.5, bands: false });
  });
  portico(c, w, d / 2 - dep, { n: 4, depth: dep, ch: 6.4, r: 0.5, col: WALL.court, pediment: true });
  // the scales on the apex: a post, a beam and two pans
  const y = 0.5 + 6.4 + 0.98 + Math.min(1.9, (w - 1.4) / 4);
  const z = d / 2 - dep + dep / 2;
  b.box(0, y, z, 0.1, 1.1, 0.1, "#c8a850");
  b.box(0, y + 1.0, z, 1.3, 0.07, 0.07, "#c8a850");
  for (const s of [-1, 1]) {
    b.box(s * 0.62, y + 0.55, z, 0.02, 0.5, 0.02, "#c8a850");
    b.cyl(s * 0.62, y + 0.45, z, 0.28, 0.1, 0.12, 8, "#c8a850");
  }
}

function library(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  const dep = 2.0;
  b.frame(0, 0, -dep / 2, 0, () => {
    body(c, w, d - dep, h, { wall: WALL.library, front: { first: 1, ww: 1.0, gap: 1.3, wh: 1.7 }, door: { x: 0, w: 1.8, h: 2.9, col: "#4a3a2a" }, roof: "flat", kit: 0, cornice: 0.4 });
    // the dome on a drum
    b.cyl(0, h, 0, 2.5, 2.5, 1.0, 14, sh(WALL.library, 1.05));
    b.ball(0, h + 1.0, 0, 2.5, 2.2, 2.5, "#8aa89a", 0.2);
    b.cyl(0, h + 3.1, 0, 0.14, 0.05, 1.0, 5, "#c8a850");
    for (const a of [0, 1, 2, 3, 4, 5, 6, 7]) b.box(Math.cos((a / 8) * Math.PI * 2) * 2.55, h + 0.2, Math.sin((a / 8) * Math.PI * 2) * 2.55, 0.5, 0.6, 0.12, "#2b3340");
  });
  portico(c, w, d / 2 - dep, { n: 4, depth: dep, ch: 5.3, r: 0.3, col: WALL.library });
  // the book-return slot and a reading lamp in the window
  b.box(w / 2 - 0.9, 0.9, d / 2 - dep + 0.08, 0.7, 0.25, 0.06, IRON);
  glowAt(c, w / 2 - 1.1, 1.8, d / 2 - dep + 0.12, 0.2, 0.2, 0.06, "#ffd9a0");
}

function hall(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  const dep = 2.4;
  b.frame(0, 0, -dep / 2, 0, () => {
    body(c, w, d - dep, h, { wall: WALL.hall, front: { first: 1, ww: 1.1, gap: 1.5, wh: 1.8 }, door: { x: 0, w: 2.0, h: 3.0, col: "#2f4f6f" }, roof: "flat", kit: 1, cornice: 0.5 });
    // the clock tower
    const th = 6.5;
    b.box(0, h, 0, 4.0, th, 4.0, sh(WALL.hall, 0.96));
    b.box(0, h + th - 0.4, 0, 4.4, 0.4, 4.4, c.trim);
    b.frustum(0, h + th, 0, 2.2, 2.2, 3.0, 0, 0, "#4f6a66");
    b.cyl(0, h + th + 3.0, 0, 0.1, 0.04, 1.2, 5, "#c9c9c4");
    for (const r of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      b.frame(0, 0, 0, r, () => {
        glowAt(c, 0, h + th - 2.3, 2.03, 1.7, 1.7, 0.06, "#fff3d0");
        b.box(0, h + th - 2.3, 2.08, 0.06, 0.8, 0.04, "#2b2d31");
        b.box(0.2, h + th - 2.3, 2.08, 0.5, 0.06, 0.04, "#2b2d31");
      });
    }
  });
  portico(c, w, d / 2 - dep, { n: 6, depth: dep, ch: 5.6, r: 0.3, col: WALL.hall, pediment: true });
  for (const s of [-1, 1]) flagpole(b, s * (w / 2 - 0.8), 0, d / 2 + 1.1, 5.0, s < 0 ? "#2f4f8a" : "#b9382f", "#f4efe4");
}

function uni(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  const cw = w * 0.34;
  // two low wings and a taller centre
  for (const s of [-1, 1]) {
    b.frame(s * (w / 2 - (w - cw) / 4), 0, 0, 0, () => {
      body(c, (w - cw) / 2, d, h * 0.78, { wall: WALL.uni, front: { first: 0, ww: 1.1, gap: 1.2, wh: 1.7 }, side: false, roof: "gable", roofCol: "#5a4a3a", rise: 1.8, lintel: true });
    });
  }
  const dep = 2.2;
  b.frame(0, 0, -dep / 2, 0, () => {
    body(c, cw, d - dep, h, { wall: sh(WALL.uni, 1.06), front: { first: 1, ww: 1.1, gap: 1.2, wh: 1.7 }, door: { x: 0, w: 2.0, h: 3.0, col: "#4a3a2a" }, roof: "flat", kit: 0, cornice: 0.5 });
    // cupola
    b.cyl(0, h, 0, 1.5, 1.5, 1.6, 10, sh(WALL.uni, 1.1));
    b.ball(0, h + 1.6, 0, 1.5, 1.3, 1.5, "#5f8a7a", 0.2);
    b.cyl(0, h + 2.9, 0, 0.1, 0.04, 1.2, 5, "#c8a850");
  });
  portico(c, cw + 1.4, d / 2 - dep, { n: 4, depth: dep, ch: 5.4, r: 0.3, col: sh(WALL.uni, 1.12), pediment: true });
  for (const s of [-1, 1]) cloth(b, s * (cw / 2 + 3.2), 3.6, d / 2 + 0.08, 1.1, 3.0, s < 0 ? "#2f4f8a" : "#b9382f");
}

function school(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  const bd = d * 0.7;
  const cz = -(d - bd) / 2;
  b.frame(0, 0, cz, 0, () => {
    body(c, w, bd, h, { wall: WALL.school, front: { first: 1, ww: 1.1, gap: 1.0, wh: 1.7 }, door: { x: 0, w: 2.0, h: 2.7, col: "#2f4f6f" }, roof: "gable", roofCol: "#4a4a46", rise: 2.0, lintel: true });
    // bell cupola
    b.box(0, h + 1.2, 0, 1.2, 1.0, 1.2, "#f4efe4");
    b.frustum(0, h + 2.2, 0, 0.8, 0.8, 0.8, 0, 0, "#4a4a46");
    b.ball(0, h + 1.7, 0.0, 0.2, 0.22, 0.2, "#c8a850");
    b.box(0, 0, bd / 2 + 0.2, 4.0, 0.28, 0.5, STONE);
    sign(c, 0, 3.4, bd / 2, 3.4, 0.5, "#f4efe4", "#a85f48");
  });
  // the yard: a low wall with a gate, a flagpole, hopscotch chalked on the ground
  const z = bd / 2 + cz + 3.2;
  const yz = -d / 2 + bd + (d - bd) / 2;
  void z;
  for (const s of [-1, 1]) b.box(s * (w / 4 + 1.5), 0, yz + (d - bd) / 2 - 0.2, w / 2 - 3.0, 0.9, 0.3, sh(WALL.school, 0.9));
  flagpole(b, w / 2 - 1.3, 0, yz - 0.4, 5.2, "#2f4f8a", "#f4efe4");
}

function playhouse(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  body(c, w, d, h, { wall: WALL.playhouse, front: { first: 1, ww: 1.0, gap: 1.6, wh: 1.7, cols: 3 }, door: { x: 0, w: 2.4, h: 2.9, col: "#2b1a1a" }, roof: "flat", kit: 1, cornice: 0.4 });
  // the fly tower behind the stage rises above the rest
  b.box(0, h, -d / 2 + 2.2, w - 3, 3.2, 4.4, sh(WALL.playhouse, 0.85));
  // the marquee with its row of bulbs
  const mz = d / 2;
  b.box(0, 3.3, mz + 1.2, 6.2, 0.45, 2.4, "#2b2d31");
  b.box(0, 3.75, mz + 1.2, 6.4, 0.12, 2.5, "#c9a24b");
  for (let i = 0; i < 9; i++) glowAt(c, -3.0 + i * 0.75, 3.38, mz + 2.45, 0.18, 0.18, 0.08, "#ffe2b0");
  for (const s of [-1, 1]) b.box(s * 2.9, 0, mz + 2.1, 0.14, 3.3, 0.14, IRON);
  neon(c, 0, 4.4, mz + 0.15, 5.4, 0.5, "#ffd36e");
  // poster boards either side
  for (const s of [-1, 1]) {
    b.box(s * 4.3, 1.0, mz + 0.1, 1.3, 1.9, 0.08, "#16110e");
    b.box(s * 4.3, 1.1, mz + 0.16, 1.1, 1.5, 0.03, s < 0 ? "#d9a02b" : "#8ab4c8");
    lettering(c, s * 4.3, 1.55, mz + 0.19, 0.95, 0.22, "#2b1a1a", s < 0 ? "TONIGHT" : "COMING SOON");
    b.box(s * 4.3, 1.9, mz + 0.19, 0.5, 0.5, 0.02, "#2b1a1a");
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// blocks and workplaces

function port(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  const bw = w * 0.6;
  b.frame(-w / 2 + bw / 2, 0, 0, 0, () => {
    body(c, bw, d, h, { wall: WALL.port, front: { first: 1, ww: 1.0, gap: 0.9, wh: 1.3 }, door: { x: 0, w: 1.3, h: 2.3, col: "#2f4f6f" }, roof: "flat", kit: 1 });
    b.cyl(bw / 4, h, -d / 4, 0.12, 0.08, 4.6, 6, "#7d8590");
    b.ball(bw / 4, h + 4.6, -d / 4, 0.9, 0.12, 0.55, "#d9d6cf", 0.6);
    glowAt(c, bw / 4, h + 5.1, -d / 4, 0.18, 0.18, 0.18, "#ff3a3a");
    sign(c, 0, 2.6, d / 2, 3.2, 0.5, "#16212a", "#8aa1b1");
    flagpole(b, -bw / 2 + 0.7, h, d / 2 - 0.7, 3.0, "#2f4f8a", "#f4efe4");
  });
  // the containers stacked beside it
  const cols = ["#b9382f", "#2f5f8a", "#3f7a5a", "#c9a24b", "#7d8590", "#8a5a3a"];
  for (let s = 0; s < 2; s++) {
    const x = -w / 2 + bw + 1.3 + s * 2.35;
    const tiers = s === 0 ? 3 : 2;
    for (let t = 0; t < tiers; t++) {
      const col = cols[(s * 3 + t * 2 + 1) % cols.length];
      const z = -0.6 + (t % 2) * 0.4;
      b.box(x, t * 2.6, z, 2.2, 2.6, 6.0, col);
      b.box(x, t * 2.6, z + 3.0, 2.0, 2.4, 0.05, sh(col, 0.7));
      for (let k = 0; k < 4; k++) b.box(x + 1.12, t * 2.6 + 0.1, z - 2.2 + k * 1.5, 0.05, 2.4, 0.2, sh(col, 0.82));
    }
  }
}

function ledger(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  body(c, w, d, h, { wall: WALL.ledger, front: { first: 1, ww: 1.2, gap: 1.2, wh: 1.7 }, door: { x: 0, w: 1.6, h: 2.5, col: "#2f4f6f" }, roof: "none", cornice: 0.3 });
  // a roof of three gables side by side, so the light comes in from the top
  const tw = w / 3;
  b.frame(0, 0, 0, Math.PI / 2, () => {
    for (let i = 0; i < 3; i++) b.gable(0, h, -w / 2 + tw / 2 + i * tw, d, tw, 1.7, "#4a4a46", WALL.ledger, 0.05, 0.12);
  });
  chimneyAt(c, w / 2 - 1.4, -d / 4, h + 1.2, 3.4, "#7a4a38", 0.9);
  b.box(0, h + 2.0, d / 2 - 0.15, 5.0, 1.2, 0.2, "#2b2d31");
  lettering(c, 0, h + 2.6, d / 2 - 0.02, 4.4, 0.4, "#e8e4da");
  // paper rolls waiting by the loading door
  for (let i = 0; i < 4; i++) b.cyl(w / 2 + 0.7, 0, -d / 4 + i * 1.0, 0.45, 0.45, 1.3, 9, "#ece6d6");
  b.box(w / 2 - 0.02, 0, -d / 4 + 1.5, 0.06, 2.6, 2.2, "#4a4a46");
}

function police(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  body(c, w, d, h, { wall: WALL.police, front: { first: 0, ww: 0.9, gap: 1.2, wh: 1.2 }, door: { x: 0, w: 1.4, h: 2.4, col: "#23232a" }, bars: true, roof: "flat", kit: 1 });
  b.box(0, 0, d / 2 + 0.3, 2.6, 0.2, 0.7, STONE);
  glowAt(c, 1.4, 3.1, d / 2 + 0.3, 0.4, 0.4, 0.4, "#4a7bff");
  b.box(1.0, 3.0, d / 2 + 0.2, 0.8, 0.08, 0.08, IRON);
  sign(c, 0, 2.7, d / 2, 2.4, 0.4, "#16212a", "#9fb4ff");
  b.cyl(-w / 4, h, -d / 4, 0.1, 0.05, 5, 6, "#7d8590");
  glowAt(c, -w / 4, h + 5.1, -d / 4, 0.2, 0.2, 0.2, "#ff3a3a");
  flagpole(b, -w / 2 + 0.8, 0, d / 2 + 0.9, 5.0, "#2f4f8a", "#f4efe4");
  policeCar(c, w / 2 + 2.0, d / 2 - 1.5, 0.15);
}

function studios(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  body(c, w, d, h, { wall: WALL.studios, front: { first: 1, ww: 1.2, gap: 1.2, wh: 2.0 }, door: { x: -w / 4, w: 1.4, h: 2.4, col: "#23232a" }, roof: "flat", kit: 1 });
  // the roller door where equipment goes in, with a red light over it
  b.box(w / 4, 0, d / 2 + 0.08, 3.2, 3.2, 0.1, "#6f6a78");
  for (let i = 0; i < 8; i++) b.box(w / 4, 0.3 + i * 0.38, d / 2 + 0.15, 3.1, 0.04, 0.02, "#554f60");
  b.box(-w / 4, 3.0, d / 2 + 0.1, 1.0, 0.36, 0.1, "#2b2d31");
  glowAt(c, -w / 4, 3.0, d / 2 + 0.17, 0.8, 0.22, 0.04, "#ff3a3a");
  neon(c, 0, h - 0.7, d / 2 + 0.2, 6, 0.45, p.color);
  // dish and a lighting rig on the roof
  b.ball(w / 4, h + 0.8, -d / 4, 0.8, 0.8, 0.14, "#d9d6cf", 0.5);
  for (const x of [-2, 2]) b.box(x, h, 0, 0.1, 1.8, 0.1, "#2b2d31");
  b.box(0, h + 1.8, 0, 4.2, 0.1, 0.1, "#2b2d31");
  for (let i = 0; i < 4; i++) b.box(-1.5 + i, h + 1.55, 0.1, 0.3, 0.3, 0.3, "#16110e");
}

function centre(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  body(c, w, d, h, { wall: WALL.centre, front: { first: 1, ww: 1.4, gap: 1.2, wh: 1.4 }, door: { x: 0, w: 2.0, h: 2.5, col: p.color }, roof: "flat", kit: 1, plinth: sh(WALL.centre, 0.7) });
  // a mural: loose blocks of colour on one side of the front
  const cols = ["#e0566b", "#2f7ea0", "#f2c14e", "#3f9a6b", "#8a5ac8", "#f4efe4"];
  for (let i = 0; i < 9; i++) {
    const x = -w / 2 + 0.8 + (i % 3) * 0.95 + c.r() * 0.2;
    const y = 0.7 + Math.floor(i / 3) * 0.95;
    b.box(x, y, d / 2 + 0.05, 0.7 + c.r() * 0.3, 0.7 + c.r() * 0.25, 0.04, cols[(i * 5) % cols.length]);
  }
  canopy(b, 0, 2.9, d / 2, 3.6, 1.4, p.color);
  plate(c, 0, 3.2, d / 2, Math.min(w - 1.2, 4.6), 0.6, "#2b3340", "#f4efe4");
  cloth(b, w / 2 - 2.3, h - 0.9, d / 2 + 0.1, 1.9, 0.6, "#2f7ea0", "#f4efe4");
  // bikes locked to a rail
  b.box(w / 2 - 1.6, 0, d / 2 + 1.0, 2.4, 0.06, 0.06, IRON);
  for (let i = 0; i < 3; i++) {
    const x = w / 2 - 2.4 + i * 0.7;
    b.ball(x, 0.32, d / 2 + 1.35, 0.05, 0.32, 0.32, "#1d1d20");
    b.ball(x, 0.32, d / 2 + 2.05, 0.05, 0.32, 0.32, "#1d1d20");
    b.box(x, 0.5, d / 2 + 1.5, 0.04, 0.04, 0.6, cols[i]);
  }
}

function depot(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  body(c, w, d, h, { wall: WALL.depot, bands: false, front: { first: 1, ww: 1.1, gap: 1.2, wh: 1.2 }, side: { first: 1 }, door: null, roof: "gable", roofCol: "#5a5f64", rise: 1.4, plinth: "#5a5f64" });
  // three bay doors
  for (let i = 0; i < 3; i++) {
    const x = -w / 3.2 + i * (w / 3.2);
    b.box(x, 0, d / 2 + 0.05, 3.4, 3.8, 0.1, "#3a3f44");
    for (let k = 0; k < 9; k++) b.box(x, 0.3 + k * 0.4, d / 2 + 0.12, 3.3, 0.05, 0.02, "#2b2f33");
    glowAt(c, x, 4.05, d / 2 + 0.16, 0.5, 0.18, 0.05, "#ffd36e");
  }
  sign(c, 0, h - 1.4, d / 2, 5.0, 0.7, "#e3b341", "#16212a");
  // a bus parked beside the shed, and the fuel pump
  bus(c, w / 2 + 2.2, 0.5, 0, undefined, false);
  b.box(-w / 2 - 1.4, 0, d / 2 - 1.5, 0.5, 1.5, 0.4, "#c0392b");
  b.box(-w / 2 - 1.4, 1.1, d / 2 - 1.5, 0.4, 0.3, 0.42, "#2b2d31");
  b.box(-w / 2 - 1.4, 1.5, d / 2 - 1.5, 0.6, 0.08, 0.5, "#f4efe4");
}

function workshops(c: Ctx, p: TownPlace) {
  const { w, d, h } = p;
  const b = c.b;
  body(c, w, d, h, { wall: WALL.workshops, front: { first: 1, ww: 1.0, gap: 1.4, wh: 1.4 }, door: { x: -w / 4, w: 1.2, h: 2.3, col: "#3a2f26" }, roof: "gable", roofCol: "#5a4a40", rise: 1.7, bars: true });
  chimneyAt(c, -w / 3, -d / 4, h + 0.6, 2.4, "#7a4a38", 0.8);
  chimneyAt(c, w / 3, d / 5, h + 0.6, 1.9, "#7a4a38", 0.8);
  // a roller door, pallets and stacked timber
  b.box(w / 4, 0, d / 2 + 0.06, 2.8, 3.0, 0.1, "#4a4f55");
  for (let k = 0; k < 7; k++) b.box(w / 4, 0.3 + k * 0.4, d / 2 + 0.12, 2.7, 0.05, 0.02, "#34383d");
  for (let i = 0; i < 3; i++) b.box(w / 2 + 1.0, i * 0.18, -d / 4, 1.3, 0.14, 1.1, "#9a7a4a");
  for (let i = 0; i < 5; i++) b.box(w / 2 + 1.2, 0.55 + i * 0.16, d / 4, 0.12 + 0.0, 0.12, 1.6, "#a98a5a");
  sign(c, -w / 4 + 0.5, 2.9, d / 2, 2.6, 0.4, "#2b2d31", "#e8e4da");
}

// ---------------------------------------------------------------------------------------------------------------------

const BUILDERS: Record<string, (c: Ctx, p: TownPlace) => void> = {
  lumen, port, hotel, radio, ledger, museum, bakery, anchor, playhouse, grindhouse, fade, studios, hall, court, hospital, police,
  offices, uni, library, kestrel, centre, school, depot, workshops, capital, vets, estates, bank, chapel,
};

/** A generic building for a place that has no builder of its own (a new id added to the plan without one). */
function plain(c: Ctx, p: TownPlace) {
  body(c, p.w, p.d, p.h, { wall: hex(p.color, "#cfc8b8", 0.6), door: { x: 0, w: 1.4, h: 2.4 }, roof: "flat", kit: 1 });
  plate(c, 0, 2.75, p.d / 2, Math.min(p.w - 1, 3.4), 0.5, "#2b3340", "#f4efe4");
}

/** Draw a place into the solid batch `b` (upright things) and the flat batch `g` (grass, lines, towels), standing where the plan puts it. */
export function drawPlace(b: Batch, g: Batch, c: Ctx, p: TownPlace) {
  c.title = p.name;
  b.frame(p.x, 0, p.z, p.rot, () =>
    g.frame(p.x, 0, p.z, p.rot, () => {
      if (p.shape === "pier" || p.shape === "beach" || p.shape === "park" || p.shape === "field" || p.shape === "market" || p.shape === "truck" || p.shape === "yard") drawOpenPlace(c, g, p);
      else (BUILDERS[p.id] ?? plain)(c, p);
    }),
  );
}

export { TIMBER };
