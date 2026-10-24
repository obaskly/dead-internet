import { SETBACK, type HomeStyle } from "@/lib/town";
import { Batch, mix, shade, type Col } from "./batch";
import { BRICK, DOOR_COLOURS, IRON, STONE, TIMBER, chimneyAt, doorAt, glowAt, lettering, lowWall, makeCtx, pickets, railing, windowAt, type Ctx } from "./facade";

/**
 * The houses. Each style is drawn once in a local frame (front = +z, door at x = 0 or beside it) and stood on its plot by the caller.
 * A front garden fills the `SETBACK` between the house and the pavement; its flat parts go in a second batch so they can be drawn with
 * the ground's depth offset and never flicker against the grass.
 */

export interface Plot {
  style: HomeStyle;
  w: number;
  d: number;
  floors: number;
  wall: string;
  roof: string;
}

const FH = 2.9;

interface Parts {
  /** upright things */
  c: Ctx;
  /** flat things on the ground (lawn, path, beds) */
  g: Batch;
}

const LAWN = ["#6f9a4a", "#78a24e", "#6a9548", "#80a653"];
const SOIL = "#4a3a2a";

function pick<T>(c: Ctx, a: T[]): T {
  return a[Math.floor(c.r() * a.length)];
}

/** Lawn, a path from the door to the pavement, and a flower bed either side of it. */
function garden(p: Parts, pl: Plot, doorX: number, o: { lawn?: boolean; bed?: boolean; width?: number } = {}) {
  const { c, g } = p;
  const sb = SETBACK[pl.style];
  const w = o.width ?? pl.w + 0.4;
  const z0 = pl.d / 2;
  const z1 = z0 + sb;
  if (o.lawn !== false) {
    const lawn = c.worn ? "#7e8a4a" : pick(c, LAWN);
    g.floor([-w / 2, z0], [w / 2, z0], [w / 2, z1], [-w / 2, z1], 0.03, lawn);
  }
  // path: slabs
  const pc = c.worn ? "#8d877a" : "#cfc8b8";
  g.floor([doorX - 0.55, z0], [doorX + 0.55, z0], [doorX + 0.55, z1 + 0.5], [doorX - 0.55, z1 + 0.5], 0.045, pc);
  for (let z = z0 + 0.7; z < z1 + 0.4; z += 0.7) g.floor([doorX - 0.55, z], [doorX + 0.55, z], [doorX + 0.55, z + 0.05], [doorX - 0.55, z + 0.05], 0.055, shade(pc, 0.8));
  if (o.bed !== false && !c.worn) {
    for (const s of [-1, 1]) {
      const bx0 = doorX + s * 0.9;
      const bx1 = s < 0 ? Math.max(-w / 2 + 0.2, bx0 - Math.max(0.6, w / 2 - 1.2 + doorX * s * -1)) : Math.min(w / 2 - 0.2, bx0 + Math.max(0.6, w / 2 - 1.2 - doorX * s));
      const lo = Math.min(bx0, bx1);
      const hi = Math.max(bx0, bx1);
      if (hi - lo < 0.4) continue;
      g.floor([lo, z0 + 0.05], [hi, z0 + 0.05], [hi, z0 + 0.7], [lo, z0 + 0.7], 0.05, SOIL);
      const flowers = ["#e0566b", "#f2c14e", "#b57edc", "#f08a5d", "#f4efe4", "#e85d9a"];
      const n = Math.floor((hi - lo) / 0.45);
      for (let i = 0; i < n; i++) p.c.b.ball(lo + 0.25 + i * 0.45, 0.28, z0 + 0.38, 0.22, 0.22, 0.22, c.r() < 0.35 ? "#4f8a3a" : pick(c, flowers), c.r() * 3);
    }
  }
  if (c.worn) {
    // weeds nobody has pulled
    for (let i = 0; i < 9; i++) c.b.ball((c.r() - 0.5) * w * 0.9, 0.3, z0 + 0.4 + c.r() * (sb - 0.6), 0.28 + c.r() * 0.2, 0.34 + c.r() * 0.3, 0.28, c.r() < 0.5 ? "#55702f" : "#6d7c3a", c.r() * 3);
  }
}

function mailbox(c: Ctx, x: number, z: number) {
  c.b.box(x, 0, z, 0.06, 0.9, 0.06, IRON);
  c.b.box(x, 0.9, z, 0.3, 0.2, 0.22, c.worn ? "#7d7a72" : "#b9382f");
}

/** The ground-floor foot of every wall: a darker plinth and (optionally) a band between the floors and a cornice. */
function shell(c: Ctx, pl: Plot, wall: Col, o: { bands?: boolean; cornice?: number; plinth?: Col } = {}) {
  const { w, d, floors } = pl;
  const H = floors * FH;
  c.b.box(0, 0, 0, w, H, d, wall);
  c.b.box(0, 0, 0, w + 0.12, 0.5, d + 0.12, o.plinth ?? shade(wall as string, 0.62));
  if (o.bands !== false) for (let f = 1; f < floors; f++) c.b.box(0, f * FH - 0.09, 0, w + 0.1, 0.18, d + 0.1, c.trim);
  const co = o.cornice ?? 0.24;
  c.b.box(0, H - co * 0.5, 0, w + 0.3, co, d + 0.3, c.trim);
}

