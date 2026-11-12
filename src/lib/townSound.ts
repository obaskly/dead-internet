/**
 * What the town sounds like, as numbers. Everything here is a pure function: a plain description of the moment (where the listener is, the
 * sky, the sea, who is about) goes in, and a set of loudness levels (0..1) comes out. The part that makes noise (components/town/sound.ts)
 * only has to move its gains toward these. No audio is involved, so it can be tested in node.
 */

import { WORLD } from "./town";

const clamp01 = (x: number) => (x > 1 ? 1 : x > 0 ? x : 0);
/** Turn anything (NaN, Infinity, undefined) into a usable number. */
const num = (x: number, fallback = 0) => (Number.isFinite(x) ? x : fallback);
const smooth = (x: number, a: number, b: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Places the sound layers care about (the same coordinates the map draws them at). */
export const SOUND_SPOTS = {
  chapel: { x: -94, z: -64 },
  pub: { x: 2, z: -26 },
  pier: { x: 14, z: 87 },
  beach: { x: -104, z: 72 },
} as const;

/** How loud a source is at a distance: 1 at the listener, falling smoothly and never rising again. `ref` is the distance where it is half as loud (1 at 0, 0.5 at ref). */
export function falloff(dist: number, ref: number): number {
  const d = Math.max(0, num(dist, 1e6));
  const r = Math.max(1e-3, ref);
  const q = d / r;
  return 1 / (1 + q * q);
}

/** How much sea can be heard at a north-south position: nearly nothing in the far north, everything at the shore. */
export function seaProximity(z: number): number {
  return 0.03 + 0.97 * smooth(num(z), -20, WORLD.shore - 2);
}

/** Left-right pan, -1..1, for a source seen from a listener who faces along (fx, fz). */
export function panFor(earX: number, earZ: number, srcX: number, srcZ: number, fx: number, fz: number): number {
  const dx = num(srcX) - num(earX);
  const dz = num(srcZ) - num(earZ);
  fx = num(fx);
  fz = num(fz);
  const len = Math.hypot(dx, dz);
  const fl = Math.hypot(fx, fz);
  if (!(len >= 1e-6) || !(fl >= 1e-6) || !Number.isFinite(len) || !Number.isFinite(fl)) return 0;
  // the listener's right-hand side on the ground plane (x east, z south, y up, looking along f): right = (-fz, fx)
  const cross = (dx * -fz + dz * fx) / (len * fl);
  // sources very close by are not hard to one side
  return Math.max(-1, Math.min(1, cross)) * smooth(len, 0, 12);
}

/** How many times the chapel bell strikes at a given UTC hour (an ordinary clock face: 1..12), or 0 outside the day hours 07:00..22:00. */
export function bellCount(hourUtc: number): number {
  const h = Math.floor(num(hourUtc, -1));
  if (h < 7 || h > 22) return 0;
  return h % 12 === 0 ? 12 : h % 12;
}

/** The hour number of a millisecond timestamp, as a whole count since 1970 (changes once an hour, on the hour, UTC). */
export function hourIndex(nowMs: number): number {
  return Math.floor(num(nowMs) / 3_600_000);
}

/** The UTC hour of day (0..23) of a timestamp. */
export function hourOfDay(nowMs: number): number {
  const i = hourIndex(nowMs);
  return ((i % 24) + 24) % 24;
}

/** Daylight, 0..1, from the UTC hour: a rough day curve that is good enough to decide when gulls call and the town murmurs. */
export function daylight(hourFrac: number): number {
  const h = num(hourFrac, 12);
  return smooth(h, 5.5, 8) * (1 - smooth(h, 18.5, 21.5));
}

/** One moment of the town, as far as sound goes. */
export interface SoundInput {
  /** where the listener is (the "ear"), world units */
  earX: number;
  earZ: number;
  /** height of the camera above the ground, and how far zoomed out the visitor is (0 = close, 1 = far) */
  camHeight: number;
  zoomOut: number;
  /** 0 = broad daylight, 1 = the dead of night */
  night: number;
  /** UTC hour of day with a fraction (0..24) */
  hour: number;
  /** the wind, 0..1 (the same number the grass and sea use) */
  wind: number;
  /** how hard it rains, 0..1 */
  rain: number;
  /** how much surf is on the beach right now, 0..1 */
  surf: number;
  /** residents outdoors, weighted by how close they are to the listener (a count: 0 = nobody) */
  crowd: number;
  /** residents really at The Anchor, a count */
  pubFolk: number;
  /** distance to the nearest running bus (Infinity if none) and whether it is moving */
  busDist: number;
  busMoving: boolean;
  /** walking with a resident (the listener is at street level) */
  walking: boolean;
}

export interface SoundLevels {
  master: number;
  sea: number;
  /** a soft low rumble under the sea, rising with the surf */
  surf: number;
  wind: number;
  rainHiss: number;
  rainPatter: number;
  /** how readily gulls call, 0..1 (not a gain: the chance scale) */
  gulls: number;
  /** loudness of a gull call when one comes */
  gullGain: number;
  murmur: number;
  pub: number;
  bus: number;
  /** loudness of a chapel bell strike */
  bell: number;
  /** a night tint: 0..1, used to darken the tone of the murmur and open the wind up */
  night: number;
}

/** The overall loudness, kept modest: the page should never startle anyone. */
export const MASTER = 0.55;

export function soundLevels(raw: SoundInput): SoundLevels {
  const night = clamp01(num(raw.night));
  const day = 1 - night;
  const wind = clamp01(num(raw.wind));
  const rain = clamp01(num(raw.rain));
  const surf = clamp01(num(raw.surf));
  const zoom = clamp01(num(raw.zoomOut));
  const height = Math.max(0, num(raw.camHeight));
  const high = smooth(height, 4, 90);
  const hour = num(raw.hour, 12);
  const ear = { x: num(raw.earX), z: num(raw.earZ) };

  // night carries the long sounds further and quiets the small ones
  const carry = 1 + 0.35 * night;
  // zooming out turns the picture into a distant one: less detail, more air
  const near = 1 - 0.6 * zoom;

  // ---- the sea: always there near the shore, a long slow wash, more of it when the surf is up
  const prox = seaProximity(ear.z);
  const sea = clamp01(prox * (0.22 + 0.5 * surf) * carry * (0.8 + 0.2 * (1 - zoom)));
  const surfRumble = clamp01(prox * surf * 0.5 * carry);

  // ---- the wind: always a little, more up high and in a blow
  const windLevel = clamp01((0.04 + 0.34 * wind * wind + 0.2 * high * (0.4 + wind)) * carry);

  // ---- the rain: a bright hiss and a duller patter; a little less from far above
  const rainHiss = clamp01(smooth(rain, 0.02, 0.9) * 0.34 * (1 - 0.3 * high));
  const rainPatter = clamp01(smooth(rain, 0.05, 0.9) * 0.3 * near);

  // ---- the gulls: by day, near the water, rarely in rain, never at night
  const waterNear = Math.max(
    falloff(Math.hypot(ear.x - SOUND_SPOTS.pier.x, ear.z - SOUND_SPOTS.pier.z), 60),
    falloff(Math.hypot(ear.x - SOUND_SPOTS.beach.x, ear.z - SOUND_SPOTS.beach.z), 60),
    prox * 0.6,
  );
  const dayGate = smooth(1 - night, 0.55, 0.9);
  const gulls = clamp01(dayGate * (0.12 + 0.88 * waterNear) * (1 - 0.85 * smooth(rain, 0.05, 0.5)));
  const gullGain = clamp01(0.35 * (0.4 + 0.6 * waterNear) * near);

  // ---- the town: people about, by day
  const crowd = Math.max(0, num(raw.crowd));
  const murmurBase = 1 - Math.exp(-crowd / 7);
  const murmur = clamp01(murmurBase * 0.3 * (0.35 + 0.65 * day) * near * (1 - 0.5 * smooth(rain, 0.1, 0.8)));

  // ---- the pub: warm and close, only when somebody is really there and the listener is near
  const pubDist = Math.hypot(ear.x - SOUND_SPOTS.pub.x, ear.z - SOUND_SPOTS.pub.z);
  const pubFolk = Math.max(0, num(raw.pubFolk));
  const pub = clamp01((1 - Math.exp(-pubFolk / 3)) * 0.42 * falloff(pubDist, 16) * (1 - 0.5 * zoom));

  // ---- the bus: a low engine, only while it moves
  const busDist = num(raw.busDist, 1e6);
  const bus = raw.busMoving ? clamp01(0.45 * falloff(busDist, 22) * (1 - 0.4 * zoom)) : 0;

  // ---- the bell: a strike is as loud as the listener is close
  const chapelDist = Math.hypot(ear.x - SOUND_SPOTS.chapel.x, ear.z - SOUND_SPOTS.chapel.z);
  const bell = clamp01(0.55 * falloff(chapelDist, 70) * carry * (hour >= 7 && hour < 23 ? 1 : 0));

  return {
    master: MASTER,
    sea,
    surf: surfRumble,
    wind: windLevel,
    rainHiss,
    rainPatter,
    gulls,
    gullGain,
    murmur,
    pub,
    bus,
    bell,
    night,
  };
}

/** The browser-storage key that remembers whether the visitor wanted the town's sound on. */
export const SOUND_KEY = "dw_town_sound";

/** How a gull call's gap is drawn: seconds until the next call, from a random 0..1 and how readily gulls call (0..1). Never returns less than 4 s. */
export function gullGap(rand01: number, readiness: number): number {
  const r = Math.min(1, Math.max(0, num(rand01)));
  const k = Math.max(0.05, clamp01(num(readiness)));
  return (5 + 22 * r) / k;
}

/**
 * Should the bell strike now? `struck` is the highest hour (as `hourIndex`) already dealt with and `prevMs` the clock at the previous look.
 * It strikes only for the very next hour, only within the first 20 seconds of it, and only when the clock ran on by a normal step since the
 * last look, so a clock that jumps (a test, a re-sync, a tab that slept through the hour) never replays or backlogs strikes. Returns how many times to strike (0 = not now) and the new `struck`.
 */
export function bellDue(nowMs: number, struck: number, prevMs: number = nowMs): { count: number; struck: number } {
  const h = hourIndex(nowMs);
  // the clock was set far back (a test, a re-sync): follow it quietly, so the next hour that really passes is heard
  if (num(nowMs) - num(prevMs) < -60_000) return { count: 0, struck: h };
  if (h <= struck) return { count: 0, struck };
  const into = num(nowMs) - h * 3_600_000;
  // the clock must have run on naturally across the hour: a jump (a test, a re-sync, a tab that slept) is not the hour striking
  const step = num(nowMs) - num(prevMs);
  const count = h === struck + 1 && into < 20_000 && step >= 0 && step <= 4_000 ? bellCount(hourOfDay(nowMs)) : 0;
  return { count, struck: h };
}

/** Read the saved choice; any trouble with storage means "off". */
export function savedSoundChoice(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) === "1";
  } catch {
    return false;
  }
}
