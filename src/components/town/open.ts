import { TRUCK, type TownPlace } from "@/lib/town";
import type { Batch } from "./batch";
import { shade } from "./batch";
import { BRICK, IRON, STONE, TIMBER, awning, bench, cloth, flagpole, glowAt, lettering, neon, pickets, railing, type Ctx } from "./facade";
import { PIER_Y } from "./ground";

/**
 * The places that are not a building with a front door: the pier, the beach, the park, the football pitch, the market gardens, the
 * market and the taco truck. They draw into the solid batch (upright things) and a flat one (lawn, lines, towels, soil).
 * Plus the vehicles, which the street scene reuses.
 */

const pick = <T>(c: Ctx, a: T[]): T => a[Math.floor(c.r() * a.length)];

// ---------------------------------------------------------------------------------------------------------------------
// vehicles

const CAR_COLOURS = ["#b9382f", "#2f4f6f", "#d9d6cf", "#23232a", "#3f6b52", "#c9a24b", "#7d8590", "#8a4f2a"];

/**
 * A parked or driving car, front at +z, standing at (x, z) turned by rot. Only a car that is being driven has its lamps on (`lit`, the
 * default); a parked one has dark lenses, so a street full of parked cars is not full of headlights all night.
 */
export function car(c: Ctx, x: number, z: number, rot: number, col?: string, lit = true) {
  const b = c.b;
  const body = col ?? pick(c, CAR_COLOURS);
  b.frame(x, 0, z, rot, () => {
    b.box(0, 0.28, 0, 1.8, 0.62, 4.2, body);
    b.box(0, 0.9, -0.2, 1.55, 0.58, 2.3, "#2b3340", { top: shade(body, 0.92) });
    b.box(0, 0.88, 1.35, 1.7, 0.1, 1.3, shade(body, 1.05));
    for (const sx of [-1, 1]) for (const sz of [-1.35, 1.4]) b.ball(sx * 0.9, 0.36, sz, 0.14, 0.38, 0.38, "#1d1d20");
    for (const sx of [-1, 1]) {
      if (lit) glowAt(c, sx * 0.6, 0.62, 2.1, 0.3, 0.14, 0.06, "#fff3d0");
      else b.box(sx * 0.6, 0.55, 2.08, 0.3, 0.14, 0.06, "#c9ccc6");
      if (lit) glowAt(c, sx * 0.62, 0.62, -2.1, 0.28, 0.12, 0.06, "#ff4a3a");
      else b.box(sx * 0.62, 0.55, -2.08, 0.28, 0.12, 0.06, "#6b2a26");
    }
  });
}

/**
 * A motorbike, front at +z, with a rider sitting on it (a jacket colour and a helmet). Only a bike that is being ridden has its lamp on.
 * About 2.1 long, so it reads as a motorbike next to the 4.2 of a car.
 */
export function moto(c: Ctx, x: number, z: number, rot: number, col: string, lit = true, jacket = "#3a3f4a") {
  const b = c.b;
  b.frame(x, 0, z, rot, () => {
    for (const sz of [-0.75, 0.8]) b.ball(0, 0.33, sz, 0.1, 0.33, 0.33, "#1d1d20");
    b.box(0, 0.38, 0, 0.26, 0.28, 1.2, "#2b2d33");
    b.box(0, 0.64, 0.1, 0.3, 0.3, 0.75, col);
    b.box(0, 0.62, -0.5, 0.32, 0.1, 0.5, "#232427");
    b.box(0, 0.78, 0.82, 0.74, 0.07, 0.07, "#2b2d33");
    b.box(0, 0.45, 0.82, 0.08, 0.5, 0.08, "#9a9ea6");
    if (lit) glowAt(c, 0, 0.74, 0.97, 0.2, 0.18, 0.06, "#fff3d0");
    else b.box(0, 0.74, 0.96, 0.2, 0.18, 0.05, "#c9ccc6");
    if (lit) glowAt(c, 0, 0.66, -0.88, 0.16, 0.1, 0.05, "#ff4a3a");
    else b.box(0, 0.66, -0.87, 0.16, 0.1, 0.04, "#6b2a26");
    // the rider: leaning a little forward, a helmet on
    b.box(0, 0.62, -0.28, 0.36, 0.2, 0.4, "#2b3340");
    b.box(0, 0.8, -0.15, 0.42, 0.62, 0.3, jacket);
    b.box(-0.27, 0.9, 0.3, 0.12, 0.12, 0.7, jacket);
    b.box(0.27, 0.9, 0.3, 0.12, 0.12, 0.7, jacket);
    b.ball(0, 1.62, 0.02, 0.16, 0.17, 0.18, "#d8d4c8");
  });
}

/** A bicycle with a rider on it, front at +z. A small front lamp that is only lit while it is ridden in the dark. */
export function bike(c: Ctx, x: number, z: number, rot: number, col: string, lit = true, jacket = "#4a5a6a") {
  const b = c.b;
  b.frame(x, 0, z, rot, () => {
    for (const sz of [-0.62, 0.62]) b.ball(0, 0.34, sz, 0.035, 0.34, 0.34, "#1d1d20");
    b.box(0, 0.5, -0.05, 0.05, 0.05, 1.0, col);
    b.box(0, 0.5, 0.0, 0.05, 0.4, 0.05, col);
    b.box(0, 0.88, 0.5, 0.5, 0.04, 0.04, "#2b2d33");
    b.box(0, 0.55, 0.5, 0.04, 0.5, 0.04, "#9a9ea6");
    if (lit) glowAt(c, 0, 0.82, 0.62, 0.1, 0.08, 0.04, "#fff3d0");
    else b.box(0, 0.82, 0.62, 0.1, 0.08, 0.04, "#c9ccc6");
    if (lit) glowAt(c, 0, 0.5, -0.7, 0.07, 0.06, 0.03, "#ff4a3a");
    // the rider, sitting upright
    b.box(0, 0.84, -0.22, 0.34, 0.14, 0.3, "#2b3340");
    b.box(0, 0.95, -0.1, 0.38, 0.6, 0.26, jacket);
    b.box(-0.24, 1.2, 0.2, 0.1, 0.1, 0.62, jacket);
    b.box(0.24, 1.2, 0.2, 0.1, 0.1, 0.62, jacket);
    b.ball(0, 1.68, -0.05, 0.15, 0.16, 0.17, "#caa68c");
  });
}