function roofColour(c: Ctx, roof: string): string {
  return c.worn ? "#" + mix(roof, "#5b564e", 0.55).getHexString() : roof;
}

/** A gable roof whose ridge runs across the front (x) or front to back (z). */
function gableRoof(c: Ctx, pl: Plot, y0: number, h: number, ridgeZ: boolean, over = 0.3, overEnd = 0.14) {
  const r = roofColour(c, pl.roof);
  const end = shade(r, 0.82);
  if (ridgeZ) c.b.frame(0, 0, 0, Math.PI / 2, () => c.b.gable(0, y0, 0, pl.d, pl.w, h, r, mix(pl.wall, "#8a8478", c.worn ? 0.5 : 0.1), over, overEnd));
  else c.b.gable(0, y0, 0, pl.w, pl.d, h, r, mix(pl.wall, "#8a8478", c.worn ? 0.5 : 0.1), over, overEnd);
  void end;
}

function steps(c: Ctx, x: number, z: number, w: number, n: number, col: Col = STONE) {
  for (let i = 0; i < n; i++) c.b.box(x, 0, z + (n - 1 - i) * 0.3 - 0.0, w - i * 0.0, 0.17 * (i + 1), 0.34 + (n - 1 - i) * 0.0 + 0.0 + 0.0, col);
}

/** For-sale board, weeds and shutters: what an empty house looks like. */
function forSale(c: Ctx, pl: Plot) {
  const z = pl.d / 2 + SETBACK[pl.style] - 0.6;
  const x = pl.w / 2 - 0.7;
  c.b.box(x, 0, z, 0.07, 1.3, 0.07, "#7a5a3a");
  c.b.box(x, 0.8, z + 0.05, 0.9, 0.62, 0.05, "#e8e4da");
  c.b.box(x, 1.2, z + 0.08, 0.9, 0.2, 0.03, "#b9382f");
  lettering(c, x, 0.9, z + 0.09, 0.7, 0.07, "#4b4b4b");
}

// ---------------------------------------------------------------------------------------------------------------------

function townhouse(p: Parts, pl: Plot) {
  const { c } = p;
  const b = c.b;
  const { w, d, floors } = pl;
  const H = floors * FH;
  const side = c.r() < 0.5 ? -1 : 1;
  const doorX = side * (w / 2 - 1.35);
  shell(c, pl, pl.wall);
  const bay = c.r() < 0.45;
  const winX = -doorX;
  doorAt(c, doorX, 1.0, 2.15, pick(c, DOOR_COLOURS), d / 2, true);
  // porch step and a small hood over the door
  steps(c, doorX, d / 2 + 0.05, 1.5, 2);
  b.box(doorX, 2.75, d / 2 + 0.22, 1.5, 0.12, 0.5, c.trim);
  b.box(doorX - 0.62, 2.35, d / 2 + 0.2, 0.08, 0.45, 0.3, c.trim);
  b.box(doorX + 0.62, 2.35, d / 2 + 0.2, 0.08, 0.45, 0.3, c.trim);
  if (bay) {
    // a bay window with its own flat roof
    const bz = d / 2 + 0.4;
    b.box(winX, 0, bz, 2.1, 2.7, 0.8, shade(pl.wall, 1.04), { top: c.trim });
    b.box(winX, 2.7, bz, 2.4, 0.16, 1.1, c.trim);
    windowAt(c, winX, 1.45, 1.2, 1.45, d / 2 + 0.8, { floor: 0, living: true, sill: false });
    b.frame(winX - 1.05, 0, bz, -Math.PI / 2, () => windowAt(c, 0, 1.45, 0.5, 1.45, 0.0, { floor: 0, sill: false, bars: false }));
    b.frame(winX + 1.05, 0, bz, Math.PI / 2, () => windowAt(c, 0, 1.45, 0.5, 1.45, 0.0, { floor: 0, sill: false, bars: false }));
  } else {
    windowAt(c, winX, 1.6, 1.15, 1.55, d / 2, { floor: 0, living: true, lintel: true });
  }
  for (let f = 1; f < floors; f++) {
    for (const s of [-1, 1]) windowAt(c, s * (w / 2 - 1.4), f * FH + 1.65, 0.95, 1.4, d / 2, { floor: f, lintel: true, sill: true });
  }
  // gable
  const ridgeZ = c.r() < 0.35;
  const h = ridgeZ ? (w / 2) * 0.8 : (d / 2) * 0.62;
  gableRoof(c, pl, H, h, ridgeZ);
  if (ridgeZ) {
    // a small round window in the gable end
    windowAt(c, 0, H + h * 0.42, 0.7, 0.7, d / 2 + 0.06, { floor: floors, sill: false });
  }
  chimneyAt(c, side * (w / 2 - 0.55), -d * 0.18, H + (ridgeZ ? 0.3 : h * 0.4), (ridgeZ ? h * 0.7 : h * 0.55) + 0.4);
  // side windows and a back door nobody sees
  for (const s of [-1, 1]) b.frame(s * w / 2, 0, 0, s * Math.PI / 2, () => {
    for (let f = 0; f < floors; f++) windowAt(c, 0, f * FH + 1.65, 0.9, 1.3, 0, { floor: f, sill: false });
  });
  // gutter and downpipe
  b.box(0, H - 0.34, d / 2 + 0.18, w + 0.2, 0.08, 0.1, IRON);
  b.box(-side * (w / 2 - 0.12), 0.4, d / 2 + 0.1, 0.08, H - 0.8, 0.08, IRON);
  // garden: iron railings on a low brick plinth, with a gate in front of the path
  const zf = d / 2 + SETBACK.townhouse - 0.1;
  garden(p, pl, doorX, { width: w + 0.2 });
  lowWall(b, -w / 2, w / 2, zf, 0.45, 0.22, BRICK, [[doorX - 0.55, doorX + 0.55]]);
  railing(b, -w / 2, w / 2, zf, 0.5, 0.75, IRON, [[doorX - 0.55, doorX + 0.55]], 0.3);
  b.box(doorX - 0.62, 0, zf, 0.14, 1.1, 0.14, STONE);
  b.box(doorX + 0.62, 0, zf, 0.14, 1.1, 0.14, STONE);
  mailbox(c, -doorX * 0.6, zf - 0.2);
  glowAt(c, doorX + 0.78, 2.15, d / 2 + 0.2, 0.14, 0.2, 0.14, "#ffd9a0");
  if (c.worn) forSale(c, pl);
}

