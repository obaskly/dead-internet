import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildLayout } from "@/server/town/layout";
import { PAVEMENT, type TownLayout } from "@/lib/town";
import { FESTIVE_PLACES, FESTIVE_SQUARE, FESTIVE_STREETS, adventSunday, eavesLit, festiveSeason, frostFor, isFestive, shopDressed, wreathOn } from "@/lib/townSeason";
import { temperatureFor, weatherFor } from "@/lib/weather";
import { StreetIndex, distToStreet } from "@/components/town/roads";
import { buildBuildings } from "@/components/town/buildings";
import { Festive, SPAN, TREE, eaveLine, hang, lightSpans, pavementClutter, treeRadius, treeSpot, walkRing } from "@/components/town/festive";
import { U, frostedSolid, grass, ground, weathered } from "@/components/town/materials";
import * as THREE from "three";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const crowd = (n: number) => {
  const where = ["Old Town", "Harbour", "Orlin", "Civic", "Calder", "Marrow", "Brightwater", "Westfield"];
  return Array.from({ length: n }, (_, i) => ({ seq: i + 1, username: `person_${i}`, location: where[i % where.length] }));
};
const lay = (): TownLayout => buildLayout(crowd(52));

describe("the festive calendar", () => {
  it("finds Advent Sunday: the fourth Sunday before Christmas, between 27 November and 3 December", () => {
    const want: Record<number, string> = { 2025: "2025-11-30", 2026: "2026-11-29", 2027: "2027-11-28", 2028: "2028-12-03", 2029: "2029-12-02", 2030: "2030-12-01" };
    for (const [y, d] of Object.entries(want)) {
      const a = adventSunday(Number(y));
      expect(new Date(a).toISOString().slice(0, 10)).toBe(d);
      expect(new Date(a).getUTCDay()).toBe(0);
    }
    for (let y = 2020; y <= 2060; y++) {
      const a = new Date(adventSunday(y));
      expect(a.getUTCDay()).toBe(0);
      const days = (Date.UTC(y, 11, 25) - a.getTime()) / DAY;
      expect(days).toBeGreaterThanOrEqual(22);
      expect(days).toBeLessThanOrEqual(28);
    }
  });

  it("puts the lights up at 09:00 UTC on the Saturday before Advent Sunday and takes them down at 10:00 UTC on 7 January", () => {
    for (let y = 2026; y <= 2030; y++) {
      const from = adventSunday(y) - DAY + 9 * HOUR;
      expect(new Date(from).getUTCDay()).toBe(6);
      expect(isFestive(from - 1)).toBe(false);
      expect(isFestive(from)).toBe(true);
      expect(festiveSeason(from)).toEqual({ from, to: Date.UTC(y + 1, 0, 7, 10) });
      expect(isFestive(Date.UTC(y + 1, 0, 7, 10) - 1)).toBe(true);
      expect(isFestive(Date.UTC(y + 1, 0, 7, 10))).toBe(false);
    }
    // 2026: Saturday 28 November
    expect(new Date(festiveSeason(Date.UTC(2026, 11, 1))!.from).toISOString()).toBe("2026-11-28T09:00:00.000Z");
    expect(isFestive(Date.UTC(2026, 10, 20))).toBe(false);
    expect(isFestive(Date.UTC(2027, 5, 1))).toBe(false);
  });

  it("counts 1 to 6 January as last winter's season", () => {
    for (let d = 1; d <= 6; d++) {
      const s = festiveSeason(Date.UTC(2027, 0, d, 12));
      expect(s).not.toBeNull();
      expect(new Date(s!.from).getUTCFullYear()).toBe(2026);
    }
  });

  it("gives each house a wreath and gutter lights on its own day, the same every time, and only in the season", () => {
    const owners = crowd(60).map((c) => c.username);
    const s = festiveSeason(Date.UTC(2026, 11, 1))!;
    let wreaths = 0;
    let eaves = 0;
    for (const o of owners) {
      let wasW = false;
      let wasE = false;
      for (let t = s.from; t < s.to; t += 6 * HOUR) {
        const w = wreathOn(o, t);
        const e = eavesLit(o, t);
        expect(wreathOn(o, t)).toBe(w);
        // once up, it stays up until the season ends
        if (wasW) expect(w).toBe(true);
        if (wasE) expect(e).toBe(true);
        wasW = w;
        wasE = e;
      }
      if (wasW) wreaths++;
      if (wasE) eaves++;
      expect(wreathOn(o, s.from - 1)).toBe(false);
      expect(eavesLit(o, s.to)).toBe(false);
      expect(wreathOn(o, Date.UTC(2026, 6, 1))).toBe(false);
    }
    // about half the houses have a wreath, about one in five lights
    expect(wreaths).toBeGreaterThan(owners.length * 0.3);
    expect(wreaths).toBeLessThan(owners.length * 0.8);
    expect(eaves).toBeGreaterThan(owners.length * 0.05);
    expect(eaves).toBeLessThan(owners.length * 0.45);
    // not all on the same day
    const days = new Set(owners.map((o) => [...Array(21).keys()].find((d) => wreathOn(o, s.from + d * DAY + 23 * HOUR))).filter((d) => d !== undefined));
    expect(days.size).toBeGreaterThan(4);
  });

  it("dresses every shop within the first days of the season", () => {
    const s = festiveSeason(Date.UTC(2026, 11, 1))!;
    for (const p of FESTIVE_PLACES) {
      expect(shopDressed(p, s.from - 1)).toBe(false);
      expect(shopDressed(p, s.from + 5 * DAY)).toBe(true);
    }
  });

  it("has no frost above freezing or in the rain", () => {
    let frosty = 0;
    for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += 3 * HOUR) {
      const f = frostFor(t);
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThanOrEqual(1);
      if (temperatureFor(t) >= 0.5) expect(f).toBe(0);
      if (weatherFor(t).rain > 0.12) expect(f).toBe(0);
      if (f > 0) frosty++;
    }
    // it does happen, in winter
    expect(frosty).toBeGreaterThan(20);
    expect(frostFor(Date.UTC(2026, 6, 15, 5))).toBe(0);
  });
});

