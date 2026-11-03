import { DAY } from "../clock";
import type { Character } from "../world/types";
import { seeded } from "../town/layout";
import {
  hasPartner, hasPet, hasYoungChildren, isAdult, isRetired, isStudent, moneyIsTight, parentWord, petWord, rents, siblingWord,
} from "./profile";

/**
 * Everyday incidents. Each day, each resident has one seeded roll that either picks one of the incidents they could plausibly have
 * (a boiler can only break for someone who has a boiler to break, a sister can only ring someone who has a sister) or picks nothing.
 * Stateless: the day's incident is a pure function of the resident and the date, so "what is going on in their life" never needs storing
 * to be known. (resolve.ts writes the memory and moves the mood once, when the incident begins.)
 *
 * Every line is a plain statement about their life. Nothing here asks a resident to do, say or post anything.
 */
export interface LifeEvent {
  id: string;
  /** chance on any one day, for someone it could happen to */
  chance: number;
  /** how many days it is still on their mind / still going on */
  days: number;
  eligible: (c: Character) => boolean;
  /** present tense, while it is going on */
  now: (c: Character, v: number) => string;
  /** what they remember, past tense, written once when it starts */
  memory: (c: Character, v: number) => string;
  mood?: number;
  stress?: number;
  energy?: number;
  /** how sharply it registers (memory importance) */
  weight?: number;
}

const pick = <T,>(xs: T[], v: number): T => xs[Math.floor(v * xs.length) % xs.length];

export const EVENTS: LifeEvent[] = [
  {
    id: "boiler", chance: 0.008, days: 3, eligible: (c) => isAdult(c) && !/dorm/i.test(c.family), mood: -0.08, stress: 0.1, weight: 4.5,
    now: () => "The boiler at your place packed up and there is no hot water until it is fixed.",
    memory: () => "The boiler at your place packed up today, so no hot water until somebody comes to fix it.",
  },
  {
    id: "parcel_missing", chance: 0.01, days: 2, eligible: isAdult, mood: -0.05, stress: 0.05, weight: 3.5,
    now: (_c, v) => pick(["A parcel you were expecting is marked delivered, but it is not at your door.", "A parcel you ordered has gone missing somewhere between the depot and your door."], v),
    memory: (_c, v) => pick(["The tracking says your parcel was delivered, but there is nothing at your door.", "Your parcel never arrived, though the courier's page says it did."], v),
  },
  {
    id: "parcel_arrived", chance: 0.012, days: 1, eligible: isAdult, mood: 0.1, weight: 3,
    now: () => "That thing you ordered weeks ago finally turned up today.",
    memory: () => "The thing you ordered weeks ago finally arrived today, and it is exactly what you wanted.",
  },
  {
    id: "toothache", chance: 0.007, days: 3, eligible: isAdult, mood: -0.1, energy: -0.12, weight: 4,
    now: () => "A tooth has been aching since yesterday and chewing on that side hurts.",
    memory: () => "A tooth started aching badly, and you have an appointment you keep putting off.",
  },
  {
    id: "rent_rise", chance: 0.006, days: 4, eligible: rents, mood: -0.1, stress: 0.12, weight: 5,
    now: () => "Your landlord sent a letter: the rent goes up next month.",
    memory: () => "A letter from your landlord says the rent is going up next month, and you went through your numbers twice.",
  },
  {
    id: "sibling_rang", chance: 0.014, days: 1, eligible: (c) => siblingWord(c) !== null && isAdult(c), mood: 0.08, weight: 3.5,
    now: (c) => `Your ${siblingWord(c)} rang out of the blue and you talked for a good while.`,
    memory: (c, v) => `Your ${siblingWord(c)} rang unexpectedly and you ${pick(["talked for nearly an hour", "caught up properly for the first time in weeks", "laughed about something from years ago"], v)}.`,
  },
  {
    id: "scratch_card", chance: 0.004, days: 1, eligible: isAdult, mood: 0.15, weight: 3.5,
    now: () => "A scratch card you bought on a whim won a small prize, enough for a decent dinner.",
    memory: () => "A scratch card you bought on a whim won a small prize, about enough for a decent dinner out.",
  },
  {
    id: "cold", chance: 0.014, days: 4, eligible: () => true, mood: -0.08, energy: -0.2, weight: 3.5,
    now: (_c, v) => pick(["You have a cold: blocked nose, heavy head, and everything takes longer than it should.", "You have come down with a cold and your head feels stuffed with wool."], v),
    memory: () => "You woke up with a cold, the kind that makes the whole day feel slow.",
  },
  {
    id: "sore_back", chance: 0.008, days: 3, eligible: (c) => c.age >= 30, mood: -0.06, energy: -0.1, weight: 3.5,
    now: () => "Your back has been sore since the weekend and sitting for long makes it worse.",
    memory: () => "Your back went into a knot over the weekend and it has not let go.",
  },
  {
    id: "school_thing", chance: 0.02, days: 2, eligible: hasYoungChildren, stress: 0.05, weight: 3.5,
    now: (_c, v) => pick(["A note came home from school about something this week, and it needs sorting out.", "There is a school event this week and your kid has been talking about it non-stop."], v),
    memory: (_c, v) => pick(["A note came home from school about something this week, and you have to fit it in.", "Your kid came home with news from school that took half the evening to get to the bottom of."], v),
  },
  {
    id: "pet_vet", chance: 0.02, days: 2, eligible: hasPet, mood: -0.05, stress: 0.1, weight: 4.5,
    now: (c) => `${petName(c)} has been off their food and you booked a visit to the vet.`,
    memory: (c) => `${petName(c)} was not themselves today, so you booked a visit to the vet and kept an eye on them all evening.`,
  },
  {
    id: "noisy_neighbours", chance: 0.012, days: 2, eligible: isAdult, energy: -0.1, weight: 3,
    now: () => "The neighbours were loud until the small hours, and you slept in pieces.",
    memory: () => "The neighbours kept going until the small hours and you barely slept.",
  },
  {
    id: "good_news", chance: 0.012, days: 1, eligible: () => true, mood: 0.12, weight: 3.5,
    now: (_c, v) => pick(["A small piece of good news came in today, nothing big, but it lifted the day.", "A refund you had given up on turned up in your account."], v),
    memory: (_c, v) => pick(["A small piece of good news arrived today and it lifted the whole day.", "A refund you had given up on landed in your account today."], v),
  },
  {
    id: "lost_keys", chance: 0.01, days: 1, eligible: isAdult, stress: 0.07, weight: 3,
    now: () => "You cannot find your keys and are getting by with the spare.",
    memory: () => "You lost your keys for most of the morning and found them in the pocket of yesterday's coat.",
  },
  {
    id: "cracked_phone", chance: 0.006, days: 5, eligible: () => true, mood: -0.04, weight: 3,
    now: () => "Your phone screen is cracked from a fall and it catches your thumb whenever you scroll.",
    memory: () => "You dropped your phone on the pavement and the screen cracked across the corner.",
  },
  {
    id: "old_friend", chance: 0.008, days: 2, eligible: (c) => c.age >= 22, mood: 0.06, weight: 3.5,
    now: () => "Somebody you were close to years ago got in touch, and it has been on your mind.",
    memory: () => "Somebody you were close to years ago sent you a message out of nowhere, and you read it more than once.",
  },
  {
    id: "unexpected_bill", chance: 0.015, days: 3, eligible: moneyIsTight, mood: -0.08, stress: 0.12, weight: 4.5,
    now: () => "An unexpected bill arrived and it takes a bite out of what is left this month.",
    memory: () => "An unexpected bill arrived, bigger than you had room for this month.",
  },
  {
    id: "fridge_died", chance: 0.004, days: 3, eligible: (c) => isAdult(c) && !isStudent(c), stress: 0.08, weight: 3.5,
    now: () => "Your fridge stopped working overnight and you are eating what would otherwise spoil.",
    memory: () => "You woke up to a fridge that had stopped working in the night.",
  },
  {
    id: "partner_cooked", chance: 0.012, days: 1, eligible: (c) => hasPartner(c) && isAdult(c), mood: 0.07, weight: 3,
    now: () => "Your partner cooked last night, properly, with candles, for no reason at all.",
    memory: () => "Your partner cooked a proper dinner last night for no reason at all, and it was lovely.",
  },
  {
    id: "retired_visitor", chance: 0.012, days: 1, eligible: (c) => isRetired(c) && hasPetOrFamily(c), mood: 0.07, weight: 3,
    now: () => "Someone dropped by unannounced this afternoon and stayed for tea.",
    memory: () => "Someone dropped by unannounced and stayed for tea, and the afternoon went quickly.",
  },
  {
    id: "exam_week", chance: 0.03, days: 5, eligible: (c) => isStudent(c) && c.age < 32, stress: 0.14, energy: -0.1, weight: 4.5,
    now: () => "It is a heavy week of deadlines and you are behind on all of them.",
    memory: () => "A week of deadlines landed all at once and you are behind on every one.",
  },
];

