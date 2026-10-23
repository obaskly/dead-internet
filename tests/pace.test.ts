import { beforeEach, describe, expect, it } from "vitest";
import { PACE_MAX, allowedPerDayFor, monthlyPace, nextPaceFactor, paceFactorFor, readPaceFactor, resetPaceCacheForTests } from "@/server/sim/pace";
import { getFlag, setFlag } from "@/server/settings";
import { memDb, setting } from "./helpers";

/** Mid-October: 16.5 days left. With a $30 budget and $14 spent, $16 is left, so a day can afford 16 / 16.5 * 0.95 = $0.92. */
const MID = Date.UTC(2026, 9, 15, 12);

describe("what a day can afford", () => {
  it("is the budget left spread over the days left, with 5% to spare", () => {
    expect(allowedPerDayFor(30, 14, MID)).toBeCloseTo((16 / 16.5) * 0.95, 3);
    expect(allowedPerDayFor(30, 0, Date.UTC(2026, 10, 1))).toBeCloseTo(0.95, 3); // the 1st: $30 over 30 days
    expect(allowedPerDayFor(30, 30, MID)).toBe(0);
    expect(allowedPerDayFor(30, 35, MID)).toBe(0);
  });
  it("copes with the last hours of the month (never divides by a vanishing amount of time)", () => {
    expect(allowedPerDayFor(30, 29, Date.UTC(2026, 9, 31, 23, 59))).toBeCloseTo((1 / 0.25) * 0.95, 3);
  });
});

describe("one step of the controller", () => {
  it("raises the slow-down while spending is over the allowance, lowers it while it is under, and holds inside the dead band", () => {
    expect(nextPaceFactor(1, 2)).toBeGreaterThan(1);
    expect(nextPaceFactor(3, 2)).toBeGreaterThan(3);
    expect(nextPaceFactor(3, 0.5)).toBeLessThan(3);
    expect(nextPaceFactor(3, 1.0)).toBe(3);
    expect(nextPaceFactor(3, 1.04)).toBe(3); // 4% over: not worth reacting to
    expect(nextPaceFactor(3, 0.95)).toBe(3);
  });
  it("is bounded: never below 1 (no speeding up past the natural pace), never above the maximum", () => {
    expect(nextPaceFactor(1, 0.1)).toBe(1);
    expect(nextPaceFactor(1, 0)).toBe(1);
    expect(nextPaceFactor(PACE_MAX, 50)).toBe(PACE_MAX);
    let f = 1;
    for (let i = 0; i < 5000; i++) f = nextPaceFactor(f, 30);
    expect(f).toBe(PACE_MAX);
  });
  it("is gentle: one step never more than a few percent, so the day/night cycle can't make it swing", () => {
    expect(nextPaceFactor(2, 3) / 2).toBeLessThan(1.08);
    expect(2 / nextPaceFactor(2, 0.3)).toBeLessThan(1.08);
  });
});

describe("the first estimate (a database with no history of the factor)", () => {
  const f = (spent24hUsd: number, o: { capUsd?: number; spentMonthUsd?: number; now?: number } = {}) => paceFactorFor({ capUsd: o.capUsd ?? 30, spentMonthUsd: o.spentMonthUsd ?? 14, spent24hUsd, now: o.now ?? MID });
  it("is 1 inside the allowance, in proportion to the overspend above it, capped at the maximum, and 1 with no budget set", () => {
    expect(f(0.9)).toBe(1);
    expect(f(0.96)).toBe(1);
    expect(f(1.84)).toBeCloseTo(2, 1);
    expect(f(100)).toBe(PACE_MAX);
    expect(f(0, { spentMonthUsd: 30 })).toBe(PACE_MAX);
    expect(f(5, { capUsd: 0 })).toBe(1);
  });
});

/**
 * The whole month in 10-minute steps. Spend per day at factor 1 is split the way it was measured live: the residents' own check-ins and the
 * low-priority nudges (both stretch with the factor), and replies/DMs (which never do).
 */
