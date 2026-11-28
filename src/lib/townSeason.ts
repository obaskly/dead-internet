import { temperatureFor, weatherFor } from "./weather";

/**
 * The town's calendar dressing: when the Christmas lights go up and come down, which houses put a wreath on the door and when, who strings
 * lights along the gutter, and how much frost is on the cars on a cold clear morning. A pure function of the date (seeded per house), so the
 * server (what a resident is told) and the browser (what is drawn) always agree, with nothing stored.
 *
 * The lights go up on the Saturday before Advent Sunday (the fourth Sunday before Christmas Day) and come down on the morning after Twelfth
 * Night (7 January).
 */

const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** The streets the council strings lights across, and the square the tree stands in. */
export const FESTIVE_STREETS = ["vesper", "bell-street", "orlin-row", "quay-street"] as const;
export const FESTIVE_SQUARE = "Vesper Square";
/** The shops, cafes and public buildings with a front on the street that put a garland up for the season (see `shopDressed`). */
export const FESTIVE_PLACES = ["grindhouse", "bakery", "anchor", "fade", "radio", "vets", "estates", "library", "museum", "hotel", "playhouse", "bank"] as const;

/** 0..1 for a string and a salt: the same answer on the server and in the browser. */
export function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Advent Sunday of a year: four Sundays before Christmas Day (between 27 November and 3 December), midnight UTC. */
export function adventSunday(year: number): number {
  const xmas = Date.UTC(year, 11, 25);
  const dow = new Date(xmas).getUTCDay();
  return xmas - (dow === 0 ? 7 : dow) * DAY - 21 * DAY;
}

export interface FestiveSeason {
  /** when the lights went up: 09:00 UTC on the Saturday before Advent Sunday */
  from: number;
  /** when they come down: 10:00 UTC on 7 January */
  to: number;
}

/** The season this moment belongs to (this winter's, or last winter's in the first week of January), or null outside it. */
export function festiveSeason(now: number): FestiveSeason | null {
  const y = new Date(now).getUTCFullYear();
  for (const year of [y, y - 1]) {
    const from = adventSunday(year) - DAY + 9 * HOUR;
    const to = Date.UTC(year + 1, 0, 7, 10);
    if (now >= from && now < to) return { from, to };
  }
  return null;
}

export const isFestive = (now: number): boolean => festiveSeason(now) !== null;

/** Up from: a moment between `from` and `latest`, seeded by the key, on the hour; or null if this one never bothers. */
function upFrom(key: string, s: FestiveSeason, share: number, firstDay: number, lastDay: number): number | null {
  if (hash01(`${key}:yes:${new Date(s.from).getUTCFullYear()}`) >= share) return null;
  const days = firstDay + Math.floor(hash01(`${key}:day:${new Date(s.from).getUTCFullYear()}`) * (lastDay - firstDay + 1));
  const hour = 10 + Math.floor(hash01(`${key}:hour`) * 8);
  return s.from - 9 * HOUR + days * DAY + hour * HOUR;
}

/** A wreath on this house's front door right now? About half the houses, going up over the first three weeks. */
export function wreathOn(owner: string, now: number): boolean {
  const s = festiveSeason(now);
  if (!s) return false;
  const at = upFrom(`wreath:${owner}`, s, 0.55, 0, 20);
  return at !== null && now >= at;
}

/** Lights strung along this house's gutter right now? About one house in five, from the first fortnight of December. */
export function eavesLit(owner: string, now: number): boolean {
  const s = festiveSeason(now);
  if (!s) return false;
  const at = upFrom(`eaves:${owner}`, s, 0.22, 2, 16);
  return at !== null && now >= at;
}

/** A shop or cafe with a garland and lights in the window right now? All of the ones open to the public, over the first few days. */
export function shopDressed(place: string, now: number): boolean {
  const s = festiveSeason(now);
  if (!s) return false;
  const at = upFrom(`shop:${place}`, s, 1, 0, 4);
  return at !== null && now >= at;
}

/**
 * Frost on the grass, the roofs and the parked cars, 0..1: when the air is below freezing and it is not raining. It comes in on a cold clear
 * night and goes as the air warms in the morning.
 */
export function frostFor(now: number): number {
  const t = temperatureFor(now);
  if (t >= 0.5) return 0;
  if (weatherFor(now).rain > 0.12) return 0;
  return Math.min(1, (0.5 - t) / 3);
}