function terrace(p: Parts, pl: Plot) {
  const { c } = p;
  const b = c.b;
  const { w, d, floors } = pl;
  const H = floors * FH;
  const side = c.r() < 0.5 ? -1 : 1;
  const doorX = side * (w / 2 - 1.0);
  shell(c, pl, pl.wall, { cornice: 0.3 });
  doorAt(c, doorX, 0.95, 2.1, pick(c, DOOR_COLOURS), d / 2, true);
  steps(c, doorX, d / 2 + 0.05, 1.3, 3);
  windowAt(c, -doorX * 0.75, 1.55, 1.05, 1.6, d / 2, { floor: 0, living: true, lintel: true });
  for (let f = 1; f < floors; f++) {
    windowAt(c, -side * 1.1, f * FH + 1.6, 0.9, 1.45, d / 2, { floor: f, lintel: true });
    windowAt(c, side * 1.1, f * FH + 1.6, 0.9, 1.45, d / 2, { floor: f, lintel: true });
  }
  // continuous roof, ridge along the street, no overhang at the ends so a row looks like one building
  const h = (d / 2) * 0.55;
  gableRoof(c, pl, H, h, false, 0.22, 0);
  // a party-wall chimney straddling the boundary
  if (c.r() < 0.55) chimneyAt(c, side * (w / 2), -d * 0.12, H + h * 0.5, h * 0.55 + 0.4, BRICK, 0.9);
  if (floors >= 3 && c.r() < 0.5) {
    // roof dormer
    const zf = d / 2 - 1.0;
    const yr = H + h * (1 - zf / (d / 2));
    b.box(0, yr - 0.1, zf - 0.4, 1.5, 1.5, 1.0, pl.wall, { top: c.trim });
    windowAt(c, 0, yr + 0.55, 0.8, 0.9, zf + 0.1, { floor: floors, sill: false });
    b.box(0, yr + 1.4, zf - 0.4, 1.7, 0.12, 1.3, roofColourOf(c, pl));
  }
  const zf = d / 2 + SETBACK.terrace - 0.1;
  garden(p, pl, doorX, { width: w, bed: false });
  lowWall(b, -w / 2, w / 2, zf, 0.5, 0.2, BRICK, [[doorX - 0.5, doorX + 0.5]]);
  railing(b, -w / 2, w / 2, zf, 0.55, 0.6, IRON, [[doorX - 0.5, doorX + 0.5]], 0.28);
  // bins and a potted plant by the step
  b.cyl(-side * 1.2, 0, d / 2 + 0.6, 0.28, 0.25, 0.7, 8, c.worn ? "#5d6b5a" : "#3f5a46");
  b.cyl(doorX + side * 0.0 - 0.9 * side, 0, d / 2 + 0.55, 0.17, 0.13, 0.28, 7, "#a8613f");
  b.ball(doorX - 0.9 * side, 0.5, d / 2 + 0.55, 0.26, 0.24, 0.26, "#4f8a3a");
  glowAt(c, doorX + 0.7, 2.1, d / 2 + 0.2, 0.14, 0.2, 0.14, "#ffd9a0");
  if (c.worn) forSale(c, pl);
}

function roofColourOf(c: Ctx, pl: Plot) {
  return roofColour(c, pl.roof);
}