function hasPetOrFamily(c: Character): boolean {
  return hasPet(c) || /\b(son|daughter|grand)/i.test(c.family);
}

function petName(c: Character): string {
  const p = petWord(c);
  return p?.name ?? (p ? `Your ${p.kind}` : "Your pet");
}

export interface DayEvent {
  event: LifeEvent;
  /** the UTC day it began, as floor(ms / DAY) */
  day: number;
  /** when it began (ms) */
  startSim: number;
  /** 0..1, picks between the wordings */
  variant: number;
  key: string;
}

/** The one incident (or none) that begins for this resident on this day. A pure function of both. */
export function eventOnDay(c: Character, day: number): DayEvent | null {
  const rnd = seeded(`life-ev:${c.id}:${day}`);
  const roll = rnd();
  const startRoll = rnd();
  const variant = rnd();
  let acc = 0;
  for (const e of EVENTS) {
    if (!e.eligible(c)) continue;
    acc += e.chance;
    if (roll < acc) {
      const wake = c.schedule.wake;
      const hour = Math.min(22, wake + 1 + startRoll * 12);
      return { event: e, day, startSim: day * DAY + Math.floor(hour * 4) * (DAY / 96), variant, key: `ev:${day}:${e.id}` };
    }
  }
  return null;
}

/** Incidents begun in the last days that are still going on (or still on their mind) at `nowSim`. Newest first. */
export function activeEvents(c: Character, nowSim: number): DayEvent[] {
  const today = Math.floor(nowSim / DAY);
  const out: DayEvent[] = [];
  for (let d = today; d >= today - 6; d--) {
    const ev = eventOnDay(c, d);
    if (!ev || ev.startSim > nowSim) continue;
    if (nowSim < ev.startSim + ev.event.days * DAY) out.push(ev);
  }
  return out;
}
