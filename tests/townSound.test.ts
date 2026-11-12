import { describe, expect, it } from "vitest";
import {
  MASTER,
  SOUND_SPOTS,
  bellCount,
  bellDue,
  daylight,
  falloff,
  gullGap,
  hourIndex,
  hourOfDay,
  panFor,
  seaProximity,
  soundLevels,
  type SoundInput,
} from "@/lib/townSound";
import { WORLD } from "@/lib/town";

const HOUR = 3_600_000;
const noon = Date.UTC(2026, 5, 15, 12, 0, 0);

const base: SoundInput = {
  earX: 0, earZ: 0, camHeight: 12, zoomOut: 0.3, night: 0, hour: 12, wind: 0.3, rain: 0, surf: 0.3,
  crowd: 3, pubFolk: 0, busDist: Infinity, busMoving: false, walking: false,
};
const at = (o: Partial<SoundInput>): SoundInput => ({ ...base, ...o });

describe("distance falloff", () => {
  it("is 1 at the listener, half at the reference distance, and never rises with distance", () => {
    expect(falloff(0, 30)).toBe(1);
    expect(falloff(30, 30)).toBeCloseTo(0.5, 9);
    let prev = 2;
    for (let d = 0; d <= 600; d += 3) {
      const v = falloff(d, 30);
      expect(v).toBeLessThanOrEqual(prev + 1e-12);
      expect(v).toBeGreaterThan(0);
      prev = v;
    }
  });

  it("keeps the sea monotonic from the far north to the shore", () => {
    let prev = -1;
    for (let z = -100; z <= WORLD.shore + 20; z += 2) {
      const p = seaProximity(z);
      expect(p).toBeGreaterThanOrEqual(prev - 1e-12);
      expect(p).toBeLessThanOrEqual(1);
      prev = p;
    }
    expect(seaProximity(-90)).toBeLessThan(0.05);
    expect(seaProximity(WORLD.shore)).toBeCloseTo(1, 6);
  });

  it("makes the sea louder near the shore than in the north, and louder with more surf", () => {
    const shore = soundLevels(at({ earZ: 80 }));
    const north = soundLevels(at({ earZ: -90 }));
    expect(shore.sea).toBeGreaterThan(north.sea * 4);
    let prev = -1;
    for (let s = 0; s <= 1.0001; s += 0.1) {
      const v = soundLevels(at({ earZ: 80, surf: s }));
      expect(v.sea).toBeGreaterThanOrEqual(prev - 1e-12);
      expect(v.surf).toBeGreaterThanOrEqual(0);
      prev = v.sea;
    }
    expect(soundLevels(at({ earZ: 80, surf: 0 })).surf).toBe(0);
  });

  it("makes the bell louder the closer the listener is to the chapel", () => {
    let prev = 2;
    for (let d = 0; d <= 250; d += 10) {
      const v = soundLevels(at({ earX: SOUND_SPOTS.chapel.x + d, earZ: SOUND_SPOTS.chapel.z })).bell;
      expect(v).toBeLessThanOrEqual(prev + 1e-12);
      prev = v;
    }
  });

  it("makes the pub murmur only with people there and close by", () => {
    const near = soundLevels(at({ earX: SOUND_SPOTS.pub.x, earZ: SOUND_SPOTS.pub.z, pubFolk: 4 })).pub;
    const far = soundLevels(at({ earX: SOUND_SPOTS.pub.x + 120, earZ: SOUND_SPOTS.pub.z, pubFolk: 4 })).pub;
    const empty = soundLevels(at({ earX: SOUND_SPOTS.pub.x, earZ: SOUND_SPOTS.pub.z, pubFolk: 0 })).pub;
    expect(near).toBeGreaterThan(far * 5);
    expect(empty).toBe(0);
  });

  it("makes a bus audible only while it moves, and louder the nearer it is", () => {
    expect(soundLevels(at({ busDist: 5, busMoving: false })).bus).toBe(0);
    let prev = 2;
    for (let d = 0; d <= 200; d += 10) {
      const v = soundLevels(at({ busDist: d, busMoving: true })).bus;
      expect(v).toBeLessThanOrEqual(prev + 1e-12);
      prev = v;
    }
    expect(soundLevels(at({ busDist: Infinity, busMoving: true })).bus).toBeLessThan(0.01);
  });
});

