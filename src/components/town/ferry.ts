import * as THREE from "three";
import { Batch, rng, shade, type Col } from "./batch";
import { glowMesh } from "./buildings";
import { IRON, STONE, TIMBER, bench, pickets, type GlowRec } from "./facade";
import { WORLD } from "@/lib/town";
import { glow, solid, U } from "./materials";

/**
 * The ferry terminal, which is shut, and the lighthouse, which is not.
 *
 * On the east shore, below the promenade, there is a stone quay with a station hall on it: clock stopped at ten past four, windows boarded,
 * doors chained, the destination column on the board painted over, a luggage trolley with one suitcase left under the canopy, bollards
 * with the ends of cut hawsers hanging over the edge, empty berths painted 1 and 2, and an empty bracket where a lifebuoy hung. A long
 * stone mole runs out from beside it to a lighthouse whose keeper's cottage is dark and whose lamp turns every night all the same.
 * Nothing says why. There is no boat in the picture and nothing here is lit except that lamp and one small bulb over the station door.
 *
 * Everything is a pure function of the constants below (and a fixed seed), so the same town is built every time and the tests can check the
 * plan without drawing it. The one thing that moves is the beam, which turns in its vertex shader from the page clock.
 */

export const QUAY = { x0: 60, x1: 94, z0: 67, z1: 86, top: 0.32 } as const;
export const HALL = { cx: 77, cz: 76, w: 24, d: 8, wall: 4.4, roof: 2.2 } as const;
export const MOLE = { x0: 94, x1: 99.6, z0: 67, z1: 113, top: 0.62 } as const;
export const LIGHT = { x: 96.8, z: 114.4, platform: 4.7, cottageZ: 107.2, base: 1.8, tower: 17.2, lamp: 21.1 } as const;
/** the fence between the forecourt and the promenade, and the gate in it */
export const FENCE = { z: 68.4, x0: 60.4, x1: 93.6, gateX: 77, gate: 3.4 } as const;
/** the beam: how far it reaches and how fast it turns (radians a second) */
export const BEAM = { length: 170, spread: 9.5, speed: 0.46 } as const;

/** Upright things that stand on the ground, as plan rectangles; the tests keep them off the streets and out of the walls. */
export interface Footprint {
  id: string;
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

export interface FerryPlan {
  footprints: Footprint[];
  bollards: { x: number; z: number }[];
  berths: { x: number; z: number; n: string }[];
  /** the lamp the beam turns on */
  lantern: { x: number; y: number; z: number };
  /** where the clock hands stopped, as the time they show */
  stopped: { hour: number; minute: number };
}

const TAU = Math.PI * 2;

export function planFerry(): FerryPlan {
  const hw = HALL.w / 2;
  const hd = HALL.d / 2;
  const bollards: { x: number; z: number }[] = [];
  for (let k = 0; k < 6; k++) bollards.push({ x: 62 + k * 6, z: 85.25 });
  return {
    footprints: [
      { id: "quay", x0: QUAY.x0, x1: QUAY.x1, z0: QUAY.z0, z1: QUAY.z1 },
      { id: "hall", x0: HALL.cx - hw, x1: HALL.cx + hw, z0: HALL.cz - hd, z1: HALL.cz + hd },
      { id: "mole", x0: MOLE.x0, x1: MOLE.x1, z0: MOLE.z0, z1: MOLE.z1 },
      { id: "platform", x0: LIGHT.x - LIGHT.platform, x1: LIGHT.x + LIGHT.platform, z0: LIGHT.z - LIGHT.platform, z1: LIGHT.z + LIGHT.platform },
      { id: "cottage", x0: LIGHT.x - 1.7, x1: LIGHT.x + 1.7, z0: LIGHT.cottageZ - 2.1, z1: LIGHT.cottageZ + 2.1 },
    ],
    bollards,
    berths: [
      { x: 68, z: 83.2, n: "1" },
      { x: 86, z: 83.2, n: "2" },
    ],
    lantern: { x: LIGHT.x, y: LIGHT.lamp, z: LIGHT.z },
    stopped: { hour: 4, minute: 10 },
  };
}

// ------------------------------------------------------------------ drawing helpers (in a frame whose +z faces out of the wall)

const WALL = "#b8ae98";
const WALL_DARK = "#9a9180";
const STONE_DARK = "#8f897c";
const STONE_LIGHT = "#cfc8b6";
const DECK = "#a39d90";
const SLAB = "#85807a";
const SLATE = "#59616a";
const BOARD = "#5d5446";
const PAINT = "#4d554f";
const PAPER = "#cdbf94";
const COPPER = "#4d6e64";
const ROPE = "#8a7a58";

/** A flat rectangle in the plane of a wall, turned by `tilt` (a plank, a strip of paper), at depth z. */
function plank(b: Batch, cx: number, cy: number, w: number, h: number, tilt: number, z: number, col: Col) {
  const c = Math.cos(tilt);
  const s = Math.sin(tilt);
  const p = (x: number, y: number) => [cx + x * c - y * s, cy + x * s + y * c, z];
  b.quad(p(-w / 2, -h / 2), p(w / 2, -h / 2), p(w / 2, h / 2), p(-w / 2, h / 2), col);
}

/** A disc facing out of the wall. */
function faceDisc(b: Batch, cx: number, cy: number, r: number, z: number, seg: number, col: Col) {
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * TAU;
    const a1 = ((i + 1) / seg) * TAU;
    b.tri([cx, cy, z], [cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, z], [cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, z], col, 1);
  }
}

