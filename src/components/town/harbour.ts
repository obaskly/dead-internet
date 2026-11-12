import type { TownLayout } from "@/lib/town";
import { WORLD } from "@/lib/town";
import { Batch, rng } from "./batch";
import type { StreetIndex } from "./roads";
import type { Surface } from "./ground";

/**
 * A working quay. The strip of ground between the promenade and the sea, and the foot of the pier, are littered with what a harbour leaves lying about:
 * fish boxes, crates, pallets, barrels, lobster pots, piles of net with their floats, coiled rope, buoys, oil drums, a hand trolley and a rack where
 * a net hangs to dry. Everything is small, plain and a little worn, and all of it is a fixed function of the layout: the same town always gets the same
 * clutter, kept off the carriageways and out of every building.
 */

export type HarbourKind = "fishBoxes" | "crates" | "pallet" | "barrels" | "pots" | "netPile" | "rope" | "buoys" | "drums" | "trolley" | "rack";

export const HARBOUR_KINDS: HarbourKind[] = ["fishBoxes", "crates", "pallet", "barrels", "pots", "netPile", "rope", "buoys", "drums", "trolley", "rack"];

export interface HarbourSpot {
  kind: HarbourKind;
  x: number;
  z: number;
  rot: number;
  /** how far from its middle the thing reaches */
  r: number;
}

/** The ground the clutter may stand on: south of the promenade, west of the gated ground at the end of the quay. */
const X0 = -6;
const X1 = 56;
const Z0 = 68.4;
const Z1 = WORLD.shore - 1.5;
/** how far from the middle of a spot another spot may start */
const APART = 2.3;

const RADIUS: Record<HarbourKind, number> = {
  fishBoxes: 0.8,
  crates: 0.9,
  pallet: 1.1,
  barrels: 0.9,
  pots: 1.0,
  netPile: 1.0,
  rope: 0.6,
  buoys: 0.8,
  drums: 0.8,
  trolley: 0.9,
  rack: 1.9,
};

/** Where each thing stands. Pure: a slot every few metres along the quay, a kind drawn for it, and any slot that would touch a road or a building is dropped. */
export function harbourSpots(layout: TownLayout, streets: StreetIndex): HarbourSpot[] {
  const r = rng("harbour");
  const slots: { x: number; z: number; rack?: boolean }[] = [];
  for (let x = X0; x <= X1; x += 3.0) slots.push({ x: x + (r() - 0.5) * 1.4, z: Z0 + 0.6 + r() * (Z1 - Z0 - 1.2) });
  // one drying rack, towards the east end of the quay
  slots.unshift({ x: 49.5, z: 71.2, rack: true });
  // a little heap at each side of the foot of the pier
  slots.push({ x: 7.6, z: 70.2 }, { x: 20.6, z: 70.6 }, { x: 8.4, z: 72.4 }, { x: 19.8, z: 72.2 });
  // the kinds are dealt from a shuffled hand (without the rack), so neighbours differ
  const kinds = HARBOUR_KINDS.filter((k) => k !== "rack");
  for (let i = kinds.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [kinds[i], kinds[j]] = [kinds[j], kinds[i]];
  }
  const out: HarbourSpot[] = [];
  let deal = 0;
  for (const s of slots) {
    // the rack is a fixed slot; the rest come round in a shuffled order so no two neighbours repeat
    const kind: HarbourKind = s.rack ? "rack" : kinds[deal++ % kinds.length];
    const reach = RADIUS[kind];
    if (s.x < X0 - 1 || s.x > X1 || s.z > Z1 || s.z < Z0) continue;
    if (streets.clearance(s.x, s.z) < reach + 0.4 || streets.inSquare(s.x, s.z, reach + 0.4)) continue;
    if (touchesBuilding(layout, s.x, s.z, reach)) continue;
    if (out.some((o) => Math.hypot(o.x - s.x, o.z - s.z) < APART + (reach + o.r) * 0.3)) continue;
    out.push({ kind, x: s.x, z: s.z, rot: (r() - 0.5) * 0.9, r: reach });
  }
  return out;
}

/** A circle round each building (half its diagonal) with a margin: crude, but it only ever errs towards keeping things clear. */
function touchesBuilding(layout: TownLayout, x: number, z: number, reach: number): boolean {
  const near = (bx: number, bz: number, w: number, d: number) => Math.hypot(x - bx, z - bz) < Math.hypot(w, d) / 2 + reach + 0.8;
  for (const p of layout.places) if (p.shape !== "beach" && p.shape !== "pier" && near(p.x, p.z, p.w, p.d)) return true;
  for (const h of layout.homes) if (near(h.x, h.z, h.w, h.d)) return true;
  for (const h of layout.spare) if (near(h.x, h.z, h.w, h.d)) return true;
  return false;
}

// ---------------------------------------------------------------------------------------------------------------------
// the things themselves, each drawn in its own frame with its feet on the ground