function flat(p: Parts, pl: Plot) {
  const { c } = p;
  const b = c.b;
  const { w, d, floors } = pl;
  const H = floors * FH;
  shell(c, pl, pl.wall, { cornice: 0.3 });
  // an entrance in the middle: glass doors under a canopy
  b.box(0, 0, d / 2 + 0.05, 2.4, 2.4, 0.12, shade(pl.wall, 0.7));
  windowAt(c, -0.55, 1.2, 0.95, 2.1, d / 2 + 0.06, { floor: 0, sill: false, living: true });
  windowAt(c, 0.55, 1.2, 0.95, 2.1, d / 2 + 0.06, { floor: 0, sill: false });
  b.box(0, 2.55, d / 2 + 0.7, 3.4, 0.14, 1.5, c.trim);
  for (const s of [-1, 1]) b.box(s * 1.55, 0, d / 2 + 1.3, 0.1, 2.55, 0.1, IRON);
  glowAt(c, 0, 2.4, d / 2 + 1.0, 0.5, 0.06, 0.5, "#ffe2b0");
  const cols = [-3.1, 0, 3.1];
  for (let f = 0; f < floors; f++) {
    for (let i = 0; i < 3; i++) {
      const x = cols[i];
      if (f === 0 && i === 1) continue;
      const balcony = f >= 1 && i !== 1;
      if (balcony) {
        // glass doors onto a balcony
        windowAt(c, x, f * FH + 1.4, 1.5, 2.0, d / 2, { floor: f, sill: false });
        b.box(x, f * FH, d / 2 + 0.55, 2.7, 0.16, 1.1, c.trim);
        railing(b, x - 1.3, x + 1.3, d / 2 + 1.05, f * FH + 0.16, 0.95, IRON, [], 0.2);
        b.box(x - 1.3, f * FH + 0.16, d / 2 + 0.55, 0.05, 0.95, 1.0, IRON);
        b.box(x + 1.3, f * FH + 0.16, d / 2 + 0.55, 0.05, 0.95, 1.0, IRON);
        if (c.r() < 0.4) b.box(x + (c.r() - 0.5), f * FH + 0.16, d / 2 + 0.5, 0.5, 0.55, 0.5, "#8a7f6c");
      } else windowAt(c, x, f * FH + 1.65, 1.35, 1.45, d / 2, { floor: f, lintel: true, living: f === 0 });
    }
  }
  for (const s of [-1, 1]) b.frame(s * w / 2, 0, 0, s * Math.PI / 2, () => {
    for (let f = 0; f < floors; f++) for (const x of [-2.4, 0.4, 2.6]) windowAt(c, x, f * FH + 1.65, 0.9, 1.3, 0, { floor: f, sill: false });
  });
  // roof: a parapet round a flat top, a stair bulkhead, a water tank, a few extractor units
  const rc = roofColour(c, pl.roof);
  b.box(0, H, 0, w - 0.1, 0.12, d - 0.1, shade(rc, 0.9));
  for (const [x, z, ww, dd] of [[0, d / 2 - 0.1, w + 0.2, 0.2], [0, -d / 2 + 0.1, w + 0.2, 0.2], [w / 2 - 0.1, 0, 0.2, d], [-w / 2 + 0.1, 0, 0.2, d]] as const) b.box(x, H, z, ww, 0.7, dd, pl.wall, { top: c.trim });
  b.box(-w * 0.2, H, -d * 0.12, 2.4, 2.3, 2.4, pl.wall, { top: shade(rc, 0.85) });
  windowAt(c, -w * 0.2, H + 1.2, 0.8, 1.0, -d * 0.12 + 1.2, { floor: floors, sill: false });
  b.cyl(w * 0.25, H, -d * 0.2, 0.9, 0.9, 1.6, 10, "#b9b3a6");
  b.cyl(w * 0.25, H + 1.6, -d * 0.2, 0.95, 0.5, 0.45, 10, "#8a8478");
  for (let i = 0; i < 3; i++) b.box(w * 0.05 + i * 0.9, H, d * 0.18, 0.7, 0.5, 0.6, "#a9adb1");
  // the garden: shrubs along a low wall, bicycle rack
  const zf = d / 2 + SETBACK.flat - 0.1;
  garden(p, pl, 0, { width: w + 0.4, bed: false });
  lowWall(b, -w / 2 - 0.2, w / 2 + 0.2, zf, 0.4, 0.3, shade(pl.wall, 0.85), [[-0.8, 0.8]]);
  for (let i = 0; i < 9; i++) {
    const x = -w / 2 + 0.5 + (i * (w - 1)) / 8;
    if (Math.abs(x) < 1.4) continue;
    b.ball(x, 0.65, zf - 0.55, 0.5, 0.45, 0.5, i % 3 === 0 ? "#3f7a45" : "#4f8a3a", c.r() * 3);
  }
  for (let i = 0; i < 4; i++) b.box(w / 2 - 1.2 + i * 0.35, 0, d / 2 + 0.7, 0.04, 0.55, 0.6, IRON);
  if (c.worn) forSale(c, pl);
}

