import { describe, expect, it } from "vitest";
import { isWeatherKind, presetWeather, weatherFor, type WeatherKind } from "@/lib/weather";

const YEAR = Date.UTC(2026, 0, 1);
const STEP = 10 * 60_000;

function sweep(from: number, days: number, fn: (t: number, w: ReturnType<typeof weatherFor>) => void) {
  for (let t = from; t < from + days * 86400_000; t += STEP) fn(t, weatherFor(t));
}

describe("the weather over Port Vesper", () => {
  it("is the same for everyone at the same moment", () => {
    for (const t of [YEAR, YEAR + 123_456_789, Date.UTC(2026, 9, 24, 12), Date.UTC(2031, 5, 1, 3)]) {
      expect(weatherFor(t)).toEqual(weatherFor(t));
    }
  });

  it("keeps every number inside its range and always has a label", () => {
    sweep(YEAR, 365, (_, w) => {
      for (const v of [w.cover, w.rain, w.mist, w.gloom]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
        expect(Number.isFinite(v)).toBe(true);
      }
      expect(w.label.length).toBeGreaterThan(2);
    });
  });

  it("changes gradually: no jump from one sky to another within ten minutes", () => {
    let prev = weatherFor(YEAR);
    let worst = 0;
    sweep(YEAR + STEP, 365, (_, w) => {
      worst = Math.max(worst, Math.abs(w.cover - prev.cover), Math.abs(w.rain - prev.rain), Math.abs(w.mist - prev.mist));
      prev = w;
    });
    expect(worst).toBeLessThan(0.25);
  });

  it("is continuous over the turn of the year and of the day", () => {
    for (const edge of [Date.UTC(2027, 0, 1), Date.UTC(2026, 5, 1), Date.UTC(2026, 9, 24)]) {
      const a = weatherFor(edge - 60_000);
      const b = weatherFor(edge + 60_000);
      expect(Math.abs(a.cover - b.cover)).toBeLessThan(0.05);
      expect(Math.abs(a.rain - b.rain)).toBeLessThan(0.05);
      expect(Math.abs(a.mist - b.mist)).toBeLessThan(0.05);
    }
  });

  it("has every kind of weather over a year, and not too much of any", () => {
    const seen: Record<string, number> = {};
    let n = 0;
    sweep(YEAR, 365, (_, w) => {
      seen[w.kind] = (seen[w.kind] ?? 0) + 1;
      n++;
    });
    for (const k of ["clear", "cloudy", "overcast", "mist", "rain"] as WeatherKind[]) expect(seen[k] ?? 0, k).toBeGreaterThan(n * 0.03);
    expect(seen.rain / n).toBeLessThan(0.3);
    expect(seen.clear / n).toBeGreaterThan(0.15);
    expect(seen.clear / n).toBeLessThan(0.6);
  });

  it("only rains under cloud", () => {
    sweep(YEAR, 365, (_, w) => {
      if (w.rain > 0.1) expect(w.cover).toBeGreaterThan(0.45);
    });
  });

  it("is wetter in winter than in summer", () => {
    const share = (from: number, days: number) => {
      let wet = 0;
      let n = 0;
      sweep(from, days, (_, w) => {
        n++;
        if (w.rain > 0.12) wet++;
      });
      return wet / n;
    };
    const winter = share(Date.UTC(2026, 0, 1), 60);
    const summer = share(Date.UTC(2026, 5, 1), 60);
    expect(winter).toBeGreaterThan(summer);
  });

  it("keeps its mist for the early morning", () => {
    let morning = 0;
    let rest = 0;
    let mornings = 0;
    let others = 0;
    sweep(YEAR, 365, (t, w) => {
      const h = new Date(t).getUTCHours();
      if (h >= 4 && h < 9) {
        mornings++;
        if (w.mist > 0.22) morning++;
      } else {
        others++;
        if (w.mist > 0.22) rest++;
      }
    });
    expect(morning / mornings).toBeGreaterThan(rest / others);
  });

  it("is not thick mist and heavy rain at once", () => {
    sweep(YEAR, 365, (_, w) => {
      expect(w.mist > 0.5 && w.rain > 0.5).toBe(false);
      expect(w.mist * w.rain).toBeLessThan(0.2);
    });
  });

  it("gives the same day the same sky however it is asked", () => {
    const a = weatherFor(Date.UTC(2026, 2, 3, 9, 30));
    const b = weatherFor(Date.UTC(2026, 2, 3, 9, 30, 0, 0));
    expect(a).toEqual(b);
  });

  it("has a fixed sky for each kind, in range, that says what it is", () => {
    for (const k of ["clear", "cloudy", "overcast", "mist", "rain"] as WeatherKind[]) {
      const w = presetWeather(k);
      expect(w.kind).toBe(k);
      for (const v of [w.cover, w.rain, w.mist, w.gloom]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
    expect(presetWeather("rain").rain).toBeGreaterThan(0.5);
    expect(presetWeather("mist").mist).toBeGreaterThan(0.5);
    expect(presetWeather("clear").gloom).toBeLessThan(0.2);
  });

  it("accepts only its own names from the address bar", () => {
    expect(isWeatherKind("rain")).toBe(true);
    expect(isWeatherKind("snow")).toBe(false);
    expect(isWeatherKind(null)).toBe(false);
    expect(isWeatherKind("")).toBe(false);
  });
});
