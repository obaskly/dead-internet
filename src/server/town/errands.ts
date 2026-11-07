import type { Character } from "../world/types";
import { dayOfWeek, MIN } from "../clock";
import { seeded } from "./geometry";

/**
 * Errands: the small chores that take a person out of the house on a rhythm, so a day has a haircut in it, or a loaf fetched, or the week's
 * shopping. Pure schedule (no database, no model): for each resident and each errand it decides whether they run it at all, how often, and the
 * exact slot of the current cycle, from seeded rolls. The slot is picked around the resident's own day: only a time when they are awake, not
 * on shift, and not at a weekly gathering. Whereabouts asks `errandNow`; the slow tick later notices the slot has passed and records it.
 *
 * Everything here is read by residents (as a line in their prompt and as a small memory). It stays ordinary and says nothing about how the
 * world is made or about the town's strange parts; `tests/plans.test.ts` scans the labels.
 */

const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export interface ErrandDef {
  id: string;
  /** a place id on the map */
  place: string;
  /** the first half of "<label>" in "You are out at X, <label>." and the memory. */
  label: string;
  /** a memory written when it is done: several wordings so no two read alike. `{place}` is replaced with the place's name. */
  done: string[];
  /** about how many days apart */
  everyDays: number;
  /** the UTC hours the errand can be run in */
  from: number;
  to: number;
  minutes: number;
  /** chance a resident does this one at all */
  share: number;
  /** a taste that raises the chance */
  likes?: RegExp;
  /** days of the week (0 = Sunday) when it is shut */
  shut?: number[];
}

export const ERRANDS: ErrandDef[] = [
  {
    id: "bank",
    place: "bank",
    label: "sorting something out at the bank",
    done: ["Went into {place} to sort out some paperwork.", "Spent twenty minutes in the queue at {place}.", "Paid something in at {place}."],
    everyDays: 21,
    from: 9.5,
    to: 16,
    minutes: 30,
    share: 0.5,
    shut: [0, 6],
  },
  {
    id: "haircut",
    place: "fade",
    label: "getting a haircut",
    done: ["Got my hair cut at {place}.", "Had a trim at {place}.", "Popped into {place} for a haircut."],
    everyDays: 35,
    from: 10,
    to: 17,
    minutes: 40,
    share: 0.9,
    shut: [0],
  },
  {
    id: "bread",
    place: "bakery",
    label: "picking up bread",
    done: ["Picked up bread at {place}.", "Ran down to {place} for a loaf.", "Fetched the bread from {place}."],
    everyDays: 3,
    from: 7,
    to: 11,
    minutes: 20,
    share: 0.5,
  },
  {
    id: "groceries",
    place: "market",
    label: "doing the shopping",
    done: ["Did the shopping at {place}.", "Stocked up at {place}.", "Got the week's groceries at {place}."],
    everyDays: 4,
    from: 9,
    to: 17.5,
    minutes: 45,
    share: 0.7,
  },
  {
    id: "books",
    place: "library",
    label: "returning and borrowing books",
    done: ["Swapped my books at {place}.", "Took the books back to {place} and picked out new ones.", "Went to {place} for something new to read."],
    everyDays: 12,
    from: 10,
    to: 18,
    minutes: 30,
    share: 0.2,
    likes: /book|read|librar|history|study|philosoph/i,
    shut: [0],
  },
];

export interface ErrandSlot {
  def: ErrandDef;
  /** sim ms */
  start: number;
  end: number;
}

/** "Is this person free to be out for this stretch?" supplied by whereabouts (awake, not on shift, not at a gathering). */
export type FreeFn = (from: number, to: number) => boolean;

const slotMemo = new Map<string, ErrandSlot | null>();
const MEMO_CAP = 20_000;

export function clearErrandMemo(): void {
  slotMemo.clear();
}

function interestsOf(c: Character): string {
  return [...c.interests, ...c.hobbies].join(" ");
}

/** Does this resident run this errand at all? Stable: decided once from who they are. */
export function runsErrand(c: Character, def: ErrandDef, workPlace: string | null): boolean {
  if (workPlace === def.place) return false; // they are there all day anyway
  const p = Math.min(0.95, def.share * (def.likes && def.likes.test(interestsOf(c)) ? 2.2 : 1));
  return seeded(`errand:${def.id}:${c.id}`)() < p;
}

/** The slot of the cycle that contains `day` (a day number since the epoch), or null if no suitable time was found in it. */
export function slotFor(c: Character, def: ErrandDef, day: number, free: FreeFn): ErrandSlot | null {
  const offset = Math.floor(seeded(`errand-offset:${def.id}:${c.id}`)() * def.everyDays);
  const cycle = Math.floor((day - offset) / def.everyDays);
  const key = `${c.id}|${def.id}|${cycle}`;
  if (slotMemo.has(key)) return slotMemo.get(key)!;

  const due = cycle * def.everyDays + offset;
  const spill = Math.min(3, def.everyDays - 1);
  const r = seeded(`errand-slot:${def.id}:${c.id}:${cycle}`);
  const span = def.minutes * MIN;
  let found: ErrandSlot | null = null;
  for (let d = due; d <= due + spill && !found; d++) {
    for (let attempt = 0; attempt < 2 && !found; attempt++) {
      const roll = r(); // always drawn, so a shut day does not shift the later attempts
      if (def.shut?.includes(dayOfWeek(d * DAY))) continue;
      const room = (def.to - def.from) * HOUR - span;
      if (room <= 0) continue;
      const start = d * DAY + def.from * HOUR + Math.floor((roll * room) / (5 * MIN)) * 5 * MIN;
      if (free(start, start + span)) found = { def, start, end: start + span };
    }
  }
  if (slotMemo.size >= MEMO_CAP) slotMemo.clear();
  slotMemo.set(key, found);
  return found;
}

/** The errand this resident is on at `now`, if any. */
export function errandNow(c: Character, now: number, workPlace: string | null, free: FreeFn): ErrandSlot | null {
  const day = Math.floor(now / DAY);
  for (const def of ERRANDS) {
    if (!runsErrand(c, def, workPlace)) continue;
    const s = slotFor(c, def, day, free);
    if (s && now >= s.start && now < s.end) return s;
  }
  return null;
}