function cottage(p: Parts, pl: Plot) {
  const { c } = p;
  const b = c.b;
  const { w, d, floors } = pl;
  const H = floors * (floors > 1 ? 2.6 : 3.0);
  const side = c.r() < 0.5 ? -1 : 1;
  const doorX = side * (w / 2 - 1.5);
  const shut = pick(c, ["#3f6b52", "#7a3b3b", "#3b5a7a", "#6b5a3b"]);
  b.box(0, 0, 0, w, H, d, pl.wall);
  b.box(0, 0, 0, w + 0.14, 0.7, d + 0.14, c.worn ? "#7a756b" : "#8d877a");
  // stone courses on the plinth
  for (let i = 0; i < 10; i++) b.box(-w / 2 + 0.3 + i * (w / 9.4), 0.2 + (i % 2) * 0.25, d / 2 + 0.08, 0.5, 0.2, 0.02, shade("#8d877a", 0.8 + (i % 3) * 0.1));
  b.box(0, H - 0.1, 0, w + 0.2, 0.2, d + 0.2, c.trim);
  doorAt(c, doorX, 0.95, 2.05, pick(c, DOOR_COLOURS), d / 2, false);
  // a little porch roof on two posts
  b.box(doorX, 2.45, d / 2 + 0.6, 1.9, 0.12, 1.2, roofColourOf(c, pl));
  b.gable(doorX, 2.5, d / 2 + 0.6, 1.7, 1.2, 0.5, roofColourOf(c, pl), pl.wall, 0.1, 0.1);
  for (const s of [-1, 1]) b.box(doorX + s * 0.8, 0, d / 2 + 1.1, 0.1, 2.45, 0.1, TIMBER);
  steps(c, doorX, d / 2 + 0.05, 1.2, 2);
  windowAt(c, -doorX * 0.9, 1.5, 1.0, 1.15, d / 2, { floor: 0, living: true, shutters: shut, box: true });
  if (floors > 1) windowAt(c, doorX * 0.6, H - 1.25, 0.9, 1.0, d / 2, { floor: 1, shutters: shut });
  const h = (d / 2) * 1.0;
  gableRoof(c, pl, H, h, false, 0.5, 0.3);
  // dormer on the front slope
  const dz = d / 2 - 1.1;
  const yr = H + h * (1 - dz / (d / 2));
  const dx = -doorX * 0.7;
  b.box(dx, yr - 0.15, dz - 0.4, 1.3, 1.45, 1.05, pl.wall);
  windowAt(c, dx, yr + 0.45, 0.7, 0.85, dz + 0.15, { floor: floors, sill: false });
  b.frame(dx, yr + 1.3, dz - 0.4, Math.PI / 2, () => b.gable(0, 0, 0, 1.4, 1.5, 0.65, roofColourOf(c, pl), pl.wall, 0.15, 0.1));
  chimneyAt(c, side * (w / 2 - 0.5), -0.5, H + h * 0.3, h * 0.65 + 0.5, "#8d877a", 0.8);
  for (const s of [-1, 1]) b.frame(s * w / 2, 0, 0, s * Math.PI / 2, () => windowAt(c, 0, 1.5, 0.9, 1.1, 0, { floor: 0, sill: false, shutters: shut }));
  // picket fence round a flower garden
  const zf = d / 2 + SETBACK.cottage - 0.15;
  garden(p, pl, doorX, { width: w + 0.6 });
  pickets(b, -w / 2 - 0.3, w / 2 + 0.3, zf, 0.9, c.worn ? "#8a8374" : "#f1ece0", [[doorX - 0.5, doorX + 0.5]]);
  b.box(-w / 2 - 0.3, 0, zf - 1.1, 0.1, 0.9, 2.2, "#f1ece0");
  b.box(w / 2 + 0.3, 0, zf - 1.1, 0.1, 0.9, 2.2, "#f1ece0");
  // a few tall flowers behind the fence
  for (let i = 0; i < 6; i++) {
    const x = -w / 2 + 0.4 + i * (w / 5.5);
    if (Math.abs(x - doorX) < 0.9) continue;
    b.box(x, 0, zf - 0.35, 0.04, 0.9, 0.04, "#4f7a3a");
    b.ball(x, 0.95, zf - 0.35, 0.18, 0.16, 0.18, pick(c, ["#e0566b", "#f2c14e", "#b57edc", "#f08a5d"]));
  }
  glowAt(c, doorX + 0.7, 2.0, d / 2 + 0.2, 0.14, 0.2, 0.14, "#ffd9a0");
  if (c.worn) forSale(c, pl);
}

