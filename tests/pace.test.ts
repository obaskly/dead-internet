import { describe, expect, it } from "vitest";
import { paceFactorFor } from "@/server/sim/pace";

/** Mid-October: 16.5 days left. With a $30 budget and $14 spent, $16 is left, so a day can afford 16 / 16.5 * 0.95 = $0.92. */
const MID = Date.UTC(2026, 9, 15, 12);
const f = (spent24hUsd: number, o: { capUsd?: number; spentMonthUsd?: number; now?: number } = {}) =>
  paceFactorFor({ capUsd: o.capUsd ?? 30, spentMonthUsd: o.spentMonthUsd ?? 14, spent24hUsd, now: o.now ?? MID });

describe("the monthly pace (the only brake once there is no daily limit)", () => {
  it("does nothing while spending fits what the rest of the month can pay for (and has a little slack)", () => {
    expect(f(0)).toBe(1);
    expect(f(0.5)).toBe(1);
    expect(f(0.92)).toBe(1);
    expect(f(0.96)).toBe(1); // 4% over the allowance: inside the slack, no flapping
  });

  it("slows the world in proportion to the overspend", () => {
    expect(f(1.84)).toBeCloseTo(2, 1); // twice what a day can afford
    expect(f(1.38)).toBeCloseTo(1.5, 1);
  });

  it("never more than 4x, and always 4x once the month's budget is gone", () => {
    expect(f(50)).toBe(4);
    expect(f(0, { spentMonthUsd: 30 })).toBe(4);
    expect(f(0, { spentMonthUsd: 35 })).toBe(4);
  });

  it("only gets stricter as spending rises", () => {
    let last = 0;
    for (let spent = 0; spent <= 6; spent += 0.25) {
      const v = f(spent);
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
  });

  it("what a day can afford depends on the budget LEFT and the days LEFT: the same daily spend is fine early and a problem late", () => {
    const early = Date.UTC(2026, 9, 2, 12); // $28 left over 29.5 days: 28 / 29.5 * 0.95 = $0.90 a day affordable
    const late = Date.UTC(2026, 9, 28, 12); // $1.50 left over 3.5 days: 1.5 / 3.5 * 0.95 = $0.41 a day affordable
    expect(f(0.9, { spentMonthUsd: 2, now: early })).toBe(1);
    expect(f(0.9, { spentMonthUsd: 28.5, now: late })).toBeCloseTo(0.9 / 0.407, 1); // about 2.2x
  });

  it("is tolerant on the last day and when there is no budget configured", () => {
    expect(f(1, { spentMonthUsd: 29, now: Date.UTC(2026, 9, 31, 18) })).toBe(1); // $1 left, 6 hours to go: $3.80/day is affordable
    expect(f(3, { spentMonthUsd: 29.9, now: Date.UTC(2026, 9, 31, 23) })).toBe(4); // $0.1 left and $3 a day of spend
    expect(f(5, { capUsd: 0 })).toBe(1);
  });
});