/** A bus: long, yellow or red, with a row of windows (they light like any other). */
export function bus(c: Ctx, x: number, z: number, rot: number, col = "#e3b341", lit = true) {
  const b = c.b;
  b.frame(x, 0, z, rot, () => {
    b.box(0, 0.4, 0, 2.5, 2.7, 9.0, col);
    b.box(0, 0.4, 0, 2.54, 0.5, 9.04, shade(col, 0.7));
    b.box(0, 3.0, 0, 2.4, 0.12, 8.9, shade(col, 1.15));
    for (const sx of [-1, 1]) for (let i = 0; i < 6; i++) {
      const p = b.world(sx * 1.26, 2.25, -3.4 + i * 1.35);
      c.wins.push({ x: p[0], y: p[1], z: p[2], rot: b.heading() + (sx < 0 ? -Math.PI / 2 : Math.PI / 2), w: 1.0, h: 0.8, owner: c.owner, group: c.group, floor: 0, rand: c.r(), living: false });
    }
    b.box(0, 1.75, 4.52, 2.1, 1.0, 0.05, "#2b3340");
    if (lit) glowAt(c, 0, 3.1, 4.5, 1.4, 0.22, 0.05, "#ffd36e");
    else b.box(0, 3.1, 4.5, 1.4, 0.22, 0.05, "#7a6a3e");
    for (const sx of [-1, 1]) for (const sz of [-2.9, 3.0]) b.ball(sx * 1.2, 0.5, sz, 0.18, 0.5, 0.5, "#1d1d20");
    for (const sx of [-1, 1]) {
      if (lit) glowAt(c, sx * 0.9, 0.9, 4.52, 0.3, 0.16, 0.06, "#fff3d0");
      else b.box(sx * 0.9, 0.82, 4.5, 0.3, 0.16, 0.06, "#c9ccc6");
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// the pier

const PLANK = ["#8a7254", "#7d6648", "#947c5c", "#85705a"];

/** Where the iron mooring posts stand along a pier of length `L`, in the pier's own frame (x across, z along); `side` is which rail they are on. */
function mooringSpots(L: number): { x: number; z: number; side: number }[] {
  const W = 5.4;
  const out: { x: number; z: number; side: number }[] = [];
  for (let z = -L / 2 + 3; z < L / 2 - 1; z += 4.3) for (const sx of [-1, 1]) {
    if (sx > 0 && Math.abs(z + 2.5) < 1.6) continue;
    out.push({ x: sx * (W / 2 - 0.3), z: z + 0.9, side: sx });
  }
  return out;
}

/** The tops of the pier's mooring posts, in the town's coordinates: somewhere for a gull to stand. */
export function pierPosts(p: TownPlace): { x: number; y: number; z: number }[] {
  const cs = Math.cos(p.rot);
  const sn = Math.sin(p.rot);
  return mooringSpots(p.d).map((m) => ({ x: p.x + m.x * cs + m.z * sn, y: PIER_Y + 0.38, z: p.z - m.x * sn + m.z * cs }));
}

function pier(c: Ctx, p: TownPlace) {
  const b = c.b;
  const W = 5.4;
  const L = p.d;
  const z0 = -L / 2;
  // the ramp that takes the sand up to the deck
  b.quad([-W / 2, 0.05, z0 - 4], [W / 2, 0.05, z0 - 4], [W / 2, PIER_Y, z0], [-W / 2, PIER_Y, z0], PLANK[0], 1);
  // stringers under the deck, then the planks laid across them
  for (const x of [-2, 0, 2]) b.box(x, PIER_Y - 0.55, 0, 0.22, 0.34, L, "#4a3d2e");
  const n = Math.round(L / 0.9);
  const step = L / n;
  for (let i = 0; i < n; i++) b.box(0, PIER_Y - 0.19, z0 + step * (i + 0.5), W, 0.19, step - 0.06, PLANK[(i * 7) % PLANK.length]);
  // the piles go down into the water
  for (let z = z0 + 1.5; z <= L / 2; z += 3.5) for (const sx of [-1, 1]) {
    b.box(sx * (W / 2 - 0.1), -1.8, z, 0.3, 2.35, 0.3, "#4a3d2e");
    b.box(sx * (W / 2 - 0.1), PIER_Y - 0.19, z, 0.3, 0.05, 0.3, "#3a2f23");
  }
  // rails on both sides, a gap by the ladder and none at the very end
  b.frame(0, 0, 0, Math.PI / 2, () => {
    for (const s of [-1, 1]) railing(b, -L / 2 + 0.5, L / 2 - 0.3, s * (W / 2 - 0.12), PIER_Y, 0.95, "#a9a393", s > 0 ? [[-3.2, -1.8]] : [], 0.45);
  });
  // the end: a cross-rail with an opening in the middle
  railing(b, -W / 2 + 0.1, W / 2 - 0.1, L / 2 - 0.2, PIER_Y, 0.95, "#a9a393", [[-0.7, 0.7]], 0.45);
  // lamps
  for (const [i, z] of [-8, -2, 4, 10].entries()) {
    const sx = i % 2 ? 1 : -1;
    const x = sx * (W / 2 - 0.25);
    b.cyl(x, PIER_Y, z, 0.07, 0.05, 3.1, 6, IRON);
    b.box(x - sx * 0.2, PIER_Y + 3.05, z, 0.5, 0.06, 0.06, IRON);
    glowAt(c, x - sx * 0.4, PIER_Y + 2.92, z, 0.3, 0.3, 0.3, "#ffe2b0");
  }
  // moorings: iron posts and ropes that hang from them into the water, tied to nothing
  for (const m of mooringSpots(L)) {
    b.cyl(m.x, PIER_Y, m.z, 0.13, 0.1, 0.38, 7, "#2b2d31");
    b.box(m.x + m.side * 0.14, PIER_Y - 0.9, m.z, 0.04, 1.4, 0.04, "#b9a98a");
    b.box(m.x + m.side * 0.14, PIER_Y - 1.7, m.z, 0.06, 0.2, 0.06, "#9a8c70");
  }
  // a ladder down the east side
  for (const dz of [-0.25, 0.25]) b.box(W / 2 + 0.02, -1.6, -2.5 + dz, 0.05, 2.15, 0.05, "#7d8590");
  for (let i = 0; i < 5; i++) b.box(W / 2 + 0.02, -1.35 + i * 0.4, -2.5, 0.05, 0.05, 0.5, "#7d8590");
  // a bench at the end, looking out to sea, and a life ring on the rail
  bench(b, 0, L / 2 - 1.1, 0, TIMBER);
  b.box(-W / 2 + 0.14, PIER_Y + 0.35, -4.6, 0.06, 0.55, 0.55, "#c0392b");
  b.box(-W / 2 + 0.17, PIER_Y + 0.35, -4.6, 0.03, 0.18, 0.56, "#f4efe4");
  // the notice at the root of the pier: the timetable, faded to the colour of the board
  const bx = -W / 2 - 0.45;
  const bz = z0 + 1.0;
  b.frame(bx, 0, bz, Math.PI / 2, () => {
    for (const sx of [-0.75, 0.75]) b.box(sx, 0, 0, 0.12, 2.3, 0.12, "#4a3d2e");
    b.box(0, 1.0, 0.06, 1.9, 1.15, 0.08, "#6b6254");
    b.box(0, 1.1, 0.12, 1.55, 0.9, 0.03, "#a39d8d");
    lettering(c, 0, 1.85, 0.14, 1.3, 0.1, "#9a9484");
    for (let i = 0; i < 4; i++) lettering(c, 0, 1.55 - i * 0.2, 0.14, 1.1 - (i % 2) * 0.3, 0.07, "#9a9484");
    b.box(0.2, 0.5, 0.15, 1.2, 0.1, 0.02, "#8a8474");
  });
  // fishing tackle: a crate, a pail, a coil of rope
  b.box(1.6, PIER_Y, 5.5, 0.7, 0.45, 0.5, "#8a6a42");
  b.cyl(1.9, PIER_Y, 6.4, 0.2, 0.17, 0.35, 8, "#2f5a6f");
  b.annulus(-1.7, PIER_Y + 0.05, 5.2, 0.12, 0.34, 10, "#b9a98a");
}

// ---------------------------------------------------------------------------------------------------------------------
// the beach

const UMBRELLA = ["#e0566b", "#2f7ea0", "#f2c14e", "#3f9a6b", "#e8a85d", "#8a5ac8"];
const HUTS = ["#e8c6c0", "#a8d0d8", "#f0dca0", "#c0d8b0", "#d8b8d8"];

function beach(c: Ctx, f: Batch, p: TownPlace) {
  const b = c.b;
  const hw = p.w / 2;
  const hd = p.d / 2;
  // a row of beach huts along the landward edge, shut up for the season
  for (let i = 0; i < 5; i++) {
    const x = -hw + 4 + i * 6.3;
    const col = HUTS[i % HUTS.length];
    b.box(x, 0.35, -hd - 0.4, 2.1, 2.2, 1.9, col);
    b.box(x, 0.15, -hd - 0.4, 2.3, 0.3, 2.1, "#8a7a62");
    b.gable(x, 2.55, -hd - 0.4, 2.1, 1.9, 0.6, shade(col, 0.72), col, 0.2, 0.18);
    b.box(x - 0.35, 0.35, -hd + 0.57, 0.7, 1.7, 0.06, shade(col, 0.6));
    b.box(x + 0.5, 1.4, -hd + 0.58, 0.5, 0.5, 0.04, shade(col, 0.55));
    b.ball(x - 0.12, 1.05, -hd + 0.62, 0.05, 0.05, 0.05, "#d9b45a");
    b.box(x, 0.0, -hd + 1.05, 0.5, 0.06, 0.4, "#6b6254");
    // a padlock on a hasp
    b.box(x - 0.12, 0.95, -hd + 0.62, 0.1, 0.12, 0.05, IRON);
  }
  // umbrellas, towels and what people leave on a beach
  for (let i = 0; i < 7; i++) {
    const x = -hw + 3 + c.r() * (p.w - 7);
    const z = -hd + 3 + c.r() * (p.d - 5);
    const col = UMBRELLA[i % UMBRELLA.length];
    b.cyl(x, 0, z, 0.04, 0.03, 2.0, 5, "#e8e4da");
    b.cyl(x, 1.7, z, 1.25, 0.12, 0.45, 8, col);
    b.cyl(x, 1.7, z, 1.28, 1.25, 0.06, 8, "#f4efe4");
    b.ball(x, 2.16, z, 0.07, 0.07, 0.07, "#f4efe4");
    const tw = 1.9;
    const th = 0.85;
    const a = c.r() * 0.8 - 0.4;
    const tx = x + 0.4;
    const tz = z + 1.5;
    f.floor([tx - tw / 2, tz - th / 2 + a * 0.4], [tx + tw / 2, tz - th / 2 - a * 0.4], [tx + tw / 2, tz + th / 2 - a * 0.4], [tx - tw / 2, tz + th / 2 + a * 0.4], 0.07, col);
    f.floor([tx - tw / 2 + 0.3, tz - th / 2 + a * 0.4], [tx - tw / 2 + 0.45, tz - th / 2 + a * 0.4], [tx - tw / 2 + 0.45, tz + th / 2 + a * 0.4], [tx - tw / 2 + 0.3, tz + th / 2 + a * 0.4], 0.075, "#f4efe4");
  }
  // lifeguard chair
  const lx = hw - 5;
  const lz = 0;
  for (const sx of [-0.6, 0.6]) for (const sz of [-0.5, 0.5]) b.box(lx + sx, 0, lz + sz, 0.1, 2.0, 0.1, "#e8e4da");
  b.box(lx, 1.8, lz, 1.5, 0.1, 1.3, "#c0392b");
  b.box(lx, 1.9, lz - 0.6, 1.5, 0.9, 0.08, "#e8e4da");
  for (let i = 0; i < 4; i++) b.box(lx, 0.25 + i * 0.45, lz + 0.8, 0.8, 0.05, 0.3, "#e8e4da");
  b.frustum(lx, 3.0, lz, 1.0, 0.9, 0.35, 0.1, 0.1, "#c0392b");
  b.box(lx, 2.2, lz - 0.55, 0.06, 0.8, 0.06, "#c9c9c4");
  flagpole(b, lx + 0.9, 1.9, lz - 0.55, 1.6, "#c0392b");
  // a volleyball net
  const nx = -hw + 10;
  for (const sx of [-2.2, 2.2]) b.box(nx + sx, 0, 0, 0.1, 2.4, 0.1, "#8a6a42");
  b.box(nx, 2.1, 0, 4.4, 0.1, 0.05, "#f4efe4");
  for (let i = 0; i < 17; i++) b.box(nx - 2.0 + i * 0.25, 1.3, 0, 0.03, 0.8, 0.03, "#d8d4c8");
  b.box(nx, 1.28, 0, 4.4, 0.03, 0.03, "#d8d4c8");
  // a sandcastle somebody built and the tide has not taken
  const cx = -3;
  const cz = hd - 1.5;
  b.frustum(cx, 0, cz, 0.9, 0.9, 0.45, 0.7, 0.7, "#d8c28a");
  for (const [dx, dz] of [[-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7]]) {
    b.frustum(cx + dx, 0, cz + dz, 0.26, 0.26, 0.85, 0.2, 0.2, "#d4bc80");
    b.frustum(cx + dx, 0.85, cz + dz, 0.2, 0.2, 0.12, 0.0, 0.0, "#d4bc80");
  }
  b.box(cx, 0.4, cz, 0.04, 0.6, 0.04, "#8a6a42");
  cloth(b, cx + 0.02, 0.8, cz, 0.3, 0.2, "#e0566b");
  // driftwood, a pail, a forgotten flip-flop
  b.frame(hw - 9, 0, hd - 1.2, 0.5, () => b.box(0, 0.05, 0, 2.4, 0.22, 0.28, "#9a8a70"));
  b.cyl(cx + 2.4, 0, cz + 0.2, 0.2, 0.16, 0.3, 8, "#e0566b");
  f.floor([cx + 3.4, cz - 0.3], [cx + 3.7, cz - 0.3], [cx + 3.7, cz + 0.3], [cx + 3.4, cz + 0.3], 0.07, "#3f9aa0");
  // a wooden stair from the promenade, with a handrail
  for (let i = 0; i < 4; i++) b.box(-hw + 1.0, 0, -hd - 1.2 + i * 0.55, 1.8, 0.1 + 0.0 * i, 0.5, "#8a7a62");
}

// ---------------------------------------------------------------------------------------------------------------------
// the park

function park(c: Ctx, f: Batch, p: TownPlace) {
  const b = c.b;
  const hw = p.w / 2;
  const hd = p.d / 2;
  f.floor([-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd], 0.05, "#5f9a52");
  // a path wandering in from the street
  const route: [number, number][] = [[0, hd + 1.2], [0, hd - 1.5], [-1.6, 2.2], [1.4, -0.4], [0.2, -2.6], [-2.2, -4.4], [-2.4, -hd - 0.6]];
  f.ribbon(route, 0.55, 0.075, "#cfc3a6");
  // the pond with a stone edge and two ducks
  const px = 3.2;
  const pz = -2.4;
  f.disc(px, 0.07, pz, 2.1, 14, "#5aa6bd", 1.6);
  f.annulus(px, 0.085, pz, 2.0, 2.35, 14, "#a9a393");
  for (const [dx, dz, col] of [[-0.5, 0.2, "#f4efe4"], [0.7, -0.3, "#8a6a42"]] as const) {
    b.ball(px + dx, 0.2, pz + dz, 0.2, 0.14, 0.28, col);
    b.ball(px + dx, 0.38, pz + dz + 0.16, 0.09, 0.09, 0.09, col === "#8a6a42" ? "#2f6f4f" : col);
    b.box(px + dx, 0.34, pz + dz + 0.28, 0.07, 0.04, 0.1, "#e0a412");
  }
  // lanterns along the path
  for (const [x, z] of [[-1.3, hd - 0.8], [1.3, hd - 0.8], [-1.4, 0.2], [1.8, -1.6], [-2.6, -3.2]] as const) {
    b.cyl(x, 0, z, 0.07, 0.05, 2.6, 6, IRON);
    b.box(x, 2.55, z, 0.34, 0.06, 0.34, IRON);
    glowAt(c, x, 2.78, z, 0.26, 0.34, 0.26, "#ffd9a0");
    b.frustum(x, 2.95, z, 0.24, 0.24, 0.16, 0.04, 0.04, IRON);
  }
  // benches facing the path
  bench(b, -2.4, 1.6, Math.PI / 2, TIMBER);
  bench(b, 2.6, 0.6, -Math.PI / 2, TIMBER);
  bench(b, px, pz + 3.0, Math.PI, TIMBER);
  // flower beds, in a ring of stone
  for (const [bx, bz] of [[-4.0, 3.6], [4.2, 3.4]] as const) {
    f.disc(bx, 0.07, bz, 1.2, 10, "#4a3a2a");
    f.annulus(bx, 0.085, bz, 1.15, 1.35, 10, "#a9a393");
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2 + c.r();
      const r = c.r() * 0.9;
      b.ball(bx + Math.cos(a) * r, 0.28, bz + Math.sin(a) * r, 0.2, 0.2, 0.2, pick(c, ["#e0566b", "#f2c14e", "#b57edc", "#f08a5d", "#f4efe4"]), c.r() * 3);
    }
  }
  // a play area in the back corner: swings, a slide, a sandpit
  const sx = -hw + 2.6;
  const sz = -hd + 2.0;
  for (const dx of [-1.3, 1.3]) {
    b.box(sx + dx, 0, sz - 0.5, 0.08, 2.1, 0.08, "#c0392b");
    b.box(sx + dx, 0, sz + 0.5, 0.08, 2.1, 0.08, "#c0392b");
  }
  b.box(sx, 2.0, sz, 2.7, 0.08, 0.08, "#c0392b");
  for (const dx of [-0.5, 0.5]) {
    b.box(sx + dx - 0.25, 0.55, sz, 0.02, 1.45, 0.02, "#6b6b6b");
    b.box(sx + dx + 0.25, 0.55, sz, 0.02, 1.45, 0.02, "#6b6b6b");
    b.box(sx + dx, 0.5, sz, 0.55, 0.05, 0.25, "#2f4f6f");
  }
  const tx = hw - 2.4;
  const tz = -hd + 2.0;
  b.box(tx, 0, tz, 1.0, 1.5, 1.0, "#e0a412", { top: "#c9921a" });
  b.quad([tx - 0.4, 1.5, tz + 0.5], [tx + 0.4, 1.5, tz + 0.5], [tx + 0.4, 0.1, tz + 2.3], [tx - 0.4, 0.1, tz + 2.3], "#c0392b", 1);
  for (let i = 0; i < 5; i++) b.box(tx + 0.55, 0.2 + i * 0.3, tz - 0.2, 0.05, 0.05, 0.4, "#e8e4da");
  const bx = 0.6;
  const bz = -hd + 1.6;
  b.box(bx, 0, bz, 2.0, 0.22, 2.0, "#8a6a42");
  f.floor([bx - 0.85, bz - 0.85], [bx + 0.85, bz - 0.85], [bx + 0.85, bz + 0.85], [bx - 0.85, bz + 0.85], 0.2, "#e0cc98");
  // a low iron rail round the lot with the entrance left open
  railing(b, -hw, hw, hd, 0, 0.65, IRON, [[-1.2, 1.2]], 0.5);
  railing(b, -hw, hw, -hd, 0, 0.65, IRON, [], 0.5);
  b.frame(0, 0, 0, Math.PI / 2, () => {
    railing(b, -hd, hd, hw, 0, 0.65, IRON, [], 0.5);
    railing(b, -hd, hd, -hw, 0, 0.65, IRON, [], 0.5);
  });
  // a litter bin by the gate and a drinking fountain
  b.cyl(1.8, 0, hd - 0.9, 0.22, 0.2, 0.75, 8, "#3f5a46");
  b.box(-1.9, 0, hd - 0.9, 0.3, 0.9, 0.3, "#9d968a");
  b.box(-1.9, 0.9, hd - 0.8, 0.2, 0.06, 0.2, "#7d8590");
}

// ---------------------------------------------------------------------------------------------------------------------
// the football pitch

function pitch(c: Ctx, f: Batch, p: TownPlace) {
  const b = c.b;
  const hw = p.w / 2;
  const hd = p.d / 2;
  // mown stripes
  const n = 8;
  for (let i = 0; i < n; i++) {
    const x0 = -hw + (p.w * i) / n;
    const x1 = -hw + (p.w * (i + 1)) / n;
    f.floor([x0, -hd], [x1, -hd], [x1, hd], [x0, hd], 0.05, i % 2 ? "#3f8f45" : "#479a4d");
  }
  const line = (x0: number, z0: number, x1: number, z1: number) => {
    const w = 0.09;
    if (Math.abs(x1 - x0) >= Math.abs(z1 - z0)) f.floor([x0, z0 - w], [x1, z0 - w], [x1, z1 + w], [x0, z1 + w], 0.075, "#f4efe4");
    else f.floor([x0 - w, z0], [x1 + w, z0], [x1 + w, z1], [x0 - w, z1], 0.075, "#f4efe4");
  };
  const ix = hw - 0.5;
  const iz = hd - 0.5;
  line(-ix, -iz, ix, -iz);
  line(-ix, iz, ix, iz);
  line(-ix, -iz, -ix, iz);
  line(ix, -iz, ix, iz);
  line(0, -iz, 0, iz);
  f.annulus(0, 0.075, 0, 1.5, 1.6, 16, "#f4efe4");
  f.disc(0, 0.078, 0, 0.1, 6, "#f4efe4");
  for (const s of [-1, 1]) {
    line(s * ix, -2.3, s * (ix - 2.2), -2.3);
    line(s * ix, 2.3, s * (ix - 2.2), 2.3);
    line(s * (ix - 2.2), -2.3, s * (ix - 2.2), 2.3);
    // the goal: two posts, a crossbar, a frame of netting poles behind
    b.box(s * ix, 0, -1.2, 0.1, 2.1, 0.1, "#f4efe4");
    b.box(s * ix, 0, 1.2, 0.1, 2.1, 0.1, "#f4efe4");
    b.box(s * ix, 2.0, 0, 0.1, 0.1, 2.5, "#f4efe4");
    for (const z of [-1.2, 1.2]) b.box(s * (ix + 0.9), 0, z, 0.05, 1.5, 0.05, "#c9c9c4");
    b.box(s * (ix + 0.9), 1.45, 0, 0.05, 0.05, 2.5, "#c9c9c4");
  }
  b.ball(0, 0.18, 0, 0.17, 0.17, 0.17, "#f4efe4");
  // a perimeter fence
  railing(b, -hw - 0.3, hw + 0.3, hd + 0.4, 0, 0.9, "#7d8590", [[-1.0, 1.0]], 0.6);
  b.frame(0, 0, 0, Math.PI / 2, () => {
    railing(b, -hd - 0.4, hd + 0.4, hw + 0.3, 0, 0.9, "#7d8590", [], 0.6);
    railing(b, -hd - 0.4, hd + 0.4, -hw - 0.3, 0, 0.9, "#7d8590", [], 0.6);
  });
  // the stand behind the far touchline: three tiers of seats and a roof
  const sz = -hd - 1.2;
  for (let t = 0; t < 3; t++) {
    b.box(0, 0, sz - t * 0.8, p.w * 0.8, 0.4 + t * 0.4, 0.8, "#8d8d86", { top: t % 2 ? "#3f6f9a" : "#d9a02b" });
  }
  for (const s of [-1, 1]) b.box(s * p.w * 0.38, 0.4, sz - 1.2, 0.12, 2.8, 0.12, "#7d8590");
  b.quad([-p.w * 0.42, 3.2, sz - 2.2], [p.w * 0.42, 3.2, sz - 2.2], [p.w * 0.42, 2.7, sz + 0.6], [-p.w * 0.42, 2.7, sz + 0.6], "#e8e4da", 1);
  // floodlights on tall poles at the corners
  for (const [x, z] of [[-hw - 0.8, -hd - 0.8], [hw + 0.8, -hd - 0.8], [-hw - 0.8, hd + 0.8], [hw + 0.8, hd + 0.8]] as const) {
    b.cyl(x, 0, z, 0.14, 0.09, 7.5, 6, "#7d8590");
    b.box(x, 7.4, z, 1.2, 0.7, 0.2, "#2b2d31");
    glowAt(c, x, 7.4, z + (z > 0 ? 0.12 : -0.12), 1.0, 0.5, 0.06, "#fff3d0");
  }
  // dugouts
  b.box(-3, 0, hd + 1.2, 2.4, 1.1, 0.9, "#4f6d9a", { top: "#3f5a7a" });
  b.box(3, 0, hd + 1.2, 2.4, 1.1, 0.9, "#4f6d9a", { top: "#3f5a7a" });
}

// ---------------------------------------------------------------------------------------------------------------------
// the market gardens

function gardens(c: Ctx, f: Batch, p: TownPlace) {
  const b = c.b;
  const hw = p.w / 2;
  const hd = p.d / 2;
  f.floor([-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd], 0.05, "#6a5a3a");
  const crops = [["#4f8a3a", "#5a9a3f"], ["#8ab84a", "#7aa83f"], ["#3f7a3a", "#4a8a45"], ["#c0643a", "#d9803a"]];
  for (let i = 0; i < 6; i++) {
    const x = -hw + 1.6 + i * 1.8;
    if (i === 3) continue;
    b.box(x, 0, 0.6, 1.0, 0.28, p.d - 4, "#4a3a2a", { top: "#3d2f21" });
    const k = crops[i % crops.length];
    const m = Math.floor((p.d - 5) / 0.6);
    for (let j = 0; j < m; j++) b.ball(x, 0.52, 0.6 - (p.d - 4) / 2 + 0.4 + j * 0.6, 0.3, 0.26, 0.3, k[j % 2], c.r() * 3);
  }
  // a polytunnel: a long arch of pale plastic
  const tx = -hw + 1.6 + 3 * 1.8;
  const segs = 8;
  const L = p.d - 4;
  const R = 0.85;
  for (let i = 0; i < segs; i++) {
    const a0 = Math.PI * (i / segs);
    const a1 = Math.PI * ((i + 1) / segs);
    b.quad([tx + Math.cos(a0) * R, Math.sin(a0) * 1.15, 0.6 + L / 2], [tx + Math.cos(a1) * R, Math.sin(a1) * 1.15, 0.6 + L / 2], [tx + Math.cos(a1) * R, Math.sin(a1) * 1.15, 0.6 - L / 2], [tx + Math.cos(a0) * R, Math.sin(a0) * 1.15, 0.6 - L / 2], "#e8efe6", 1);
    b.quad([tx + Math.cos(a0) * R, Math.sin(a0) * 1.15, 0.6 + L / 2], [tx + Math.cos(a0) * R, Math.sin(a0) * 1.15, 0.6 - L / 2], [tx + Math.cos(a1) * R, Math.sin(a1) * 1.15, 0.6 - L / 2], [tx + Math.cos(a1) * R, Math.sin(a1) * 1.15, 0.6 + L / 2], "#c9d6c8", 1);
  }
  // a shed, a water tank, a compost heap, a wheelbarrow and a scarecrow
  b.box(hw - 2.0, 0, -hd + 1.6, 2.6, 2.1, 2.0, "#8a6a4a");
  b.gable(hw - 2.0, 2.1, -hd + 1.6, 2.6, 2.0, 0.6, "#4a4a46", "#7a5a3a", 0.2, 0.2);
  b.box(hw - 2.0, 0, -hd + 2.62, 0.8, 1.7, 0.05, "#6b4a2a");
  b.cyl(hw - 4.2, 0, -hd + 1.3, 0.7, 0.7, 1.3, 9, "#2f5a6f");
  b.ball(-hw + 1.4, 0.35, -hd + 1.4, 0.9, 0.45, 0.8, "#4a3a28", 0.4);
  b.frame(-hw + 4, 0, hd - 1.0, 0.3, () => {
    b.box(0, 0.35, 0, 0.6, 0.25, 0.9, "#3f6b9a");
    b.ball(0, 0.18, 0.5, 0.05, 0.18, 0.18, "#1d1d20");
    b.box(0, 0.5, -0.7, 0.5, 0.05, 0.6, "#8a6a42");
  });
  b.box(hw - 1.2, 0, hd - 1.4, 0.06, 1.7, 0.06, "#6b4a2a");
  b.box(hw - 1.2, 1.15, hd - 1.4, 1.0, 0.06, 0.06, "#6b4a2a");
  b.box(hw - 1.2, 0.7, hd - 1.4, 0.45, 0.6, 0.2, "#4f6d9a");
  b.ball(hw - 1.2, 1.85, hd - 1.4, 0.2, 0.22, 0.2, "#d9b46a");
  b.frustum(hw - 1.2, 1.98, hd - 1.4, 0.34, 0.34, 0.2, 0.12, 0.12, "#6b4a2a");
  // sunflowers along the fence
  for (let i = 0; i < 7; i++) {
    const x = -hw + 1.2 + i * 2.1;
    b.box(x, 0, hd - 0.4, 0.05, 1.9 + (i % 3) * 0.2, 0.05, "#4f7a3a");
    b.ball(x, 2.05 + (i % 3) * 0.2, hd - 0.4, 0.3, 0.3, 0.08, "#f2c14e");
    b.ball(x, 2.05 + (i % 3) * 0.2, hd - 0.36, 0.13, 0.13, 0.06, "#5a3a1a");
  }
  pickets(b, -hw, hw, hd + 0.2, 0.9, "#8a7a5a", [[-1, 1]]);
  b.box(2.6, 0, hd + 0.2, 0.08, 1.4, 0.08, "#6b4a2a");
  b.box(2.6, 1.0, hd + 0.2, 1.4, 0.4, 0.05, "#e8e4da");
  lettering(c, 2.6, 1.3, hd + 0.25, 1.1, 0.07, "#4b4b4b");
}

// ---------------------------------------------------------------------------------------------------------------------
// the market

function market(c: Ctx, p: TownPlace) {
  const b = c.b;
  const hw = p.w / 2;
  const hd = p.d / 2;
  const accent = p.color;
  const goods = [["#c0392b", "#d9503a"], ["#e8a85d", "#f0a030"], ["#6aa84a", "#4f8a3a"], ["#f2c14e", "#e0b030"], ["#8a5ac8", "#a070d8"]];
  const cols = 3;
  const rows = 2;
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < cols; k++) {
      const x = -hw + 2.2 + k * ((p.w - 3.2) / (cols - 1));
      const z = -hd + 1.7 + r * 4.6;
      const c1 = (r + k) % 2 ? accent : "#f4efe4";
      const c2 = (r + k) % 2 ? "#f4efe4" : accent;
      for (const sx of [-1.2, 1.2]) {
        b.box(x + sx, 0, z - 0.8, 0.08, 2.5, 0.08, "#6b5a40");
        b.box(x + sx, 0, z + 0.8, 0.08, 2.1, 0.08, "#6b5a40");
      }
      awning(b, x, 2.55, z - 0.9, 2.8, 1.8, 0.45, c1, c2, 6);
      b.box(x, 0, z + 0.5, 2.4, 0.85, 0.8, "#8a6a42", { top: "#a9895a" });
      const g = goods[(r * cols + k) % goods.length];
      for (let i = 0; i < 6; i++) b.ball(x - 0.95 + i * 0.38, 1.0, z + 0.4 + (i % 2) * 0.22, 0.17, 0.15, 0.17, g[i % 2], c.r() * 3);
      b.box(x + 0.5, 0, z - 0.2, 0.7, 0.45, 0.5, "#9a7a4a");
      for (let i = 0; i < 3; i++) b.ball(x + 0.35 + i * 0.18, 0.55, z - 0.2, 0.12, 0.1, 0.12, g[(i + 1) % 2], c.r() * 3);
      // a hanging lantern at each stall
      b.box(x, 2.1, z - 0.2, 0.02, 0.4, 0.02, IRON);
      glowAt(c, x, 2.0, z - 0.2, 0.2, 0.26, 0.2, "#ffd9a0");
      // price board
      b.box(x - 1.0, 0.9, z + 0.96, 0.5, 0.34, 0.04, "#2b3340");
      lettering(c, x - 1.0, 1.1, z + 0.99, 0.4, 0.05, "#e8e4da");
    }
  }
  // sacks and crates in the aisle, a handcart, a pump
  for (let i = 0; i < 3; i++) b.ball(-hw + 1.0 + i * 0.6, 0.35, hd - 0.9, 0.34, 0.36, 0.3, "#c9b58f", c.r() * 3);
  b.box(hw - 1.4, 0, hd - 1.0, 0.8, 0.5, 0.6, "#9a7a4a");
  b.box(hw - 1.4, 0.5, hd - 1.0, 0.8, 0.5, 0.6, "#8a6a42");
  b.frame(hw - 3.4, 0, hd - 0.9, 0.4, () => {
    b.box(0, 0.45, 0, 1.2, 0.2, 0.7, "#6b5a40");
    b.ball(-0.5, 0.3, 0.38, 0.3, 0.3, 0.05, "#1d1d20");
    b.ball(-0.5, 0.3, -0.38, 0.3, 0.3, 0.05, "#1d1d20");
    b.box(0.8, 0.5, 0, 0.7, 0.05, 0.05, "#6b5a40");
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// the taco truck

function truck(c: Ctx, p: TownPlace) {
  const b = c.b;
  const colour = p.color;
  const w = p.w;
  const d = p.d;
  // the cab at the left end, the box behind it
  b.box(-w / 2 + 0.85, 0.45, 0, 1.7, 1.5, d - 0.2, shade("#e8e4da", 0.95));
  b.box(-w / 2 + 0.9, 1.35, 0, 1.2, 0.7, d - 0.15, "#2b3340");
  b.box(-w / 2 + 0.85, 1.95, 0, 1.7, 0.1, d - 0.2, "#d9d6cf");
  // the box is HOLLOW: a real serving hatch in the street-side wall, and a kitchen behind it where the cook stands
  const x0 = 0.85 - (w - 1.7) / 2;
  const x1 = 0.85 + (w - 1.7) / 2;
  const ox0 = TRUCK.hatchX - TRUCK.hatchHalf;
  const ox1 = TRUCK.hatchX + TRUCK.hatchHalf;
  const t = 0.12;
  const cream = "#e6d3a8";
  const fz = d / 2 - t / 2;
  b.box((x0 + ox0) / 2, 0.5, fz, ox0 - x0, 2.35, t, colour);
  b.box((ox1 + x1) / 2, 0.5, fz, x1 - ox1, 2.35, t, colour);
  b.box(TRUCK.hatchX, 0.5, fz, ox1 - ox0, TRUCK.sillY - 0.5, t, colour);
  b.box(TRUCK.hatchX, TRUCK.headY, fz, ox1 - ox0, 2.85 - TRUCK.headY, t, colour);
  b.box(0.85, 0.5, -d / 2 + t / 2, w - 1.7, 2.35, t, colour);
  b.box(x0 + t / 2, 0.5, 0, t, 2.35, d - 2 * t, colour);
  b.box(x1 - t / 2, 0.5, 0, t, 2.35, d - 2 * t, colour);
  // inside: cream panels, a floor, a ceiling
  b.box(0.85, TRUCK.floor, -d / 2 + t + 0.02, w - 1.7 - 2 * t, 2.1, 0.04, cream);
  b.box(x0 + t + 0.02, TRUCK.floor, 0, 0.04, 2.1, d - 2 * t - 0.1, shade(cream, 0.9));
  b.box(x1 - t - 0.02, TRUCK.floor, 0, 0.04, 2.1, d - 2 * t - 0.1, shade(cream, 0.9));
  b.box(0.85, TRUCK.floor - 0.02, 0, w - 1.7 - 2 * t, 0.04, d - 2 * t, "#8a7a62");
  b.box(0.85, 2.7, 0, w - 1.7 - 2 * t, 0.12, d - 2 * t, shade(colour, 0.9), { bottom: true });
  b.box(TRUCK.hatchX - 0.9, TRUCK.floor + 0.5, -0.5, 0.9, 0.5, 0.5, "#8a8a86");
  glowAt(c, TRUCK.hatchX, 2.55, TRUCK.cookZ, 0.5, 0.05, 0.3, "#ffe2b0");
  b.box(0.85, 2.85, 0, w - 1.7, 0.1, d + 0.1, shade(colour, 0.8));
  b.box(0, 0.35, 0, w, 0.25, d - 0.1, "#3a3a3d");
  for (const sx of [-w / 2 + 0.95, w / 2 - 0.9]) for (const sz of [-d / 2 + 0.05, d / 2 - 0.05]) b.ball(sx, 0.42, sz, 0.42, 0.42, 0.13, "#1d1d20");
  // the serving hatch on the street side, with an awning, a shelf and a menu board
  const hx = 0.9;
  const hz = d / 2;
  // the frame round the opening
  b.box(ox0 - 0.04, TRUCK.sillY, hz + 0.02, 0.08, TRUCK.headY - TRUCK.sillY, 0.06, "#1d1d20");
  b.box(ox1 + 0.04, TRUCK.sillY, hz + 0.02, 0.08, TRUCK.headY - TRUCK.sillY, 0.06, "#1d1d20");
  b.box(TRUCK.hatchX, TRUCK.headY, hz + 0.02, ox1 - ox0 + 0.16, 0.08, 0.06, "#1d1d20");
  awning(b, hx, 2.78, hz, 2.3, 0.9, 0.3, "#c0392b", "#f4efe4", 6);
  b.box(hx, 1.12, hz + 0.35, 2.1, 0.07, 0.6, "#8a8a86");
  b.box(hx + 1.35, 1.0, hz + 0.02, 0.5, 0.9, 0.04, "#2b3340");
  lettering(c, hx + 1.35, 1.4, hz + 0.05, 0.4, 0.05, "#e8e4da");
  lettering(c, hx + 1.35, 1.2, hz + 0.05, 0.35, 0.05, "#e8e4da");
  lettering(c, hx + 1.35, 1.0, hz + 0.05, 0.38, 0.05, "#e8e4da");
  // the sign on the roof, which stays lit
  b.box(hx, 2.95, 0, 0.06, 0.5, 0.06, IRON);
  b.box(hx, 3.4, 0, 2.2, 0.7, 0.12, "#2b2d31");
  neon(c, hx, 3.75, hz - 0.28 + 0.1, 1.9, 0.2, "#ffb020");
  neon(c, hx, 3.5, hz - 0.28 + 0.1, 1.4, 0.12, "#ff5a3a");
  // string lights along the front, a gas bottle, a vent
  for (let i = 0; i < 8; i++) glowAt(c, -0.4 + i * 0.4, 2.45 - Math.sin((i / 7) * Math.PI) * -0.0, hz + 1.0, 0.1, 0.1, 0.1, "#ffe2b0");
  b.cyl(w / 2 - 0.35, 0.5, -d / 2 - 0.2, 0.17, 0.17, 0.7, 8, "#7d8590");
  b.box(1.9, 2.9, -0.4, 0.5, 0.35, 0.5, "#9a9a96");
  // two stools and a folding table at the hatch
  b.box(hx - 0.2, 0, hz + 1.6, 0.9, 0.7, 0.6, "#d9d6cf", { top: "#e8a85d" });
  for (const dx of [-0.9, 0.5]) {
    b.cyl(hx + dx, 0, hz + 2.4, 0.18, 0.18, 0.05, 8, "#2f4f6f");
    b.cyl(hx + dx, 0.05, hz + 2.4, 0.04, 0.04, 0.5, 5, IRON);
    b.cyl(hx + dx, 0.55, hz + 2.4, 0.2, 0.2, 0.06, 8, "#c0392b");
  }
}

// ---------------------------------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------------------------------
// the cemetery

/**
 * A walled burying ground. The stones themselves are NOT drawn here (they come and go with the town's deaths: see graves.ts); this is the
 * place they stand in: grass, a gravelled path from the gate, a low iron fence, gate pillars with a lantern, yews, a bench and a plain obelisk.
 * The rows start at the back wall (lz -d/2 + 2.6, 2.6 apart), so the strip at the front is left for the path, the bench and the obelisk.
 */
function cemetery(c: Ctx, f: Batch, p: TownPlace) {
  const b = c.b;
  const hw = p.w / 2;
  const hd = p.d / 2;
  f.floor([-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd], 0.05, "#58774f");
  // the gravel path from the gate up the middle, and a cross path behind the front strip
  f.ribbon([[0, hd + 1.2], [0, hd - 1], [0, 1.2]], 0.7, 0.075, "#b9ad92");
  f.ribbon([[-hw + 1.4, 3.6], [hw - 1.4, 3.6]], 0.45, 0.075, "#b9ad92");
  f.disc(0, 0.08, 3.6, 1.5, 12, "#b9ad92");
  // a plain obelisk where the paths meet
  b.box(0, 0, 3.6, 1.2, 0.35, 1.2, STONE);
  b.box(0, 0.35, 3.6, 0.9, 0.3, 0.9, "#a9a393");
  b.frustum(0, 0.65, 3.6, 0.32, 0.32, 2.5, 0.12, 0.12, "#cfc9ba");
  b.frustum(0, 3.15, 3.6, 0.12, 0.12, 0.35, 0, 0, "#cfc9ba");
  // the fence, with the gate open
  railing(b, -hw, hw, hd, 0, 0.95, IRON, [[-1.1, 1.1]], 0.42);
  railing(b, -hw, hw, -hd, 0, 0.95, IRON, [], 0.42);
  b.frame(0, 0, 0, Math.PI / 2, () => {
    railing(b, -hd, hd, hw, 0, 0.95, IRON, [], 0.42);
    railing(b, -hd, hd, -hw, 0, 0.95, IRON, [], 0.42);
  });
  // gate pillars, each with a stone cap, and a lantern that lights at night
  for (const s of [-1, 1]) {
    b.box(s * 1.35, 0, hd, 0.5, 2.0, 0.5, STONE);
    b.box(s * 1.35, 2.0, hd, 0.64, 0.14, 0.64, "#a9a393");
    b.frustum(s * 1.35, 2.14, hd, 0.26, 0.26, 0.28, 0.04, 0.04, STONE);
    glowAt(c, s * 1.35, 1.55, hd + 0.28, 0.16, 0.26, 0.04, "#ffd9a0");
  }
  b.box(0, 2.1, hd, 2.7, 0.07, 0.07, IRON);
  // yews at the corners and by the path: dark, narrow, old
  for (const [x, z] of [[-hw + 1.2, hd - 1.2], [hw - 1.2, hd - 1.2], [-hw + 1.2, 4.6], [hw - 1.2, 4.6], [-4.6, hd - 1.6], [4.6, hd - 1.6]] as const) {
    b.cyl(x, 0, z, 0.2, 0.15, 1.2, 6, "#4a3a2a");
    b.ball(x, 2.6, z, 0.85, 1.9, 0.85, "#264a32", c.r() * 3);
  }
  // a bench facing the path and a litter bin
  bench(b, -3.0, 7.2, Math.PI / 2, TIMBER);
  b.cyl(2.6, 0, hd - 1.0, 0.22, 0.2, 0.75, 8, "#3f5a46");
}

export function drawOpenPlace(c: Ctx, flat: Batch, p: TownPlace) {
  switch (p.shape) {
    case "pier":
      return pier(c, p);
    case "beach":
      return beach(c, flat, p);
    case "park":
      return park(c, flat, p);
    case "field":
      return p.id === "gardens" ? gardens(c, flat, p) : pitch(c, flat, p);
    case "market":
      return market(c, p);
    case "truck":
      return truck(c, p);
    case "yard":
      return cemetery(c, flat, p);
  }
}

export { BRICK, STONE };