function villa(p: Parts, pl: Plot) {
  const { c } = p;
  const b = c.b;
  const { w, d, floors } = pl;
  const H = floors * 3.1;
  shell(c, pl, pl.wall, { cornice: 0.34 });
  // corner stones
  for (const sx of [-1, 1]) for (let i = 0; i < Math.floor(H / 0.9); i++) b.box(sx * (w / 2 - 0.22 + (i % 2) * 0.0), i * 0.9 + 0.5, d / 2 + 0.03, i % 2 ? 0.5 : 0.7, 0.4, 0.06, c.trim);
  // porch: four columns, a balcony above, steps up to a tall door
  const pw = 4.6;
  b.box(0, 0, d / 2 + 1.2, pw + 0.4, 0.3, 2.4, STONE);
  doorAt(c, 0, 1.2, 2.5, pick(c, DOOR_COLOURS), d / 2, true);
  for (const x of [-pw / 2, -pw / 6, pw / 6, pw / 2]) {
    b.cyl(x, 0.3, d / 2 + 2.1, 0.17, 0.15, 3.0, 8, "#f1ece0");
    b.box(x, 3.3, d / 2 + 2.1, 0.46, 0.14, 0.46, "#f1ece0");
  }
  b.box(0, 3.4, d / 2 + 1.2, pw + 0.5, 0.2, 2.5, c.trim);
  railing(b, -pw / 2 - 0.1, pw / 2 + 0.1, d / 2 + 2.42, 3.6, 0.95, "#f1ece0", [], 0.22);
  for (const s of [-1, 1]) b.box(s * (pw / 2 + 0.1), 3.6, d / 2 + 1.25, 0.06, 0.95, 2.3, "#f1ece0");
  steps(c, 0, d / 2 + 2.45, 2.4, 3);
  for (const s of [-1, 1]) {
    windowAt(c, s * 3.0, 1.75, 1.2, 1.9, d / 2, { floor: 0, living: s < 0, lintel: true, shutters: "#3f5a46" });
    windowAt(c, s * 3.0, 4.85, 1.2, 1.9, d / 2, { floor: 1, lintel: true, shutters: "#3f5a46" });
  }
  windowAt(c, 0, 4.9, 1.1, 1.9, d / 2, { floor: 1, sill: false });
  if (floors > 2) for (const s of [-1, 0, 1]) windowAt(c, s * 3, 7.9, 1.0, 1.5, d / 2, { floor: 2 });
  for (const s of [-1, 1]) b.frame(s * w / 2, 0, 0, s * Math.PI / 2, () => {
    for (let f = 0; f < floors; f++) for (const x of [-2, 2]) windowAt(c, x, f * 3.1 + 1.75, 1.0, 1.7, 0, { floor: f, lintel: true });
  });
  // hip roof
  const rc = roofColourOf(c, pl);
  const rh = 2.9;
  b.frustum(0, H, 0, w / 2 + 0.55, d / 2 + 0.55, rh, Math.max(0.05, (w - d) / 2), 0, rc, shade(rc, 0.9));
  chimneyAt(c, -w * 0.28, 0.4, H + 0.6, 2.4, BRICK, 0.9);
  chimneyAt(c, w * 0.3, -0.5, H + 0.6, 2.2, BRICK, 0.9);
  // a gravel drive, a lawn, gate pillars, iron fence and a clipped hedge
  const zf = d / 2 + SETBACK.villa - 0.2;
  garden(p, pl, 0, { width: w + 1.4, bed: false });
  p.g.floor([-0.9, d / 2 + 2.4], [0.9, d / 2 + 2.4], [0.9, zf + 0.6], [-0.9, zf + 0.6], 0.05, "#bdb29a");
  lowWall(b, -w / 2 - 0.7, w / 2 + 0.7, zf, 0.5, 0.25, STONE, [[-1.1, 1.1]]);
  railing(b, -w / 2 - 0.7, w / 2 + 0.7, zf, 0.5, 0.95, IRON, [[-1.1, 1.1]], 0.22);
  for (const s of [-1, 1]) {
    b.box(s * 1.2, 0, zf, 0.45, 1.7, 0.45, STONE);
    b.ball(s * 1.2, 1.95, zf, 0.3, 0.28, 0.3, "#d6d0c0");
    glowAt(c, s * 1.2, 1.78, zf + 0.24, 0.12, 0.12, 0.04, "#ffe2b0");
  }
  for (let i = 0; i < 12; i++) {
    const x = -w / 2 - 0.4 + (i * (w + 0.8)) / 11;
    if (Math.abs(x) < 1.6) continue;
    b.ball(x, 0.7, zf - 0.75, 0.55, 0.5, 0.5, "#3c6e3c", c.r() * 3);
  }
  if (c.worn) forSale(c, pl);
}

function modern(p: Parts, pl: Plot) {
  const { c } = p;
  const b = c.b;
  const { w, d } = pl;
  const timber = "#a9784a";
  // ground floor: mostly glass, set back under the upper storey
  b.box(0, 0, 0, w - 1.0, FH, d - 0.4, shade(pl.wall, 0.5));
  b.box(0, 0, 0, w + 0.1, 0.35, d + 0.1, "#6d6d6d");
  const fz = d / 2 - 0.2 + 0.4;
  b.box(0, 0.35, fz, w - 1.2, 2.5, 0.12, "#2a2c30");
  windowAt(c, -1.0, 1.7, 3.6, 2.2, fz + 0.05, { floor: 0, living: true, sill: false, bars: false, trim: "#2a2c30" });
  windowAt(c, 2.0, 1.7, 1.0, 2.2, fz + 0.05, { floor: 0, sill: false, bars: false, trim: "#2a2c30" });
  doorAt(c, -w / 2 + 0.9, 0.95, 2.1, pick(c, ["#d9b45a", "#c0392b", "#2f6f6f", "#f1ece0"]), fz, false);
  for (const sx of [-1, 1]) b.box(sx * (w / 2 - 0.4), 0, fz + 0.5, 0.3, FH, 0.3, "#9d9d96");
  // upper storey: a box that juts out over the entrance
  const uz = 0.6;
  b.box(0, FH, uz, w, FH - 0.2, d + 1.2, pl.wall);
  b.box(0, FH, uz + d / 2 + 0.6 - 0.05, w + 0.04, 0.9, 0.12, timber);
  for (let i = 0; i < 7; i++) b.box(-w / 2 + 0.6 + i * 0.28, FH + 0.9, uz + d / 2 + 0.6 + 0.02, 0.18, FH - 1.1, 0.04, timber);
  windowAt(c, -0.4, FH + 1.55, 4.0, 1.25, uz + d / 2 + 0.6, { floor: 1, sill: false, bars: false, trim: "#2a2c30" });
  windowAt(c, 2.6, FH + 1.55, 0.7, 1.7, uz + d / 2 + 0.6, { floor: 1, sill: false, bars: false, trim: "#2a2c30" });
  // slab roof with an overhang, solar panels, a skylight
  b.box(0, FH * 2 - 0.2, uz, w + 0.9, 0.3, d + 2.1, "#d9d6cf", { top: "#8a8a86" });
  for (let r = 0; r < 2; r++) for (let i = 0; i < 3; i++) {
    const x = -2.4 + i * 1.7;
    const z = -0.6 + r * 1.3;
    b.quad([x - 0.75, FH * 2 + 0.38, z + 0.55], [x + 0.75, FH * 2 + 0.38, z + 0.55], [x + 0.75, FH * 2 + 0.12, z - 0.55], [x - 0.75, FH * 2 + 0.12, z - 0.55], "#1c2a4a", 1);
  }
  b.box(2.2, FH * 2 + 0.1, 0.4, 1.2, 0.35, 1.2, "#a9d6e6");
  // concrete garden wall with a gap, gravel, a slim tree
  const zf = d / 2 + SETBACK.modern - 0.1;
  garden(p, pl, -w / 2 + 0.9, { width: w + 0.4, bed: false, lawn: true });
  lowWall(b, -w / 2 - 0.2, w / 2 + 0.2, zf, 1.0, 0.3, "#a4a39c", [[-w / 2 + 0.2, -w / 2 + 1.6]]);
  b.box(w / 2 - 1.0, 0, zf - 0.8, 1.6, 0.35, 1.3, "#d6cfb8");
  b.cyl(w / 2 - 1.0, 0.35, zf - 0.8, 0.08, 0.05, 2.1, 5, "#5a4a3a");
  b.ball(w / 2 - 1.0, 2.7, zf - 0.8, 0.7, 0.8, 0.7, "#6a9a4a", 1);
  glowAt(c, -w / 2 + 1.7, 2.25, fz + 0.2, 0.5, 0.05, 0.2, "#ffe2b0");
  if (c.worn) forSale(c, pl);
}

