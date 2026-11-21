import type { DB } from "../db";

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
export const WAITING_EXTRA_TURNS = 6;

/** Extra turns above the daily ceiling that this resident is allowed right now: only while a visitor's private message is waiting for them. */
export function waitingRoom(db: DB, charId: string, nowReal: number): number {
  const row = db
    .prepare(
      `SELECT 1 FROM messages m JOIN conversations cv ON cv.id = m.conversation_id JOIN characters c ON c.id = m.sender_id
        WHERE (cv.a_id = ? OR cv.b_id = ?) AND m.sender_id <> ? AND c.kind = 'human' AND m.read_real IS NULL AND m.visible_at_real <= ? LIMIT 1`
    )
    .get(charId, charId, charId, nowReal);
  return row ? WAITING_EXTRA_TURNS : 0;
}

/** The line that tells a resident, as a plain task in their own world, that somebody is waiting for a private answer and how to send it. */
export function waitingLine(username: string, again: boolean): string {
  const how = `set action send_message, target @${username}, text = what you write back, in your own words (short is fine, and so is a brush-off if that's how you feel). A post or a public reply would never reach them`;
  return again
    ? `YOU READ @${username}'S PRIVATE MESSAGE A WHILE AGO AND STILL HAVEN'T WRITTEN BACK. They are still waiting. Write back to them now, in private: ${how}.`
    : `@${username} WROTE TO YOU PRIVATELY AND IS WAITING TO HEAR BACK. Write back to them now, in private: ${how}.`;
}