function simulateMonth(o: { own: number; nudge: number; replies: number; controller: "integral" | "proportional"; cap?: number }) {
  const cap = o.cap ?? 30;
  const start = Date.UTC(2026, 10, 1);
  const STEP = 10 * 60_000;
  const hist: number[] = [];
  let spent = 0, factor = 1, dsum = 0;
  let pausedDay: number | null = null;
  const daily: number[] = [];
  const factors: number[] = [];
  for (let i = 0; i < 30 * 144; i++) {
    const now = start + i * STEP;
    const hod = (i / 6) % 24;
    const cycle = (hod >= 7 && hod <= 22 ? 1 : 0.25) / ((16 + 8 * 0.25) / 24); // people are about four times as active by day as by night
    const allowed = allowedPerDayFor(cap, spent, now);
    const s24 = hist.slice(-144).reduce((a, b) => a + b, 0);
    factor = o.controller === "integral" ? (allowed <= 0 ? PACE_MAX : nextPaceFactor(factor, s24 / allowed)) : paceFactorFor({ capUsd: cap, spentMonthUsd: spent, spent24hUsd: s24, now });
    factors.push(factor);
    const cost = (((o.own + o.nudge) / factor + o.replies) / 144) * cycle;
    if (spent + cost >= cap) { pausedDay = i / 144; break; }
    spent += cost; hist.push(cost); dsum += cost;
    if ((i + 1) % 144 === 0) { daily.push(dsum); dsum = 0; }
  }
  return { spent, pausedDay, daily, factors, maxFactor: Math.max(...factors) };
}
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;

describe("over a whole month (simulated), with no daily limit", () => {
  it("a sustainable pace keeps the world alive all month: it never pauses and settles on what the budget can pay for", () => {
    for (const [own, nudge, replies] of [[0.6, 0.15, 0.35], [0.8, 0.2, 0.45]]) {
      const r = simulateMonth({ own, nudge, replies, controller: "integral" });
      expect(r.pausedDay, `${own}/${nudge}/${replies}`).toBeNull();
      expect(mean(r.daily.slice(-5))).toBeLessThan(1.15); // about $1 a day by the end, never starved and never overspending
    }
  });

  it("a livelier-than-affordable pace still lasts to the last day, instead of going silent for half the month", () => {
    const r = simulateMonth({ own: 1.15, nudge: 0.27, replies: 0.6, controller: "integral" }); // ~$2/day if left alone
    expect(r.pausedDay === null || r.pausedDay > 28.5).toBe(true);
    expect(r.maxFactor).toBeGreaterThan(2); // it had to work for it
  });

  it("an absurdly lively pace can't be saved (replies alone cost too much) but is slowed as far as the controller goes, and the hard stop holds", () => {
    const r = simulateMonth({ own: 3, nudge: 0.6, replies: 1.0, controller: "integral" });
    expect(r.maxFactor).toBe(PACE_MAX);
    expect(r.spent).toBeLessThanOrEqual(30);
  });

  it("with plenty of budget it does nothing at all", () => {
    const r = simulateMonth({ own: 0.3, nudge: 0.1, replies: 0.2, controller: "integral" });
    expect(r.pausedDay).toBeNull();
    expect(r.maxFactor).toBe(1);
    expect(r.spent).toBeLessThan(20);
  });

  it("WHY it is an integral controller: slow-down = overspend ratio (the first version) settles above the allowance and runs dry before the month is out", () => {
    const proportional = simulateMonth({ own: 0.8, nudge: 0.2, replies: 0.45, controller: "proportional" });
    const integral = simulateMonth({ own: 0.8, nudge: 0.2, replies: 0.45, controller: "integral" });
    expect(proportional.pausedDay).not.toBeNull();
    expect(proportional.pausedDay!).toBeLessThan(29);
    expect(integral.pausedDay).toBeNull();
  });
});