const STYLE: Record<HomeStyle, (p: Parts, pl: Plot) => void> = { townhouse, terrace, flat, cottage, villa, modern };

/** Draws one house with its garden. Returns the context (windows, glows, chimneys it recorded). */
export function drawHome(b: Batch, g: Batch, ctx: Ctx, x: number, z: number, rot: number, pl: Plot) {
  b.frame(x, 0, z, rot, () => g.frame(x, 0, z, rot, () => STYLE[pl.style]({ c: ctx, g }, pl)));
}

export function homeCtx(b: Batch, owner: string, group: "home" | "lot", pl: Plot, worn = false): Ctx {
  return makeCtx(b, owner, group, pl.wall, worn);
}

// ---------------------------------------------------------------------------------------------------------------------
// Plots nobody lives in.

/** A building site: a slab, a half-built frame, scaffold, bricks, a skip, orange fencing and a sign. */
export function drawSite(b: Batch, g: Batch, ctx: Ctx, x: number, z: number, rot: number, pl: Plot) {
  b.frame(x, 0, z, rot, () => g.frame(x, 0, z, rot, () => {
    const { w, d } = pl;
    const c = ctx;
    g.floor([-w / 2 - 0.3, -d / 2 - 0.3], [w / 2 + 0.3, -d / 2 - 0.3], [w / 2 + 0.3, d / 2 + SETBACK[pl.style]], [-w / 2 - 0.3, d / 2 + SETBACK[pl.style]], 0.03, "#8d7f66");
    b.box(0, 0, 0, w, 0.25, d, "#a3a097");
    // the frame: posts, beams and a first floor deck over half the plan
    for (const sx of [-1, 0, 1]) for (const sz of [-1, 0, 1]) {
      if (sz === 1 && sx === 0) continue;
      b.box(sx * (w / 2 - 0.2), 0.25, sz * (d / 2 - 0.2), 0.14, 2.6 + (sx === 1 ? 2.2 : 0), 0.14, "#c9a56b");
    }
    b.box(0, 2.75, 0, w - 0.2, 0.12, 0.14, "#c9a56b");
    b.box(0, 2.75, -d / 2 + 0.2, w - 0.2, 0.12, 0.14, "#c9a56b");
    b.box(w / 2 - 0.2, 2.75, 0, 0.14, 0.12, d - 0.2, "#c9a56b");
    b.box(w * 0.25, 2.7, -d * 0.15, w * 0.5, 0.12, d * 0.62, "#b89a64");
    // a brick wall that got as far as the second course
    for (let i = 0; i < 5; i++) b.box(-w * 0.2, 0.25 + i * 0.22, d / 2 - 0.15, w * 0.5 - (i % 2) * 0.2, 0.2, 0.2, BRICK);
    // scaffold on the left side
    for (let i = 0; i < 4; i++) {
      b.box(-w / 2 - 0.5, 0, -d / 2 + 0.3 + i * (d / 3.3), 0.06, 4.0, 0.06, "#8a9097");
      b.box(-w / 2 - 0.5, 1.4 + (i % 2) * 0.0, -d / 2 + 0.3 + i * (d / 3.3), 0.05, 0.05, 0.5, "#8a9097");
    }
    for (const y of [1.3, 2.7]) {
      b.box(-w / 2 - 0.5, y, 0, 0.06, 0.06, d - 0.4, "#8a9097");
      b.box(-w / 2 - 0.5, y - 0.04, 0, 0.9, 0.06, d - 0.4, "#b99a64");
    }
    // pallet of bricks, a stack of pipes, a skip
    for (let i = 0; i < 4; i++) b.box(w / 2 - 0.1, i * 0.25, d / 2 + 0.9, 1.4, 0.25, 1.0, i % 2 ? "#a85a44" : "#9a5040");
    b.box(-w / 2 + 0.8, 0, d / 2 + 1.0, 2.2, 0.9, 1.1, "#d9a02b");
    b.box(-w / 2 + 0.8, 0.9, d / 2 + 1.0, 2.0, 0.05, 0.9, "#6b5d49");
    // orange mesh fencing along the front, a sign on it
    const zf = d / 2 + SETBACK[pl.style] - 0.15;
    for (let xx = -w / 2 - 0.3; xx <= w / 2 + 0.3; xx += 1.2) b.box(xx, 0, zf, 0.05, 1.1, 0.05, "#2b2d31");
    b.box(0, 0.3, zf, w + 0.6, 0.8, 0.02, "#f08a24");
    b.box(0, 1.0, zf + 0.03, w + 0.6, 0.05, 0.05, "#2b2d31");
    b.box(w / 4, 0.4, zf + 0.04, 1.6, 0.9, 0.05, "#f1ece0");
    b.box(w / 4, 1.12, zf + 0.04, 1.6, 0.2, 0.05, "#e0a412");
    lettering(c, w / 4, 0.95, zf + 0.08, 1.3, 0.08, "#3a3a3a");
    // one small yellow light that stays on
    glowAt(c, w / 2 + 0.2, 3.0, d / 2 - 0.2, 0.12, 0.12, 0.12, "#ffc84a");
    // a lamp-stand
    b.box(w / 2 + 0.2, 0, d / 2 - 0.2, 0.06, 3.0, 0.06, "#2b2d31");
  }));
}