/** A ring facing out of the wall. */
function faceRing(b: Batch, cx: number, cy: number, r0: number, r1: number, z: number, seg: number, col: Col) {
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * TAU;
    const a1 = ((i + 1) / seg) * TAU;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    b.quad([cx + c0 * r1, cy + s0 * r1, z], [cx + c1 * r1, cy + s1 * r1, z], [cx + c1 * r0, cy + s1 * r0, z], [cx + c0 * r0, cy + s0 * r0, z], col, 1);
  }
}

/** A bar on a clock face: from radius r0 to r1 at `ang` radians clockwise from twelve. */
function bar(b: Batch, cx: number, cy: number, ang: number, r0: number, r1: number, hw: number, z: number, col: Col) {
  const dx = Math.sin(ang);
  const dy = Math.cos(ang);
  const nx = dy;
  const ny = -dx;
  b.quad(
    [cx + dx * r0 - nx * hw, cy + dy * r0 - ny * hw, z],
    [cx + dx * r0 + nx * hw, cy + dy * r0 + ny * hw, z],
    [cx + dx * r1 + nx * hw, cy + dy * r1 + ny * hw, z],
    [cx + dx * r1 - nx * hw, cy + dy * r1 - ny * hw, z],
    col,
    1,
  );
}

/** A thin rope or chain between two points: two crossed ribbons, each drawn from both sides. */
function strand(b: Batch, a: number[], c: number[], w: number, col: Col) {
  let dx = c[0] - a[0];
  let dy = c[1] - a[1];
  let dz = c[2] - a[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  dx /= len;
  dy /= len;
  dz /= len;
  // one perpendicular: d x up, or the x axis when the strand is vertical
  let ux = -dz;
  let uy = 0;
  let uz = dx;
  const ul = Math.hypot(ux, uz);
  if (ul < 1e-3) {
    ux = 1;
    uz = 0;
  } else {
    ux /= ul;
    uz /= ul;
  }
  // the other: d x u
  let vx = dy * uz - dz * uy;
  let vy = dz * ux - dx * uz;
  let vz = dx * uy - dy * ux;
  const vl = Math.hypot(vx, vy, vz) || 1;
  vx /= vl;
  vy /= vl;
  vz /= vl;
  for (const [px, py, pz] of [[ux, uy, uz], [vx, vy, vz]]) {
    const o = [px * w, py * w, pz * w];
    const A = [a[0] - o[0], a[1] - o[1], a[2] - o[2]];
    const B = [a[0] + o[0], a[1] + o[1], a[2] + o[2]];
    const C = [c[0] + o[0], c[1] + o[1], c[2] + o[2]];
    const D = [c[0] - o[0], c[1] - o[1], c[2] - o[2]];
    b.quad(A, B, C, D, col, 1);
    b.quad(D, C, B, A, col, 1);
  }
}

/** A painted digit lying on the deck, its top to the north, in worn seven-segment strokes. */
const SEGMENTS: Record<string, string> = { "1": "bc", "2": "abged", "3": "abgcd" };
function digit(b: Batch, r: () => number, cx: number, cz: number, ch: string, col: string) {
  const W = 1.15;
  const H = 2.1;
  const t = 0.27;
  for (const s of SEGMENTS[ch] ?? "") {
    const c = shade(col, 0.78 + r() * 0.22);
    if (s === "a" || s === "g" || s === "d") b.box(cx, 0, cz + (s === "a" ? -1 : s === "d" ? 1 : 0) * (H / 2 - t / 2), W - 0.06, 0.025, t, c);
    else b.box(cx + (s === "b" || s === "c" ? 1 : -1) * (W / 2 - t / 2), 0, cz + (s === "b" || s === "f" ? -1 : 1) * (H / 4), t, 0.025, H / 2 - 0.06, c);
  }
}

/** A window that has been boarded up: a surround, a dark opening, and planks nailed across it at slightly different angles. */
function boarded(b: Batch, r: () => number, x: number, y: number, w: number, h: number) {
  b.box(x, y - 0.18, 0.06, w + 0.36, h + 0.36, 0.12, STONE_LIGHT);
  b.box(x, y, 0.12, w, h, 0.04, "#14161a");
  const n = 3 + (r() < 0.4 ? 1 : 0);
  for (let i = 0; i < n; i++) plank(b, x + (r() - 0.5) * 0.1, y + (h * (i + 0.5)) / n + (r() - 0.5) * 0.1, w + 0.3, 0.2 + r() * 0.05, (r() - 0.5) * 0.14, 0.19, shade(BOARD, 0.85 + r() * 0.3));
  // a sill that has lost a corner
  b.box(x, y - 0.3, 0.2, w + 0.5, 0.12, 0.3, STONE_DARK);
}

/** A pair of doors shut with crossed planks and a chain, with the steps worn in the middle. */
function shutDoor(b: Batch, r: () => number, x: number, w: number, h: number) {
  for (const s of [-1, 1]) b.box(x + s * (w / 2 + 0.3), 0, 0.12, 0.6, h + 0.5, 0.24, STONE_LIGHT);
  b.box(x, h, 0.14, w + 1.2, 0.55, 0.28, STONE_LIGHT);
  b.box(x, 0, 0.08, w, h, 0.06, "#2b2420");
  const len = Math.hypot(w, h) * 0.9;
  const tilt = Math.atan2(h, w);
  plank(b, x, h / 2, len, 0.26, tilt, 0.15, shade(BOARD, 1.05));
  plank(b, x, h / 2 + 0.05, len, 0.26, -tilt + 0.02, 0.17, shade(BOARD, 0.9));
  // a hasp and a chain looped through the handles, the padlock hanging
  b.box(x, h * 0.42, 0.2, 0.5, 0.14, 0.08, IRON);
  strand(b, [x - 0.55, h * 0.45, 0.24], [x - 0.1, h * 0.38, 0.3], 0.03, IRON);
  strand(b, [x - 0.1, h * 0.38, 0.3], [x + 0.55, h * 0.45, 0.24], 0.03, IRON);
  b.box(x + 0.1, h * 0.3, 0.3, 0.16, 0.2, 0.08, "#7b4a32");
  // two worn steps up from the apron
  b.box(x, 0, 1.0, w + 1.8, 0.16, 1.6, STONE_DARK);
  b.box(x, 0, 0.55, w + 1.4, 0.32, 0.7, STONE);
}

/** A clock face with its hands stopped. Hands point `hour` / `minute` on a normal face. */
function clock(b: Batch, hour: number, minute: number) {
  faceDisc(b, 0, 8.0, 1.28, 0.03, 20, "#4a4437");
  faceDisc(b, 0, 8.0, 1.12, 0.06, 20, "#d8d1bd");
  for (let i = 0; i < 12; i++) bar(b, 0, 8.0, (i / 12) * TAU, i % 3 ? 0.9 : 0.78, 1.04, i % 3 ? 0.03 : 0.045, 0.08, "#2b2a28");
  bar(b, 0, 8.0, ((hour % 12) / 12 + minute / 720) * TAU, -0.08, 0.58, 0.075, 0.1, "#1f1e1c");
  bar(b, 0, 8.0, (minute / 60) * TAU, -0.1, 0.88, 0.05, 0.12, "#1f1e1c");
  faceDisc(b, 0, 8.0, 0.09, 0.13, 8, "#1f1e1c");
}

/** A street lamp that nobody has lit for years: the arm, the head, no light. */
function deadLamp(b: Batch, x: number, y0: number, z: number, rot: number, lean = 0) {
  b.cyl(x, y0, z, 0.1, 0.07, 4.4, 6, IRON);
  b.cyl(x, y0, z, 0.19, 0.19, 0.3, 6, IRON);
  b.frame(x, y0 + 4.4, z, rot, () => {
    b.box(0, -0.05, 0.45, 0.08, 0.1, 1.0, IRON);
    b.frame(0, -0.2, 1.0, 0, () => b.box(0, 0, 0, 0.42, 0.14, 0.58, IRON), 1, 1, 1);
    if (lean) b.box(0.1, -0.5, 1.0, 0.04, 0.3, 0.04, IRON);
  });
}

// ------------------------------------------------------------------ the quay and the hall

function quay(b: Batch, r: () => number) {
  const { x0, x1, z0, z1, top } = QUAY;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  // the block itself runs down to the sea bed
  b.box(cx, -6, cz, x1 - x0, 6 + top, z1 - z0, STONE_DARK, { top: DECK });
  b.frame(0, top, 0, 0, () => {
    // slab joints
    for (let x = x0 + 4; x < x1 - 1; x += 4.25) b.box(x, 0, cz, 0.07, 0.02, z1 - z0 - 0.4, SLAB);
    for (let z = z0 + 3.5; z < z1 - 1; z += 4.4) b.box(cx, 0, z, x1 - x0 - 0.4, 0.02, 0.07, SLAB);
    // a worn coping along the edge, and a yellow line a body's width back from it
    b.box(cx, 0, z1 - 0.25, x1 - x0, 0.1, 0.5, STONE_LIGHT);
    b.box(cx, 0, z1 - 1.25, x1 - x0 - 0.8, 0.02, 0.13, "#9c8f50");
    // damp and moss where the water reaches it, and weeds in the joints
    for (let i = 0; i < 9; i++) b.box(x0 + 2 + r() * (x1 - x0 - 4), 0, z1 - 0.9 - r() * 1.2, 0.8 + r() * 1.6, 0.025, 0.4 + r() * 0.7, r() < 0.5 ? "#6b7d55" : "#7c7f60");
    for (let i = 0; i < 26; i++) {
      const x = x0 + 1 + r() * (x1 - x0 - 2);
      const z = z0 + 1 + r() * (z1 - z0 - 2);
      b.ball(x, 0.08, z, 0.14 + r() * 0.2, 0.1, 0.14 + r() * 0.2, i % 3 ? "#58803c" : "#7a9a46", r() * 3);
    }
    // a stain where something leaked for a long time
    b.box(cx - 9, 0, 78.4, 3.2, 0.02, 1.6, shade(DECK, 0.78));

    // berth numbers, and their bollards
    const plan = planFerry();
    for (const n of plan.berths) digit(b, r, n.x, n.z, n.n, "#cfc59a");
    const state = ["hang", "hang", "stub", "hang", "coil", "hang"];
    plan.bollards.forEach((p, i) => {
      b.cyl(p.x, 0, p.z, 0.25, 0.17, 0.52, 7, IRON);
      b.cyl(p.x, 0.52, p.z, 0.27, 0.27, 0.08, 7, shade(IRON, 1.3));
      b.box(p.x, 0, p.z, 0.7, 0.04, 0.7, shade(IRON, 0.8));
      const s = state[i];
      if (s === "hang") {
        // a rope that was cut: it goes over the edge and ends in frayed strands above the water
        const dx = (r() - 0.5) * 0.5;
        const pts = [[p.x, 0.42, p.z], [p.x + dx * 0.2, 0.3, p.z + 0.5], [p.x + dx * 0.5, 0.2, p.z + 0.78], [p.x + dx, -0.05, p.z + 0.95], [p.x + dx * 1.2, -0.3, p.z + 1.0]];
        for (let k = 0; k < pts.length - 1; k++) strand(b, pts[k], pts[k + 1], 0.045, ROPE);
        const e = pts[pts.length - 1];
        for (const sx of [-0.07, 0, 0.07]) strand(b, e, [e[0] + sx * 1.6, e[1] - 0.14, e[2] + 0.03], 0.016, shade(ROPE, 1.2));
      } else if (s === "stub") strand(b, [p.x, 0.4, p.z], [p.x + 0.28, 0.12, p.z + 0.48], 0.05, ROPE);
      else b.annulus(p.x, 0.1, p.z, 0.2, 0.46, 10, ROPE);
    });
    // fenders hung over the face of the quay, and nothing to fend off
    for (const x of [64, 71, 79, 88]) {
      strand(b, [x, 0.1, z1 - 0.1], [x, -0.1, z1 + 0.1], 0.03, ROPE);
      b.box(x, -0.5, z1 + 0.05, 0.6, 0.6, 0.3, "#1f2022");
    }
  });
}

function hall(b: Batch, r: () => number, glows: GlowRec[]) {
  const { cx, cz, w, d, wall, roof } = HALL;
  const top = QUAY.top;
  b.frame(0, top, 0, 0, () => {
    // plinth, walls, cornice
    b.box(cx, 0, cz, w + 0.5, 0.7, d + 0.5, STONE_DARK, { top: STONE_DARK });
    b.box(cx, 0.7, cz, w, wall - 0.7, d, WALL, { top: WALL });
    b.box(cx, wall - 0.3, cz, w + 0.4, 0.3, d + 0.4, STONE_LIGHT);
    // quoins up the corners
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) for (let i = 0; i < 5; i++) {
      const wide = i % 2 ? 0.5 : 0.8;
      b.box(cx + sx * (w / 2 - 0.1), 0.9 + i * 0.7, cz + sz * (d / 2 - wide / 2 + 0.02), 0.34, 0.5, wide, STONE_LIGHT);
    }
    // roof, with a ridge cap, and a few slates that have gone
    b.gable(cx, wall, cz, w, d, roof, SLATE, WALL, 0.5, 0.35);
    b.box(cx, wall + roof - 0.06, cz, w + 0.8, 0.16, 0.3, IRON);
    // the clock tower on the ridge
    b.box(cx, wall - 0.4, cz, 3.4, 6.2, 3.4, WALL, { top: WALL });
    b.box(cx, 10.2, cz, 3.9, 0.28, 3.9, STONE_LIGHT);
    b.frustum(cx, 10.48, cz, 1.95, 1.95, 2.3, 0, 0, SLATE);
    b.cyl(cx, 12.7, cz, 0.04, 0.03, 2.4, 5, "#c9c9c4");
    b.ball(cx, 15.15, cz, 0.08, 0.08, 0.08, "#d9b45a");
    // the flag came down; the halyard did not
    strand(b, [cx + 0.06, 14.9, cz], [cx + 0.2, 13.2, cz + 0.05], 0.012, ROPE);
    b.quad([cx + 0.04, 14.7, cz], [cx + 0.04, 14.0, cz], [cx + 0.55, 13.8, cz], [cx + 0.5, 14.45, cz], "#8a3f33", 1);
    b.quad([cx + 0.5, 14.45, cz], [cx + 0.55, 13.8, cz], [cx + 0.04, 14.0, cz], [cx + 0.04, 14.7, cz], "#8a3f33", 1);

    // ---- the side facing the town (north): board, door, case, windows
    b.frame(cx, 0, cz - d / 2, Math.PI, () => {
      boarded(b, r, 10.2, 1.1, 1.5, 2.3);
      boarded(b, r, -10.2, 1.1, 1.5, 2.3);
      shutDoor(b, r, 0, 2.6, 3.2);
      // the departures board: the times are there, the places have been painted over
      const bx = 6.5;
      b.box(bx, 1.0, 0.1, 5.7, 3.1, 0.2, "#25282c");
      b.box(bx, 1.15, 0.2, 5.3, 2.8, 0.06, "#121417");
      for (let row = 0; row < 6; row++) {
        const y = 3.6 - row * 0.44;
        const bars = (x0: number, x1: number) => {
          let x = x0;
          while (x < x1 - 0.1) {
            const bw = Math.min(x1 - x, 0.1 + r() * 0.22);
            b.box(x + bw / 2, y, 0.25, bw, 0.14, 0.02, shade("#c9b57a", 0.7 + r() * 0.3));
            x += bw + 0.07;
          }
        };
        bars(bx - 2.4, bx - 1.3);
        bars(bx + 1.35, bx + 2.35);
      }
      b.box(bx - 0.05, 1.3, 0.24, 2.45, 2.55, 0.04, PAINT);
      for (const dx of [-0.9, -0.2, 0.55, 1.0]) b.box(bx + dx, 1.05 + r() * 0.15, 0.25, 0.05, 0.3 + r() * 0.35, 0.02, PAINT);
      // the timetable case, its glass gone cloudy, the paper curling
      const kx = -6.5;
      b.box(kx, 1.3, 0.09, 3.0, 2.1, 0.18, TIMBER);
      b.box(kx, 1.45, 0.2, 2.6, 1.8, 0.04, "#51636a");
      for (let i = 0; i < 6; i++) plank(b, kx - 0.85 + (i % 3) * 0.85, 2.7 - Math.floor(i / 3) * 0.85, 0.7, 0.72, (r() - 0.5) * 0.12, 0.23, shade(PAPER, 0.75 + r() * 0.3));
      // the clock, over everything
    });
    b.frame(cx, 0, cz - 1.7, Math.PI, () => clock(b, planFerry().stopped.hour, planFerry().stopped.minute));
    b.frame(cx, 0, cz + 1.7, 0, () => clock(b, planFerry().stopped.hour, planFerry().stopped.minute));

    // ---- the side facing the water (south)
    b.frame(cx, 0, cz + d / 2, 0, () => {
      for (const x of [-10.2, -6.4, 6.4, 10.2]) boarded(b, r, x, 1.1, 1.5, 2.3);
      shutDoor(b, r, 0, 2.6, 3.2);
      // a lifebuoy hung here once: the clean ring it left, the empty hooks
      faceRing(b, 4.3, 2.2, 0.28, 0.5, 0.05, 14, shade(WALL, 1.22));
      for (const dy of [0.62, -0.62]) b.box(4.3, 2.2 + dy - 0.05, 0.1, 0.12, 0.1, 0.16, IRON);
    });
    glows.push({ x: cx - 2.9, y: top + 3.0, z: cz + d / 2 + 1.2, rot: 0, sx: 0.28, sy: 0.22, sz: 0.28, col: "#ffcf86" });
    b.box(cx - 2.9, 3.2, cz + d / 2 + 0.55, 0.06, 0.06, 1.2, IRON);
    b.box(cx - 2.9, 3.1, cz + d / 2 + 1.2, 0.36, 0.06, 0.36, IRON);

    // ---- the canopy along the water side
    const z0 = cz + d / 2;
    const zf = z0 + 3.9;
    const yb = 3.8;
    const yf = 3.2;
    const n = 7;
    const x0 = cx - 12 + 0.4;
    const pw = (w - 0.8) / n;
    for (let i = 0; i < n; i++) {
      const a = x0 + i * pw;
      const c = a + pw - 0.04;
      const col = i % 2 ? "#58695f" : "#6f857a";
      if (i === 4) {
        // one pane has fallen in
        b.box(a + pw / 2, yb - 0.3, z0 + 1.2, pw - 0.1, 0.05, 0.1, IRON);
        continue;
      }
      b.quad([a, yf, zf], [c, yf, zf], [c, yb, z0], [a, yb, z0], col, 1);
      b.quad([a, yb - 0.04, z0], [c, yb - 0.04, z0], [c, yf - 0.04, zf], [a, yf - 0.04, zf], "#3d4a44", 1);
    }
    for (let i = 0; i <= n; i++) {
      const x = x0 + i * pw - 0.02;
      b.box(x, 0, zf - 0.1, 0.16, yf, 0.16, IRON);
      b.box(x, 0, zf - 0.1, 0.34, 0.1, 0.34, shade(IRON, 1.3));
    }
    b.box(cx, yf - 0.1, zf - 0.1, w - 0.4, 0.2, 0.14, IRON);
    // under it: benches, facing the water, and the trolley
    for (const [bx, rot] of [[cx - 8.6, 0], [cx + 8.2, 0.05]] as const) bench(b, bx, z0 + 1.15, rot, "#6a5a45");
    // a luggage trolley with one suitcase on it
    b.frame(cx - 4.9, 0, z0 + 1.9, 0.5, () => {
      b.box(0, 0.22, 0, 1.5, 0.07, 0.8, IRON);
      for (const sx of [-0.65, 0.65]) for (const sz of [-0.3, 0.3]) b.box(sx, 0, sz, 0.09, 0.22, 0.2, IRON);
      for (const sz of [-0.34, 0.34]) b.box(-0.72, 0.28, sz, 0.05, 1.0, 0.05, IRON);
      b.box(-0.72, 1.24, 0, 0.05, 0.05, 0.74, IRON);
      b.box(0.05, 0.29, 0.02, 0.78, 0.46, 0.5, "#6b4a36");
      b.box(0.05, 0.29, 0.02, 0.1, 0.46, 0.52, IRON);
      b.box(0.05, 0.75, 0.02, 0.24, 0.07, 0.06, IRON);
    });
  });
}

