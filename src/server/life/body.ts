import type { DB } from "../db";
import { DAY, HOUR, dayOfWeek, hourOfDay } from "../clock";
import { seeded } from "../town/layout";
import { RITUALS, belongsTo } from "../town/whereabouts";
import { availabilityAt } from "../world/characters";
import type { Character } from "../world/types";
import { isAdult } from "./profile";
import { activeEvents } from "./events";

/**
 * The body carries over from one day to the next: a bad night leaves a heavy morning, Friday at The Anchor leaves a Saturday head, a good
 * day is still warm the next morning. Every line is a statement about how they feel; nothing is asked of them.
 */
export interface BodyFact {
  key: string;
  text: string;
  /** what the memory says, once (past tense) */
  memory?: string;
  mood?: number;
  energy?: number;
  stress?: number;
}

/** When this resident last woke up (ms) and the key of that waking. */
export function lastWake(c: Character, nowSim: number): { at: number; day: number } {
  const dayStart = Math.floor(nowSim / DAY) * DAY;
  let at = dayStart + c.schedule.wake * HOUR;
  if (at > nowSim) at -= DAY;
  return { at, day: Math.floor(at / DAY) };
}

/** How the night before went: "bad", "good" or "ordinary". Seeded per resident and morning. */
export function sleepQuality(c: Character, wakeDay: number): "bad" | "good" | "ordinary" {
  const r = seeded(`sleep:${c.id}:${wakeDay}`)();
  if (r < 0.11) return "bad";
  if (r > 0.93) return "good";
  return "ordinary";
}

/** Did they spend Friday evening at The Anchor, and did it get the better of them? Reproduces whereabouts' own attendance roll exactly. */
export function hadBigFriday(c: Character, fridayDay: number): boolean {
  if (!isAdult(c)) return false;
  const anchor = RITUALS.find((r) => r.id === "friday_anchor");
  if (!anchor || !belongsTo(c, anchor)) return false;
  if (seeded(`ritual-day:${anchor.id}:${c.id}:${fridayDay}`)() >= 0.85) return false; // did not go this week
  return seeded(`hangover:${c.id}:${fridayDay}`)() < 0.5;
}

/** Body facts true for this resident right now (before the plans/lingering ones, which need the database). */
export function bodyFacts(c: Character, nowSim: number): BodyFact[] {
  const out: BodyFact[] = [];
  if (availabilityAt(c, nowSim) === "asleep") return out;
  const { at, day } = lastWake(c, nowSim);
  const since = (nowSim - at) / HOUR;
  if (since < 9) {
    const q = sleepQuality(c, day);
    if (q === "bad") out.push({ key: `sleep:${day}`, text: "You slept badly last night, woke early and never really got back off.", memory: "You slept badly and woke far too early.", energy: -0.2, mood: -0.05 });
    if (q === "good") out.push({ key: `sleep:${day}`, text: "You slept really well last night and woke up clear-headed.", memory: "You slept really well and woke up clear-headed.", energy: 0.1, mood: 0.04 });
  }
  // Saturday morning after a big Friday at The Anchor
  if (dayOfWeek(nowSim) === 6 && hourOfDay(nowSim) < 12 && since < 9) {
    const friday = Math.floor(nowSim / DAY) - 1;
    if (hadBigFriday(c, friday)) {
      out.push({
        key: `hangover:${friday}`,
        text: "Your head is thick and your mouth is dry after last night at The Anchor.",
        memory: "You stayed at The Anchor longer than you meant to and woke up with a thick head.",
        energy: -0.2, mood: -0.06,
      });
    }
  }
  return out;
}

/**
 * Yesterday left something warm: a good bit of news, or a plan that went well. It is still there in the morning.
 * Needs the database (the life log and plans).
 */
export function lingeringFacts(db: DB, c: Character, nowSim: number): BodyFact[] {
  if (availabilityAt(c, nowSim) === "asleep") return [];
  const { at, day } = lastWake(c, nowSim);
  if ((nowSim - at) / HOUR >= 9 || hourOfDay(nowSim) >= 14) return [];
  const yesterday = Math.floor(nowSim / DAY) - 1;
  const good = activeEvents(c, nowSim).find((e) => (e.event.mood ?? 0) >= 0.08 && e.day === yesterday);
  if (good) return [{ key: `afterglow:${yesterday}:${good.event.id}`, text: "Yesterday's good turn is still sitting well with you this morning.", mood: 0.04 }];
  const met = db
    .prepare(`SELECT 1 FROM plans WHERE (proposer_id = ? OR invitee_id = ?) AND status IN ('kept','late') AND resolved_sim >= ? AND resolved_sim < ? LIMIT 1`)
    .get(c.id, c.id, yesterday * DAY, (yesterday + 1) * DAY);
  void day;
  if (met) return [{ key: `afterglow:${yesterday}:plan`, text: "The time you spent with a friend yesterday has left you in a good mood this morning.", mood: 0.04 }];
  return [];
}