describe("the sky", () => {
  it("has no rain sound in clear weather and more with heavier rain", () => {
    const dry = soundLevels(at({ rain: 0 }));
    expect(dry.rainHiss).toBe(0);
    expect(dry.rainPatter).toBe(0);
    let prevHiss = -1;
    let prevPat = -1;
    for (let r = 0; r <= 1.0001; r += 0.1) {
      const v = soundLevels(at({ rain: r }));
      expect(v.rainHiss).toBeGreaterThanOrEqual(prevHiss - 1e-12);
      expect(v.rainPatter).toBeGreaterThanOrEqual(prevPat - 1e-12);
      prevHiss = v.rainHiss;
      prevPat = v.rainPatter;
    }
    expect(prevHiss).toBeGreaterThan(0.2);
  });

  it("has gulls only by day, and rarely in the rain", () => {
    const harbour = { earX: SOUND_SPOTS.pier.x, earZ: SOUND_SPOTS.pier.z };
    const day = soundLevels(at({ ...harbour, night: 0 }));
    const dusk = soundLevels(at({ ...harbour, night: 0.5 }));
    const night = soundLevels(at({ ...harbour, night: 1, hour: 2 }));
    expect(day.gulls).toBeGreaterThan(0.5);
    expect(night.gulls).toBe(0);
    expect(dusk.gulls).toBeLessThan(day.gulls);
    const rainy = soundLevels(at({ ...harbour, rain: 0.8 }));
    expect(rainy.gulls).toBeLessThan(day.gulls * 0.3);
    // and nearer the water they call more readily than up in the north
    expect(soundLevels(at({ ...harbour })).gulls).toBeGreaterThan(soundLevels(at({ earX: 0, earZ: -90 })).gulls);
  });

  it("is quieter and darker at night: a smaller murmur, wind carried further", () => {
    const day = soundLevels(at({ night: 0, crowd: 8 }));
    const night = soundLevels(at({ night: 1, crowd: 8 }));
    expect(night.murmur).toBeLessThan(day.murmur);
    expect(night.night).toBe(1);
    expect(night.wind).toBeGreaterThanOrEqual(day.wind);
  });

  it("blows harder up high and with more wind", () => {
    expect(soundLevels(at({ camHeight: 150 })).wind).toBeGreaterThan(soundLevels(at({ camHeight: 3 })).wind);
    expect(soundLevels(at({ wind: 1 })).wind).toBeGreaterThan(soundLevels(at({ wind: 0 })).wind);
  });

  it("has a daylight curve that is dark at night and bright at noon", () => {
    expect(daylight(2)).toBe(0);
    expect(daylight(12)).toBe(1);
    expect(daylight(23)).toBe(0);
    expect(daylight(7)).toBeGreaterThan(0);
    expect(daylight(7)).toBeLessThan(1);
  });
});

describe("the levels are always usable numbers", () => {
  const extreme = [NaN, Infinity, -Infinity, -1e12, 1e12, -1, 0, 0.5, 2, 1e-300];
  it("gives finite, bounded levels for any input, however broken", () => {
    for (const a of extreme) {
      for (const b of extreme) {
        const v = soundLevels({
          earX: a, earZ: b, camHeight: a, zoomOut: b, night: a, hour: b, wind: a, rain: b, surf: a,
          crowd: b, pubFolk: a, busDist: b, busMoving: a > 0, walking: b > 0,
        });
        for (const [k, x] of Object.entries(v)) {
          expect(Number.isFinite(x), `${k} for ${a},${b}`).toBe(true);
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThanOrEqual(1);
        }
        expect(v.master).toBe(MASTER);
      }
    }
  });

  it("keeps the master level modest", () => {
    expect(MASTER).toBeLessThanOrEqual(0.6);
    expect(MASTER).toBeGreaterThan(0);
  });

  it("gives a pan in -1..1 that never fails, and is 0 with no direction", () => {
    expect(panFor(0, 0, 0, 0, 0, 1)).toBe(0);
    expect(panFor(0, 0, 50, 0, 0, 0)).toBe(0);
    for (const a of extreme) for (const b of extreme) {
      const p = panFor(a, b, b, a, a, b);
      expect(Number.isFinite(p)).toBe(true);
      expect(Math.abs(p)).toBeLessThanOrEqual(1);
    }
  });

  it("pans a source to the side it is on", () => {
    // facing north (-z): east (+x) is on the right
    expect(panFor(0, 0, 40, 0, 0, -1)).toBeGreaterThan(0.9);
    expect(panFor(0, 0, -40, 0, 0, -1)).toBeLessThan(-0.9);
    // ahead or behind: centred
    expect(Math.abs(panFor(0, 0, 0, -40, 0, -1))).toBeLessThan(0.05);
    // facing south the sides swap
    expect(panFor(0, 0, 40, 0, 0, 1)).toBeLessThan(-0.9);
    // right on top of the listener it is not hard to one side
    expect(Math.abs(panFor(0, 0, 0.5, 0, 0, -1))).toBeLessThan(0.1);
  });
});