describe("the festive dressing", () => {
  const layout = lay();
  const streets = new StreetIndex(layout);

  it("names streets and a square that exist", () => {
    for (const id of FESTIVE_STREETS) expect(layout.streets.some((s) => s.id === id)).toBe(true);
    expect(layout.squares.some((q) => q.name === FESTIVE_SQUARE)).toBe(true);
    for (const id of FESTIVE_PLACES) expect(layout.places.some((p) => p.id === id)).toBe(true);
  });

  it("hangs every wire across its own street, high over the traffic, from poles on the kerb, never over a junction or a square", () => {
    const { spans, poles } = lightSpans(layout, streets, pavementClutter(layout, streets));
    expect(spans.length).toBeGreaterThan(15);
    for (const id of FESTIVE_STREETS) expect(spans.filter((s) => s.street === id).length).toBeGreaterThan(2);
    for (const s of spans) {
      const st = layout.streets.find((x) => x.id === s.street)!;
      const len = Math.hypot(s.a[0] - s.b[0], s.a[2] - s.b[2]);
      expect(len).toBeGreaterThan(st.width);
      expect(len).toBeLessThan(16);
      for (let t = 0; t <= 1.0001; t += 0.05) {
        const p = hang(s.a, s.b, SPAN.sag, t);
        // inside the street with its pavements
        expect(distToStreet(p[0], p[2], st)).toBeLessThanOrEqual(st.width / 2 + PAVEMENT + 1e-6);
        // a bus (3.3) and a lamp post (4.6) pass under it
        expect(p[1]).toBeGreaterThan(5);
        expect(streets.inSquare(p[0], p[2], 0)).toBe(false);
      }
      // its middle is over the clear road, not a junction
      const m = hang(s.a, s.b, 0, 0.5);
      expect(streets.clearance(m[0], m[2], st.id)).toBeGreaterThan(0);
      // the two ends are on opposite kerbs
      const side = (p: number[]) => {
        const a = st.pts[0];
        const b = st.pts[st.pts.length - 1];
        return Math.sign((b[0] - a[0]) * (p[2] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]));
      };
      expect(side(s.a)).toBe(-side(s.b));
    }
    const lamps = pavementClutter(layout, streets);
    for (const p of poles) {
      for (const [x, z, r] of lamps) expect(Math.hypot(p.x - x, p.z - z)).toBeGreaterThanOrEqual(r);
    }
  });

  it("stands the tree at the edge of the square, clear of the roads, the walkers round the fountain, the buildings and the trees", () => {
    const q = layout.squares.find((s) => s.name === FESTIVE_SQUARE)!;
    const t = treeSpot(layout, streets)!;
    expect(t).not.toBeNull();
    const d = Math.hypot(t.x - q.x, t.z - q.z);
    expect(d).toBeGreaterThan(walkRing(q) + TREE.r + 0.5);
    // the fountain is 3.2 across
    expect(d - TREE.r).toBeGreaterThan(3.2 + 1);
    expect(d).toBeLessThan(q.r + 3);
    expect(streets.clearance(t.x, t.z)).toBeGreaterThan(TREE.r);
    for (const [x, z, s] of layout.trees) expect(Math.hypot(x - t.x, z - t.z)).toBeGreaterThan(TREE.r + s);
    // the branches never reach out further than the foot of the tree
    for (let y = 0; y < TREE.h + 0.5; y += 0.1) expect(treeRadius(y)).toBeLessThanOrEqual(TREE.r);
  });

  it("knows where every style of house has its front gutter", () => {
    for (const h of layout.homes) {
      const e = eaveLine(h);
      expect(e.x1 - e.x0).toBeGreaterThan(h.w * 0.8);
      expect(e.y).toBeGreaterThan(2);
      expect(e.z).toBeGreaterThan(h.d / 2);
    }
  });

  it("builds nothing outside the season and everything in it", () => {
    const built = buildBuildings(layout);
    const f = new Festive(layout, streets, () => 0, built);
    f.update(Date.UTC(2026, 10, 20, 19));
    expect(f.stats().on).toBe(false);
    expect(f.group.children.length).toBe(0);
    expect(f.group.visible).toBe(false);
    f.update(Date.UTC(2026, 11, 18, 19));
    const s = f.stats();
    expect(s.on).toBe(true);
    expect(s.tree).toBe(true);
    expect(s.wreaths).toBeGreaterThan(5);
    expect(s.shops).toBe(FESTIVE_PLACES.length);
    expect(f.group.children.length).toBe(2);
    expect(s.triangles).toBeLessThan(60_000);
    // the wreaths go up over the weeks: fewer on the first day
    f.update(Date.UTC(2026, 10, 28, 12));
    expect(f.stats().wreaths).toBeLessThan(s.wreaths);
    // and it all comes down
    f.update(Date.UTC(2027, 0, 7, 11));
    expect(f.stats().on).toBe(false);
    expect(f.group.children.length).toBe(0);
    f.dispose();
    built.dispose();
  });

  it("only looks at the clock once a minute", () => {
    const built = buildBuildings(layout);
    const f = new Festive(layout, streets, () => 0, built);
    const t = Date.UTC(2026, 11, 18, 19);
    f.update(t);
    const mesh = f.group.children[0];
    f.update(t + 30_000);
    expect(f.group.children[0]).toBe(mesh);
    f.dispose();
    built.dispose();
  });
});

describe("frost in the materials", () => {
  const VERT = "#include <common>\n#include <begin_vertex>\nvoid main(){}";
  const FRAG = "#include <common>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <emissivemap_fragment>\nvoid main(){\n#include <fog_fragment>\n#include <dithering_fragment>\n}";
  const compile = (m: THREE.Material) => {
    const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: VERT, fragmentShader: FRAG };
    (m.onBeforeCompile as (s: unknown, r?: unknown) => void)(shader, undefined);
    return shader;
  };

  it("reads the shared frost value (not a copy) in the grass, the ground, the roofs and the street furniture", () => {
    for (const m of [grass(), ground("#ffffff", 4), weathered(), frostedSolid()]) {
      const s = compile(m);
      expect(s.uniforms.uFrost).toBe(U.frost);
      expect(s.fragmentShader).toContain("frosted(");
    }
    // the sand by the sea takes none
    expect(compile(ground("#ffffff", 1, 0.16, "soak", 0)).fragmentShader).not.toContain("frosted(diffuseColor");
  });

  it("is applied by the scene from the clock", () => {
    const src = readFileSync("src/components/townScene.ts", "utf8");
    expect(src).toContain("U.frost.value");
    expect(src).toContain("this.festive.update(");
  });
});
