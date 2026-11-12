import { describe, expect, it } from "vitest";
import {
  boxesAround,
  boxesNear,
  insideFootprint,
  labelFade,
  placeReach,
  roomiestAzimuth,
  shortenBoom,
  type Footprint,
} from "@/lib/townCamera";

const box = (o: Partial<Footprint> = {}): Footprint => ({ x: 0, z: 0, rot: 0, hw: 5, hd: 5, h: 10, ...o });

describe("label fade", () => {
  it("is gone at the edges, fully there inside them and eased between", () => {
    expect(labelFade(20, 20, 100, 10)).toBe(0);
    expect(labelFade(100, 20, 100, 10)).toBe(0);
    expect(labelFade(60, 20, 100, 10)).toBe(1);
    const a = labelFade(24, 20, 100, 10);
    const b = labelFade(28, 20, 100, 10);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
    expect(b).toBeLessThan(1);
    expect(labelFade(5, 20, 100, 10)).toBe(0);
    expect(labelFade(300, 20, 100, 10)).toBe(0);
  });

  it("is monotonic up through the inner band and down through the outer band", () => {
    let prev = -1;
    for (let d = 20; d <= 30; d += 0.5) {
      const v = labelFade(d, 20, 100, 10);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-12);
      prev = v;
    }
    prev = 2;
    for (let d = 90; d <= 100; d += 0.5) {
      const v = labelFade(d, 20, 100, 10);
      expect(v).toBeLessThanOrEqual(prev + 1e-12);
      prev = v;
    }
  });

  it("has no inner edge when lo is 0 and no outer edge when hi is infinite", () => {
    expect(labelFade(0, 0, 100, 10)).toBe(1);
    expect(labelFade(0.1, 0, 100, 10)).toBe(1);
    expect(labelFade(1e6, 5, Infinity, 10)).toBe(1);
  });

  it("never returns anything outside 0..1 or NaN", () => {
    for (const d of [NaN, Infinity, -Infinity, -5, 0, 1e9]) {
      for (const band of [0, -1, 1e-9, 10, 1e9]) {
        const v = labelFade(d, 20, 100, band);
        expect(Number.isFinite(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("inside a footprint", () => {
  it("handles a rotated box and its height", () => {
    const f = box({ x: 10, z: 20, rot: Math.PI / 4, hw: 8, hd: 2, h: 6 });
    // along the rotated long axis
    expect(insideFootprint(f, 10 + 5 * Math.SQRT1_2, 3, 20 + 5 * Math.SQRT1_2, 0) || insideFootprint(f, 10 + 5 * Math.SQRT1_2, 3, 20 - 5 * Math.SQRT1_2, 0)).toBe(true);
    // the same distance off the long axis (across it) is outside
    const across = [
      insideFootprint(f, 10 + 5 * Math.SQRT1_2, 3, 20 + 5 * Math.SQRT1_2, 0),
      insideFootprint(f, 10 + 5 * Math.SQRT1_2, 3, 20 - 5 * Math.SQRT1_2, 0),
    ];
    expect(across.filter(Boolean)).toHaveLength(1);
    expect(insideFootprint(f, 10, 3, 20, 0)).toBe(true);
    expect(insideFootprint(f, 10, 7, 20, 0)).toBe(false); // above the roof
    expect(insideFootprint(f, 10, 7, 20, 2)).toBe(true); // padding lifts the roof line
    expect(insideFootprint(f, 30, 1, 20, 0)).toBe(false);
  });
});

describe("culling boxes", () => {
  const all = [box({ x: 0, z: 0 }), box({ x: 100, z: 0 }), box({ x: 0, z: 100 }), box({ x: 8, z: 0 })];
  it("keeps only boxes that could matter and reuses the output array", () => {
    const out: Footprint[] = [box({ x: 999 })];
    const r = boxesNear(out, all, 0, 0, 12);
    expect(r).toBe(out);
    expect(r.map((b) => `${b.x},${b.z}`)).toEqual(["0,0", "8,0"]);
    expect(boxesNear(out, all, 500, 500, 5)).toHaveLength(0);
  });

  it("drops a box the start point is itself inside of", () => {
    const out: Footprint[] = [];
    // a point on the roof deck at y 3 inside box 0 and also box 3 (x 3..13)
    const r = boxesAround(out, all, 4, 3, 0, 20);
    expect(r).toHaveLength(0);
    // the same x, z but far above the roofs: both count (the start is not inside either)
    const high = boxesAround(out, all, 4, 40, 0, 20);
    expect(high).toHaveLength(2);
    // standing beside them
    const beside = boxesAround(out, all, -9, 1, 0, 20);
    expect(beside.map((b) => b.x).sort()).toEqual([0, 8]);
  });
});

describe("boom shortening", () => {
  it("is the full length in the open", () => {
    expect(shortenBoom([], 0, 0, 1, 0, 1.5, 3, 12, 2)).toBe(12);
    expect(shortenBoom([box({ x: 100, z: 100 })], 0, 0, 1, 0, 1.5, 3, 12, 2)).toBe(12);
  });

  it("stops short of a wall in the way and never goes below the minimum", () => {
    // wall: a box from x 6 to 16 on the +x side of the target
    const wall = box({ x: 11, z: 0, hw: 5, hd: 20, h: 30 });
    const len = shortenBoom([wall], 0, 0, 1, 0, 1.5, 6, 12, 2, 0.6);
    expect(len).toBeLessThan(6);
    expect(len).toBeGreaterThanOrEqual(2);
    expect(len).toBeLessThanOrEqual(5.4 + 1e-9);
    const tight = shortenBoom([box({ x: 1, z: 0, hw: 4, hd: 20, h: 30 })], 0, 0, 1, 0, 1.5, 6, 12, 2.5);
    expect(tight).toBe(2.5);
  });

  it("clears a low box once the boom has risen above it", () => {
    const low = box({ x: 7, z: 0, hw: 1, hd: 3, h: 2 });
    // rises from 1 to 14 over 12 units: at x ~ 7 the eye is far above the 2-high box
    expect(shortenBoom([low], 0, 0, 1, 0, 1, 14, 12, 2, 0.2)).toBe(12);
    // a flat boom at head height hits it
    expect(shortenBoom([low], 0, 0, 1, 0, 1, 1, 12, 2, 0.2)).toBeLessThan(12);
  });

  it("works against a rotated footprint along any direction", () => {
    // a long thin building rotated 30 degrees, centred 8 units from the target
    const f = box({ x: 8, z: 0, rot: Math.PI / 6, hw: 1, hd: 12, h: 30 });
    const dirs = 24;
    let shortened = 0;
    for (let k = 0; k < dirs; k++) {
      const a = (k / dirs) * Math.PI * 2;
      const dx = Math.sin(a);
      const dz = Math.cos(a);
      const len = shortenBoom([f], 0, 0, dx, dz, 1.5, 4, 14, 0, 0.3);
      // whatever it gives, the whole run is clear
      for (let d = 0.5; d <= len + 1e-9; d += 0.5) {
        const y = 1.5 + (4 - 1.5) * (d / 14);
        expect(insideFootprint(f, dx * d, y, dz * d, 0.3), `dir ${k} at ${d}`).toBe(false);
      }
      if (len < 14) shortened++;
    }
    expect(shortened).toBeGreaterThan(0);
    expect(shortened).toBeLessThan(dirs);
  });

  it("ends up with an eye that is outside every footprint", () => {
    const boxes = [box({ x: 6, z: 0, hw: 3, hd: 3, h: 20, rot: 0.7 }), box({ x: -6, z: 2, hw: 3, hd: 5, h: 20, rot: 2.1 })];
    for (let k = 0; k < 72; k++) {
      const a = (k / 72) * Math.PI * 2;
      const len = shortenBoom(boxes, 0, 0, Math.sin(a), Math.cos(a), 1.5, 5, 10, 0.5, 0.6);
      const ex = Math.sin(a) * len;
      const ez = Math.cos(a) * len;
      const ey = 1.5 + (5 - 1.5) * (len / 10);
      if (len > 0.5) for (const b of boxes) expect(insideFootprint(b, ex, ey, ez, 0)).toBe(false);
    }
  });

  it("is safe with a zero direction or no length wanted", () => {
    expect(shortenBoom([box()], 0, 0, 0, 0, 1, 2, 10, 3)).toBe(3);
    expect(shortenBoom([box()], 0, 0, 1, 0, 1, 2, 0, 3)).toBe(3);
    expect(shortenBoom([box()], 0, 0, NaN, NaN, 1, 2, 10, 3)).toBe(3);
  });
});

describe("the roomiest direction", () => {
  it("keeps the asked direction when it is clear enough", () => {
    const r = roomiestAzimuth([box({ x: 50, z: 50 })], 0, 0, 1.2, 1.5, 4, 10, 8);
    expect(r.az).toBe(1.2);
    expect(r.len).toBe(10);
  });

  it("turns away from a wall behind it, towards open ground", () => {
    // az 0 points along +z; put a wall just ahead along +z
    const wall = box({ x: 0, z: 6, hw: 30, hd: 2, h: 40 });
    const r = roomiestAzimuth([wall], 0, 0, 0, 1.5, 4, 10, 8);
    expect(r.len).toBeGreaterThan(shortenBoom([wall], 0, 0, 0, 1, 1.5, 4, 10, 0));
    expect(r.len).toBeGreaterThanOrEqual(8);
    expect(Math.abs(Math.abs(r.az) - 0)).toBeGreaterThan(0.1);
    // the answer is a direction that really has that much room
    expect(shortenBoom([wall], 0, 0, Math.sin(r.az), Math.cos(r.az), 1.5, 4, 10, 0)).toBeCloseTo(r.len, 9);
  });

  it("settles for the best it can find when boxed in", () => {
    const ring = [
      box({ x: 5, z: 0, hw: 1, hd: 12, h: 50 }),
      box({ x: -5, z: 0, hw: 1, hd: 12, h: 50 }),
      box({ x: 0, z: 5, hw: 12, hd: 1, h: 50 }),
      box({ x: 0, z: -5, hw: 12, hd: 1, h: 50 }),
    ];
    const r = roomiestAzimuth(ring, 0, 0, 0.4, 1.5, 4, 10, 8);
    expect(Number.isFinite(r.az)).toBe(true);
    expect(r.len).toBeGreaterThanOrEqual(0);
    expect(r.len).toBeLessThan(8);
  });
});

describe("how far a place name reaches", () => {
  it("is short at street level and covers the town when pulled back", () => {
    expect(placeReach(8)).toBe(40);
    expect(placeReach(14)).toBeLessThan(50);
    expect(placeReach(85)).toBeGreaterThan(150);
    expect(placeReach(NaN)).toBe(40);
    for (let d = 2; d < 300; d += 3) expect(placeReach(d + 3)).toBeGreaterThanOrEqual(placeReach(d));
  });
});