/** The iron fence along the promenade, with a gate that has been chained shut. */
function fence(b: Batch, r: () => number) {
  const { z, x0, x1, gateX, gate } = FENCE;
  b.frame(0, QUAY.top, 0, 0, () => {
    const post = (x: number, zz: number, big = false) => {
      b.box(x, 0, zz, big ? 0.9 : 0.5, big ? 2.8 : 2.3, big ? 0.9 : 0.5, STONE_LIGHT);
      b.box(x, big ? 2.8 : 2.3, zz, big ? 1.1 : 0.66, 0.16, big ? 1.1 : 0.66, STONE);
      b.ball(x, (big ? 2.96 : 2.46) + 0.2, zz, 0.2, 0.2, 0.2, STONE_LIGHT);
    };
    const run = (a: number, c: number) => {
      pickets(b, a, c, z, 2.0, IRON);
      for (let x = a + 6; x < c - 3; x += 6) post(x, z);
    };
    run(x0 + 0.3, gateX - gate - 0.45);
    run(gateX + gate + 0.45, x1 - 0.3);
    post(x0, z);
    post(x1, z);
    post(gateX - gate, z, true);
    post(gateX + gate, z, true);
    // the two leaves and the chain that holds them
    pickets(b, gateX - gate + 0.5, gateX - 0.06, z, 2.2, IRON);
    pickets(b, gateX + 0.06, gateX + gate - 0.5, z, 2.2, IRON);
    b.box(gateX - gate / 2 - 0.2, 0, z, gate - 0.6, 0.12, 0.08, IRON);
    b.box(gateX + gate / 2 + 0.2, 0, z, gate - 0.6, 0.12, 0.08, IRON);
    for (const dy of [0, 0.12, 0.24]) strand(b, [gateX - 0.45, 1.05 + dy, z - 0.07], [gateX + 0.45, 1.0 + dy * 0.8, z - 0.07], 0.035, shade(IRON, 1.4));
    b.box(gateX, 0.82, z - 0.1, 0.2, 0.26, 0.1, "#7b4a32");
    // the west end turns back towards the water
    b.frame(x0, 0, 0, Math.PI / 2, () => pickets(b, -83, -z - 0.4, 0, 2.0, IRON));
    // a notice nailed to the gate, its words long gone
    b.box(gateX - 1.6, 1.25, z - 0.06, 0.8, 0.55, 0.02, shade(PAPER, 1.1));
    for (let i = 0; i < 3; i++) b.box(gateX - 1.6, 1.62 - i * 0.14, z - 0.075, 0.6 - r() * 0.2, 0.05, 0.01, shade(PAPER, 0.7));
    // two lamps on the forecourt, dark
    deadLamp(b, 66, 0, 70.4, 0);
    deadLamp(b, 88, 0, 70.4, 0);
  });
}

