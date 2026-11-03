import { DAY, hourOfDay } from "../clock";
import type { Character } from "../world/types";
import { seeded } from "../town/layout";
import {
  hasBoss, hasChildrenAtUni, hasParents, hasPartner, hasPet, isAdult, isDivorced, isEmployed, isRetired, isStudent, moneyIsTight, parentWord, petWord,
} from "./profile";

/**
 * Slow threads in a resident's life: a debt being paid down, a promotion in the air, an old dog slowing, a mother who rings on Sundays.
 * Each resident gets one or two, chosen once and for good from who they are (never one that doesn't fit: no child at university for
 * somebody with no children). An arc runs for several weeks, one stage a week, then rests for a few weeks and may come round again.
 * Everything is a pure function of the resident and the date. Only plain statements about their life, never a thing to say or do.
 */
export const WEEK = 7 * DAY;

export interface ArcStage {
  /** what is going on, present tense (shown while the stage lasts) */
  now: string;
  /** what they remember when the stage begins */
  memory: string;
  mood?: number;
  stress?: number;
}

export interface Arc {
  id: string;
  eligible: (c: Character) => boolean;
  /** weeks of rest between runs */
  gap: number;
  stages: (c: Character) => ArcStage[];
  /** only this weekday (0 = Sunday) shows the line and writes the memory */
  dow?: number;
}

const parentCalls = (c: Character) => parentWord(c);

