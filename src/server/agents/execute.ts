import type { DB } from "../db";
import { tx } from "../db";
import { DAY, HOUR, MIN, simDayKey } from "../clock";
import { ID } from "../util/ids";
import { clamp, clamp01, oneLine, extractMentions } from "../util/text";
import { rng } from "../util/rng";
import { getSettings } from "../settings";
import { getCharacter, getCharacterByUsername, usernameOf } from "../world/characters";
import { createClaim, getClaim, investigateClaim, setBelief } from "../world/claims";
import { plantRumour } from "../world/rumours";
import { acceptPlan, declinePlan, proposePlan } from "../town/plans";
import { recordEvent } from "../world/events";
import { addMemory } from "../world/memory";
import { addPersonFact } from "../world/ledger";
import { contentViolation, integrityViolation } from "./integrity";
import { applyDelta, getRel, toneDeltaForRecipient, toneDeltaForSender, type RelDelta } from "../world/relationships";
import { RuleError, createCommunity, createPost, follow, joinCommunity, leaveCommunity, markRead, reactToPost, sendMessage, unfollow } from "../world/social";
import type { RelStatus, Tone } from "../world/types";
import { activateCharacter, completeJob, enqueueJob, scheduleNextTurn, type Job } from "../sim/scheduler";
import { MAX_SHOWINGS, noteInterest, showingsOf } from "./waiting";
import type { Decision } from "./schema";
import type { TurnContext } from "./context";

export interface ExecutionMeta {
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  correlationId: string;
  now?: number;
}

export interface ExecutionResult {
  status: "executed" | "rejected" | "duplicate";
  reason: string;
  resultRef: string | null;
  eventId: string | null;
}

const INVESTIGATIVE = /journalist|reporter|editor|analyst|researcher|detective|investigat|auditor/i;