// ------------------------------------------------------------------ the mole and the lighthouse

function mole(b: Batch, r: () => number) {
  const { x0, x1, z0, z1, top } = MOLE;
  const cx = (x0 + x1) / 2;
  const len = z1 - z0;
  b.box(cx, -6, (z0 + z1) / 2, x1 - x0, 6 + top, len, STONE_DARK, { top: STONE });
  b.frame(0, top, 0, 0, () => {
    // courses across the top, a coping along each edge
    for (let z = z0 + 2.4; z < z1 - 1; z += 2.9) b.box(cx, 0, z, x1 - x0 - 0.5, 0.02, 0.07, SLAB);
    b.box(x0 + 0.22, 0, (z0 + z1) / 2, 0.44, 0.1, len, STONE_LIGHT);
    b.box(x1 - 0.22, 0, (z0 + z1) / 2, 0.44, 0.1, len, STONE_LIGHT);
    // a low parapet on the open-sea side, from the quay on to the lighthouse
    b.box(x0 + 0.3, 0.1, (86 + 108) / 2, 0.5, 0.55, 108 - 86, STONE, { top: STONE_LIGHT });
    // weeds in the joints
    for (let i = 0; i < 14; i++) b.ball(x0 + 0.7 + r() * (x1 - x0 - 1.4), 0.08, z0 + 3 + r() * (len - 8), 0.12 + r() * 0.18, 0.09, 0.12 + r() * 0.18, i % 3 ? "#58803c" : "#7a9a46", r() * 3);
    // the way on is shut with a chain between two posts
    for (const x of [x0 + 0.9, x1 - 0.9]) {
      b.box(x, 0, 69.6, 0.4, 1.0, 0.4, STONE_LIGHT);
      b.ball(x, 1.18, 69.6, 0.2, 0.2, 0.2, STONE_LIGHT);
    }
    for (const [a, c] of [[0, 1], [1, 2], [2, 3]]) {
      const px = (k: number) => x0 + 0.9 + ((x1 - x0 - 1.8) * k) / 3;
      strand(b, [px(a), 0.95 - 0.1 * (a % 2), 69.6], [px(c), 0.95 - 0.1 * (c % 2), 69.6], 0.03, shade(IRON, 1.4));
    }
    // lamps down the west side, none of them lit; the third hangs wrong
    for (const [i, z] of [76, 90, 102].entries()) deadLamp(b, x0 + 1.0, 0, z, Math.PI / 2, i === 2 ? 1 : 0);
    // an iron ladder down the east face
    for (const s of [-1, 1]) b.box(x1 + 0.05, -1.4, 96 + s * 0.28, 0.07, 2.0, 0.07, IRON);
    for (let k = 0; k < 7; k++) b.box(x1 + 0.05, -1.3 + k * 0.3, 96, 0.07, 0.05, 0.56, IRON);
  });
}

