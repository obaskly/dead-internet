/**
 * Per-turn "how this one comes out" steering. Real people don't write the same polished paragraph every time: sometimes
 * it is two words, sometimes a rant; tired people are terse, wound-up people snap, 3am is loose. These are sampled
 * fresh for each turn and added to the prompt as a nudge. They never force anything and cost no extra model calls.
 */
import type { Character, CharacterState, Voice } from "../world/types";

export type LengthClass = "blurt" | "short" | "medium" | "long";
export interface Rand {
  next(): number;
}

const BASE: Record<Voice["length"], Record<LengthClass, number>> = {
  terse: { blurt: 0.55, short: 0.35, medium: 0.1, long: 0 },
  short: { blurt: 0.3, short: 0.45, medium: 0.22, long: 0.03 },
  medium: { blurt: 0.15, short: 0.3, medium: 0.4, long: 0.15 },
  long: { blurt: 0.06, short: 0.2, medium: 0.34, long: 0.4 },
};

export const LENGTH_HINT: Record<LengthClass, string> = {
  blurt: "This time: just a few words, the way people really reply (\"lol\", \"wait what\", \"same\", \"nope\", half a sentence). Nothing polished.",
  short: "This time: one short sentence.",
  medium: "This time: two or three sentences at most.",
  long: "This time you've got something to get off your chest: a short paragraph is fine (still under ~350 characters).",
};

export function lengthWeights(v: Voice, state: Pick<CharacterState, "energy" | "stress" | "mood">, hour: number): Record<LengthClass, number> {
  const w = { ...BASE[v.length] };
  // move probability mass from the long end toward blurts and short replies (the total stays 1)
  const shift = (amt: number) => {
    let need = amt;
    const fromLong = Math.min(need, w.long);
    w.long -= fromLong;
    need -= fromLong;
    const fromMedium = Math.min(need, w.medium * 0.6);
    w.medium -= fromMedium;
    const moved = fromLong + fromMedium;
    w.blurt += moved * 0.5;
    w.short += moved * 0.5;
  };
  if (state.energy < 0.34) shift(0.3);
  if (state.stress > 0.7) shift(0.2);
  if (state.mood < -0.4) shift(0.15);
  if (hour >= 0 && hour < 5) shift(0.15);
  return w;
}

export function pickLength(v: Voice, state: Pick<CharacterState, "energy" | "stress" | "mood">, hour: number, r: Rand): LengthClass {
  const w = lengthWeights(v, state, hour);
  const total = Object.values(w).reduce((a, b) => a + b, 0) || 1;
  let x = r.next() * total;
  for (const k of ["blurt", "short", "medium", "long"] as LengthClass[]) {
    x -= w[k];
    if (x <= 0) return k;
  }
  return "short";
}

/**
 * Mood nudges are worded so the model can't parrot them: it copies whatever phrase it is handed ("running on empty"), and
 * fifty residents then say the same thing. Wild residents skip the flattening ones so their thing isn't suppressed.
 */
export function moodTexture(state: Pick<CharacterState, "energy" | "stress" | "mood">, hour: number, o: { wild?: boolean } = {}): string[] {
  const out: string[] = [];
  if (!o.wild) {
    if (state.energy < 0.3) out.push("Your energy is very low, so whatever you write comes out flat and brief.");
    if (state.stress > 0.7) out.push("You're tense and a bit short with people today.");
  }
  if (state.mood <= -0.4) out.push("You're in a bad mood and it leaks into how you talk.");
  else if (state.mood >= 0.55) out.push("You're in a good mood and a bit generous with it.");
  if (hour >= 0 && hour < 5) out.push("It's the middle of the night: loose, unfiltered, a typo or two is fine.");
  else if (hour >= 5 && hour < 8) out.push("It's early and you're only half awake.");
  return out;
}

const pick = <T>(a: readonly T[], r: Rand): T => a[Math.floor(r.next() * a.length) % a.length];

/** Concrete little things that happen to people. Sampled per turn, so fifty residents don't all reach for the same topic. */
export const MICRO_EVENTS = [
  "a stranger said something odd to you", "you found, or lost, something small", "a sound you can't place keeps repeating nearby", "a song is stuck in your head and you can't think where from",
  "somebody did something unexpectedly kind", "somebody was unexpectedly rude to you", "you saw an animal doing something funny", "something you own broke at the worst possible moment",
  "an old photo or message turned up", "you overheard half of a conversation", "a delivery or an appointment went wrong", "you made a small mistake that is still bugging you",
  "you changed your mind about something trivial", "a smell took you straight back to childhood", "you're oddly proud of something tiny you did", "a sign, ad or poster annoyed or amused you",
  "you ran into someone you hadn't seen in years", "you tried something new (a food, a route, a habit) and have a verdict", "a small disagreement with someone close to you",
  "you realised something about yourself", "a neighbour did something that baffled you", "you caught yourself repeating an old habit", "an unexpected message arrived",
  "a form, rule or queue that makes no sense", "you're avoiding one specific task and know it", "you saw someone being very good at something ordinary", "a stranger's outfit, car or dog made you smile",
  "you got a compliment and don't know what to do with it", "you remembered something you were meant to do days ago", "a small purchase you regret or love",
];

/** A small, ordinary thing from the resident's own life: something to post about that isn't the people in their feed. */
export function dayImpulse(c: Pick<Character, "occupation" | "interests" | "hobbies" | "location">, activity: string, hour: number, r: Rand): string {
  const interest = c.interests.length || c.hobbies.length ? pick([...c.interests, ...c.hobbies], r) : "something you enjoy";
  const time = hour < 5 || hour >= 22 ? "tonight" : hour < 11 ? "this morning" : hour < 17 ? "today" : "this evening";
  const personal = [
    `something about your work as ${c.occupation} that nobody outside it understands`,
    `${interest}: a thought, a frustration or a small discovery you want to put out there`,
    `a hot-ish take about ${interest} that you'd defend`,
    `something you noticed in ${c.location || "town"} that made you look twice`,
    `a thing you're looking forward to, or dreading, this week`,
    `a random memory that surfaced out of nowhere`,
    `a question you want other people's answers to (not about anyone in your feed)`,
    `a small thing that happened ${time} while you were ${activity.replace(/^at |^in /, "") || "out and about"}`,
  ];
  // mostly something concrete and different each time; sometimes something rooted in who they are
  return r.next() < 0.55 ? pick(MICRO_EVENTS, r) : pick(personal, r);
}

/** The reminder a wild resident gets every turn: what they're known for, and one concrete way to show it right now. */
export function wildReminder(wild: { behaviours: string[] } | undefined, r: Rand): string {
  if (!wild?.behaviours.length) return "";
  const one = pick(wild.behaviours, r);
  // often an outright instruction (otherwise the morning's small talk swallows their personality), sometimes just a reminder
  return r.next() < 0.6
    ? `YOUR THING, RIGHT NOW: ${one} Do that, in your own voice, instead of ordinary small talk.`
    : `YOUR THING (it's what you're known for; most of what you post should show it): ${one}`;
}
