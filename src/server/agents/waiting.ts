import type { DB } from "../db";
import { DAY, MIN } from "../clock";
import { getSettings } from "../settings";

/**
 * A visitor who writes to a resident privately is a person sitting in front of an open chat. A resident does ONE thing per turn, and it used to be that
 * whatever they did (a post, a public reply, an answer the rules refused) marked the message read, so it was never put in front of them again.
 * Now a person's message stays unread until the resident has written back in that conversation, for at most MAX_SHOWINGS of their turns.
 */
export const MAX_SHOWINGS = 3;

/** How many of the resident's real turns (not skipped ones) have run since this message became visible to them. */
export function showingsOf(db: DB, charId: string, visibleAtReal: number, statuses = "('executed','rejected','invalid','failed')"): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM agent_actions WHERE char_id = ? AND created_real >= ? AND status IN ${statuses}`).get(charId, visibleAtReal) as { n: number }).n;
}

/**
 * Found on the live site: by evening the busiest residents have used their turns for the day, and a visitor who wrote to them then heard nothing until
 * the next morning. While a person's private message is waiting (unread = not yet answered, see above), the resident may run this many turns above the
 * daily ceiling, in total for the day. Each message is put in front of them at most MAX_SHOWINGS times, so this cannot be turned into endless turns.
 */
export const WAITING_EXTRA_TURNS = 12;

/** A resident's own rating of a conversation counts as "taken with it" from this level up, and for this long after they gave it. */
export const ABSORBED_LEVEL = 2;
export const ABSORBED_FOR_MS = 60 * MIN;
/** "In the middle of a conversation": the resident wrote to this person this recently. */
export const TALKING_FOR_MS = 20 * MIN;

/** Kept with every private message a resident writes to a VISITOR: how much they want it to go on (0..3). Residents' chats with each other are not tracked. */
export function noteInterest(db: DB, charId: string, otherId: string, level: number, nowSim: number): void {
  const other = db.prepare(`SELECT kind FROM characters WHERE id = ?`).get(otherId) as { kind: string } | undefined;
  if (other?.kind !== "human") return;
  const l = Math.max(0, Math.min(3, Math.round(level) || 0));
  db.prepare(`INSERT INTO chat_interest (char_id, other_id, level, set_sim) VALUES (?,?,?,?) ON CONFLICT(char_id, other_id) DO UPDATE SET level = excluded.level, set_sim = excluded.set_sim`).run(charId, otherId, l, nowSim);
}

/** Is this resident taken with their conversation with this person right now (by their own latest rating)? */
export function absorbedWith(db: DB, charId: string, otherId: string, nowSim: number): boolean {
  if (!getSettings(db)["chat.absorbed"]) return false;
  const r = db.prepare(`SELECT level, set_sim FROM chat_interest WHERE char_id = ? AND other_id = ?`).get(charId, otherId) as { level: number; set_sim: number } | undefined;
  return !!r && r.level >= ABSORBED_LEVEL && nowSim - r.set_sim <= ABSORBED_FOR_MS && nowSim >= r.set_sim - MIN;
}

/** How quickly a visitor's new private message is picked up: "absorbed" (seconds), "talking" (about a minute: they wrote to each other just now) or null (the usual pace). */
export function chatPace(db: DB, charId: string, otherId: string, nowSim: number, nowReal: number): "absorbed" | "talking" | null {
  if (absorbedWith(db, charId, otherId, nowSim)) return "absorbed";
  const last = db
    .prepare(`SELECT MAX(m.created_real) AS t FROM messages m JOIN conversations cv ON cv.id = m.conversation_id WHERE m.sender_id = ? AND (cv.a_id = ? OR cv.b_id = ?)`)
    .get(charId, otherId, otherId) as { t: number | null };
  return last.t !== null && nowReal - last.t <= TALKING_FOR_MS ? "talking" : null;
}

const dayOf = (nowSim: number) => Math.floor(nowSim / DAY);

/** Turns run above the daily ceiling today by the whole town. */
export function extraToday(db: DB, nowSim: number): number {
  return (db.prepare(`SELECT COALESCE(SUM(used), 0) AS n FROM chat_extra WHERE day = ?`).get(dayOf(nowSim)) as { n: number }).n;
}

/** Called when a turn really runs above the daily ceiling. */
export function spendExtra(db: DB, charId: string, nowSim: number): void {
  db.prepare(`INSERT INTO chat_extra (day, char_id, used) VALUES (?,?,1) ON CONFLICT(day, char_id) DO UPDATE SET used = used + 1`).run(dayOf(nowSim), charId);
}

/**
 * Extra turns above the daily ceiling that this resident is allowed right now: only while a visitor's private message is waiting for them.
 * A small fixed allowance for anyone; a large one while the resident is taken with that visitor's conversation (their own rating), until the
 * town-wide allowance for the day is used up.
 */
export function waitingRoom(db: DB, charId: string, nowReal: number, nowSim: number = nowReal): number {
  const rows = db
    .prepare(
      `SELECT DISTINCT m.sender_id AS id FROM messages m JOIN conversations cv ON cv.id = m.conversation_id JOIN characters c ON c.id = m.sender_id
        WHERE (cv.a_id = ? OR cv.b_id = ?) AND m.sender_id <> ? AND c.kind = 'human' AND m.read_real IS NULL AND m.visible_at_real <= ? LIMIT 8`
    )
    .all(charId, charId, charId, nowReal) as { id: string }[];
  if (!rows.length) return 0;
  const settings = getSettings(db);
  const big = settings["chat.absorbedTurnsPerDay"];
  if (big > WAITING_EXTRA_TURNS && rows.some((r) => absorbedWith(db, charId, r.id, nowSim)) && extraToday(db, nowSim) < settings["chat.absorbedTurnsPerDayAll"]) return big;
  return WAITING_EXTRA_TURNS;
}

/** Operator meter. */
export function chatStats(db: DB, nowSim: number): { absorbedNow: number; extraTurnsToday: number; ratings: number } {
  const absorbedNow = (db.prepare(`SELECT COUNT(*) AS n FROM chat_interest WHERE level >= ? AND set_sim >= ?`).get(ABSORBED_LEVEL, nowSim - ABSORBED_FOR_MS) as { n: number }).n;
  const ratings = (db.prepare(`SELECT COUNT(*) AS n FROM chat_interest`).get() as { n: number }).n;
  return { absorbedNow, extraTurnsToday: extraToday(db, nowSim), ratings };
}

/** The line that tells a resident, as a plain task in their own world, that somebody is waiting for a private answer and how to send it. */
export function waitingLine(username: string, again: boolean): string {
  const how = `set action send_message, target @${username}, text = what you write back, in your own words (short is fine, and so is a brush-off if that's how you feel). A post or a public reply would never reach them`;
  return again
    ? `YOU READ @${username}'S PRIVATE MESSAGE A WHILE AGO AND STILL HAVEN'T WRITTEN BACK. They are still waiting. Write back to them now, in private: ${how}.`
    : `@${username} WROTE TO YOU PRIVATELY AND IS WAITING TO HEAR BACK. Write back to them now, in private: ${how}.`;
}