/** The tower radius at height y above the sea: narrower as it climbs. */
function towerR(y: number): number {
  return 2.6 - 0.75 * ((y - LIGHT.base) / LIGHT.tower);
}

function lighthouse(b: Batch, r: () => number, glows: GlowRec[]) {
  const { x, z, platform, cottageZ, base, tower, lamp } = LIGHT;
  const top = MOLE.top;
  // the platform the tower stands on, built out from the end of the mole
  b.cyl(x, -6, z, platform + 0.1, platform, 6 + top, 20, STONE_DARK);
  b.disc(x, top + 0.02, z, platform - 0.4, 20, STONE);
  b.annulus(x, top + 0.03, z, platform - 0.55, platform - 0.1, 20, STONE_LIGHT);
  b.cyl(x, top, z, 3.5, 3.0, base - top, 12, STONE_DARK);
  // the tower: weathered cream and rust-red bands
  const bands: [number, number, string][] = [[0, 5.2, "#cbc4b0"], [5.2, 9.5, "#8d4637"], [9.5, 13.8, "#cbc4b0"], [13.8, tower, "#8d4637"]];
  for (const [a, c, col] of bands) {
    const y0 = base + a;
    b.cyl(x, y0, z, towerR(y0), towerR(base + c), c - a, 12, col, false);
  }
  // slit windows climbing round, and the door on the side towards the mole
  for (const [i, h] of [3.2, 6.8, 10.0, 13.4, 16.0].entries()) {
    const ang = Math.PI * (0.35 + i * 0.62);
    b.frame(x, 0, z, ang, () => b.box(0, base + h, towerR(base + h) - 0.04, 0.46, 0.95, 0.3, "#15171a"));
  }
  b.frame(x, 0, z, Math.PI, () => {
    const rr = towerR(base + 0.8);
    for (const s of [-1, 1]) b.box(s * 0.75, base, rr - 0.1, 0.3, 2.5, 0.4, STONE_LIGHT);
    b.box(0, base + 2.2, rr - 0.1, 1.8, 0.35, 0.4, STONE_LIGHT);
    b.box(0, base, rr - 0.12, 1.2, 2.2, 0.3, "#2b2420");
    b.box(0, base + 0.5, rr + 0.06, 1.0, 0.18, 0.05, BOARD);
    b.box(0, base + 1.3, rr + 0.06, 1.0, 0.18, 0.05, BOARD);
    b.box(0, base, rr + 0.5, 2.0, 0.2, 0.9, STONE_DARK);
  });
  // the flared top, the gallery with its rail, the lantern and its roof
  const yg = base + tower;
  b.cyl(x, yg, z, towerR(yg), 3.0, 0.7, 12, STONE_DARK);
  b.cyl(x, yg + 0.7, z, 3.05, 3.15, 0.3, 12, STONE);
  const yr = yg + 1.0;
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    b.cyl(x + Math.cos(a) * 2.95, yr, z + Math.sin(a) * 2.95, 0.035, 0.035, 1.05, 4, IRON);
  }
  b.annulus(x, yr + 1.04, z, 2.9, 3.02, 16, IRON);
  b.annulus(x, yr + 0.55, z, 2.92, 3.0, 16, IRON);
  const yl = yr + 0.05;
  const half = 1.0;
  glows.push({ x, y: lamp, z, rot: 0, sx: half * 2 - 0.2, sy: 2.0, sz: half * 2 - 0.2, col: "#ffe2a0" });
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(x + sx * half, yl, z + sz * half, 0.14, 2.1, 0.14, IRON);
  b.box(x, yl + 2.1, z, 2.6, 0.16, 2.6, IRON, { bottom: true });
  b.cyl(x, yl + 2.26, z, 1.9, 0, 1.45, 8, COPPER);
  b.ball(x, yl + 3.76, z, 0.14, 0.14, 0.14, "#d9b45a");
  b.cyl(x, yl + 3.7, z, 0.03, 0.02, 1.2, 4, IRON);

  // the keeper's cottage, with the lamp out and the shutters closed, and no smoke from its chimney
  b.frame(x, top, cottageZ, 0, () => {
    b.box(0, 0, 0, 3.4, 2.4, 4.2, "#c8c0aa", { top: "#c8c0aa" });
    b.box(0, 0, 0, 3.6, 0.35, 4.4, STONE_DARK);
    b.frame(0, 2.4, 0, Math.PI / 2, () => b.gable(0, 0, 0, 4.2, 3.4, 1.4, SLATE, "#c8c0aa", 0.3, 0.2));
    b.box(-0.9, 2.4, -1.2, 0.5, 1.7, 0.5, "#8a5a46");
    b.box(-0.9, 4.1, -1.2, 0.68, 0.14, 0.68, STONE);
    // north face (towards the mole): door and a boarded window
    b.frame(0, 0, 2.1, 0, () => {
      b.box(-0.55, 0, 0.02, 0.9, 1.9, 0.06, "#2b2420");
      b.box(-0.55, 0, 0.06, 1.1, 0.1, 0.1, STONE_DARK);
      boarded(b, r, 0.85, 0.9, 0.7, 0.9);
    });
    for (const s of [-1, 1]) b.frame(s * 1.7, 0, 0, s * (Math.PI / 2), () => boarded(b, r, 0, 0.9, 0.8, 0.9));
    // a coil of rope and an upturned pail outside the door
    b.annulus(1.3, 0.04, 3.0, 0.18, 0.5, 10, ROPE);
    b.cyl(-1.2, 0.02, 3.1, 0.24, 0.3, 0.42, 8, "#6c6f72");
  });
}

