import * as THREE from "three";
import type { SignRec } from "./facade";
import { U, patch } from "./materials";

/**
 * Real lettering. Every name board, door plate and menu board in the town is a `SignRec` (a place on a wall, a size, some words). All of them are
 * drawn once, at runtime, onto ONE canvas atlas, and drawn in the world as ONE mesh of quads: one extra draw call for every word in town.
 * Only generic font stacks are used, so nothing has to be loaded. Where there is no canvas (a test, a server) nothing is built and the old
 * stand-in bars are on the walls instead.
 */

const ATLAS_MAX = 2048;
const PAD = 4;
/** letters are drawn at about this many pixels per metre of board, then the whole set is shrunk if it does not fit one atlas */
const PX_PER_M = 140;
const MIN_W = 72;
const MAX_W = 1024;
const MIN_H = 24;
const MAX_H = 256;

const SERIF = "Georgia, 'Times New Roman', Times, serif";
const SANS = "'Arial Narrow', 'Helvetica Neue', Arial, Helvetica, sans-serif";

export interface Tile {
  rec: SignRec;
  /** top-left corner and size in the atlas, in pixels */
  x: number;
  y: number;
  w: number;
  h: number;
  lines: string[];
}

/** The lines a sign says. Explicit line breaks are kept; a short, tall-ish board with a spaced name is split into two balanced lines. */
export function signLines(text: string, aspect: number): string[] {
  const own = text.split("\n").map((s) => s.trim()).filter(Boolean);
  if (own.length > 1) return own.slice(0, 4);
  const one = own[0] ?? "";
  if (aspect >= 4.5 || !one.includes(" ") || one.length < 8) return one ? [one] : [];
  // break at the space nearest the middle
  let best = -1;
  for (let i = 0; i < one.length; i++) if (one[i] === " " && (best < 0 || Math.abs(i - one.length / 2) < Math.abs(best - one.length / 2))) best = i;
  return [one.slice(0, best).trim(), one.slice(best + 1).trim()];
}

/** Lays every sign out on a square atlas, shelf by shelf, shrinking all of them together until it fits. */
export function packTiles(recs: readonly SignRec[], max = ATLAS_MAX): { size: number; tiles: Tile[] } {
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  for (let scale = 1; scale > 0.1; scale *= 0.85) {
    const sized = recs.map((rec) => {
      const w = Math.round(clamp(rec.w * PX_PER_M * scale, MIN_W * scale, MAX_W));
      const h = Math.round(clamp((w * rec.h) / rec.w, MIN_H * scale, MAX_H));
      return { rec, w: Math.max(8, w), h: Math.max(8, h) };
    });
    // taller tiles first make for tidier shelves
    const order = sized.map((_, i) => i).sort((a, b) => sized[b].h - sized[a].h || a - b);
    const tiles: Tile[] = new Array(recs.length);
    let x = 0;
    let y = 0;
    let shelf = 0;
    let ok = true;
    for (const i of order) {
      const s = sized[i];
      if (x + s.w + PAD > max) {
        x = 0;
        y += shelf + PAD;
        shelf = 0;
      }
      if (y + s.h + PAD > max) {
        ok = false;
        break;
      }
      tiles[i] = { rec: s.rec, x, y, w: s.w, h: s.h, lines: signLines(s.rec.text, s.w / s.h) };
      x += s.w + PAD;
      shelf = Math.max(shelf, s.h);
    }
    if (!ok) continue;
    let top = 0;
    let right = 0;
    for (const t of tiles) {
      top = Math.max(top, t.y + t.h + PAD);
      right = Math.max(right, t.x + t.w + PAD);
    }
    const need = Math.max(top, right);
    const size = need <= 256 ? 256 : need <= 512 ? 512 : need <= 1024 ? 1024 : max;
    return { size, tiles };
  }
  return { size: 256, tiles: [] };
}

