import type { DB } from "../db";
import { tx } from "../db";
import { STATIC } from "../config";
import { ID } from "../util/ids";
import { rng } from "../util/rng";
import { cleanText, extractHashtags, extractMentions, keywords, normalizeForDedupe, normalizeTopic, oneLine, slugify } from "../util/text";
import { HOUR, simNow } from "../clock";
import { activateCharacter } from "../sim/scheduler";
import { PERSON_PRIORITY } from "../llm/budget";
import { getCharacter, getCharacterByUsername, usernameOf } from "./characters";
import { recordEvent } from "./events";
import { touchInteraction, getRel } from "./relationships";
import { recordInteraction } from "./ledger";
import { applyPublication, createClaim, noteSpread } from "./claims";
import type { ClaimRole, Tone } from "./types";
import { contagionViolation, sentenceEcho, threadViolation } from "./texture";
import { contentViolation } from "../agents/integrity";
import { isSpotter, parseVerdict, recordSpotterVerdict } from "./spotter";

export class RuleError extends Error {
  constructor(message: string, public code = "rule_violation") {
    super(message);
    this.name = "RuleError";
  }
}

// ---------------------------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------------------------

export function notify(
  db: DB,
  n: { charId: string; kind: "dm" | "reply" | "mention" | "reaction" | "follow" | "repost" | "world"; actorId?: string | null; refId?: string | null; eventId?: string | null; text?: string; simTime: number; visibleAtReal?: number }
): string {
  const id = ID.notification();
  db.prepare(
    `INSERT INTO notifications (id, char_id, kind, actor_id, ref_id, event_id, text, sim_time, created_real, visible_at_real) VALUES (?,?,?,?,?,?,?,?,?,?)`
  ).run(id, n.charId, n.kind, n.actorId ?? null, n.refId ?? null, n.eventId ?? null, oneLine(n.text ?? "", 240), n.simTime, Date.now(), n.visibleAtReal ?? 0);
  return id;
}

function priorityFor(db: DB, base: number, recipientId: string, actorId: string): number {
  // a real person writing to a resident is answered as a person, even when the two have never met (and keeps the share of the month's budget kept for that)
  const fromPerson = (db.prepare(`SELECT kind FROM characters WHERE id = ?`).get(actorId) as { kind: string } | undefined)?.kind === "human";
  const rel = getRel(db, recipientId, actorId);
  let p = base;
  if (rel) {
    if (["friend", "close_friend", "partner", "family"].includes(rel.status)) p += 12;
    if (rel.tension > 0.45 || rel.status === "rival") p += 10; // conflict grabs attention
    if (rel.status === "stranger") p -= 8;
  }
  if (fromPerson) p = Math.max(p, PERSON_PRIORITY);
  return Math.min(95, Math.max(10, p));
}

// ---------------------------------------------------------------------------------------------
// Posts
// ---------------------------------------------------------------------------------------------

export interface CreatePostInput {
  authorId: string;
  text: string;
  communityId?: string | null;
  parentId?: string | null;
  repostOfId?: string | null;
  tone?: Tone;
  claimRole?: ClaimRole;
  claimId?: string | null;
  topics?: string[];
  source: "agent" | "user" | "seed" | "news";
  causeEventId?: string | null;
  simTime?: number;
  /** seeding: no notifications / activations */
  quiet?: boolean;
  /** seed-only: attach a hidden-ground-truth claim */
  newClaim?: { text?: string; groundTruth: "true" | "false" | "partial" | "unknowable"; note?: string; keywords?: string[] };
}

export interface CreatedPost {
  postId: string;
  eventId: string;
  claimId: string | null;
}

/** Posts per rolling 24 hours, for everyone. */
export const DAILY_POSTS = 14;
/**
 * The cap protects the feed from one chatterbox, but the town's two busiest talkers are exactly the ones people come to: the gossip is told every
 * rumour, and the bot spotter is asked to rule on every challenger. By evening both are usually AT the cap, and an answer somebody is waiting for
 * would be refused for hours. So an answer of that kind gets a little room above it (still bounded, and still counted): retelling a rumour that was
 * whispered to you (once), or a verdict from the spotter.
 */