function resolveUser(db: DB, raw: string) {
  const u = raw.trim().replace(/^@/, "");
  return u ? getCharacterByUsername(db, u) : null;
}
function resolveCommunity(db: DB, raw: string): { id: string; slug: string; name: string } | null {
  const s = raw.trim().replace(/^c\//, "").toLowerCase();
  if (!s) return null;
  return (db.prepare(`SELECT id, slug, name FROM communities WHERE lower(slug) = ? OR lower(name) = ?`).get(s, s) as any) ?? null;
}

/**
 * A `reply` whose target is not a post id. When a resident is answering a private message the model often writes action "reply" with an
 * @handle, a conversation id (cnv_...), a message id (msg_...) or nothing as the target, and the whole answer used to be thrown away.
 * If (and only if) the target can be resolved to ONE private conversation the resident is part of, the answer is sent as a private message,
 * through exactly the same code as send_message. Anything doubtful returns null and the action is rejected as before, because the two
 * mistakes are not equal: a private answer made public, or a public answer sent privately to the wrong person, is worse than a lost reply.
 *  - cnv_ / msg_: a conversation (or a message in one) that the resident is a member of; the id itself says it is private.
 *  - @handle: someone with an unread DM in this turn, or someone the resident already has a conversation with, as long as nothing in the
 *    turn points at a public answer (a post they were reacting to, a public reply or mention from that person, their post in the feed).
 *  - empty: only when every unread DM of the turn is in one conversation and nothing public is waiting for an answer.
 * Wire accounts, the dead and the resident themselves never resolve.
 */
export function privateReplyTarget(db: DB, ctx: Pick<TurnContext, "char" | "dms" | "notifications" | "shownPosts">, d: Pick<Decision, "target" | "reacting_to">): { id: string; username: string } | null {
  const me = ctx.char.id;
  const target = d.target.trim();
  if (target.startsWith("pst_")) return null; // a post id is public: never rerouted
  const reacting = d.reacting_to.trim();
  const other = (convId: string): string | null => {
    const c = db.prepare(`SELECT a_id, b_id FROM conversations WHERE id = ?`).get(convId) as { a_id: string; b_id: string } | undefined;
    if (!c || (c.a_id !== me && c.b_id !== me)) return null;
    return c.a_id === me ? c.b_id : c.a_id;
  };
  const otherOfMessage = (msgId: string): string | null => {
    const m = db.prepare(`SELECT conversation_id FROM messages WHERE id = ?`).get(msgId) as { conversation_id: string } | undefined;
    return m ? other(m.conversation_id) : null;
  };
  const publicWaiting = ctx.notifications.some((n) => n.kind === "reply" || n.kind === "mention");
  let otherId: string | null = null;

  if (target.startsWith("cnv_")) otherId = other(target);
  else if (target.startsWith("msg_")) otherId = otherOfMessage(target);
  else if (target === "") {
    const convs = [...new Set(ctx.dms.map((m) => m.conversationId))];
    if (reacting.startsWith("pst_")) return null;
    // the model may say which message or conversation it is answering; otherwise the turn must have exactly one
    const pinned = reacting.startsWith("cnv_") ? other(reacting) : reacting.startsWith("msg_") ? otherOfMessage(reacting) : null;
    if (pinned && ctx.dms.some((m) => m.senderId === pinned)) otherId = pinned;
    else if (convs.length === 1 && !publicWaiting) otherId = other(convs[0]);
  } else {
    // a handle (the "@" is optional). Anything else (clm_, pln_ ...) matches no username and resolves to nobody.
    const who = resolveUser(db, target);
    if (who && who.id !== me) {
      const [x, y] = me < who.id ? [me, who.id] : [who.id, me];
      const sentDm = ctx.dms.some((m) => m.senderId === who.id);
      const hasConversation = !!db.prepare(`SELECT 1 FROM conversations WHERE a_id = ? AND b_id = ?`).get(x, y);
      const publicSign = reacting.startsWith("pst_") || ctx.notifications.some((n) => n.actorId === who.id && (n.kind === "reply" || n.kind === "mention")) || ctx.shownPosts.some((p) => p.authorId === who.id);
      if (sentDm ? !reacting.startsWith("pst_") : hasConversation && !publicSign) otherId = who.id;
    }
  }
  if (!otherId || otherId === me) return null;
  const to = getCharacter(db, otherId);
  // a visitor is stored as dormant (they take no turns of their own), which must not stop an answer reaching them
  if (!to || to.kind === "wire" || (to.isDormant && to.kind !== "human") || to.diedSim != null) return null;
  return { id: to.id, username: to.username };
}

function causeFor(db: DB, d: Decision, ctx: TurnContext): string | null {
  const ref = d.reacting_to;
  if (ref.startsWith("pst_")) return (db.prepare(`SELECT event_id FROM posts WHERE id = ?`).get(ref) as { event_id: string | null } | undefined)?.event_id ?? ctx.causeEventId;
  if (ref.startsWith("msg_")) return (db.prepare(`SELECT event_id FROM messages WHERE id = ?`).get(ref) as { event_id: string | null } | undefined)?.event_id ?? ctx.causeEventId;
  if (ref.startsWith("evt_")) return (db.prepare(`SELECT id FROM events WHERE id = ?`).get(ref) as { id: string } | undefined)?.id ?? ctx.causeEventId;
  return ctx.causeEventId;
}

function transitions(db: DB, ownerId: string, otherId: string, before: RelStatus, after: RelStatus, simTime: number, cause: string | null) {
  if (before === after) return;
  const a = usernameOf(db, ownerId);
  const b = usernameOf(db, otherId);
  const pair = [ownerId, otherId].sort().join("+");
  const day = simDayKey(simTime);
  const rise = (s: RelStatus) => s === "friend" || s === "close_friend";
  let kind: "friendship_formed" | "rivalry_formed" | "estrangement" | null = null;
  let summary = "";
  if (rise(after) && !rise(before) && before !== "partner" && before !== "family") {
    kind = "friendship_formed";
    summary = `@${a} and @${b} have become friends`;
  } else if (after === "rival" && before !== "rival") {
    kind = "rivalry_formed";
    summary = `@${a} and @${b} are now at odds`;
  } else if (after === "estranged") {
    kind = "estrangement";
    summary = `@${a} and @${b} have drifted apart`;
  }
  if (!kind) return;
  recordEvent(db, { kind, actorId: ownerId, subjectIds: [otherId], summary, causeEventId: cause, dedupeKey: `rel:${pair}:${after}:${day}`, simTime });
  addMemory(db, {
    charId: ownerId,
    kind: "relationship",
    content: kind === "friendship_formed" ? `I feel like @${b} and I have become real friends.` : kind === "rivalry_formed" ? `Things with @${b} have turned adversarial.` : `@${b} and I have grown distant.`,
    importance: 6,
    valence: kind === "friendship_formed" ? 0.6 : -0.5,
    intensity: 0.6,
    source: "self",
    people: [otherId],
    simTime,
  });
}

function applyToneEffects(db: DB, actorId: string, recipientId: string, tone: Tone, simTime: number, cause: string | null, isPublicReply: boolean, eventId: string | null) {
  const recipient = getCharacter(db, recipientId);
  if (!recipient) return;
  const before = getRel(db, recipientId, actorId);
  const r1 = applyDelta(db, recipientId, actorId, toneDeltaForRecipient(tone, recipient.traits), simTime);
  transitions(db, recipientId, actorId, r1.before, r1.after, simTime, cause);
  const r2 = applyDelta(db, actorId, recipientId, toneDeltaForSender(tone), simTime);
  transitions(db, actorId, recipientId, r2.before, r2.after, simTime, cause);
  if (recipient.kind === "ai") {
    const neg = tone === "hostile" || tone === "dismissive";
    const pos = tone === "supportive" || tone === "apologetic" || tone === "playful";
    db.prepare(`UPDATE character_state SET mood = MAX(-1, MIN(1, mood + ?)), stress = MAX(0, MIN(1, stress + ?)) WHERE char_id = ?`).run(
      neg ? -0.07 * (0.6 + recipient.traits.neuroticism) : pos ? 0.035 : 0,
      neg ? 0.06 * (0.6 + recipient.traits.neuroticism) : tone === "disagree" ? 0.02 : pos ? -0.015 : 0,
      recipientId
    );
  }
  if (tone === "apologetic" && isPublicReply && (before?.tension ?? 0) >= 0.3) {
    recordEvent(db, {
      kind: "public_apology",
      actorId,
      subjectIds: [recipientId],
      summary: `@${usernameOf(db, actorId)} publicly apologised to @${usernameOf(db, recipientId)}`,
      causeEventId: eventId ?? cause,
      dedupeKey: `apology:${actorId}:${recipientId}:${simDayKey(simTime)}`,
      simTime,
    });
  }
}

const BREAK_HOURS: Record<string, [number, number]> = { soon: [1.5, 3], a_few_hours: [3, 7], tomorrow: [14, 26], several_days: [48, 96] };

export function executeDecision(db: DB, ctx: TurnContext, decision: Decision, job: Job, meta: ExecutionMeta): ExecutionResult {
  let d = decision;
  return tx(db, () => {
    const now = meta.now ?? Date.now();
    const { char, simTime } = ctx;
    const actionId = ID.action();

    // exactly-once guard: one agent_actions row per job
    const ins = db
      .prepare(
        `INSERT INTO agent_actions (id, job_id, char_id, action, status, target, text, inner_thought, trigger_summary, tokens_in, tokens_out, latency_ms, sim_time, created_real, correlation_id)
         VALUES (?,?,?,?,'executed',?,?,?,?,?,?,?,?,?,?) ON CONFLICT(job_id) DO NOTHING`
      )
      .run(actionId, job.id, char.id, d.action, d.target, d.text, d.inner_thought, ctx.triggerSummary, meta.tokensIn, meta.tokensOut, meta.latencyMs, simTime, now, meta.correlationId);
    if (ins.changes === 0) return { status: "duplicate", reason: "job already executed", resultRef: null, eventId: null };

    // ---- 1. what the character just perceived becomes (their own) memory ----------------------
    observe(db, ctx);
    const view = db.prepare(`INSERT OR IGNORE INTO post_views (char_id, post_id, sim_time) VALUES (?,?,?)`);
    for (const p of ctx.shownPosts) view.run(char.id, p.id, simTime);
    for (const id of ctx.shownNewsIds) view.run(char.id, id, simTime); // headlines they were shown count as seen

    // ---- 2. the chosen action (rolled back to a savepoint if a world rule rejects it) ---------
    let status: ExecutionResult["status"] = "executed";
    let reason = "";
    let resultRef: string | null = null;
    let eventId: string | null = null;
    let routedFrom: { action: string; target: string } | null = null;
    // persona-integrity guard: anything that would break character never reaches the world (or their memory).
    // What they SAY in public (text, the community they name) stops the whole action. The private pieces (memory note, goal, learned facts) and the
    // topic tags are only dropped when they trip it: a harmless reply must not vanish because the note about it quotes the question that was asked
    // ("told him to stop asking if I'm a bot"), and a resident who goes quiet whenever that question comes up would be a tell of its own.
    const screen = (t: string) => integrityViolation(t) ?? contentViolation(t);
    const violation = [d.text, d.community].map(screen).find(Boolean) ?? null;
    d = {
      ...d,
      inner_thought: integrityViolation(d.inner_thought) ? "" : d.inner_thought,
      memory_note: screen(d.memory_note) ? "" : d.memory_note,
      new_goal: screen(d.new_goal) ? "" : d.new_goal,
      learned_facts: d.learned_facts.filter((f) => !screen(f.fact)),
      topics: d.topics.filter((t) => !screen(t)),
    };
    try {
      if (violation) throw new RuleError(violation, "integrity");
      const r = db.transaction(() => applyAction(db, ctx, d, job))();
      resultRef = r.resultRef;
      eventId = r.eventId;
      // a "reply" that was really a private answer is stored, remembered and reported as the private message it became
      if (r.routedTo) {
        routedFrom = { action: d.action, target: d.target };
        d = { ...d, action: "send_message", target: `@${r.routedTo}` };
      }
    } catch (e) {
      if (e instanceof RuleError) {
        status = "rejected";
        reason = e.message;
      } else throw e;
    }

    // ---- 3. light, bounded side effects ---------------------------------------------------------
    if (status === "executed") sideEffects(db, ctx, d, eventId, simTime);
    const stillWaiting = settleWaiting(db, ctx);

    // ---- 4. internal state --------------------------------------------------------------------
    const active = d.action !== "do_nothing";
    db.prepare(
      `UPDATE character_state SET
         mood = MAX(-1, MIN(1, mood + ?)), stress = MAX(0, MIN(1, stress + ?)),
         energy = MAX(0.05, MIN(1, energy + ?)), confidence = MAX(0, MIN(1, confidence + ?)),
         turns_total = turns_total + 1, last_turn_real = ?, last_turn_sim = ?,
         feed_cursor = MAX(feed_cursor, ?), updated_real = ?
       WHERE char_id = ?`
    ).run(
      d.mood_shift * 0.08 * (0.6 + char.traits.neuroticism * 0.8),
      d.stress_shift * 0.07,
      active ? -0.035 : 0.02,
      status === "rejected" ? -0.02 : 0,
      now,
      simTime,
      ctx.feedMaxSeq,
      now,
      char.id
    );
    if (status === "executed" && d.action === "take_break") {
      const [lo, hi] = BREAK_HOURS[d.next_check_in] ?? BREAK_HOURS.a_few_hours;
      db.prepare(`UPDATE character_state SET hiatus_until_sim = ? WHERE char_id = ?`).run(simTime + rng.range(lo, hi) * HOUR, char.id);
    }

    // the row keeps what really happened (a private message) and says what the model had written
    if (routedFrom) db.prepare(`UPDATE agent_actions SET action = ?, target = ? WHERE id = ?`).run(d.action, d.target, actionId);
    const note = routedFrom ? `sent privately: the model chose ${routedFrom.action} with target "${oneLine(routedFrom.target, 60)}"` : reason;
    db.prepare(`UPDATE agent_actions SET status = ?, reason = ?, result_ref = ?, event_id = ? WHERE id = ?`).run(status, note.slice(0, 300), resultRef, eventId, actionId);

    // append-only mood / state timeline with the private thought behind the decision
    const st = db.prepare(`SELECT mood, energy, stress, confidence, current_activity FROM character_state WHERE char_id = ?`).get(char.id) as Record<string, number | string>;
    db.prepare(
      `INSERT INTO state_history (char_id, sim_time, mood, energy, stress, confidence, activity, action, inner_thought, created_real) VALUES (?,?,?,?,?,?,?,?,?,?)`
    ).run(char.id, simTime, st.mood, st.energy, st.stress, st.confidence, String(st.current_activity ?? ""), `${d.action}${status === "rejected" ? " (rejected)" : ""}`, d.inner_thought, now);

    // ---- 5. maybe time to reflect; then plan the next turn ------------------------------------------
    maybeQueueReflection(db, ctx, now);
    completeJob(db, job.id, now);
    // somebody is still waiting on a private answer: come back to it soon rather than at the next ordinary check-in (a no-op when they are asleep or away)
    if (stillWaiting && !(status === "executed" && d.action === "take_break")) activateCharacter(db, char.id, { reason: "a private message still unanswered", priority: 62, now });
    scheduleNextTurn(db, char.id, d.next_check_in, now);
    return { status, reason, resultRef, eventId };
  });
}

/**
 * A person's private messages are marked read only once the resident has written back in that conversation, or after MAX_SHOWINGS turns
 * (nobody is nagged for ever). Returns true while somebody is still waiting.
 */
function settleWaiting(db: DB, ctx: TurnContext): boolean {
  const { char, simTime } = ctx;
  let waiting = false;
  const byConv = new Map<string, typeof ctx.dms>();
  for (const dm of ctx.dms) if (dm.senderKind === "human") byConv.set(dm.conversationId, [...(byConv.get(dm.conversationId) ?? []), dm]);
  for (const [conv, list] of byConv) {
    const last = db.prepare(`SELECT MAX(seq) AS s FROM messages WHERE id IN (${list.map(() => "?").join(",")})`).get(...list.map((m) => m.id)) as { s: number | null };
    const answered = !!db.prepare(`SELECT 1 FROM messages WHERE conversation_id = ? AND sender_id = ? AND seq > ?`).get(conv, char.id, last.s ?? 0);
    const worn = Math.min(...list.map((m) => showingsOf(db, char.id, m.visibleAtReal))) >= MAX_SHOWINGS;
    // only what they were actually shown: a message that arrived while they were typing is still new to them
    if (answered || worn) db.prepare(`UPDATE messages SET read_real = ?, read_sim = ? WHERE conversation_id = ? AND sender_id <> ? AND read_real IS NULL AND seq <= ?`).run(Date.now(), simTime, conv, char.id, last.s ?? 0);
    else waiting = true;
  }
  return waiting;
}

function observe(db: DB, ctx: TurnContext) {
  const { char, simTime } = ctx;
  const convs = new Set<string>();
  for (const dm of ctx.dms) {
    // a person's message is held back until it is answered (settleWaiting, after the action); everyone else's is read now
    if (dm.senderKind !== "human") convs.add(dm.conversationId);
    // a message that is put in front of them a second time is not a second memory (this turn's own row is already counted)
    if (dm.senderKind === "human" && showingsOf(db, char.id, dm.visibleAtReal, "('executed','rejected')") > 1) continue;
    const rel = getRel(db, char.id, dm.senderId);
    const warm = rel && ["friend", "close_friend", "partner", "family"].includes(rel.status);
    addMemory(db, {
      charId: char.id,
      kind: "episodic",
      content: `@${dm.senderUsername} messaged me privately: “${oneLine(dm.text, 700)}”`,
      importance: (warm ? 4.5 : 3) + (dm.text.includes("?") ? 0.5 : 0),
      valence: 0,
      intensity: warm ? 0.35 : 0.2,
      source: "witnessed",
      eventId: dm.eventId,
      people: [dm.senderId],
      simTime,
    });
  }
  for (const c of convs) markRead(db, c, char.id, simTime);

  for (const n of ctx.notifications) {
    if (n.kind !== "reply" && n.kind !== "mention") continue;
    const rel = n.actorId ? getRel(db, char.id, n.actorId) : null;
    addMemory(db, {
      charId: char.id,
      kind: "episodic",
      content: `${n.actorUsername ? `@${n.actorUsername}` : "Someone"} ${n.kind === "reply" ? "replied to my post" : "mentioned me"}: “${oneLine(n.text, 450)}”`,
      importance: 3.2 + (rel && rel.tension > 0.4 ? 1.5 : 0),
      intensity: 0.25,
      source: "witnessed",
      eventId: n.eventId,
      people: n.actorId ? [n.actorId] : [],
      simTime,
    });
  }
  if (ctx.allNotificationIds.length) {
    db.prepare(`UPDATE notifications SET seen = 1 WHERE id IN (${ctx.allNotificationIds.map(() => "?").join(",")})`).run(...ctx.allNotificationIds);
  }

  // second-hand claims they scrolled past become (unverified) knowledge
  for (const p of ctx.shownPosts) {
    if (!p.claimId) continue;
    const claim = getClaim(db, p.claimId);
    if (!claim) continue;
    addMemory(db, {
      charId: char.id,
      kind: "semantic",
      content: `${p.anonymous ? "Someone anonymous" : `@${p.authorUsername}`} claimed: “${oneLine(claim.text, 200)}” (I haven't verified it)`,
      importance: 3.5,
      source: "rumor",
      truthStatus: "unverified",
      claimId: claim.id,
      eventId: p.eventId,
      people: p.anonymous ? [] : [p.authorId],
      simTime,
    });
    const has = db.prepare(`SELECT 1 FROM beliefs WHERE char_id = ? AND claim_id = ?`).get(char.id, claim.id);
    if (!has) setBelief(db, char.id, claim.id, "unsure", 0.4, p.anonymous ? null : p.authorId, simTime);
  }
}

function applyAction(db: DB, ctx: TurnContext, d: Decision, job: Job): { resultRef: string | null; eventId: string | null; routedTo?: string } {
  const { char, simTime } = ctx;
  const cause = causeFor(db, d, ctx);
  const settings = getSettings(db);
  const tone = d.tone as Tone;
  const need = (cond: unknown, msg: string) => {
    if (!cond) throw new RuleError(msg);
  };

  // the one private-message path: send_message, and a `reply` that privateReplyTarget resolved to a conversation, both go through here
  const sendPrivate = (to: { id: string }) => {
    need(to.id !== char.id, "cannot message yourself");
    need(d.text, "message needs text");
    const r = sendMessage(db, { fromId: char.id, toId: to.id, text: d.text, causeEventId: cause, simTime });
    applyToneEffects(db, char.id, to.id, tone, simTime, cause, false, r.eventId);
    noteInterest(db, char.id, to.id, d.interest, simTime); // their own rating of the conversation (visitors only)
    return { resultRef: r.messageId, eventId: r.eventId };
  };

  switch (d.action) {
    case "do_nothing":
    case "web_search": // a search is resolved in the turn runner before anything is executed; never an effect here
      return { resultRef: null, eventId: null };

    case "post": {
      need(d.text, "post needs text");
      let communityId: string | null = null;
      const slug = d.community || (d.target && !d.target.startsWith("pst_") ? d.target : "");
      if (slug) {
        const c = resolveCommunity(db, slug);
        need(c, `unknown community "${slug}"`);
        communityId = c!.id;
        joinCommunity(db, char.id, communityId, simTime); // posting somewhere implies joining
      }
      const claimId = d.claim_ref && getClaim(db, d.claim_ref) ? d.claim_ref : null;
      const r = createPost(db, { authorId: char.id, text: d.text, communityId, tone, claimRole: d.claim_status as any, claimId, topics: d.topics, source: "agent", causeEventId: cause, simTime });
      return { resultRef: r.postId, eventId: r.eventId };
    }

    case "reply": {
      if (!d.target.startsWith("pst_")) {
        // a private answer written as a "reply": same path as send_message (see privateReplyTarget), or the old rejection
        const to = privateReplyTarget(db, ctx, d);
        need(to, "reply needs a post id as target");
        return { ...sendPrivate(to!), routedTo: to!.username };
      }
      need(d.text, "reply needs text");
      const parent = db.prepare(`SELECT p.id, p.author_id, a.kind AS author_kind FROM posts p JOIN characters a ON a.id = p.author_id WHERE p.id = ?`).get(d.target) as { id: string; author_id: string; author_kind: string } | undefined;
      need(parent, "the post you tried to reply to does not exist");
      const claimId = d.claim_ref && getClaim(db, d.claim_ref) ? d.claim_ref : null;
      const r = createPost(db, { authorId: char.id, text: d.text, parentId: parent!.id, tone, claimRole: d.claim_status as any, claimId, topics: d.topics, source: "agent", simTime });
      if (parent!.author_id !== char.id && parent!.author_kind !== "wire") applyToneEffects(db, char.id, parent!.author_id, tone, simTime, cause, true, r.eventId);
      return { resultRef: r.postId, eventId: r.eventId };
    }

    case "repost": {
      need(d.target.startsWith("pst_"), "repost needs a post id as target");
      const r = createPost(db, { authorId: char.id, text: d.text, repostOfId: d.target, tone, source: "agent", simTime });
      return { resultRef: r.postId, eventId: r.eventId };
    }

    case "send_message": {
      const to = resolveUser(db, d.target);
      need(to, `unknown person "${d.target}"`);
      return sendPrivate(to!);
    }

    case "join_community": {
      const c = resolveCommunity(db, d.target || d.community);
      need(c, "unknown community");
      need(joinCommunity(db, char.id, c!.id, simTime), "already a member");
      return { resultRef: c!.id, eventId: null };
    }
    case "leave_community": {
      const c = resolveCommunity(db, d.target || d.community);
      need(c, "unknown community");
      need(leaveCommunity(db, char.id, c!.id), "not a member");
      return { resultRef: c!.id, eventId: null };
    }
    case "follow": {
      const u = resolveUser(db, d.target);
      need(u && u.id !== char.id, "unknown person");
      need(follow(db, char.id, u!.id, simTime), "already following");
      return { resultRef: u!.id, eventId: null };
    }
    case "unfollow": {
      const u = resolveUser(db, d.target);
      need(u, "unknown person");
      need(unfollow(db, char.id, u!.id), "not following");
      return { resultRef: u!.id, eventId: null };
    }

    case "investigate": {
      let claimId = d.target.startsWith("clm_") && getClaim(db, d.target) ? d.target : d.claim_ref && getClaim(db, d.claim_ref) ? d.claim_ref : null;
      if (!claimId) {
        need(d.text.length >= 8, "say what you want to look into");
        claimId = createClaim(db, { text: d.text, originCharId: char.id, simTime });
        setBelief(db, char.id, claimId, "unsure", 0.5, null, simTime);
      }
      const claim = getClaim(db, claimId)!;
      const publicInvestigation = INVESTIGATIVE.test(char.occupation);
      const startEvent = recordEvent(db, {
        kind: "investigation_started",
        actorId: char.id,
        summary: `@${char.username} started looking into: “${oneLine(claim.text, 110)}”`,
        causeEventId: cause,
        isPublic: publicInvestigation,
        significance: publicInvestigation ? 4 : 2,
        simTime,
      });
      const res = investigateClaim(db, char.id, claimId, simTime);
      if (res.outcome === "found_truth") {
        const truth = res.truth!;
        setBelief(db, char.id, claimId, truth === "false" ? "disbelieves" : "believes", 0.95, null, simTime, true);
        addMemory(db, {
          charId: char.id, kind: "semantic", importance: 8.5, intensity: 0.7, source: "self", truthStatus: truth === "false" ? "false" : "verified", claimId, eventId: startEvent,
          content: `I dug into “${oneLine(claim.text, 120)}” and found out the truth: ${res.note || (truth === "false" ? "it is false." : truth === "partial" ? "it is partly true." : "it is true.")}`,
          simTime,
        });
      } else {
        addMemory(db, {
          charId: char.id, kind: "episodic", importance: 3.5, source: "self", claimId, eventId: startEvent,
          content: res.outcome === "inconclusive" ? `I looked into “${oneLine(claim.text, 110)}” but couldn't find anything conclusive yet.` : `I tried to look into something but there was nothing to go on.`,
          simTime,
        });
      }
      return { resultRef: claimId, eventId: startEvent };
    }

    case "create_community": {
      const name = (d.community || d.target).trim();
      need(name.length >= 3 && name.length <= 40, "community name must be 3-40 characters");
      need(d.text.length >= 10, "describe the community");
      need(!resolveCommunity(db, name), "a community with that name exists");
      const total = (db.prepare(`SELECT COUNT(*) AS n FROM communities`).get() as { n: number }).n;
      need(total < 40, "the world has enough communities for now");
      const recent = db.prepare(`SELECT 1 FROM communities WHERE created_by = ? AND created_sim >= ?`).get(char.id, simTime - 5 * DAY);
      need(!recent, "you founded a community recently");
      const id = createCommunity(db, { name, description: d.text, createdBy: char.id, simTime });
      return { resultRef: id, eventId: null };
    }

    case "plant_rumour": {
      need(d.text, "a rumour needs text");
      // "anonymous" in the target is how the resident asks for no name on it. A resident who wrote "anonymous please" or "yes, anonymous" meant it,
      // and the safe way to be wrong is towards hiding them, so anything that says "anon" counts; any other target (a handle, a slug) is ignored.
      const r = plantRumour(db, { planterId: char.id, text: d.text, anonymous: /anon/i.test(d.target) });
      return { resultRef: r.claimId, eventId: r.eventId };
    }

    case "invite": {
      const r = proposePlan(db, { proposer: char, invitee: resolveUser(db, d.target), place: d.place, when: d.when, text: d.text, nowSim: simTime });
      return { resultRef: r.planId, eventId: null };
    }
    case "accept_plan": {
      const r = acceptPlan(db, { invitee: char, ref: d.target, text: d.text, nowSim: simTime });
      return { resultRef: r.planId, eventId: null };
    }
    case "decline_plan": {
      const r = declinePlan(db, { actor: char, ref: d.target, text: d.text, nowSim: simTime });
      return { resultRef: r.planId, eventId: null };
    }

    case "start_project": {
      need(d.text.length >= 10, "describe the project");
      const active = (db.prepare(`SELECT COUNT(*) AS n FROM goals WHERE char_id = ? AND status = 'active'`).get(char.id) as { n: number }).n;
      need(active < 9, "you already have too many things going on");
      const gid = ID.goal();
      db.prepare(`INSERT INTO goals (id, char_id, kind, text, priority, is_public, created_sim, updated_sim) VALUES (?,?,?,?,?,?,?,?)`).run(gid, char.id, "project", oneLine(d.text, 240), 6, 1, simTime, simTime);
      const ev = recordEvent(db, { kind: "project_started", actorId: char.id, summary: `@${char.username} started a new project: ${oneLine(d.text, 130)}`, causeEventId: cause, simTime });
      addMemory(db, { charId: char.id, kind: "goal", content: `I started a project: ${oneLine(d.text, 200)}`, importance: 6, intensity: 0.5, source: "self", goalId: gid, eventId: ev, simTime });
      return { resultRef: gid, eventId: ev };
    }

    case "take_break": {
      const ev = recordEvent(db, { kind: "hiatus_started", actorId: char.id, summary: `@${char.username} is taking a break from the internet`, causeEventId: cause, simTime });
      addMemory(db, { charId: char.id, kind: "personal", content: `I stepped away from the internet for a while${d.text ? `: ${oneLine(d.text, 160)}` : "."}`, importance: 3.5, source: "self", eventId: ev, simTime });
      return { resultRef: null, eventId: ev };
    }
  }
  void job;
  void settings;
  return { resultRef: null, eventId: null };
}

function sideEffects(db: DB, ctx: TurnContext, d: Decision, eventId: string | null, simTime: number) {
  const { char } = ctx;

  for (const r of d.reactions) if (r.post_id.startsWith("pst_")) reactToPost(db, char.id, r.post_id, r.type, simTime);

  for (const u of d.relationship_updates) {
    const other = resolveUser(db, u.username);
    if (!other || other.id === char.id) continue;
    const delta: RelDelta = { trust: u.trust * 0.05, affection: u.affection * 0.05, respect: u.respect * 0.04, tension: u.tension * 0.06 };
    const r = applyDelta(db, char.id, other.id, delta, simTime);
    transitions(db, char.id, other.id, r.before, r.after, simTime, eventId ?? ctx.causeEventId);
  }

  for (const f of d.learned_facts) {
    const about = resolveUser(db, f.username);
    if (about && about.id !== char.id) addPersonFact(db, { charId: char.id, aboutId: about.id, fact: f.fact, source: "told", confidence: 0.75, simTime });
  }

  for (const b of d.belief_updates) {
    if (!b.claim_id.startsWith("clm_") || !getClaim(db, b.claim_id)) continue;
    const prior = db.prepare(`SELECT learned_truth FROM beliefs WHERE char_id = ? AND claim_id = ?`).get(char.id, b.claim_id) as { learned_truth: number } | undefined;
    if (prior?.learned_truth) continue; // you can't un-know something you verified
    setBelief(db, char.id, b.claim_id, b.stance, b.confidence / 10, null, simTime);
  }

  for (const g of d.goal_updates) {
    const row = db.prepare(`SELECT * FROM goals WHERE id = ? AND char_id = ?`).get(g.goal_id, char.id) as Record<string, any> | undefined;
    if (!row) continue;
    db.prepare(`UPDATE goals SET status = ?, progress = ?, updated_sim = ? WHERE id = ?`).run(g.status, g.status === "achieved" ? 100 : Math.max(row.progress, g.progress), simTime, row.id);
    if (g.status !== row.status && (g.status === "achieved" || g.status === "abandoned")) {
      const ev = recordEvent(db, {
        kind: g.status === "achieved" ? "goal_achieved" : "goal_abandoned",
        actorId: char.id,
        summary: `@${char.username} ${g.status === "achieved" ? "achieved a goal" : "gave up on a goal"}${row.is_public ? `: ${oneLine(row.text, 110)}` : ""}`,
        isPublic: !!row.is_public,
        significance: row.is_public ? undefined : 2,
        causeEventId: eventId ?? ctx.causeEventId,
        simTime,
      });
      addMemory(db, { charId: char.id, kind: "goal", content: `${g.status === "achieved" ? "I did it" : "I let go of"}: ${oneLine(row.text, 180)}`, importance: g.status === "achieved" ? 7 : 5, intensity: 0.6, source: "self", goalId: row.id, eventId: ev, simTime });
    }
  }

  if (d.new_goal && d.new_goal_kind !== "none") {
    const active = (db.prepare(`SELECT COUNT(*) AS n FROM goals WHERE char_id = ? AND status = 'active'`).get(char.id) as { n: number }).n;
    if (active < 9) {
      const gid = ID.goal();
      const mention = extractMentions(d.new_goal).map((m) => resolveUser(db, m)).find(Boolean);
      const due = d.new_goal_kind === "promise" ? simTime + rng.range(1, 4) * DAY : null;
      db.prepare(`INSERT INTO goals (id, char_id, kind, text, priority, related_char_id, is_public, due_sim, created_sim, updated_sim) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
        gid, char.id, d.new_goal_kind, oneLine(d.new_goal, 240), d.new_goal_kind === "promise" ? 7 : 5, mention?.id ?? null, d.new_goal_public ? 1 : 0, due, simTime, simTime
      );
      let ev: string | null = null;
      if (d.new_goal_kind === "promise") {
        ev = recordEvent(db, { kind: "promise_made", actorId: char.id, subjectIds: mention ? [mention.id] : [], summary: `@${char.username} made a promise${d.new_goal_public ? `: ${oneLine(d.new_goal, 110)}` : ""}`, isPublic: d.new_goal_public, causeEventId: eventId ?? ctx.causeEventId, simTime });
      }
      addMemory(db, { charId: char.id, kind: "goal", content: `${d.new_goal_kind === "promise" ? "I promised" : "I want"}: ${oneLine(d.new_goal, 200)}`, importance: d.new_goal_kind === "promise" ? 7 : 5, intensity: 0.5, source: "self", goalId: gid, eventId: ev, people: mention ? [mention.id] : [], simTime });
    }
  }

  if (d.memory_note) {
    addMemory(db, { charId: char.id, kind: "personal", content: d.memory_note, importance: Math.max(2, d.memory_importance), intensity: clamp01(d.memory_importance / 10), source: "self", eventId, simTime });
  }

  // a compact first-person record of what they did (the raw material for later consolidation)
  const did: Record<string, string> = {
    post: `I posted: “${oneLine(d.text, 450)}”`,
    reply: `I replied: “${oneLine(d.text, 450)}”`,
    repost: `I reposted something${d.text ? `: “${oneLine(d.text, 120)}”` : ""}`,
    send_message: `I messaged ${d.target}: “${oneLine(d.text, 600)}”`,
  };
  if (did[d.action]) {
    const target = d.action === "send_message" ? resolveUser(db, d.target) : d.action === "reply" ? (() => {
      const p = db.prepare(`SELECT author_id FROM posts WHERE id = ?`).get(d.target) as { author_id: string } | undefined;
      return p ? { id: p.author_id } : null;
    })() : null;
    addMemory(db, { charId: char.id, kind: "episodic", content: did[d.action], importance: d.action === "send_message" ? 3 : 2, intensity: 0.2, source: "self", eventId, people: target ? [target.id] : [], simTime });
  }
  clamp(0, 0, 1);
}

function maybeQueueReflection(db: DB, ctx: TurnContext, now: number) {
  const s = getSettings(db);
  if (!s["reflection.enabled"]) return;
  const st = db.prepare(`SELECT importance_accum, last_reflection_sim FROM character_state WHERE char_id = ?`).get(ctx.char.id) as { importance_accum: number; last_reflection_sim: number | null };
  if (st.importance_accum < 40) return;
  if (st.last_reflection_sim && ctx.simTime - st.last_reflection_sim < 20 * HOUR) return;
  enqueueJob(db, { kind: "reflection", charId: ctx.char.id, priority: 12, runAt: now + 5_000 + rng.range(0, 20_000), idempotencyKey: `reflect:${ctx.char.id}:${Math.floor(ctx.simTime / (20 * HOUR))}`, maxAttempts: 2, now });
}

export { MIN };