// ------------------------------------------------------------------ the light itself

const BEAM_VERT = /* glsl */ `
  uniform float uTime;
  uniform float uSpeed;
  uniform float uPhase;
  uniform float uLength;
  varying float vAlong;
  varying float vRim;
  varying vec3 vWorld;
  void main() {
    float a = uTime * uSpeed + uPhase;
    float c = cos(a);
    float s = sin(a);
    // a turn about the vertical through the lamp
    vec3 p = vec3(c * position.x + s * position.z, position.y, -s * position.x + c * position.z);
    vec3 n = vec3(c * normal.x + s * normal.z, normal.y, -s * normal.x + c * normal.z);
    vec4 w = modelMatrix * vec4(p, 1.0);
    vec3 wn = normalize(mat3(modelMatrix) * n);
    vRim = abs(dot(wn, normalize(cameraPosition - w.xyz)));
    vAlong = abs(position.z) / uLength;
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const BEAM_FRAG = /* glsl */ `
  uniform float uNight;
  uniform float uGloom;
  uniform float uShore;
  uniform float uEast;
  varying float vAlong;
  varying float vRim;
  varying vec3 vWorld;
  void main() {
    // lit from dusk, and by day in a thick sky
    float lit = max(smoothstep(0.1, 0.7, uNight), 0.85 * smoothstep(0.4, 0.9, uGloom));
    // the lamp is turned out to sea: where an arm would cross the town, or reach the great wall, it fades out
    lit *= smoothstep(uShore + 1.0, uShore + 14.0, vWorld.z) * (1.0 - smoothstep(uEast - 9.0, uEast - 2.0, vWorld.x));
    float a = pow(vRim, 1.7) * pow(1.0 - vAlong, 1.5) * smoothstep(0.0, 0.05, vAlong) * lit * (0.3 + 0.35 * uGloom);
    if (a < 0.004) discard;
    gl_FragColor = vec4(vec3(1.0, 0.92, 0.72) * a, 1.0);
  }