/** An allotment: raised beds in rows, a shed, a water butt and a scarecrow. */
export function drawPlot(b: Batch, g: Batch, ctx: Ctx, x: number, z: number, rot: number, pl: Plot) {
  b.frame(x, 0, z, rot, () => g.frame(x, 0, z, rot, () => {
    const { w, d } = pl;
    const c = ctx;
    const zf = d / 2 + SETBACK[pl.style] - 0.15;
    g.floor([-w / 2 - 0.2, -d / 2 - 0.2], [w / 2 + 0.2, -d / 2 - 0.2], [w / 2 + 0.2, zf], [-w / 2 - 0.2, zf], 0.03, "#6a5a3a");
    g.floor([-0.5, d / 2 - 1.5], [0.5, d / 2 - 1.5], [0.5, zf + 0.5], [-0.5, zf + 0.5], 0.045, "#b9ab8d");
    const rows = Math.floor((w - 1.2) / 1.1);
    const veg = ["#4f8a3a", "#5a9a3f", "#6aa84a", "#3f7a3a", "#8ab84a"];
    for (let i = 0; i < rows; i++) {
      const rx = -w / 2 + 0.9 + i * 1.1;
      b.box(rx, 0, -0.5, 0.7, 0.3, d - 3, "#4a3a2a", { top: "#3d2f21" });
      const n = Math.floor((d - 3.5) / 0.55);
      for (let j = 0; j < n; j++) b.ball(rx, 0.55, -d / 2 + 1.2 + j * 0.55, 0.26, 0.24 + c.r() * 0.2, 0.26, veg[(i + j) % veg.length], c.r() * 3);
    }
    // a bean frame and a scarecrow
    for (let k = 0; k < 4; k++) b.box(-w / 2 + 0.9 + k * 0.2, 0.3, d / 2 - 1.5 + (k % 2) * 0.0, 0.03, 1.8, 0.03, "#8a6a3a");
    b.box(w / 2 - 1.0, 0, -d / 2 + 1.2, 0.06, 1.7, 0.06, "#6b4a2a");
    b.box(w / 2 - 1.0, 1.15, -d / 2 + 1.2, 1.0, 0.06, 0.06, "#6b4a2a");
    b.box(w / 2 - 1.0, 0.7, -d / 2 + 1.2, 0.5, 0.6, 0.2, "#b9382f");
    b.ball(w / 2 - 1.0, 1.85, -d / 2 + 1.2, 0.2, 0.22, 0.2, "#d9b46a");
    b.frustum(w / 2 - 1.0, 1.98, -d / 2 + 1.2, 0.34, 0.34, 0.2, 0.12, 0.12, "#6b4a2a");
    // shed and water butt
    b.box(w / 2 - 1.1, 0, d / 2 - 1.6, 2.0, 1.9, 1.5, "#8a6a4a");
    b.gable(w / 2 - 1.1, 1.9, d / 2 - 1.6, 2.0, 1.5, 0.45, "#4a4a46", "#7a5a3a", 0.15, 0.15);
    b.box(w / 2 - 1.1, 0, d / 2 - 0.82, 0.7, 1.55, 0.06, "#6b4a2a");
    b.cyl(w / 2 - 2.5, 0, d / 2 - 1.5, 0.4, 0.4, 0.9, 8, "#2f5a6f");
    // low wire fence
    pickets(b, -w / 2 - 0.2, w / 2 + 0.2, zf, 0.8, "#8a7a5a", [[-0.5, 0.5]]);
  }));
}

export { chimneyAt };
