import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { buildLayout } from "@/server/town/layout";
import { WORLD, PAVEMENT, type TownLayout } from "@/lib/town";
import { Batch } from "@/components/town/batch";
import { StreetIndex } from "@/components/town/roads";
import { U, grass, pavement, asphalt, ground, weathered, leafLitter } from "@/components/town/materials";
import { tarGeometry, kerbGeometry, kerbSegments } from "@/components/town/surfaces";
import { buildBuildings } from "@/components/town/buildings";
import { buildSigns, packTiles, signLines, signMaterial, signQuads } from "@/components/town/signs";
import { HARBOUR_KINDS, harbourSpots, placeHarbour } from "@/components/town/harbour";
import type { SignRec } from "@/components/town/facade";

const crowd = (n: number) => {
  const where = ["Old Town", "Harbour", "Orlin", "Civic", "Calder", "Marrow", "Brightwater", "Westfield"];
  return Array.from({ length: n }, (_, i) => ({ seq: i + 1, username: `person_${i}`, location: where[i % where.length] }));
};
const lay = (): TownLayout => buildLayout(crowd(52));

const VERT = "#include <common>\n#include <begin_vertex>\nvoid main(){}";
const FRAG = "#include <common>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <emissivemap_fragment>\nvoid main(){\n#include <fog_fragment>\n#include <dithering_fragment>\n}";

/** Compiles a material's patch against a fake shader, the way three does, and hands back what the patch put in. */
function compile(m: THREE.Material) {
  const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: VERT, fragmentShader: FRAG };
  (m.onBeforeCompile as (s: unknown, r?: unknown) => void)(shader, undefined);
  return shader;
}

describe("wet surfaces share the weather", () => {
  const makers: [string, () => THREE.Material][] = [
    ["grass", grass],
    ["pavement", () => pavement()],
    ["asphalt", asphalt],
    ["ground", () => ground("#8a8a7a", 1)],
    ["soaked ground", () => ground("#c9b88a", 1, 0.12, "soak")],
    ["weathered walls", weathered],
    ["leaf litter", leafLitter],
  ];
  for (const [name, make] of makers) {
    it(`${name} reads the one wet and rain level, not a copy`, () => {
      const s = compile(make());
      expect(s.uniforms.uWet).toBe(U.wet);
      if (name !== "weathered walls") expect(s.uniforms.uRain).toBe(U.rain);
    });
  }

  it("the sign material reads the shared lamp level", () => {
    const s = compile(signMaterial(null));
    expect(s.uniforms.uLamp).toBe(U.lamp);
  });
});

describe("the worn road and the kerb", () => {
  it("are the same every time and need no canvas", () => {
    const l = lay();
    const idx = new StreetIndex(l);
    expect(typeof document).toBe("undefined");
    const a = tarGeometry(l, idx);
    const b = tarGeometry(l, idx);
    expect(Array.from(a.getAttribute("position").array)).toEqual(Array.from(b.getAttribute("position").array));
    expect(Array.from(a.getAttribute("aRoad").array)).toEqual(Array.from(b.getAttribute("aRoad").array));
    expect(a.getAttribute("position").count).toBeGreaterThan(1000);
    const k1 = kerbGeometry(l, idx);
    const k2 = kerbGeometry(l, idx);
    expect(Array.from(k1.getAttribute("position").array)).toEqual(Array.from(k2.getAttribute("position").array));
  });

  it("keeps the kerb out of side-street mouths, plazas and the sea", () => {
    const l = lay();
    const idx = new StreetIndex(l);
    const segs = kerbSegments(l, idx);
    expect(segs.length).toBeGreaterThan(200);
    for (const s of segs) {
      // inside another street's tar there would be a stripe across it: stay at least the pavement's width from the middle of any other street
      expect(idx.clearance(s.x, s.z, s.street)).toBeGreaterThanOrEqual(-1.1 - 0.5);
      expect(idx.inSquare(s.x, s.z, 0.5)).toBe(false);
      expect(s.x).toBeGreaterThan(WORLD.west);
      expect(s.x).toBeLessThan(WORLD.east);
    }
  });

  it("stays within the triangle ceiling", () => {
    const l = lay();
    const idx = new StreetIndex(l);
    const tri = (g: THREE.BufferGeometry) => g.getAttribute("position").count / 3;
    expect(tri(tarGeometry(l, idx))).toBeLessThan(30000);
    expect(tri(kerbGeometry(l, idx))).toBeLessThan(12000);
  });
});