export const ARCS: Arc[] = [
  {
    id: "parent_sundays", gap: 0, dow: 0, eligible: (c) => hasParents(c) && c.age >= 20,
    stages: (c) => [
      { now: `${cap(parentCalls(c))} rang this afternoon, as they do on Sundays, and went through the whole week.`, memory: `${cap(parentCalls(c))} rang on Sunday as usual and went through their week in detail.` },
      { now: `${cap(parentCalls(c))} rang this afternoon and asked, twice, whether you are eating properly.`, memory: `${cap(parentCalls(c))} rang on Sunday and asked twice whether you are eating properly.`, mood: 0.04 },
      { now: `${cap(parentCalls(c))} rang this afternoon and sounded a little tired.`, memory: `${cap(parentCalls(c))} rang on Sunday and sounded tired, which stayed with you afterwards.`, stress: 0.03 },
      { now: `${cap(parentCalls(c))} rang this afternoon with news of the relatives, most of which you had not heard.`, memory: `${cap(parentCalls(c))} rang on Sunday with news of the relatives.` },
      { now: `${cap(parentCalls(c))} rang this afternoon and the call was over in ten minutes.`, memory: `${cap(parentCalls(c))} rang on Sunday and kept it short.` },
    ],
  },
  {
    id: "kid_at_uni", gap: 3, eligible: hasChildrenAtUni,
    stages: () => [
      { now: "One of your kids has gone quiet on the phone since term started.", memory: "One of your kids has been quiet since term started and you keep checking your phone.", stress: 0.03 },
      { now: "Your kid at university rang late at night with a small crisis that turned out not to be one.", memory: "Your kid at university rang late at night with a crisis that turned out to be small.", stress: 0.02 },
      { now: "Your kid at university sent a photo of a meal they cooked, which you have looked at several times.", memory: "Your kid at university sent a photo of a meal they cooked, and you were absurdly proud.", mood: 0.07 },
      { now: "Your kid at university is asking for money, politely, in a way that took some effort.", memory: "Your kid at university asked for money, as politely as they could, and you did the sums.", stress: 0.05 },
      { now: "Your kid at university is coming home for a weekend soon.", memory: "Your kid at university is coming home for a weekend and you are already planning the food.", mood: 0.06 },
    ],
  },
  {
    id: "ex_back_in_touch", gap: 6, eligible: (c) => isDivorced(c) || (!hasPartner(c) && c.age >= 24 && c.age <= 50),
    stages: () => [
      { now: "An ex got in touch after a long silence, with a short and careful message.", memory: "An ex got in touch after a long silence, with a short and careful message.", mood: -0.04, stress: 0.05 },
      { now: "You and your ex have exchanged a few more messages, and you are still unsure what you think about it.", memory: "You wrote back to your ex, then wished you had waited a day.", stress: 0.05 },
      { now: "Your ex asked to meet for a coffee, and you have not answered yet.", memory: "Your ex asked to meet for a coffee. You have not decided.", stress: 0.06 },
      { now: "It has gone quiet again with your ex, which is a relief and also a little bit not.", memory: "The messages with your ex have stopped again, and you feel both relieved and flat.", mood: -0.03 },
    ],
  },
  {
    id: "paying_off_debt", gap: 5, eligible: (c) => moneyIsTight(c) && isAdult(c),
    stages: () => [
      { now: "You are paying off a debt in monthly chunks, and the total on the statement has barely moved.", memory: "You looked at the statement for the debt you are paying off and the total has hardly moved.", stress: 0.05 },
      { now: "You have set a little aside each week toward the debt, and it is starting to show.", memory: "You moved a little more toward the debt this week and the balance finally dropped a bit.", mood: 0.04 },
      { now: "An extra payment went toward the debt this week, and the gap is a bit smaller.", memory: "You made an extra payment on the debt and it feels like momentum.", mood: 0.05 },
      { now: "A cost you did not plan for pushed back what you meant to put toward the debt this month.", memory: "A cost you had not planned for ate what you meant to put toward the debt.", stress: 0.08, mood: -0.05 },
      { now: "The debt is down to a number that no longer makes your stomach drop.", memory: "The debt is now down to a number that no longer makes your stomach drop.", mood: 0.06 },
    ],
  },
  {
    id: "ageing_pet", gap: 4, eligible: (c) => hasPet(c) && ["dog", "cat", "greyhound"].includes(petWord(c)?.kind ?? ""),
    stages: (c) => {
      const p = petWord(c)!;
      const n = p.name ?? `your ${p.kind}`;
      return [
        { now: `${n} is slowing down: shorter walks, longer sleeps, and a stiff step on the stairs.`, memory: `${n} is slower than last year, and you noticed it again on the stairs this week.`, stress: 0.03 },
        { now: `${n} had a good week, with more energy than in a long time.`, memory: `${n} had a good week with more energy than in ages, and you enjoyed every bit of it.`, mood: 0.06 },
        { now: `${n} has a check-up at the vet this week.`, memory: `You took ${n} for a check-up and the vet said to keep doing what you are doing.`, stress: 0.04 },
        { now: `${n} followed you from room to room today, as if worried you might leave.`, memory: `${n} followed you from room to room all day.`, mood: 0.03 },
      ];
    },
  },
  {
    id: "learning_instrument", gap: 4, eligible: (c) => isAdult(c) && !/guitar|music|singer|band|\bdj\b|songwrit|piano|pianist|musician/i.test(`${c.occupation} ${c.hobbies.join(" ")} ${c.interests.join(" ")}`),
    stages: () => [
      { now: "You bought a second-hand guitar and your fingertips are sore from the first week.", memory: "You bought a second-hand guitar and your fingertips ache after the first week of practice." },
      { now: "You can play two chords in a row without stopping to look at your hands.", memory: "You managed two chords in a row without stopping, which was a small victory.", mood: 0.05 },
      { now: "Practice slipped this week and the guitar has been sitting in its corner.", memory: "You let practice slip this week and the guitar sat in its corner.", mood: -0.02 },
      { now: "You played a whole song, badly but all the way through, and it felt good.", memory: "You played a whole song all the way through, badly, and it felt great.", mood: 0.08 },
    ],
  },
  {
    id: "promotion_in_the_air", gap: 6, eligible: (c) => isEmployed(c) && hasBoss(c) && c.age >= 24 && c.age <= 58,
    stages: () => [
      { now: "There is talk at work of a role opening up, and your name has been mentioned.", memory: "Word at work is that a role is opening up, and your name came up.", stress: 0.04, mood: 0.03 },
      { now: "You have an interview for the new role at work this week.", memory: "You had a conversation about the new role at work and came out unsure how it went.", stress: 0.09 },
      { now: "You are waiting to hear about the new role at work, and every email makes your stomach jump.", memory: "You are waiting to hear about the new role at work and checked your inbox far too many times.", stress: 0.08 },
      { now: "The decision about the role at work is in, and it is settled one way or the other.", memory: "The decision about the role at work came in this week and you have been turning it over since.", mood: 0.02 },
    ],
  },
  {
    id: "retired_garden", gap: 3, eligible: (c) => isRetired(c),
    stages: () => [
      { now: "You have taken on a small project at home, and it has been absorbing your afternoons.", memory: "You started a small project at home and lost an afternoon to it without noticing.", mood: 0.04 },
      { now: "The project at home hit a snag and you are working out what to do about it.", memory: "The project at home hit a snag and you spent a long time deciding what to do.", stress: 0.03 },
      { now: "The project at home is nearly done and you are pleased with it.", memory: "The project at home is nearly finished and it looks better than you hoped.", mood: 0.07 },
    ],
  },
  {
    id: "student_thesis", gap: 3, eligible: (c) => isStudent(c),
    stages: () => [
      { now: "A long piece of coursework is due in a few weeks and you have not started the real part.", memory: "You looked at the long piece of coursework due in a few weeks and realised how much is left.", stress: 0.07 },
      { now: "The coursework finally has a shape; you have a rough structure and a first page.", memory: "You got a first page of the coursework done and it has a shape now.", mood: 0.05 },
      { now: "The coursework is due soon and the days are getting short.", memory: "The coursework is due soon and you are working in long stretches.", stress: 0.1 },
      { now: "You handed the coursework in and slept for twelve hours.", memory: "You handed the coursework in and slept for twelve hours straight.", mood: 0.08, stress: -0.1 },
    ],
  },
];

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The arcs this resident lives with (one or two), chosen once from who they are. */
export function arcsOf(c: Character): Arc[] {
  const fit = ARCS.filter((a) => a.eligible(c));
  if (!fit.length) return [];
  const rnd = seeded(`life-arcs:${c.id}`);
  // the Sunday call is a habit rather than a story: anybody it fits has it, and also gets one slower thread
  const habit = fit.filter((a) => a.dow !== undefined);
  const stories = fit.filter((a) => a.dow === undefined);
  const out: Arc[] = [...habit];
  const want = stories.length ? (rnd() < 0.45 ? 2 : 1) : 0;
  const pool = [...stories];
  for (let i = 0; i < want && pool.length; i++) {
    const k = Math.floor(rnd() * pool.length);
    out.push(pool.splice(k, 1)[0]);
  }
  return out;
}