export function postingCeiling(db: DB, authorId: string, text: string, claimId: string | null): number {
  let ceiling = DAILY_POSTS;
  if (claimId && db.prepare(`SELECT 1 FROM rumour_seeds rs WHERE rs.claim_id = ? AND rs.whisper_to_id = ? AND NOT EXISTS (SELECT 1 FROM posts p WHERE p.claim_id = rs.claim_id AND p.author_id = ?)`).get(claimId, authorId, authorId)) ceiling = DAILY_POSTS + 4;
  if (text && parseVerdict(text) && isSpotter(db, authorId)) ceiling = Math.max(ceiling, DAILY_POSTS + 6);
  return ceiling;
}

export function createPost(db: DB, input: CreatePostInput): CreatedPost {
  return tx(db, () => {
    const author = getCharacter(db, input.authorId);
    if (!author) throw new RuleError("author not found", "not_found");
    const simTime = input.simTime ?? simNow(db);
    const text = cleanText(input.text, STATIC.maxPostChars);
    if (!text && !input.repostOfId) throw new RuleError("empty post", "empty");

    let parent: Record<string, any> | undefined;
    let original: Record<string, any> | undefined;
    if (input.parentId) {
      parent = db.prepare(`SELECT * FROM posts WHERE id = ?`).get(input.parentId) as any;
      if (!parent) throw new RuleError("post to reply to does not exist", "not_found");
    }
    if (input.repostOfId) {
      original = db.prepare(`SELECT * FROM posts WHERE id = ?`).get(input.repostOfId) as any;
      if (!original) throw new RuleError("post to repost does not exist", "not_found");
      if (original.author_id === input.authorId) throw new RuleError("cannot repost your own post");
      const dup = db.prepare(`SELECT 1 FROM posts WHERE author_id = ? AND repost_of_id = ?`).get(input.authorId, input.repostOfId);
      if (dup) throw new RuleError("already reposted");
    }
    if (author.kind === "human") {
      const cv = contentViolation(text);
      if (cv) throw new RuleError(cv, "content");
    }
    if (input.source !== "seed" && text) {
      const norm = normalizeForDedupe(text);
      const recent = db.prepare(`SELECT text FROM posts WHERE author_id = ? AND sim_time >= ? ORDER BY seq DESC LIMIT 30`).all(input.authorId, simTime - 24 * HOUR) as { text: string }[];
      if (recent.some((r) => normalizeForDedupe(r.text) === norm)) throw new RuleError("duplicate of a recent post", "duplicate");
      if (author.kind === "ai") {
        const perDay = (db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE author_id = ? AND sim_time >= ?`).get(input.authorId, simTime - 24 * HOUR) as { n: number }).n;
        if (perDay >= postingCeiling(db, input.authorId, text, input.claimId ?? null)) throw new RuleError("daily posting cap reached", "rate");
        // conversation hygiene that no prompt can talk its way around: nobody lives in one thread, nobody piles onto a
        // crowded one, and a catchphrase that is already everywhere doesn't get repeated again
        if (parent) {
          const tv = threadViolation(db, input.authorId, parent.root_id ?? parent.id, simTime);
          if (tv) throw new RuleError(tv, "thread");
        }
        const cv = contagionViolation(db, input.authorId, text, simTime);
        if (cv) throw new RuleError(cv, "contagion");
        const echo = sentenceEcho(db, input.authorId, text, simTime);
        if (echo) throw new RuleError(`someone else already posted “${echo.slice(0, 60)}” word for word; say your own thing`, "echo");
      }
    }

    // the news wire is a feed, not a person: replying to or reacting on it builds no relationship, memory or notification
    const authorKind = (id: string) => (db.prepare(`SELECT kind FROM characters WHERE id = ?`).get(id) as { kind: string } | undefined)?.kind;
    const parentWire = parent ? authorKind(parent.author_id) === "wire" : false;
    const originalWire = original ? authorKind(original.author_id) === "wire" : false;

    const kind = parent ? "reply" : original ? "repost" : "post";
    const communityId = parent ? parent.community_id : original ? original.community_id : input.communityId ?? null;
    const rootId = parent ? parent.root_id ?? parent.id : null;
    const id = ID.post();
    const tone = input.tone ?? "neutral";
    let claimId = input.claimId ?? null;
    const claimRole = input.claimRole ?? "none";

    db.prepare(
      `INSERT INTO posts (id, author_id, community_id, kind, parent_id, root_id, repost_of_id, text, tone, claim_role, source, sim_time, created_real)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(id, input.authorId, communityId, kind, parent?.id ?? null, rootId, original?.id ?? null, text, tone, claimRole, input.source, simTime, Date.now());

    if (parent) db.prepare(`UPDATE posts SET reply_count = reply_count + 1 WHERE id = ?`).run(parent.id);
    if (original) db.prepare(`UPDATE posts SET repost_count = repost_count + 1 WHERE id = ?`).run(original.id);

    const topics = new Set<string>([...(input.topics ?? []).map(normalizeTopic), ...extractHashtags(text)]);
    topics.delete("");
    const insTopic = db.prepare(`INSERT OR IGNORE INTO post_topics (post_id, topic, community_id, author_id, sim_time) VALUES (?,?,?,?,?)`);
    for (const t of [...topics].slice(0, 5)) insTopic.run(id, t, communityId, input.authorId, simTime);

    // Claims: an assertion/rumor without a reference creates a new (unverified, ground-truth-unknowable) claim.
    if (!claimId && input.newClaim) claimId = createClaim(db, { text: input.newClaim.text ?? text, originPostId: id, originCharId: input.authorId, groundTruth: input.newClaim.groundTruth, note: input.newClaim.note, keywords: input.newClaim.keywords, simTime });
    if (!claimId && (claimRole === "asserts" || claimRole === "rumor") && text) claimId = createClaim(db, { text, originPostId: id, originCharId: input.authorId, simTime });
    if (claimId) db.prepare(`UPDATE posts SET claim_id = ? WHERE id = ?`).run(claimId, id);

    const uname = author.username;
    const comm = communityId ? (db.prepare(`SELECT name, is_anonymous FROM communities WHERE id = ?`).get(communityId) as { name: string; is_anonymous: number } | undefined) : undefined;
    const anon = !!comm?.is_anonymous;
    const who = anon ? "Someone" : `@${uname}`;
    const where = comm ? ` in ${comm.name}` : "";
    let summary: string;
    let evKind: "post_published" | "reply_posted" | "repost" = "post_published";
    if (kind === "reply") {
      evKind = "reply_posted";
      summary = `${who} replied to ${anon ? "someone" : `@${usernameOf(db, parent!.author_id)}`}${where}: “${oneLine(text, 110)}”`;
    } else if (kind === "repost") {
      evKind = "repost";
      summary = `${who} reposted ${anon ? "someone" : `@${usernameOf(db, original!.author_id)}`}${where}${text ? `: “${oneLine(text, 90)}”` : ""}`;
    } else {
      summary = `${who} posted${where}: “${oneLine(text, 120)}”`;
    }
    const cause = input.causeEventId ?? parent?.event_id ?? original?.event_id ?? null;
    let significance = 1;
    if (claimRole === "asserts" || claimRole === "rumor") significance = 2;
    if (claimRole === "evidence" || claimRole === "correction") significance = 4;
    if (tone === "apologetic" && parent) significance = 3;
    const eventId = recordEvent(db, { kind: evKind, actorId: input.authorId, subjectIds: parent ? [parent.author_id] : original ? [original.author_id] : [], communityId, postId: id, summary, causeEventId: cause, significance, topics: [...topics], simTime, isPublic: true });
    db.prepare(`UPDATE posts SET event_id = ? WHERE id = ?`).run(eventId, id);

    // the bot spotter's public list is built from the verdicts he stamps on his own posts
    if (author.kind === "ai" && text) recordSpotterVerdict(db, { postId: id, authorId: input.authorId, text, parentAuthorId: parent?.author_id ?? null, parentIsWire: parentWire, anonymous: anon, simTime });

    if (claimId) {
      noteSpread(db, claimId, input.authorId, eventId, simTime);
      if (claimRole === "evidence" || claimRole === "correction") applyPublication(db, claimId, input.authorId, claimRole, simTime, eventId);
    }

    if (input.quiet && !anon) {
      // seeding: no notifications or wake-ups, but the public history between people still goes in the ledger
      if (parent && !parentWire && parent.author_id !== input.authorId) {
        touchInteraction(db, input.authorId, parent.author_id, simTime);
        recordInteraction(db, { actorId: input.authorId, otherId: parent.author_id, kind: "reply", refId: id, eventId, text, tone, simTime });
      }
      for (const m of extractMentions(text)) {
        const target = getCharacterByUsername(db, m);
        if (target && target.id !== input.authorId) recordInteraction(db, { actorId: input.authorId, otherId: target.id, kind: "mention", refId: id, eventId, text, tone, simTime });
      }
    }
    if (!input.quiet) {
      const alreadyNotified = new Set<string>([input.authorId]);
      // anonymous communities hide identity: no ledger entry, no relationship growth, no actor on the notification
      const actorForNotif = anon ? null : input.authorId;
      const label = anon ? "someone" : `@${uname}`;
      if (parent && !parentWire && parent.author_id !== input.authorId) {
        alreadyNotified.add(parent.author_id);
        if (!anon) {
          touchInteraction(db, input.authorId, parent.author_id, simTime);
          recordInteraction(db, { actorId: input.authorId, otherId: parent.author_id, kind: "reply", refId: id, eventId, text, tone, simTime });
        }
        notify(db, { charId: parent.author_id, kind: "reply", actorId: actorForNotif, refId: id, eventId, text, simTime });
        activateCharacter(db, parent.author_id, { reason: `${label} replied to your post`, priority: priorityFor(db, 55, parent.author_id, input.authorId), eventId });
      }
      if (original && !originalWire && original.author_id !== input.authorId) {
        alreadyNotified.add(original.author_id);
        if (!anon) recordInteraction(db, { actorId: input.authorId, otherId: original.author_id, kind: "repost", refId: id, eventId, text, tone, simTime });
        notify(db, { charId: original.author_id, kind: "repost", actorId: actorForNotif, refId: id, eventId, text: `reposted your post`, simTime });
        activateCharacter(db, original.author_id, { reason: `${label} reposted you`, priority: priorityFor(db, 35, original.author_id, input.authorId), eventId });
      }
      for (const m of extractMentions(text)) {
        const target = getCharacterByUsername(db, m);
        if (!target || alreadyNotified.has(target.id)) continue;
        alreadyNotified.add(target.id);
        if (!anon) {
          touchInteraction(db, input.authorId, target.id, simTime, 0.6);
          recordInteraction(db, { actorId: input.authorId, otherId: target.id, kind: "mention", refId: id, eventId, text, tone, simTime });
        }
        notify(db, { charId: target.id, kind: "mention", actorId: actorForNotif, refId: id, eventId, text, simTime });
        activateCharacter(db, target.id, { reason: `${label} mentioned you`, priority: priorityFor(db, 50, target.id, input.authorId), eventId });
      }
      if (!anon) nudgeInterested(db, author.id, id, eventId, communityId, alreadyNotified);
    }
    return { postId: id, eventId, claimId };
  });
}

/** A post can stir the people who care about its author (strong feelings either way) — a few, probabilistically. */
function nudgeInterested(db: DB, authorId: string, postId: string, eventId: string, communityId: string | null, skip: Set<string>): void {
  const rows = db
    .prepare(
      `SELECT r.char_id AS id FROM relationships r JOIN characters c ON c.id = r.char_id
        WHERE r.other_id = ? AND c.kind='ai' AND (r.affection >= 0.4 OR r.tension >= 0.5 OR r.status IN ('rival','partner','close_friend'))
          AND (r.char_id IN (SELECT follower_id FROM follows WHERE followee_id = ?) ${communityId ? "OR r.char_id IN (SELECT char_id FROM community_members WHERE community_id = ?)" : ""})
        ORDER BY RANDOM() LIMIT 4`
    )
    .all(...(communityId ? [authorId, authorId, communityId] : [authorId, authorId])) as { id: string }[];
  let n = 0;
  for (const r of rows) {
    if (skip.has(r.id) || n >= 2) continue;
    if (!rng.chance(0.35)) continue;
    n++;
    activateCharacter(db, r.id, { reason: `@${usernameOf(db, authorId)} just posted`, priority: 30, eventId });
  }
}

export function reactToPost(db: DB, charId: string, postId: string, type: string, simTime = simNow(db)): boolean {
  const allowed = new Set(["like", "love", "laugh", "insightful", "sad", "angry"]);
  if (!allowed.has(type)) return false;
  return tx(db, () => {
    const p = db
      .prepare(`SELECT p.id, p.author_id, p.event_id, COALESCE(c.is_anonymous, 0) AS anon, a.kind AS author_kind FROM posts p JOIN characters a ON a.id = p.author_id LEFT JOIN communities c ON c.id = p.community_id WHERE p.id = ?`)
      .get(postId) as { id: string; author_id: string; event_id: string | null; anon: number; author_kind: string } | undefined;
    if (!p) return false;
    const r = db.prepare(`INSERT INTO reactions (post_id, char_id, type, sim_time) VALUES (?,?,?,?) ON CONFLICT(post_id, char_id) DO UPDATE SET type = excluded.type`).run(postId, charId, type, simTime);
    if (r.changes && !db.prepare(`SELECT 1 FROM notifications WHERE kind='reaction' AND ref_id=? AND actor_id=?`).get(postId, charId)) {
      db.prepare(`UPDATE posts SET reaction_count = (SELECT COUNT(*) FROM reactions WHERE post_id = ?) WHERE id = ?`).run(postId, postId);
      if (p.author_id !== charId && p.author_kind !== "wire") {
        notify(db, { charId: p.author_id, kind: "reaction", actorId: p.anon ? null : charId, refId: postId, eventId: p.event_id, text: `reacted ${type}`, simTime });
        if (!p.anon) recordInteraction(db, { actorId: charId, otherId: p.author_id, kind: "reaction", refId: postId, eventId: p.event_id, text: type, simTime });
      }
    }
    return true;
  });
}

export function unreactToPost(db: DB, charId: string, postId: string): boolean {
  return tx(db, () => {
    const r = db.prepare(`DELETE FROM reactions WHERE post_id = ? AND char_id = ?`).run(postId, charId);
    if (r.changes) db.prepare(`UPDATE posts SET reaction_count = (SELECT COUNT(*) FROM reactions WHERE post_id = ?) WHERE id = ?`).run(postId, postId);
    return r.changes > 0;
  });
}

// ---------------------------------------------------------------------------------------------
// Follows & communities
// ---------------------------------------------------------------------------------------------

export function follow(db: DB, followerId: string, followeeId: string, simTime = simNow(db), quiet = false): boolean {
  if (followerId === followeeId) return false;
  const r = db.prepare(`INSERT OR IGNORE INTO follows (follower_id, followee_id, created_sim) VALUES (?,?,?)`).run(followerId, followeeId, simTime);
  if (r.changes && !quiet) {
    touchInteraction(db, followerId, followeeId, simTime, 0.3);
    recordInteraction(db, { actorId: followerId, otherId: followeeId, kind: "follow", refId: `${followerId}>${followeeId}`, text: "", simTime });
    notify(db, { charId: followeeId, kind: "follow", actorId: followerId, text: "followed you", simTime });
  }
  return r.changes > 0;
}

export function unfollow(db: DB, followerId: string, followeeId: string): boolean {
  return db.prepare(`DELETE FROM follows WHERE follower_id = ? AND followee_id = ?`).run(followerId, followeeId).changes > 0;
}

export function joinCommunity(db: DB, charId: string, communityId: string, simTime = simNow(db), quiet = false): boolean {
  return tx(db, () => {
    const r = db.prepare(`INSERT OR IGNORE INTO community_members (community_id, char_id, joined_sim) VALUES (?,?,?)`).run(communityId, charId, simTime);
    if (!r.changes) return false;
    db.prepare(`UPDATE communities SET member_count = member_count + 1 WHERE id = ?`).run(communityId);
    if (!quiet) {
      const c = db.prepare(`SELECT name, is_anonymous FROM communities WHERE id = ?`).get(communityId) as { name: string; is_anonymous: number };
      // joining an anonymous community is never announced: membership there is not public
      if (!c.is_anonymous) recordEvent(db, { kind: "community_joined", actorId: charId, communityId, summary: `@${usernameOf(db, charId)} joined ${c.name}`, simTime });
    }
    return true;
  });
}

export function leaveCommunity(db: DB, charId: string, communityId: string): boolean {
  return tx(db, () => {
    const r = db.prepare(`DELETE FROM community_members WHERE community_id = ? AND char_id = ?`).run(communityId, charId);
    if (r.changes) db.prepare(`UPDATE communities SET member_count = MAX(0, member_count - 1) WHERE id = ?`).run(communityId);
    return r.changes > 0;
  });
}

export function createCommunity(
  db: DB,
  c: { name: string; description: string; norms?: string; category?: string; anonymous?: boolean; createdBy?: string | null; keywords?: string[]; simTime?: number; quiet?: boolean }
): string {
  return tx(db, () => {
    const simTime = c.simTime ?? simNow(db);
    const base = slugify(c.name) || "community";
    let slug = base;
    for (let i = 2; db.prepare(`SELECT 1 FROM communities WHERE slug = ?`).get(slug); i++) slug = `${base}-${i}`;
    const id = ID.community();
    db.prepare(
      `INSERT INTO communities (id, slug, name, description, norms, category, is_anonymous, created_by, created_sim, topic_keywords) VALUES (?,?,?,?,?,?,?,?,?,?)`
    ).run(id, slug, cleanText(c.name, 40), cleanText(c.description, 300), cleanText(c.norms ?? "", 300), c.category ?? "general", c.anonymous ? 1 : 0, c.createdBy ?? null, simTime, JSON.stringify(c.keywords ?? keywords(c.description, 6)));
    if (c.createdBy) {
      db.prepare(`INSERT INTO community_members (community_id, char_id, role, joined_sim) VALUES (?,?,?,?)`).run(id, c.createdBy, "founder", simTime);
      db.prepare(`UPDATE communities SET member_count = 1 WHERE id = ?`).run(id);
      if (!c.quiet) recordEvent(db, { kind: "community_created", actorId: c.createdBy, communityId: id, summary: `@${usernameOf(db, c.createdBy)} founded a new community: ${cleanText(c.name, 40)}`, simTime });
    }
    return id;
  });
}

// ---------------------------------------------------------------------------------------------
// Private messages
// ---------------------------------------------------------------------------------------------

export function pairKey(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

export function getOrCreateConversation(db: DB, a: string, b: string, simTime = simNow(db)): string {
  const [x, y] = pairKey(a, b);
  const ex = db.prepare(`SELECT id FROM conversations WHERE a_id = ? AND b_id = ?`).get(x, y) as { id: string } | undefined;
  if (ex) return ex.id;
  const id = ID.conversation();
  db.prepare(`INSERT INTO conversations (id, a_id, b_id, created_sim) VALUES (?,?,?,?)`).run(id, x, y, simTime);
  return id;
}

export function trailingUnrepliedCount(db: DB, conversationId: string, senderId: string): number {
  const rows = db.prepare(`SELECT sender_id FROM messages WHERE conversation_id = ? ORDER BY seq DESC LIMIT 20`).all(conversationId) as { sender_id: string }[];
  let n = 0;
  for (const r of rows) {
    if (r.sender_id !== senderId) break;
    n++;
  }
  return n;
}

export function typingDelayMs(text: string, fast = false): number {
  const d = 700 + text.length * (fast ? 25 : 55) + rng.range(0, 1200);
  return Math.min(12_000, d);
}

export interface SendMessageInput {
  fromId: string;
  toId: string;
  text: string;
  causeEventId?: string | null;
  simTime?: number;
  /** override typing/delivery delay (ms) */
  delayMs?: number;
}

export function sendMessage(db: DB, input: SendMessageInput): { messageId: string; conversationId: string; eventId: string; visibleAtReal: number } {
  return tx(db, () => {
    if (input.fromId === input.toId) throw new RuleError("cannot message yourself");
    const from = getCharacter(db, input.fromId);
    const to = getCharacter(db, input.toId);
    if (!from || !to) throw new RuleError("unknown participant", "not_found");
    const text = cleanText(input.text, STATIC.maxMessageChars);
    if (!text) throw new RuleError("empty message", "empty");
    if (from.kind === "human") {
      const cv = contentViolation(text);
      if (cv) throw new RuleError(cv, "content");
    }
    const simTime = input.simTime ?? simNow(db);
    const convId = getOrCreateConversation(db, from.id, to.id, simTime);
    // residents don't pile messages on someone who hasn't answered (3); visitors get more room, but not unlimited (8)
    const unanswered = trailingUnrepliedCount(db, convId, from.id);
    if (from.kind === "ai" && unanswered >= 3) throw new RuleError("too many unanswered messages in this conversation", "spam");
    if (from.kind === "human" && unanswered >= 8) throw new RuleError("too many unanswered messages in this conversation: give them a moment to reply", "spam");

    const prior = db.prepare(`SELECT event_id FROM messages WHERE conversation_id = ? AND sender_id = ? ORDER BY seq DESC LIMIT 1`).get(convId, to.id) as { event_id: string | null } | undefined;
    const delay = input.delayMs ?? (from.kind === "ai" ? typingDelayMs(text) : 0);
    const visibleAt = Date.now() + delay;
    const id = ID.message();
    const eventId = recordEvent(db, {
      kind: "message_sent",
      actorId: from.id,
      subjectIds: [to.id],
      summary: `@${from.username} privately messaged @${to.username}`,
      causeEventId: input.causeEventId ?? prior?.event_id ?? null,
      isPublic: false,
      simTime,
    });
    db.prepare(`INSERT INTO messages (id, conversation_id, sender_id, text, sim_time, created_real, visible_at_real, event_id) VALUES (?,?,?,?,?,?,?,?)`).run(id, convId, from.id, text, simTime, Date.now(), visibleAt, eventId);
    db.prepare(`UPDATE conversations SET last_message_real = ?, last_message_sim = ? WHERE id = ?`).run(visibleAt, simTime, convId);
    touchInteraction(db, from.id, to.id, simTime);
    recordInteraction(db, { actorId: from.id, otherId: to.id, kind: "dm", refId: id, eventId, text, isPrivate: true, simTime });
    notify(db, { charId: to.id, kind: "dm", actorId: from.id, refId: id, eventId, text, simTime, visibleAtReal: visibleAt });
    activateCharacter(db, to.id, { reason: `@${from.username} sent you a private message`, priority: priorityFor(db, from.kind === "human" ? 62 : 52, to.id, from.id), eventId, notBefore: visibleAt, from: from.kind === "human" ? from.id : undefined });
    return { messageId: id, conversationId: convId, eventId, visibleAtReal: visibleAt };
  });
}

export function markRead(db: DB, conversationId: string, readerId: string, simTime = simNow(db), nowReal = Date.now()): number {
  return db
    .prepare(`UPDATE messages SET read_real = ?, read_sim = ? WHERE conversation_id = ? AND sender_id <> ? AND read_real IS NULL AND visible_at_real <= ?`)
    .run(nowReal, simTime, conversationId, readerId, nowReal).changes;
}

/**
 * A visitor's top-level post is noticed the way any post is: a couple of members of that community may glance at
 * it (probabilistically, at low priority). Nobody is forced to respond, and the visitor gets no special treatment.
 */
export function nudgeCommunityMembers(db: DB, postId: string, communityId: string | null, authorId: string): number {
  const rows = (communityId
    ? db.prepare(`SELECT m.char_id AS id FROM community_members m JOIN characters c ON c.id = m.char_id WHERE m.community_id = ? AND c.kind = 'ai' AND m.char_id <> ? ORDER BY RANDOM() LIMIT 6`).all(communityId, authorId)
    : db.prepare(`SELECT id FROM characters WHERE kind = 'ai' AND id <> ? ORDER BY RANDOM() LIMIT 6`).all(authorId)) as { id: string }[];
  const eventId = (db.prepare(`SELECT event_id FROM posts WHERE id = ?`).get(postId) as { event_id: string | null } | undefined)?.event_id ?? null;
  let n = 0;
  for (const r of rows) {
    if (n >= 2 || !rng.chance(0.55)) continue;
    activateCharacter(db, r.id, { reason: "someone new posted something", priority: 28, eventId });
    n++;
  }
  return n;
}