describe("the chapel bell", () => {
  it("counts a 12-hour clock face and keeps quiet outside 07:00-22:00", () => {
    const want: Record<number, number> = { 7: 7, 8: 8, 9: 9, 10: 10, 11: 11, 12: 12, 13: 1, 14: 2, 15: 3, 16: 4, 17: 5, 18: 6, 19: 7, 20: 8, 21: 9, 22: 10 };
    for (let h = 0; h < 24; h++) expect(bellCount(h)).toBe(want[h] ?? 0);
    expect(bellCount(NaN)).toBe(0);
    expect(bellCount(Infinity)).toBe(0);
    expect(bellCount(-3)).toBe(0);
  });

  it("is silent at night in the level numbers too", () => {
    expect(soundLevels(at({ earX: SOUND_SPOTS.chapel.x, earZ: SOUND_SPOTS.chapel.z, hour: 3 })).bell).toBe(0);
    expect(soundLevels(at({ earX: SOUND_SPOTS.chapel.x, earZ: SOUND_SPOTS.chapel.z, hour: 13 })).bell).toBeGreaterThan(0.3);
  });

  it("reads the hour of day from a timestamp", () => {
    expect(hourOfDay(noon)).toBe(12);
    expect(hourOfDay(noon + 13 * HOUR)).toBe(1);
    expect(hourIndex(noon + 1)).toBe(hourIndex(noon));
    expect(hourIndex(noon + HOUR)).toBe(hourIndex(noon) + 1);
  });

  it("strikes once when the clock runs naturally across the hour, with the right count", () => {
    const hour = noon + HOUR; // 13:00
    let struck = hourIndex(hour - 5000);
    let total = 0;
    let prev = hour - 5000;
    for (let t = hour - 5000; t <= hour + 30_000; t += 300) {
      const d = bellDue(t, struck, prev);
      total += d.count;
      struck = d.struck;
      prev = t;
    }
    expect(total).toBe(1); // 13:00 is one stroke
    // and at 17:00 it is five
    const five = noon + 5 * HOUR;
    const d = bellDue(five + 100, hourIndex(five - 200), five - 200);
    expect(d.count).toBe(5);
    expect(d.struck).toBe(hourIndex(five));
  });

  it("does not strike after a jump, a stale tab, a late look or a night hour", () => {
    const h13 = noon + HOUR;
    const before = hourIndex(h13 - 1000);
    // the clock jumped forward onto the hour
    expect(bellDue(h13 + 1000, before, h13 - 60_000).count).toBe(0);
    // a tab that slept through the hour and woke 5 s after it
    expect(bellDue(h13 + 5000, before, h13 - 600_000).count).toBe(0);
    // first look is already well past the hour (more than 20 s in)
    expect(bellDue(h13 + 40_000, before, h13 + 39_900).count).toBe(0);
    // a skipped hour (jumped two hours ahead) is not a backlog of strikes
    const jumped = bellDue(noon + 3 * HOUR + 500, hourIndex(noon), noon + 3 * HOUR);
    expect(jumped.count).toBe(0);
    expect(jumped.struck).toBe(hourIndex(noon + 3 * HOUR));
    // a night hour is counted as handled but makes no sound
    const night = Date.UTC(2026, 5, 15, 23, 0, 0);
    const d = bellDue(night + 100, hourIndex(night - 200), night - 200);
    expect(d.count).toBe(0);
    expect(d.struck).toBe(hourIndex(night));
  });

  it("never strikes twice for one hour, even if the clock is nudged back across it", () => {
    const h = noon + 5 * HOUR; // 17:00
    let struck = hourIndex(h - 300);
    let prev = h - 300;
    let total = 0;
    const clock = [h + 100, h + 400, h - 4000, h + 200, h + 500, h + 800];
    for (const t of clock) {
      const d = bellDue(t, struck, prev);
      total += d.count;
      struck = d.struck;
      prev = t;
    }
    expect(total).toBe(5);
  });

  it("follows a clock set far back, quietly, then strikes the next real hour", () => {
    const later = noon + 5 * HOUR;
    const d1 = bellDue(noon - 20 * HOUR + 3000, hourIndex(later), later);
    expect(d1.count).toBe(0);
    expect(d1.struck).toBe(hourIndex(noon - 20 * HOUR + 3000));
    // from there the next hour boundary is heard
    const nextHour = Date.UTC(2026, 5, 15, 12, 0, 0) - 20 * HOUR + 3 * HOUR; // some later whole hour
    const here = bellDue(nextHour + 100, hourIndex(nextHour - 200), nextHour - 200);
    expect(here.struck).toBe(hourIndex(nextHour));
  });

  it("survives broken numbers", () => {
    for (const t of [NaN, Infinity, -Infinity]) {
      const d = bellDue(t, 5, t);
      expect(Number.isFinite(d.count)).toBe(true);
      expect(d.count).toBe(0);
    }
  });
});

describe("gull timing", () => {
  it("never calls twice within 4 seconds and spaces calls out when gulls are less ready", () => {
    for (let r = 0; r <= 1.0001; r += 0.05) for (let k = 0; k <= 1.0001; k += 0.1) {
      const g = gullGap(r, k);
      expect(g).toBeGreaterThanOrEqual(4);
      expect(Number.isFinite(g)).toBe(true);
    }
    expect(gullGap(0.5, 0.2)).toBeGreaterThan(gullGap(0.5, 1));
    expect(gullGap(NaN, NaN)).toBeGreaterThanOrEqual(4);
    expect(Number.isFinite(gullGap(0.5, 0))).toBe(true);
  });
});