const WOOD = ["#8a6a42", "#9a7a4a", "#7a5c38", "#a08258"];
const BOX = ["#d8dcd8", "#3a7ca0", "#e0762a", "#c9cfcb"];
const DRUM = ["#2f5a8a", "#a03a2a", "#3a6a4a", "#6a6f76"];
const FLOAT = ["#e0762a", "#e8e4da", "#c0392b"];
const NET = ["#3f6a58", "#4a7a62", "#355a4c"];
const ROPE = "#b9a98a";
const HOOP = "#2a2d31";

type R = () => number;

function fishBoxes(b: Batch, r: R) {
  const rows = 2 + Math.floor(r() * 2);
  for (let k = 0; k < rows; k++) {
    const col = BOX[Math.floor(r() * BOX.length)];
    for (const dx of [-0.34, 0.34]) {
      b.box(dx + (r() - 0.5) * 0.05, k * 0.27, (r() - 0.5) * 0.05, 0.6, 0.27, 0.4, col);
      b.box(dx, k * 0.27 + 0.2, 0, 0.5, 0.05, 0.3, "#9fb7bd");
    }
  }
}

function crates(b: Batch, r: R) {
  b.box(-0.4, 0, 0, 0.8, 0.5, 0.6, WOOD[Math.floor(r() * 4)]);
  b.box(0.45, 0, 0.05, 0.8, 0.5, 0.6, WOOD[Math.floor(r() * 4)]);
  b.frame(0.0, 0.5, 0, (r() - 0.5) * 0.5, () => b.box(0, 0, 0, 0.8, 0.5, 0.6, WOOD[Math.floor(r() * 4)]));
  // the slats show as dark lines on the sides
  for (const x of [-0.4, 0.45]) b.box(x, 0.22, 0.31, 0.8, 0.04, 0.02, "#4a3a28");
}

function pallet(b: Batch, r: R) {
  // the pallet: three bearers under a deck of boards
  for (const x of [-0.5, 0, 0.5]) b.box(x, 0, 0, 0.12, 0.1, 1.0, "#a08258");
  for (let i = 0; i < 5; i++) b.box(0, 0.1, -0.44 + i * 0.22, 1.2, 0.04, 0.16, WOOD[i % 4]);
  // sacks piled on it
  for (let i = 0; i < 4; i++) b.ball(-0.35 + (i % 2) * 0.7, 0.3 + Math.floor(i / 2) * 0.28, (r() - 0.5) * 0.2, 0.34, 0.2, 0.3, i % 3 ? "#c9b58f" : "#b3a07a", r() * 3);
}

function barrels(b: Batch, r: R) {
  const at: [number, number][] = [[-0.4, 0], [0.4, 0.05], [0, 0.6]];
  for (const [x, z] of at) {
    const col = WOOD[Math.floor(r() * 4)];
    b.cyl(x, 0, z, 0.3, 0.3, 0.8, 9, col);
    for (const y of [0.12, 0.64]) b.cyl(x, y, z, 0.315, 0.315, 0.05, 9, HOOP, false);
  }
  // one on its side behind the others
  b.frame(0.1, 0, -0.55, 0.2, () => b.cyl(0, 0.3, 0, 0.28, 0.28, 0.7, 9, WOOD[1]));
}

function pots(b: Batch, r: R) {
  const pot = (x: number, y: number, z: number, rot: number) =>
    b.frame(x, y, z, rot, () => {
      b.box(0, 0, 0, 0.9, 0.12, 0.6, "#5a4a38");
      b.ball(0, 0.12, 0, 0.45, 0.3, 0.3, "#2a2d31", 0);
      b.box(0, 0.12, 0, 0.9, 0.04, 0.04, "#5a4a38");
      b.box(0, 0.12, 0, 0.04, 0.04, 0.6, "#5a4a38");
    });
  pot(-0.5, 0, 0, 0.1);
  pot(0.5, 0, 0.1, -0.15);
  pot(0, 0.42, 0.05, 0.25);
  // a coil of line and a float beside them
  b.annulus(0.1, 0.05, 0.85, 0.1, 0.3, 10, ROPE);
  b.ball(-0.8, 0.14, 0.7, 0.14, 0.14, 0.14, FLOAT[Math.floor(r() * 3)], r() * 3);
}

function netPile(b: Batch, r: R) {
  const col = NET[Math.floor(r() * 3)];
  b.ball(0, 0.22, 0, 0.9, 0.3, 0.7, col, r() * 3);
  b.ball(0.2, 0.42, 0.05, 0.6, 0.25, 0.5, NET[Math.floor(r() * 3)], r() * 3);
  b.ball(-0.35, 0.58, -0.05, 0.35, 0.18, 0.3, col, r() * 3);
  for (let i = 0; i < 6; i++) {
    const a = r() * Math.PI * 2;
    const rad = 0.6 + r() * 0.5;
    b.ball(Math.cos(a) * rad, 0.14, Math.sin(a) * rad * 0.8, 0.13, 0.13, 0.13, FLOAT[Math.floor(r() * 3)], r() * 3);
  }
}