/** The quads: six vertices each, standing where the sign is, facing out of the wall, with the texture coordinates of its tile. */
export function signQuads(tiles: readonly Tile[], size: number): { position: Float32Array; uv: Float32Array; lit: Float32Array } {
  const position = new Float32Array(tiles.length * 18);
  const uv = new Float32Array(tiles.length * 12);
  const lit = new Float32Array(tiles.length * 6);
  tiles.forEach((t, i) => {
    const r = t.rec;
    // local +x is the board's right as seen from the front, and local +z points out of the wall
    const rx = Math.cos(r.rot) * r.w * 0.5;
    const rz = -Math.sin(r.rot) * r.w * 0.5;
    const hy = r.h * 0.5;
    const corner = (sx: number, sy: number): [number, number, number] => [r.x + rx * sx, r.y + hy * sy, r.z + rz * sx];
    const bl = corner(-1, -1);
    const br = corner(1, -1);
    const tr = corner(1, 1);
    const tl = corner(-1, 1);
    const u0 = t.x / size;
    const u1 = (t.x + t.w) / size;
    const vt = 1 - t.y / size;
    const vb = 1 - (t.y + t.h) / size;
    const pts = [bl, br, tr, bl, tr, tl];
    const uvs = [u0, vb, u1, vb, u1, vt, u0, vb, u1, vt, u0, vt];
    pts.forEach((p, k) => {
      position.set(p, i * 18 + k * 3);
      lit[i * 6 + k] = r.lit ? 1 : 0;
    });
    uv.set(uvs, i * 12);
  });
  return { position, uv, lit };
}

function rounded(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function drawTile(g: CanvasRenderingContext2D, t: Tile) {
  const { rec, x, y, w, h, lines } = t;
  g.save();
  g.beginPath();
  g.rect(x, y, w, h);
  g.clip();
  if (rec.bg) {
    g.fillStyle = rec.bg;
    rounded(g, x, y, w, h, Math.min(8, h * 0.12));
    g.fill();
  }
  if (lines.length) {
    const family = rec.serif ? SERIF : SANS;
    const words = rec.serif ? lines : lines.map((l) => l.toUpperCase());
    const lineH = (h * 0.88) / words.length;
    let size = Math.max(6, lineH * 0.82);
    const weight = rec.serif ? "bold" : "bold";
    g.font = `${weight} ${size}px ${family}`;
    let widest = 0;
    for (const l of words) widest = Math.max(widest, g.measureText(l).width);
    const room = w * 0.94;
    if (widest > room) {
      size *= room / widest;
      g.font = `${weight} ${size}px ${family}`;
    }
    g.fillStyle = rec.fg;
    g.textAlign = "center";
    g.textBaseline = "middle";
    const top = y + h / 2 - (lineH * (words.length - 1)) / 2;
    words.forEach((l, i) => g.fillText(l, x + w / 2, top + i * lineH));
  }
  g.restore();
}

/** The lettering material: a lit standard surface that shows the atlas, glows at night where a sign is lit, and shares the town's lamp level. */
export function signMaterial(map: THREE.Texture | null): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ map, transparent: true, depthWrite: false, roughness: 0.7, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  return patch(m, {
    key: "town-signs",
    uniforms: { uLamp: U.lamp },
    vertexHead: "attribute float aLit;\nvarying float vLit;",
    vertex: "vLit = aLit;",
    fragHead: "uniform float uLamp;\nvarying float vLit;",
    // the atlas is stored with alpha multiplied in, so the edge of a letter does not pick up a dark fringe
    fragColor: "diffuseColor.rgb /= max(diffuseColor.a, 0.001);",
    fragEmissive: "totalEmissiveRadiance += diffuseColor.rgb * vLit * uLamp * 1.6;",
  });
}

export interface SignSet {
  mesh: THREE.Mesh;
  dispose(): void;
}

/** Draws every sign onto one atlas and returns the one mesh that shows them all, or null where there is no canvas (or nothing to say). */
export function buildSigns(recs: readonly SignRec[]): SignSet | null {
  if (typeof document === "undefined" || !recs.length) return null;
  const { size, tiles } = packTiles(recs);
  if (!tiles.length) return null;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext("2d");
  if (!g) return null;
  for (const t of tiles) drawTile(g, t);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.premultiplyAlpha = true;
  map.anisotropy = 4;
  map.needsUpdate = true;
  const q = signQuads(tiles, size);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(q.position, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(q.uv, 2));
  geo.setAttribute("aLit", new THREE.BufferAttribute(q.lit, 1));
  // a normal for the lighting: the quad's own facing
  const normal = new Float32Array(tiles.length * 18);
  tiles.forEach((t, i) => {
    for (let k = 0; k < 6; k++) normal.set([Math.sin(t.rec.rot), 0, Math.cos(t.rec.rot)], i * 18 + k * 3);
  });
  geo.setAttribute("normal", new THREE.BufferAttribute(normal, 3));
  geo.computeBoundingSphere();
  const mat = signMaterial(map);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "signs";
  mesh.renderOrder = 3;
  mesh.frustumCulled = false;
  return {
    mesh,
    dispose() {
      geo.dispose();
      mat.dispose();
      map.dispose();
    },
  };
}