`;

/** Two opposite arms of a slim cone from the lamp, open at the far end; their local z runs along the beam. */
function beamGeometry(): THREE.BufferGeometry {
  const seg = 14;
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  for (const k of [1, -1]) {
    const base = pos.length / 3;
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * TAU;
      const cx = Math.cos(a);
      const cy = Math.sin(a);
      pos.push(cx * 0.35, cy * 0.35, 0, cx * BEAM.spread, cy * BEAM.spread, k * BEAM.length);
      nor.push(cx, cy, 0, cx, cy, 0);
    }
    for (let i = 0; i < seg; i++) {
      const a = base + i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
}

/** A soft glow round the lamp, always facing the camera. */
const HALO_VERT = /* glsl */ `
  uniform float uSize;
  varying vec2 vP;
  void main() {
    vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    mv.xy += position.xy * uSize;
    // a little towards the camera, so the lantern's own glass does not cut it
    mv.z += 3.0;
    vP = position.xy * 2.0;
    gl_Position = projectionMatrix * mv;
  }
`;

const HALO_FRAG = /* glsl */ `
  uniform float uNight;
  uniform float uGloom;
  varying vec2 vP;
  void main() {
    float lit = max(smoothstep(0.1, 0.7, uNight), 0.85 * smoothstep(0.4, 0.9, uGloom));
    float a = pow(clamp(1.0 - length(vP), 0.0, 1.0), 2.6) * lit * (0.5 + 0.45 * uGloom);
    if (a < 0.004) discard;
    gl_FragColor = vec4(vec3(1.0, 0.88, 0.6) * a, 1.0);
  }
