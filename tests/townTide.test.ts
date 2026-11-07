import { describe, expect, it } from "vitest";
import { TIDE_HIGH, TIDE_LOW, surfFor, tideFor } from "@/lib/tide";
import { DRY_EDGE, SAND, sandY } from "@/components/town/beach";
import { buildLayout } from "@/server/town/layout";
import { WORLD } from "@/lib/town";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 10, 1);

describe("the tide", () => {
  it("stays between the datum's low and high and comes in and goes out about twice a day", () => {
    let lo = 1, hi = 0, turns = 0, prev = tideFor(T0).rising;
    for (let m = 0; m < 14 * 24 * 60; m += 5) {
      const t = tideFor(T0 + m * 60_000);
      expect(t.level).toBeGreaterThanOrEqual(TIDE_LOW - 1e-9);
      expect(t.level).toBeLessThanOrEqual(TIDE_HIGH + 1e-9);
      lo = Math.min(lo, t.frac);
      hi = Math.max(hi, t.frac);
      if (t.rising !== prev) turns++;
      prev = t.rising;
    }
    expect(lo).toBeLessThan(0.1);
    expect(hi).toBeGreaterThan(0.9);
    // two highs and two lows a day: about four turnings, over 14 days
    expect(turns).toBeGreaterThan(14 * 3);
    expect(turns).toBeLessThan(14 * 5);
  });
  it("is the same for everybody at the same moment", () => {
    expect(tideFor(T0 + 123456)).toEqual(tideFor(T0 + 123456));
  });
});

describe("the surf", () => {
  it("is often flat, sometimes rough, and comes in sets even on a rough day", () => {
    let flat = 0, rough = 0, n = 0;
    for (let h = 0; h < 24 * 60; h += 0.25) {
      const s = surfFor(T0 + h * HOUR);
      n++;
      if (s.now < 0.05) flat++;
      if (s.now > 0.5) rough++;
      expect(s.now).toBeGreaterThanOrEqual(0);
      expect(s.now).toBeLessThanOrEqual(1);
    }
    expect(flat / n).toBeGreaterThan(0.2);
    expect(flat / n).toBeLessThan(0.6);
    expect(rough / n).toBeGreaterThan(0.03);
    // pick a rough hour: within it the surf must rise and fall
    let at = T0;
    while (surfFor(at).sea < 0.7) at += HOUR / 4;
    expect(at - T0).toBeLessThan(10 * 24 * HOUR);
    const vals: number[] = [];
    for (let m = 0; m < 30; m += 0.5) vals.push(surfFor(at + m * 60_000).now);
    expect(Math.max(...vals) - Math.min(...vals)).toBeGreaterThan(0.2);
  });
});

describe("the beach", () => {
  const layout = buildLayout([]);
  const beach = layout.places.find((p) => p.id === "beach")!;

  it("shelves from level land through dry sand into the sea and never rises on the way", () => {
    for (let i = 1; i < SAND.length; i++) expect(SAND[i][1]).toBeLessThanOrEqual(SAND[i - 1][1]);
    expect(Math.abs(sandY(60))).toBeLessThan(0.01);
    expect(sandY(120)).toBeLessThan(sandY(90));
  });
  it("has dry sand wide enough to play and lie on, above the highest tide", () => {
    expect(DRY_EDGE - (beach.z - beach.d / 2)).toBeGreaterThanOrEqual(9);
    expect(sandY(DRY_EDGE)).toBeGreaterThan(TIDE_HIGH + 0.25);
  });
  it("is long enough to hold a beach, and stays inside the walls", () => {
    expect(beach.w).toBeGreaterThanOrEqual(60);
    expect(beach.x - beach.w / 2).toBeGreaterThan(WORLD.west);
    expect(beach.z + beach.d / 2).toBeLessThanOrEqual(DRY_EDGE);
  });
});
