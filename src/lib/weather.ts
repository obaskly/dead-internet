/**
 * The weather over Port Vesper. It is a pure function of the date: nothing is stored and nothing is asked of a service, so every visitor
 * (and anything else that wants to know) sees the same sky at the same moment. It drifts slowly, like the real thing: cloud over many hours,
 * rain only under cloud, mist on still mornings, and a wetter, greyer winter than summer.
 */

export type WeatherKind = "clear" | "cloudy" | "overcast" | "mist" | "rain";

export interface Weather {
  kind: WeatherKind;
  /** how much of the sky is cloud, 0..1 */
  cover: number;
  /** how hard it is raining, 0..1 (0 = dry) */
  rain: number;
  /** how thick the mist is, 0..1 */
  mist: number;
  /** how much the sun is blotted out, 0..1 (cloud and rain; mist is counted separately) */
  gloom: number;
  /** a few words for the corner of the screen */
  label: string;
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number, a: number, b: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** A well-mixed number in [0, 1) for an integer and a salt. */
function lattice(i: number, salt: number): number {
  let h = (Math.imul(i | 0, 0x27d4eb2d) ^ Math.imul(salt | 0, 0x165667b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth one-dimensional noise in [0, 1]: random values at every `period`, eased between. Stretched so it spends time at both ends. */
function wave(t: number, period: number, salt: number): number {
  const sample = (p: number, s: number) => {
    const x = t / p;
    const i = Math.floor(x);
    const f = x - i;
    const e = f * f * (3 - 2 * f);
    return lattice(i, s) * (1 - e) + lattice(i + 1, s) * e;
  };
  const v = sample(period, salt) * 0.7 + sample(period / 2.7, salt + 101) * 0.3;
  return clamp01((v - 0.5) * 1.4 + 0.5);
}

/** 1 in the middle of winter, 0 in the middle of summer (the northern hemisphere: Port Vesper is cool and grey). */
function winterness(now: number): number {
  const year = new Date(now).getUTCFullYear();
  const doy = (now - Date.UTC(year, 0, 1)) / DAY;
  return 0.5 + 0.5 * Math.cos(((doy - 15) / 365) * Math.PI * 2);
}

const KIND_LABEL: Record<WeatherKind, string> = { clear: "clear", cloudy: "cloudy", overcast: "overcast", mist: "mist", rain: "rain" };

function describe(cover: number, rain: number, mist: number): { kind: WeatherKind; label: string } {
  if (rain > 0.55) return { kind: "rain", label: "heavy rain" };
  if (rain > 0.12) return { kind: "rain", label: rain > 0.3 ? "rain" : "light rain" };
  if (mist > 0.55) return { kind: "mist", label: "thick mist" };
  if (mist > 0.22) return { kind: "mist", label: "mist" };
  if (cover > 0.72) return { kind: "overcast", label: KIND_LABEL.overcast };
  if (cover > 0.4) return { kind: "cloudy", label: KIND_LABEL.cloudy };
  return { kind: "clear", label: KIND_LABEL.clear };
}

export function weatherFor(now: number): Weather {
  const winter = winterness(now);
  const cover = clamp01(wave(now, 19 * HOUR, 11) + 0.04 + (winter - 0.5) * 0.3);
  const humid = clamp01(wave(now, 15 * HOUR, 29) + 0.06 + (winter - 0.5) * 0.16);
  // rain needs wet air and a sky to fall from
  const rain = smooth(humid, 0.62, 0.95) * smooth(cover, 0.5, 0.8);
  // mist: still, damp air, deepest around dawn and thinning through the morning
  const d = new Date(now);
  const hour = d.getUTCHours() + d.getUTCMinutes() / 60;
  const dawn = Math.exp(-(((hour - 6.2) / 2.8) ** 2));
  const mist = smooth(wave(now, 23 * HOUR, 53) + (winter - 0.5) * 0.12, 0.64, 0.88) * (0.2 + 0.8 * dawn) * (1 - smooth(rain, 0, 0.6));
  const gloom = clamp01(cover * 0.78 + rain * 0.32);
  const { kind, label } = describe(cover, rain, mist);
  return { kind, cover, rain, mist, gloom, label };
}

/** The air temperature in degrees Celsius: cool all year, colder at night, colder still under a clear night sky, and drifting a few degrees from day to day. */
export function temperatureFor(now: number): number {
  const winter = winterness(now);
  const d = new Date(now);
  const hour = d.getUTCHours() + d.getUTCMinutes() / 60;
  const seasonal = 20 - 18 * winter;
  const daily = 4.5 * Math.cos(((hour - 15) / 24) * Math.PI * 2);
  const w = weatherFor(now);
  // a clear sky lets the heat out at night and lets the sun in by day
  const clearness = 1 - w.cover;
  const radiative = hour < 8 || hour >= 20 ? -3.5 * clearness : 2.0 * clearness;
  const drift = (wave(now, 41 * HOUR, 77) - 0.5) * 8;
  return Math.round((seasonal + daily + radiative + drift) * 10) / 10;
}

/** A fixed sky for looking at one kind of weather (tests and the `?weather=` view). */
export function presetWeather(kind: WeatherKind): Weather {
  const set = (cover: number, rain: number, mist: number): Weather => {
    const gloom = clamp01(cover * 0.78 + rain * 0.32);
    return { kind, cover, rain, mist, gloom, label: describe(cover, rain, mist).label };
  };
  if (kind === "clear") return set(0.12, 0, 0);
  if (kind === "cloudy") return set(0.55, 0, 0);
  if (kind === "overcast") return set(0.92, 0, 0);
  if (kind === "mist") return set(0.45, 0, 0.85);
  return set(0.95, 0.8, 0);
}

/**
 * How much the town's lamps and lit windows are wanted, 0..1: all the way up at night, and part of the way up on a dark, wet day (under
 * heavy cloud and rain people put the lights on at noon). A pure function of the two values the sky already computes.
 */
export function lampLevel(night: number, gloom: number): number {
  return Math.max(night, 0.65 * smooth(gloom, 0.55, 0.95));
}

/**
 * How wet the ground is, 0..1: soaked while it rains and drying over the hour after it stops. A pure function of the date, like the
 * weather itself.
 */
export function wetnessFor(now: number): number {
  let wet = 0;
  for (let k = 0; k <= 6; k++) {
    const r = weatherFor(now - k * 10 * 60_000).rain;
    wet = Math.max(wet, smooth(r, 0.05, 0.4) * (1 - k / 7));
  }
  return wet;
}

export function isWeatherKind(s: string | null): s is WeatherKind {
  return s === "clear" || s === "cloudy" || s === "overcast" || s === "mist" || s === "rain";
}