`;

// ------------------------------------------------------------------ the whole thing

export interface Ferry {
  group: THREE.Group;
  /** triangles drawn (for the performance report) */
  triangles: number;
  dispose(): void;
}

export function buildFerry(opts: { reduced?: boolean } = {}): Ferry {
  const group = new THREE.Group();
  group.name = "ferry";
  const disposables: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(x: T): T => (disposables.push(x), x);

  const b = new Batch();
  b.ao = 0.16;
  const r = rng("ferry");
  const glows: GlowRec[] = [];
  quay(b, r);
  hall(b, r, glows);
  fence(b, r);
  mole(b, r);
  lighthouse(b, r, glows);

  const geo = own(b.geometry());
  const mat = own(solid());
  const body = new THREE.Mesh(geo, mat);
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  const glowMat = own(glow());
  const lamps = glowMesh(glows, glowMat);
  group.add(lamps);
  disposables.push(lamps.geometry, lamps);

  const { lantern } = planFerry();
  const beamGeo = own(beamGeometry());
  const beamMat = own(
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: { uTime: U.time, uNight: U.night, uGloom: U.gloom, uSpeed: { value: BEAM.speed }, uPhase: { value: 0.8 }, uLength: { value: BEAM.length }, uShore: { value: WORLD.shore }, uEast: { value: WORLD.east } },
      vertexShader: BEAM_VERT,
      fragmentShader: BEAM_FRAG,
    }),
  );
  const beam = new THREE.Mesh(beamGeo, beamMat);
  beam.position.set(lantern.x, lantern.y, lantern.z);
  // the corners move in the shader, so the box round the unturned cone says nothing about where it is
  beam.frustumCulled = false;
  beam.renderOrder = 6;
  // someone who asks for less motion gets a lamp that glows and does not sweep
  beam.visible = !opts.reduced;
  group.add(beam);

  const haloGeo = own(new THREE.PlaneGeometry(1, 1));
  const haloMat = own(
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uNight: U.night, uGloom: U.gloom, uSize: { value: 17 } },
      vertexShader: HALO_VERT,
      fragmentShader: HALO_FRAG,
    }),
  );
  const halo = new THREE.Mesh(haloGeo, haloMat);
  halo.position.set(lantern.x, lantern.y, lantern.z);
  halo.frustumCulled = false;
  halo.renderOrder = 7;
  group.add(halo);

  const triangles = b.triangles + glows.length * 12 + (beamGeo.index ? beamGeo.index.count / 3 : 0) + 2;
  return {
    group,
    triangles,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
