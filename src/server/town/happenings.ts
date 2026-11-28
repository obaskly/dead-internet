import { DAY, MIN } from "../clock";
import { weatherFor } from "@/lib/weather";
import { festiveSeason } from "@/lib/townSeason";
import { seeded } from "./layout";

/**
 * Small things that happen in Port Vesper on a given day: the bakery runs out of rye, a busker sets up at the market, the fountain is drained
 * for cleaning. A pure function of the date (seeded per UTC day, like the weather and the strays), so there is nothing to store, nothing to
 * migrate and no model call: the same moment always gives the same answer, on the server and in a test.
 *
 * Two readers: a resident who is standing at the place is told what is going on there (`whereYouAre`), and the town page lists what is on right
 * now. Both are ordinary daily life. Nothing here may touch the town's strange parts (the walls, the bricked-up door, the open sea, the shut
 * ferry terminal, the lighthouse) or how the world is made: `tests/happenings.test.ts` scans every line.
 */

export interface HappeningDef {
  id: string;
  place: string;
  /** a clause that reads after "Going on here:" and after the place name on the town page */
  text: string;
  /** earliest and latest hour of the (UTC) day it can start */
  from: number;
  to: number;
  /** how long it lasts, in hours: [shortest, longest] */
  lasts: [number, number];
  /** only in dry weather (somebody has to be outdoors for it) */
  dry?: boolean;
  weight: number;
  /** only on days this says yes to (the start of the UTC day, sim ms); such a happening is put on first, before the chance ones */
  on?: (day: number) => boolean;
}

const festiveDay = (day: number) => festiveSeason(day + 12 * 3600_000) !== null && new Date(day).getUTCMonth() === 11;
const weekend = (day: number) => [0, 6].includes(new Date(day).getUTCDay());

export const HAPPENINGS: HappeningDef[] = [
  { id: "bakery-buns", place: "bakery", text: "a tray of cinnamon buns has just come out and there is a queue for it", from: 7, to: 11, lasts: [1, 2], weight: 3 },
  { id: "grindhouse-filter", place: "grindhouse", text: "the espresso grinder is out of action, so it is filter coffee only today", from: 7, to: 13, lasts: [3, 6], weight: 3 },
  { id: "grindhouse-poetry", place: "grindhouse", text: "a poetry evening is chalked up by the door and people are drifting in with notebooks", from: 18, to: 19.5, lasts: [2, 3], weight: 2 },
  { id: "market-busker", place: "market", text: "a busker with an accordion has set up beside the fig stall", from: 10, to: 15, lasts: [2, 4], dry: true, weight: 3 },
  { id: "market-cheese", place: "market", text: "the cheese stall is clearing a crate at half price before it packs up", from: 14, to: 16.5, lasts: [1, 2], weight: 2 },
  { id: "park-match", place: "park", text: "a children's football match is going on across the lawn, with a lot of shouting from the side", from: 10, to: 14, lasts: [2, 3], dry: true, weight: 3 },
  { id: "park-fountain", place: "park", text: "the fountain has been drained for cleaning and two workers are scrubbing the basin", from: 9, to: 13, lasts: [3, 5], weight: 2 },
  { id: "park-kite", place: "park", text: "somebody is flying an enormous kite and a small crowd is following it round the path", from: 11, to: 16, lasts: [1, 3], dry: true, weight: 2 },
  { id: "library-sale", place: "library", text: "a table of withdrawn books has been set out in the lobby for a few coins each", from: 10, to: 13, lasts: [3, 5], weight: 3 },
  { id: "library-heating", place: "library", text: "the heating is being mended, so half the readers are keeping their coats on", from: 9, to: 12, lasts: [3, 6], weight: 2 },
  { id: "pier-angler", place: "pier", text: "a small crowd has gathered round an angler who says he has hooked something big", from: 9, to: 16, lasts: [1, 2], dry: true, weight: 2 },
  { id: "beach-sandcastles", place: "beach", text: "a sandcastle contest for children is being judged by a very serious man with a clipboard", from: 11, to: 14, lasts: [2, 3], dry: true, weight: 2 },
  { id: "pitch-fiveaside", place: "pitch", text: "a five-a-side tournament is running and teams are queuing for the next game", from: 15, to: 18, lasts: [2, 4], dry: true, weight: 3 },
  { id: "anchor-quiz", place: "anchor", text: "it is quiz night and every table has a team and a pencil", from: 19, to: 20, lasts: [2, 3], weight: 3 },
  { id: "anchor-chips", place: "anchor", text: "the kitchen has run out of chips and the barman is apologising to everyone who asks", from: 17, to: 20, lasts: [2, 3], weight: 2 },
  { id: "tacos-pineapple", place: "tacos", text: "there is a one-day special of grilled pineapple tacos, chalked on a board by the hatch", from: 11, to: 17, lasts: [3, 6], weight: 3 },
  { id: "tacos-generator", place: "tacos", text: "the generator has cut out and the whole queue is waiting for it to be coaxed back on", from: 12, to: 18, lasts: [1, 2], weight: 1 },
  { id: "hotel-wedding", place: "hotel", text: "a wedding party has arrived and the lobby is full of suitcases and balloons", from: 12, to: 16, lasts: [2, 4], weight: 2 },
  { id: "museum-school", place: "museum", text: "a school group in matching caps is being walked through the galleries", from: 10, to: 13, lasts: [2, 3], weight: 3 },
  { id: "playhouse-rehearsal", place: "playhouse", text: "a rehearsal is running late and snatches of a song drift out into the foyer", from: 15, to: 20, lasts: [2, 4], weight: 2 },
  // December: the Christmas market on the weekends before Christmas, and carol singers on a few evenings
  { id: "market-christmas", place: "market", text: "the Christmas market is on, with stalls of mulled wine, roast chestnuts and wooden toys", from: 10, to: 10, lasts: [7, 7], weight: 0, on: (d) => festiveDay(d) && weekend(d) && new Date(d).getUTCDate() <= 24 },
  { id: "chapel-carols", place: "chapel", text: "carol singers with lanterns are on the chapel steps, collecting for the hospital", from: 17, to: 18, lasts: [1.5, 2], weight: 0, on: (d) => festiveDay(d) && new Date(d).getUTCDate() >= 10 && new Date(d).getUTCDate() <= 24 && [3, 5, 6].includes(new Date(d).getUTCDay()) },
  { id: "vets-queue", place: "vets", text: "the waiting room is full of sneezing dogs, a cough is going round", from: 9, to: 15, lasts: [3, 5], weight: 2 },
];

