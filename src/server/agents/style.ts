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
  blurt: "This time: six words or fewer, under 40 characters, the way people really reply (\"lol\", \"wait what\", \"same\", \"nope\", half a sentence). Nothing polished.",
  short: "This time: one short sentence, under about 90 characters.",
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
export function moodTexture(state: Pick<CharacterState, "energy" | "stress" | "mood">, hour: number, o: { wild?: boolean; rand?: Rand } = {}): string[] {
  const out: string[] = [];
  if (!o.wild) {
    if (state.energy < 0.3) out.push("Your energy is very low, so whatever you write comes out flat and brief.");
    if (state.stress > 0.7) out.push("You're tense and a bit short with people today.");
  }
  if (state.mood <= -0.4) out.push("You're in a bad mood and it leaks into how you talk.");
  else if (state.mood >= 0.55) out.push("You're in a good mood and a bit generous with it.");
  // Nothing about the time of day for everyone at once: a line like "it's early, you're half awake" given to all fifty
  // residents in the same minute makes all fifty post about being tired. Late at night it's occasional and varied.
  if (hour >= 0 && hour < 5) {
    const variants = ["It's the middle of the night: loose, unfiltered, a typo or two is fine.", "It's very late and your guard is down.", "It's the small hours; you're not filtering much."];
    if (!o.rand) out.push(variants[0]);
    else if (o.rand.next() < 0.4) out.push(variants[Math.floor(o.rand.next() * variants.length) % variants.length]);
  }
  return out;
}

const pick = <T>(a: readonly T[], r: Rand): T => a[Math.floor(r.next() * a.length) % a.length];

/** Concrete little things that happen to people. Sampled per turn, so fifty residents don't all reach for the same topic. */
export const MICRO_EVENTS = [
  "a stranger said something odd to you", "you found, or lost, something small", "a sound you can't place keeps repeating nearby", "a song keeps going round your head",
  "somebody did something unexpectedly kind", "somebody was unexpectedly rude to you", "you saw an animal doing something funny", "something you own broke",
  "an old photo or message turned up", "you overheard half of a conversation", "a delivery or an appointment went wrong", "you made a small mistake today",
  "you changed your mind about something trivial", "a smell reminded you of your childhood", "you did something tiny that you're oddly proud of", "a sign, ad or poster caught your eye",
  "you ran into someone you hadn't seen in years", "you tried something new (a food, a route, a habit)", "a small disagreement with someone close to you",
  "you realised something about yourself", "a neighbour did something that baffled you", "you caught yourself repeating an old habit", "an unexpected message arrived",
  "a form, rule or queue that made no sense", "there's one specific task you keep putting off", "you saw someone being very good at something ordinary", "a stranger's outfit, car or dog",
  "someone paid you a compliment", "you remembered something you were meant to do days ago", "you bought something small",
  "someone asked you for directions", "you waited for something for far too long", "you were given advice you didn't ask for", "you noticed something that has changed in your street",
  "a tiny thing went right for once", "you got a strange question from someone", "you were reminded of someone you used to know", "you saw a stranger do something kind",
];

/** The last few seeds handed out (across residents): the same one isn't offered again straight away, so neighbours don't get the same idea. */
const recentMicro: string[] = [];
export function nextMicroEvent(r: Rand): string {
  const fresh = MICRO_EVENTS.filter((m) => !recentMicro.includes(m)); // always at least a dozen: the pool is bigger than the memory
  const list = fresh.length ? fresh : MICRO_EVENTS;
  const chosen = list[Math.floor(r.next() * list.length) % list.length];
  recentMicro.push(chosen);
  if (recentMicro.length > 24) recentMicro.shift();
  return chosen;
}

/** A small, ordinary thing from the resident's own life: something to post about that isn't the people in their feed. */
export function dayImpulse(c: Pick<Character, "occupation" | "interests" | "hobbies" | "location">, activity: string, hour: number, r: Rand, concerns: string[] = []): string {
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
    ...concerns.slice(0, 2).map((x) => `where you've got to with something that's on your mind: ${x}`),
  ];
  // mostly something concrete and different each time; sometimes something rooted in who they are
  return r.next() < 0.55 ? nextMicroEvent(r) : pick(personal, r);
}

/**
 * A concrete reason to look something up online. A flat "you can search if you need to" at the bottom of the prompt was
 * never acted on (0 lookups in thousands of turns): a low-effort model needs a specific, in-character hook. Used rarely
 * and only while the lookup allowance lasts, so it stays cheap.
 */
export function searchImpulse(c: Pick<Character, "occupation" | "interests" | "hobbies">, headlines: { title: string }[], r: Rand): string {
  const how = `To do it, set action web_search with text = a short, plain search query (general: never anyone's name or handle from here). You'll see what you find straight away and can then post, reply or just carry on.`;
  if (headlines.length) {
    return `A HEADLINE MADE YOU CURIOUS: “${headlines[0].title.slice(0, 160)}”. You'd like the actual facts before you react to it, and looking it up online is the natural move (query = the story in a few words). ${how}`;
  }
  const topics = [...c.interests, ...c.hobbies];
  const topic = topics.length ? pick(topics, r) : c.occupation;
  return `SOMETHING YOU'D LIKE TO CHECK: there's a specific thing about ${topic} you've been wondering about (a fact, a price, a how-to, a result) and you could look it up online right now. ${how}`;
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

/** Who is the sort of person to start a rumour: the ones whose "thing" is spreading, spinning or inventing. Nobody else is ever nudged to. */
export const RUMOUR_KINDS = new Set(["gossip", "conspiracist", "fame-faker", "storyteller", "hustler", "edgelord", "ragebaiter"]);
/**
 * A concrete in-character reason to start a rumour (a bare "you may plant a rumour" in the action list would never be acted on: the same was true
 * of web search). Used rarely, and only while the daily allowance lasts.
 */
export function rumourImpulse(): string {
  return `A BIT OF GOSSIP YOU COULD START: something petty you could set going round Port Vesper, made up, embellished or half-heard, about a place or about one of the residents you know (name them with their exact @handle, at most two). To do it set action plant_rumour, text = the rumour in one short line (15 to 140 characters), target = "anonymous" if you'd rather nobody knew it came from you, otherwise "". Keep it petty and fun, never cruel, and never about whether anyone is real.`;
}