export interface ArcNow {
  arc: Arc;
  /** which week of the run (0-based) */
  stage: number;
  /** which run, for a unique key */
  cycle: number;
  text: ArcStage;
  key: string;
}

/** What each of the resident's arcs is doing at `nowSim` (arcs that are resting, or on the wrong weekday, are left out). */
export function arcsNow(c: Character, nowSim: number): ArcNow[] {
  const out: ArcNow[] = [];
  const dow = new Date(nowSim).getUTCDay();
  const week = Math.floor(nowSim / WEEK);
  for (const arc of arcsOf(c)) {
    const stages = arc.stages(c);
    const length = stages.length + arc.gap;
    const offset = Math.floor(seeded(`life-arc-off:${c.id}:${arc.id}`)() * length);
    const w = week + offset;
    const cycle = Math.floor(w / length);
    const stage = w % length;
    if (stage >= stages.length) continue;
    if (arc.dow !== undefined && (arc.dow !== dow || hourOfDay(nowSim) < 14)) continue; // the call comes in the afternoon
    // a weekly habit varies from week to week rather than running in order
    const idx = arc.dow !== undefined ? Math.floor(seeded(`life-habit:${c.id}:${arc.id}:${week}`)() * stages.length) : stage;
    out.push({ arc, stage, cycle, text: stages[idx], key: `arc:${arc.id}:${arc.dow !== undefined ? week : cycle}:${arc.dow !== undefined ? idx : stage}` });
  }
  return out;
}