export interface Happening {
  id: string;
  place: string;
  text: string;
  startSim: number;
  endSim: number;
}

/** A day's schedule never changes, so it is worked out once per day (and a few days are kept). */
const days = new Map<number, Happening[]>();

function raining(sim: number): boolean {
  return /rain/.test(weatherFor(sim).label);
}

function scheduleOf(dayIndex: number): Happening[] {
  const hit = days.get(dayIndex);
  if (hit) return hit;
  const r = seeded(`happenings:${dayIndex}`);
  const want = 1 + (r() < 0.6 ? 1 : 0) + (r() < 0.25 ? 1 : 0);
  const out: Happening[] = [];
  const taken = new Set<string>();
  // the fixed ones first (the Christmas market on a December Saturday); they use no rolls, so the chance ones stay as they were
  for (const def of HAPPENINGS) {
    if (!def.on || !def.on(dayIndex * DAY)) continue;
    const start = dayIndex * DAY + def.from * 60 * MIN;
    taken.add(def.place);
    out.push({ id: def.id, place: def.place, text: def.text, startSim: start, endSim: start + def.lasts[0] * 60 * MIN });
  }
  const pool = HAPPENINGS.filter((d) => !d.on);
  // the fixed ones count towards the day's few: a December Saturday has the market and at most two more
  for (let n = out.length; n < want && pool.length; n++) {
    const sum = pool.reduce((t, d) => t + d.weight, 0);
    let roll = r() * sum;
    let k = pool.length - 1;
    for (let j = 0; j < pool.length; j++) {
      roll -= pool[j].weight;
      if (roll <= 0) { k = j; break; }
    }
    const [def] = pool.splice(k, 1);
    if (taken.has(def.place)) continue;
    const start = dayIndex * DAY + Math.round((def.from + r() * (def.to - def.from)) * 4) * 15 * MIN;
    const length = Math.round((def.lasts[0] + r() * (def.lasts[1] - def.lasts[0])) * 4) * 15 * MIN;
    if (def.dry && raining(start)) continue; // nobody sets up a kite stall in the rain: the day simply has one fewer
    taken.add(def.place);
    out.push({ id: def.id, place: def.place, text: def.text, startSim: start, endSim: start + length });
  }
  if (days.size > 64) days.clear();
  days.set(dayIndex, out);
  return out;
}

/** Everything that is going on in town at this moment. */
export function happeningsAt(nowSim: number): Happening[] {
  const day = Math.floor(nowSim / DAY);
  return scheduleOf(day).filter((h) => nowSim >= h.startSim && nowSim < h.endSim);
}

/** What is going on at one place right now, or null. */
export function happeningAtPlace(nowSim: number, place: string): Happening | null {
  return happeningsAt(nowSim).find((h) => h.place === place) ?? null;
}

/** The whole day's list (for the operator's meter and for tests). */
export function happeningsOnDay(nowSim: number): Happening[] {
  return scheduleOf(Math.floor(nowSim / DAY));
}

export function happeningStats(nowSim: number): { now: number; today: number } {
  return { now: happeningsAt(nowSim).length, today: happeningsOnDay(nowSim).length };
}
