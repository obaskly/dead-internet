import { describe, expect, it } from "vitest";
import { PUFFS, buildSmoke, fireLit, smokeShare } from "@/components/town/smoke";
import type { ChimneyRec } from "@/components/town/facade";

const stacks = (n: number): ChimneyRec[] => Array.from({ length: n }, (_, i) => ({ x: i * 7, y: 9, z: -i * 3, owner: i % 2 ? `home_${i}` : `place_${i}` }));
const at = (month: number) => Date.UTC(2026, month, 15, 12);

describe("chimney smoke", () => {
  it("burns more in the cold months and a little more at the ends of the day", () => {
    expect(smokeShare(at(0), 0)).toBeGreaterThan(smokeShare(at(6), 0));
    expect(smokeShare(at(11), 0)).toBeGreaterThan(smokeShare(at(4), 0));
    expect(smokeShare(at(6), 1)).toBeGreaterThan(smokeShare(at(6), 0));
    for (let m = 0; m < 12; m++) for (const n of [0, 0.5, 1]) {
      const s = smokeShare(at(m), n);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(1);
    }
  });

  it("never lights a fire in an empty house", () => {
    expect(fireLit(0, 1, false)).toBe(false);
    expect(fireLit(0.2, 0.5, true)).toBe(true);
    expect(fireLit(0.8, 0.5, true)).toBe(false);
  });

  it("draws a few puffs per chimney and nothing for a town without any", () => {
    const s = buildSmoke(stacks(10));
    expect(s.count).toBe(10);
    expect((s.mesh.geometry as unknown as { instanceCount: number }).instanceCount).toBe(10 * PUFFS);
    expect(() => buildSmoke([])).not.toThrow();
    expect(buildSmoke([]).lit()).toBe(0);
  });

  it("only the chimneys of people who are home, or of busy workplaces, can smoke", () => {
    const k = stacks(40);
    const s = buildSmoke(k);
    s.setActive(at(0), 1, new Set(), new Map());
    expect(s.lit()).toBe(0);
    s.setActive(at(0), 1, new Set(k.filter((x) => x.owner.startsWith("home")).map((x) => x.owner)), new Map(k.filter((x) => x.owner.startsWith("place")).map((x) => [x.owner, 3])));
    expect(s.lit()).toBeGreaterThan(20);
    for (const spot of s.litSpots()) expect(k.some((x) => x.owner === spot.owner)).toBe(true);
    // a workplace with nobody in it stays cold
    const w = buildSmoke(k);
    w.setActive(at(0), 1, new Set(), new Map(k.map((x) => [x.owner, 0])));
    expect(w.lit()).toBe(0);
  });

  it("is deterministic: the same town smokes the same chimneys", () => {
    const k = stacks(60);
    const home = new Set(k.map((x) => x.owner));
    const a = buildSmoke(k);
    const b = buildSmoke(k);
    a.setActive(at(9), 0.2, home, new Map());
    b.setActive(at(9), 0.2, home, new Map());
    expect(a.litSpots()).toEqual(b.litSpots());
  });

  it("a fire eases up and down instead of popping, and settles", () => {
    const k = stacks(6);
    const s = buildSmoke(k);
    const all = new Set(k.map((x) => x.owner));
    const attr = s.mesh.geometry.getAttribute("aOn") as unknown as { array: Float32Array };
    s.setActive(at(0), 1, all, new Map());
    s.step(0.1);
    const early = Array.from(attr.array).filter((v) => v > 0 && v < 1);
    expect(early.length).toBeGreaterThan(0);
    for (let i = 0; i < 200; i++) s.step(0.1);
    for (let i = 0; i < k.length * PUFFS; i++) expect([0, 1]).toContain(attr.array[i]);
    s.setActive(at(0), 1, new Set(), new Map());
    for (let i = 0; i < 200; i++) s.step(0.1);
    expect(Array.from(attr.array).every((v) => v === 0)).toBe(true);
  });
});