describe("shop lettering", () => {
  const l = lay();
  const bd = buildBuildings(l);

  it("has words on every sign, and a sign for every named place but the park", () => {
    expect(bd.signs.length).toBeGreaterThan(30);
    for (const s of bd.signs) {
      expect(s.text.trim().length).toBeGreaterThan(0);
      expect(s.w).toBeGreaterThan(0);
      expect(s.h).toBeGreaterThan(0);
    }
    const said = bd.signs.map((s) => s.text.toLowerCase().replace(/\s+/g, " "));
    for (const p of l.places) {
      if (p.shape === "park") continue;
      const word = p.name.toLowerCase().split(" ").find((w) => w.length > 3 && w !== "the")?.replace(/'s$/, "") ?? p.name.toLowerCase();
      expect(said.some((t) => t.includes(word)), `${p.id} (${p.name}) has no sign`).toBe(true);
    }
  });

  it("builds no canvas where there is no document, and the old bars are used instead", () => {
    expect(buildSigns(bd.signs)).toBeNull();
  });

  it("is the same every time", () => {
    const again = buildBuildings(l);
    expect(again.signs).toEqual(bd.signs);
  });

  it("packs every sign on the atlas without overlap", () => {
    const { size, tiles } = packTiles(bd.signs);
    expect(tiles.length).toBe(bd.signs.length);
    for (const t of tiles) {
      expect(t.x).toBeGreaterThanOrEqual(0);
      expect(t.y).toBeGreaterThanOrEqual(0);
      expect(t.x + t.w).toBeLessThanOrEqual(size);
      expect(t.y + t.h).toBeLessThanOrEqual(size);
      expect(t.lines.length).toBeGreaterThan(0);
    }
    for (let i = 0; i < tiles.length; i++) {
      for (let j = i + 1; j < tiles.length; j++) {
        const a = tiles[i];
        const b = tiles[j];
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
        expect(apart, `tiles ${i} and ${j} overlap`).toBe(true);
      }
    }
  });

  it("splits a long name in two and keeps explicit line breaks", () => {
    expect(signLines("Vesper Savings Bank", 3)).toHaveLength(2);
    expect(signLines("Bank", 3)).toEqual(["Bank"]);
    expect(signLines("FRESH BREAD\nCAKES", 1)).toEqual(["FRESH BREAD", "CAKES"]);
  });

  it("faces every quad out of its wall, with the left edge on the left, whichever way the wall turns", () => {
    for (const rot of [0, Math.PI / 2, Math.PI, -Math.PI / 2, 0.7]) {
      const rec: SignRec = { x: 10, y: 3, z: 20, rot, w: 2, h: 0.5, text: "X", fg: "#fff", bg: null, lit: false, serif: false };
      const { tiles } = packTiles([rec]);
      const q = signQuads(tiles, 256);
      const p = q.position;
      // vertex 0 is the bottom-left, vertex 1 the bottom-right: the right-hand side as seen from outside is +x rotated by `rot`
      const rx = p[3] - p[0];
      const rz = p[5] - p[2];
      expect(rx).toBeCloseTo(Math.cos(rot) * 2, 5);
      expect(rz).toBeCloseTo(-Math.sin(rot) * 2, 5);
      // the winding (bl, br, tr) is counter-clockwise seen from the normal (sin rot, 0, cos rot)
      const up = [p[6] - p[3], p[7] - p[4], p[8] - p[5]];
      const right = [rx, p[4] - p[1], rz];
      const cross = [right[1] * up[2] - right[2] * up[1], right[2] * up[0] - right[0] * up[2], right[0] * up[1] - right[1] * up[0]];
      expect(cross[0] * Math.sin(rot) + cross[2] * Math.cos(rot)).toBeGreaterThan(0);
    }
  });
});

describe("the working quay", () => {
  const l = lay();
  const idx = new StreetIndex(l);

  it("is the same every time and draws a modest number of triangles", () => {
    const a = harbourSpots(l, idx);
    expect(harbourSpots(l, idx)).toEqual(a);
    expect(a.length).toBeGreaterThan(6);
    const b1 = new Batch();
    const b2 = new Batch();
    placeHarbour(l, idx, () => 0, b1);
    placeHarbour(l, idx, () => 0, b2);
    expect(b1.triangles).toBe(b2.triangles);
    expect(b1.triangles).toBeGreaterThan(300);
    expect(b1.triangles).toBeLessThan(12000);
  });

  it("uses only the kinds on its list, and has several of them", () => {
    const kinds = new Set(harbourSpots(l, idx).map((s) => s.kind));
    for (const k of kinds) expect(HARBOUR_KINDS).toContain(k);
    expect(kinds.size).toBeGreaterThanOrEqual(6);
  });

  it("keeps off the carriageways, the pavements and the plazas", () => {
    for (const s of harbourSpots(l, idx)) {
      expect(idx.clearance(s.x, s.z)).toBeGreaterThan(s.r);
      expect(idx.inSquare(s.x, s.z, s.r)).toBe(false);
    }
    expect(PAVEMENT).toBeGreaterThan(0);
  });

  it("keeps out of every building and house, and inside the walls and above the water", () => {
    const boxes = [...l.places.filter((p) => p.shape !== "beach" && p.shape !== "pier"), ...l.homes, ...l.spare];
    for (const s of harbourSpots(l, idx)) {
      expect(s.x).toBeGreaterThan(WORLD.west + 5);
      expect(s.x).toBeLessThan(WORLD.east - 5);
      expect(s.z).toBeLessThan(WORLD.shore);
      for (const bx of boxes) expect(Math.hypot(s.x - bx.x, s.z - bx.z)).toBeGreaterThan(Math.hypot(bx.w, bx.d) / 2 + s.r);
    }
  });

  it("shows nothing that floats and nothing that suggests the crossing runs", () => {
    // the word list is built from parts so this file does not carry them whole
    const banned = [["bo", "at"], ["sh", "ip"], ["hu", "ll"], ["ves", "sel"], ["din", "ghy"], ["fer", "ry"], ["can", "oe"], ["kay", "ak"]].map((p) => p.join(""));
    const text = readFileSync(join(process.cwd(), "src/components/town/harbour.ts"), "utf8").toLowerCase();
    for (const w of banned) expect(text.includes(w), `harbour.ts mentions ${w}`).toBe(false);
    for (const k of HARBOUR_KINDS) for (const w of banned) expect(k.toLowerCase().includes(w)).toBe(false);
  });
});

describe("the new town code", () => {
  it("draws nothing from the unseeded random generator", () => {
    const dir = join(process.cwd(), "src/components/town");
    for (const f of ["surfaces.ts", "signs.ts", "harbour.ts", "places.ts", "facade.ts", "ground.ts", "buildings.ts"]) {
      expect(readdirSync(dir)).toContain(f);
      const src = readFileSync(join(dir, f), "utf8");
      expect(src.includes("Math.random"), `${f} uses Math.random`).toBe(false);
    }
  });
});
