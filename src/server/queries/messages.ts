import type { DB } from "../db";
import { simNow } from "../clock";
import { markRead } from "../world/social";
import { getCharacter } from "../world/characters";
import { presenceLine } from "../world/presence";
import { placeName, townContext, whereIs } from "../town/whereabouts";
import type { Character } from "../world/types";
import type { PersonRef } from "./social";

/** Where a resident is right now: the same answer the 3D map draws, so "At Grindhouse Café" in a thread matches the dot on the map. */
function presenceOf(db: DB, them: Character, simMs: number): string {
  if (them.diedSim && them.diedSim <= simMs) return "Passed away.";
  const ctx = townContext(db);
  if (!ctx.homes.has(them.username)) return presenceLine(them, simMs); // the plan has no house for them: schedule only
  const w = whereIs(them, simMs, ctx);
  return presenceLine(them, simMs, { doing: w.doing, place: placeName(ctx, w.at) });
}

export interface ConversationSummary {
  id: string;
  other: PersonRef & { occupation: string };
  lastText: string;
  lastFromMe: boolean;
  lastSim: number | null;
  unread: number;
  typing: boolean;
}

const ref = (r: Record<string, any>): PersonRef & { occupation: string } => ({ username: r.username, name: r.name, avatarSeed: r.avatar_seed, isHuman: r.kind === "human", occupation: r.occupation });

/** Only ever returns conversations the viewer is a participant in — private messages never cross this boundary. */
export function listConversations(db: DB, viewerId: string): ConversationSummary[] {
  const now = Date.now();
  const rows = db
    .prepare(
      `SELECT cv.id, cv.last_message_sim, o.username, o.name, o.avatar_seed, o.kind, o.occupation, o.id AS oid
         FROM conversations cv JOIN characters o ON o.id = CASE WHEN cv.a_id = @me THEN cv.b_id ELSE cv.a_id END
        WHERE cv.a_id = @me OR cv.b_id = @me ORDER BY COALESCE(cv.last_message_real, 0) DESC`
    )
    .all({ me: viewerId }) as Record<string, any>[];
  return rows.map((r) => {
    const last = db
      .prepare(`SELECT sender_id, text FROM messages WHERE conversation_id = ? AND (sender_id = ? OR visible_at_real <= ?) ORDER BY seq DESC LIMIT 1`)
      .get(r.id, viewerId, now) as { sender_id: string; text: string } | undefined;
    const unread = (db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND sender_id <> ? AND read_real IS NULL AND visible_at_real <= ?`).get(r.id, viewerId, now) as { n: number }).n;
    const typing = !!db.prepare(`SELECT 1 FROM messages WHERE conversation_id = ? AND sender_id <> ? AND visible_at_real > ? LIMIT 1`).get(r.id, viewerId, now);
    return { id: r.id, other: ref(r), lastText: last?.text ?? "", lastFromMe: last?.sender_id === viewerId, lastSim: r.last_message_sim, unread, typing };
  });
}

export function getConversation(db: DB, conversationId: string, viewerId: string, opts: { markAsRead?: boolean } = {}) {
  const cv = db.prepare(`SELECT * FROM conversations WHERE id = ? AND (a_id = ? OR b_id = ?)`).get(conversationId, viewerId, viewerId) as Record<string, any> | undefined;
  if (!cv) return null;
  const otherId = cv.a_id === viewerId ? cv.b_id : cv.a_id;
  const other = db.prepare(`SELECT * FROM characters WHERE id = ?`).get(otherId) as Record<string, any>;
  const now = Date.now();
  if (opts.markAsRead !== false) markRead(db, conversationId, viewerId, simNow(db, now), now);
  const rows = db
    .prepare(`SELECT * FROM messages WHERE conversation_id = ? AND (sender_id = ? OR visible_at_real <= ?) ORDER BY seq ASC LIMIT 400`)
    .all(conversationId, viewerId, now) as Record<string, any>[];
  const typing = !!db.prepare(`SELECT 1 FROM messages WHERE conversation_id = ? AND sender_id <> ? AND visible_at_real > ? LIMIT 1`).get(conversationId, viewerId, now);
  const them = getCharacter(db, otherId);
  return {
    id: conversationId,
    other: { ...ref(other), age: other.age, location: other.location },
    messages: rows.map((m) => ({ id: m.id, mine: m.sender_id === viewerId, text: m.text, simTime: m.sim_time, read: m.read_real !== null })),
    typing,
    /** where the other person is right now (a resident's schedule: asleep, at work, around); empty for a visitor */
    presence: them && them.kind === "ai" ? presenceOf(db, them, simNow(db, now)) : "",
  };
}

export function unreadTotal(db: DB, viewerId: string): number {
  return (db
    .prepare(
      `SELECT COUNT(*) AS n FROM messages m JOIN conversations cv ON cv.id = m.conversation_id
        WHERE (cv.a_id = ? OR cv.b_id = ?) AND m.sender_id <> ? AND m.read_real IS NULL AND m.visible_at_real <= ?`
    )
    .get(viewerId, viewerId, viewerId, Date.now()) as { n: number }).n;
}

export function notificationsFor(db: DB, viewerId: string, limit = 30) {
  const rows = db
    .prepare(
      `SELECT n.id, n.kind, n.ref_id, n.text, n.sim_time, n.seen, a.username, a.name FROM notifications n LEFT JOIN characters a ON a.id = n.actor_id
        WHERE n.char_id = ? AND n.kind <> 'dm' AND n.visible_at_real <= ? ORDER BY n.seq DESC LIMIT ?`
    )
    .all(viewerId, Date.now(), limit) as Record<string, any>[];
  return rows.map((r) => ({ id: r.id, kind: r.kind, refId: r.ref_id, text: r.text, simTime: r.sim_time, seen: !!r.seen, actor: r.username ? { username: r.username, name: r.name } : null }));
}