describe("the controller in the database", () => {
  beforeEach(() => resetPaceCacheForTests());
  const spend = (db: ReturnType<typeof memDb>, usd: number, at: number) =>
    db.prepare(`INSERT INTO api_usage (key_label, model, kind, status, cost_usd, created_real) VALUES ('key-1','m','agent_turn','ok',?,?)`).run(usd, at);
  const NOW = Date.UTC(2026, 9, 23, 13);

  it("starts from a sensible estimate when there is no history, and remembers its state in the database", () => {
    const db = memDb();
    setting(db, "budget.monthlyUsd", 30);
    expect(monthlyPace(db, NOW).factor).toBe(1); // nothing spent
    expect(getFlag(db, "pace.factor")).toBe("1");

    const hot = memDb();
    spend(hot, 10, NOW - 3_600_000); // $10 in the last hour, with $20 left for 8.4 days (about $2.3/day)
    const first = monthlyPace(hot, NOW);
    expect(first.factor).toBeGreaterThan(3); // the estimate: start close to where it will have to be
    expect(readPaceFactor(hot)).toBeCloseTo(first.factor, 2);
    expect(getFlag(hot, "pace.at")).toBe(String(NOW));
  });

  it("moves only by whole 10-minute steps, at most an hour's worth per call, and keeps pushing while spending stays over", () => {
    const db = memDb();
    setting(db, "budget.monthlyUsd", 30);
    monthlyPace(db, NOW); // initial: factor 1, nothing spent
    resetPaceCacheForTests();
    spend(db, 10, NOW + 60_000);
    expect(monthlyPace(db, NOW + 5 * 60_000).factor).toBe(1); // not a full step yet
    resetPaceCacheForTests();
    const after1 = monthlyPace(db, NOW + 11 * 60_000).factor;
    expect(after1).toBeGreaterThan(1); // one step
    resetPaceCacheForTests();
    const after2 = monthlyPace(db, NOW + 11 * 60_000 + 40 * 60_000).factor; // four more steps
    expect(after2).toBeGreaterThan(after1);
    resetPaceCacheForTests();
    const huge = monthlyPace(db, NOW + 11 * 60_000 + 40 * 60_000 + 30 * 3_600_000).factor; // a long gap counts as at most an hour of steps
    expect(huge / after2).toBeLessThan(2); // not a leap to the maximum
  });

  it("only reads when asked not to step (the web app must never move it), and returns to exactly 1 once spending is back inside the allowance", () => {
    const db = memDb();
    setting(db, "budget.monthlyUsd", 30);
    spend(db, 10, NOW - 3_600_000);
    const hot = monthlyPace(db, NOW).factor;
    expect(hot).toBeGreaterThan(1);
    resetPaceCacheForTests();
    expect(monthlyPace(db, NOW + 3 * 3_600_000, { step: false }).factor).toBeCloseTo(hot, 2); // reading changes nothing...
    expect(getFlag(db, "pace.at")).toBe(String(NOW)); // ...and writes nothing
    db.prepare(`DELETE FROM api_usage`).run();
    resetPaceCacheForTests();
    expect(monthlyPace(db, NOW + 3 * 3_600_000).factor).toBe(1); // nothing spent any more: fully back to normal
    expect(readPaceFactor(db)).toBe(1);
  });

  it("does nothing without a monthly budget, and never reads garbage as a slow-down", () => {
    const db = memDb();
    setting(db, "budget.monthlyUsd", 0.01);
    expect(monthlyPace(db, NOW).factor).toBeGreaterThanOrEqual(1);
    for (const junk of ["", "abc", "-3", "0.2", "NaN"]) { setFlag(db, "pace.factor", junk); expect(readPaceFactor(db), junk).toBe(1); }
    setFlag(db, "pace.factor", "99");
    expect(readPaceFactor(db)).toBe(PACE_MAX);
  });
});