function rope(b: Batch) {
  b.annulus(0, 0.04, 0, 0.12, 0.42, 12, ROPE);
  b.annulus(0, 0.12, 0, 0.14, 0.36, 12, "#a89878");
  b.annulus(0, 0.2, 0, 0.16, 0.3, 12, ROPE);
  // the loose end trailing away
  b.box(0.55, 0, 0.1, 0.5, 0.04, 0.05, ROPE);
}

function buoys(b: Batch, r: R) {
  const at: [number, number][] = [[-0.35, 0], [0.35, 0.05], [0, 0.45]];
  for (const [x, z] of at) {
    const col = FLOAT[Math.floor(r() * 3)];
    b.ball(x, 0.3, z, 0.3, 0.3, 0.3, col, r() * 3);
    b.cyl(x, 0.58, z, 0.04, 0.04, 0.16, 5, "#3a3d42");
    b.ball(x, 0.77, z, 0.07, 0.07, 0.07, "#3a3d42", 0);
  }
  b.annulus(0.9, 0.04, -0.1, 0.1, 0.26, 10, ROPE);
}

function drums(b: Batch, r: R) {
  for (const [x, z] of [[-0.35, 0], [0.4, 0.1], [0.05, 0.65]] as [number, number][]) {
    const col = DRUM[Math.floor(r() * 4)];
    b.cyl(x, 0, z, 0.28, 0.28, 0.85, 9, col);
    for (const y of [0.18, 0.5, 0.78]) b.cyl(x, y, z, 0.295, 0.295, 0.03, 9, shadeDown(col), false);
    b.cyl(x, 0.85, z, 0.1, 0.1, 0.03, 6, "#2a2d31");
  }
}

function shadeDown(col: string): string {
  const n = parseInt(col.slice(1), 16);
  const k = 0.7;
  const c = (v: number) => Math.round(v * k).toString(16).padStart(2, "0");
  return `#${c((n >> 16) & 255)}${c((n >> 8) & 255)}${c(n & 255)}`;
}

function trolley(b: Batch) {
  // a hand trolley tipped back on its wheels, with a box strapped on
  b.box(0, 0.1, 0, 0.5, 0.05, 0.4, "#6a6f76");
  b.frame(0, 0, 0, 0, () => {
    for (const sx of [-0.2, 0.2]) b.box(sx, 0.1, -0.2, 0.04, 1.1, 0.04, "#6a6f76");
    b.box(0, 1.15, -0.2, 0.48, 0.04, 0.04, "#2a2d31");
    b.box(0, 0.35, -0.16, 0.44, 0.05, 0.04, "#6a6f76");
  });
  for (const sx of [-0.3, 0.3]) b.ball(sx, 0.14, -0.2, 0.05, 0.14, 0.14, "#1d1d20", 0);
  b.box(0, 0.15, 0.02, 0.5, 0.35, 0.34, "#d8dcd8");
  b.box(0, 0.32, 0.02, 0.52, 0.03, 0.36, "#3a7ca0");
}

function rack(b: Batch, r: R) {
  // two posts and a cross-beam, a net draped over it and a row of floats along the top
  for (const sx of [-1.5, 1.5]) {
    b.box(sx, 0, 0, 0.14, 2.3, 0.14, "#5a4330");
    b.box(sx, 0, 0.55, 0.1, 0.05, 0.05, "#5a4330");
  }
  b.box(0, 2.15, 0, 3.3, 0.12, 0.14, "#6a5238");
  const col = NET[Math.floor(r() * 3)];
  b.box(0, 1.0, 0.05, 2.9, 1.15, 0.05, col);
  b.box(-0.9, 0.62, 0.05, 1.0, 0.45, 0.05, NET[1]);
  b.box(0.8, 0.7, 0.05, 1.3, 0.45, 0.05, NET[2]);
  for (let i = 0; i < 7; i++) b.ball(-1.35 + i * 0.45, 2.02, 0.1, 0.1, 0.1, 0.1, FLOAT[i % 3], r() * 3);
}

/** Draws every spot into the batch. Each is seeded by its own place, so removing one never changes how another looks. */
export function placeHarbour(layout: TownLayout, streets: StreetIndex, surface: Surface, b: Batch): HarbourSpot[] {
  const spots = harbourSpots(layout, streets);
  for (const s of spots) {
    const r = rng(`harbour-${s.kind}-${Math.round(s.x * 10)}-${Math.round(s.z * 10)}`);
    b.frame(s.x, surface(s.x, s.z) - 0.03, s.z, s.rot, () => {
      switch (s.kind) {
        case "fishBoxes": return fishBoxes(b, r);
        case "crates": return crates(b, r);
        case "pallet": return pallet(b, r);
        case "barrels": return barrels(b, r);
        case "pots": return pots(b, r);
        case "netPile": return netPile(b, r);
        case "rope": return rope(b);
        case "buoys": return buoys(b, r);
        case "drums": return drums(b, r);
        case "trolley": return trolley(b);
        case "rack": return rack(b, r);
      }
    });
  }
  return spots;
}
