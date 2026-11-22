import type { DB } from "../db";
import { DAY, HOUR, MIN, formatSim, hourOfDay, simAgo, simNow } from "../clock";
import { clamp01, ftsQuery, oneLine, safeJson } from "../util/text";
import { rng } from "../util/rng";
import { beliefsFor, claimsKnownBy } from "../world/claims";
import { SPOTTER_KIND, SPOTTER_RULE } from "../world/spotter";
import { canPlantRumour, freshRumourFor } from "../world/rumours";
import { describeActivity, getCharacter, getState } from "../world/characters";
import { retrieveMemories } from "../world/memory";
import { contactsRoster, describePairHistory, interactionTotal, peopleNamedIn } from "../world/ledger";
import { topRelationships, type RelWithName } from "../world/relationships";
import { storylinesFor } from "../world/storylines";
import { searchAllowance } from "./search";
import { getNoticer, noticerDmsToday, noticerLinesForOthers, recruitLine, seamLine } from "./noticer";
import { injectionHint } from "./integrity";
import { computeTrends } from "../world/trends";
import { closerHabit, openerHabits, overusedOpeners, overusedPhrases, ownWornPhrases, threadStats } from "../world/texture";
import { LENGTH_HINT, RUMOUR_KINDS, RUMOUR_PLACES, chatHint, moodTexture, pickLength, rumourImpulse, searchImpulse, wildReminder } from "./style";
import { getSettings } from "../settings";
import { whereYouAre } from "../town/knowledge";
import { planImpulse, plansSection } from "../town/plans";
import { lifeSection } from "../life/prompt";
import { showingsOf, waitingLine } from "./waiting";
import { newsForResident } from "../news/relevance";
import type { Character, CharacterState, Memory } from "../world/types";
import type { Job } from "../sim/scheduler";

export interface ObservedDm {
  id: string;
  conversationId: string;
  senderId: string;
  senderUsername: string;
  text: string;
  eventId: string | null;
  /** 'human' = a visitor: their message stays unread until it is answered (see agents/waiting.ts) */
  senderKind: string;
  visibleAtReal: number;
  /** how many of this resident's turns have already had this message in front of them */
  showings: number;
}
export interface ObservedNotification {
  id: string;
  kind: string;
  actorId: string | null;
  actorUsername: string | null;
  refId: string | null;
  eventId: string | null;
  text: string;
}

export interface TurnContext {
  char: Character;
  state: CharacterState;
  prompt: string;
  simTime: number;
  triggerSummary: string;
  causeEventId: string | null;
  shownPosts: { id: string; authorId: string; claimId: string | null; eventId: string | null; seq: number; text: string; authorUsername: string; anonymous: boolean }[];
  feedMaxSeq: number;
  dms: ObservedDm[];
  notifications: ObservedNotification[];
  allNotificationIds: string[];
  goalIds: string[];
  claimIds: string[];
  communities: { slug: string; id: string; name: string }[];
  hasSignal: boolean;
  /** news posts shown to them this turn (marked as seen once they have acted) */
  shownNewsIds: string[];
  /** nothing fresh and nothing addressed to them: a turn they would realistically skip */
  quiet: boolean;
}

const word = (v: number, lo: string, mid: string, hi: string, a = 0.34, b = 0.66) => (v < a ? lo : v > b ? hi : mid);

function moodLabel(m: number): string {
  if (m <= -0.6) return "miserable";
  if (m <= -0.3) return "low and irritable";
  if (m <= 0.15) return "flat/neutral";
  if (m <= 0.5) return "fairly good";
  return "buoyant";
}

function relPhrase(r: RelWithName): string {
  const tag: Record<string, string> = {
    stranger: "barely know", acquaintance: "acquaintance", friend: "friend", close_friend: "close friend", colleague: "colleague",
    family: "family", partner: "partner", ex: "ex", rival: "rival", estranged: "estranged from",
  };
  const bits = [
    `${tag[r.status] ?? r.status}${r.label ? ` (${r.label})` : ""}`,
    `trust ${word(r.trust, "low", "medium", "high", 0.4, 0.68)}`,
    r.affection >= 0.3 ? "you like them" : r.affection <= -0.2 ? "you dislike them" : "",
    r.tension >= 0.35 ? `tension ${word(r.tension, "", "noticeable", "high", 0.35, 0.65)}` : "",
    r.respect >= 0.72 ? "you respect them" : r.respect <= 0.3 ? "you don't respect them much" : "",
  ].filter(Boolean);
  return `@${r.username} (${r.name}): ${bits.join(", ")}.${r.summary ? ` ${oneLine(r.summary, 160)}` : ""}`;
}

function memLine(m: Memory, nowSim: number): string {
  const flag = m.truthStatus === "unverified" || m.source === "rumor" ? " [unverified/second-hand]" : m.truthStatus === "verified" ? " [you verified this]" : m.truthStatus === "false" ? " [turned out false]" : "";
  return `- (${simAgo(m.simTime, nowSim)}) ${oneLine(m.content, 230)}${flag}`;
}

export function buildContext(db: DB, charId: string, job: Pick<Job, "reason" | "triggerEventId" | "priority">, nowReal = Date.now()): TurnContext | null {
  const char = getCharacter(db, charId);
  const state = getState(db, charId);
  if (!char || !state) return null;
  const nowSim = simNow(db, nowReal);

  // ---- private messages (only ones this character is part of) ---------------------------------
  const dmRows = db
    .prepare(
      `SELECT m.*, c.username AS su, c.kind AS sk FROM messages m JOIN conversations cv ON cv.id = m.conversation_id JOIN characters c ON c.id = m.sender_id
        WHERE (cv.a_id = ? OR cv.b_id = ?) AND m.sender_id <> ? AND m.read_real IS NULL AND m.visible_at_real <= ?
        ORDER BY m.seq`
    )
    .all(charId, charId, charId, nowReal) as Record<string, any>[];
  const dms: ObservedDm[] = dmRows.map((m) => ({ id: m.id, conversationId: m.conversation_id, senderId: m.sender_id, senderUsername: m.su, text: m.text, eventId: m.event_id, senderKind: m.sk, visibleAtReal: m.visible_at_real, showings: m.sk === "human" ? showingsOf(db, charId, m.visible_at_real) : 0 }));
  // a person waiting on a private answer (the one who has waited longest): the resident is told so plainly, and how to answer
  const waitingDm = dms.find((d) => d.senderKind === "human") ?? null;
  const waitingFor = waitingDm ? waitingLine(waitingDm.senderUsername, dms.some((d) => d.senderId === waitingDm.senderId && d.showings > 0)) : "";
  const convIds = [...new Set(dms.map((d) => d.conversationId))].slice(0, 3);

  const inbox: string[] = [];
  for (const cid of convIds) {
    const thread = db
      .prepare(
        `SELECT m.*, c.username AS su FROM messages m JOIN characters c ON c.id = m.sender_id
          WHERE m.conversation_id = ? AND m.visible_at_real <= ? ORDER BY m.seq DESC LIMIT ?`
      )
      .all(cid, nowReal, dms.some((d) => d.conversationId === cid && d.senderKind === "human") ? 14 : 6) as Record<string, any>[];
    thread.reverse();
    const other = thread.find((t) => t.sender_id !== charId)?.su ?? "?";
    const lines = thread.map((t) => `    ${t.sender_id === charId ? "you" : "@" + t.su}${t.sender_id !== charId && t.read_real === null ? " (NEW)" : ""}: “${oneLine(t.text, 260)}”${t.sender_id === charId ? "" : injectionHint(t.text)}`);
    inbox.push(`  [${cid}] conversation with @${other} (to answer: action send_message, target @${other}):\n${lines.join("\n")}`);
  }
  // messages I sent that were read but never answered
  const leftOnRead = db
    .prepare(
      `SELECT m.conversation_id, m.read_sim, c.username AS ou FROM messages m
         JOIN conversations cv ON cv.id = m.conversation_id
         JOIN characters c ON c.id = CASE WHEN cv.a_id = ? THEN cv.b_id ELSE cv.a_id END
        WHERE m.sender_id = ? AND m.read_sim IS NOT NULL AND m.read_sim >= ?
          AND m.seq = (SELECT MAX(seq) FROM messages WHERE conversation_id = m.conversation_id) ORDER BY m.seq DESC LIMIT 2`
    )
    .all(charId, charId, nowSim - 3 * DAY) as Record<string, any>[];
  for (const r of leftOnRead) {
    if (nowSim - r.read_sim > 25 * MIN) inbox.push(`  (@${r.ou} read your last message ${simAgo(r.read_sim, nowSim)} but hasn't answered.)`);
  }

  // ---- notifications ---------------------------------------------------------------------------
  const notifRows = db
    .prepare(
      `SELECT n.*, a.username AS au FROM notifications n LEFT JOIN characters a ON a.id = n.actor_id
        WHERE n.char_id = ? AND n.seen = 0 AND n.kind <> 'dm' AND n.visible_at_real <= ? ORDER BY n.seq DESC LIMIT 30`
    )
    .all(charId, nowReal) as Record<string, any>[];
  const allNotificationIds = notifRows.map((n) => n.id as string);
  const notifications: ObservedNotification[] = [];
  const notifLines: string[] = [];
  const reactionAgg = new Map<string, { n: number; kinds: Set<string> }>();
  const ownPostText = db.prepare(`SELECT text FROM posts WHERE id = ?`);
  for (const n of notifRows) {
    if (n.kind === "reaction") {
      const a = reactionAgg.get(n.ref_id) ?? { n: 0, kinds: new Set<string>() };
      a.n++;
      a.kinds.add(String(n.text).replace("reacted ", ""));
      reactionAgg.set(n.ref_id, a);
      continue;
    }
    if (notifLines.length >= 8) continue;
    notifications.push({ id: n.id, kind: n.kind, actorId: n.actor_id, actorUsername: n.au, refId: n.ref_id, eventId: n.event_id, text: n.text });
    if (n.kind === "reply" || n.kind === "mention") {
      let ctx = "";
      if (n.kind === "reply" && n.ref_id) {
        const reply = db.prepare(`SELECT parent_id FROM posts WHERE id = ?`).get(n.ref_id) as { parent_id: string | null } | undefined;
        const mine = reply?.parent_id ? (ownPostText.get(reply.parent_id) as { text: string } | undefined) : undefined;
        if (mine) ctx = ` (replying to your post “${oneLine(mine.text, 90)}”)`;
      }
      notifLines.push(`  [${n.ref_id}] ${n.au ? "@" + n.au : "Someone"} ${n.kind === "reply" ? "replied to you" : "mentioned you"}${ctx}: “${oneLine(n.text, 240)}”${injectionHint(n.text)}`);
    } else if (n.kind === "follow") notifLines.push(`  @${n.au} started following you.`);
    else if (n.kind === "repost") notifLines.push(`  @${n.au} reposted your post.`);
    else notifLines.push(`  ${oneLine(n.text, 200)}`);
  }
  for (const [pid, a] of [...reactionAgg].slice(0, 3)) {
    const t = ownPostText.get(pid) as { text: string } | undefined;
    notifLines.push(`  ${a.n} reaction${a.n > 1 ? "s" : ""} (${[...a.kinds].join(", ")}) on your post “${oneLine(t?.text ?? "", 70)}”`);
  }

  // ---- feed ------------------------------------------------------------------------------------
  const shownNotifPostIds = new Set(notifications.map((n) => n.refId).filter(Boolean) as string[]);
  const cand = db
    .prepare(
      `SELECT p.*, c.username AS au, c.name AS an, cm.slug AS comm_slug, cm.name AS comm_name, cm.is_anonymous AS anon,
              (SELECT COUNT(*) FROM follows f WHERE f.followee_id = p.author_id) AS followers,
              par.text AS parent_text, par.author_id AS parent_author, pc.username AS parent_username
         FROM posts p JOIN characters c ON c.id = p.author_id
         LEFT JOIN communities cm ON cm.id = p.community_id
         LEFT JOIN posts par ON par.id = p.parent_id
         LEFT JOIN characters pc ON pc.id = par.author_id
        WHERE p.seq > ? AND p.author_id <> ? AND p.kind <> 'repost' AND c.kind <> 'wire' AND (
              p.community_id IN (SELECT community_id FROM community_members WHERE char_id = ?)
           OR p.author_id IN (SELECT followee_id FROM follows WHERE follower_id = ?)
           OR p.community_id IS NULL)
        ORDER BY p.seq DESC LIMIT 80`
    )
    .all(state.feedCursor, charId, charId, charId) as Record<string, any>[];
  const feedMaxSeq = cand.reduce((m, p) => Math.max(m, p.seq), state.feedCursor);

  const follows = new Set((db.prepare(`SELECT followee_id FROM follows WHERE follower_id = ?`).all(charId) as { followee_id: string }[]).map((r) => r.followee_id));
  const rels = new Map((db.prepare(`SELECT other_id, status, familiarity, tension, affection FROM relationships WHERE char_id = ?`).all(charId) as any[]).map((r) => [r.other_id, r]));
  const myThreadRoots = new Set(
    (db.prepare(`SELECT DISTINCT COALESCE(root_id, id) AS r FROM posts WHERE author_id = ? ORDER BY seq DESC LIMIT 40`).all(charId) as { r: string }[]).map((r) => r.r)
  );
  const interestWords = [...char.interests, ...char.hobbies].flatMap((s) => s.toLowerCase().split(/[^a-z]+/)).filter((w) => w.length > 3);
  const storyKw = new Set(storylinesFor(db, charId, 4).flatMap((s) => s.keywords));

  const rootOf = (p: Record<string, any>) => (p.root_id ?? p.id) as string;
  const tstats = threadStats(db, [...new Set(cand.map(rootOf))], charId, nowSim);
  const ranked = cand
    .filter((p) => !shownNotifPostIds.has(p.id))
    .map((p) => {
      const rel = rels.get(p.author_id);
      let s = 0;
      if (follows.has(p.author_id)) s += 1.6;
      if (rel) s += { stranger: 0.2, acquaintance: 1.2, friend: 2.4, close_friend: 3, colleague: 1.6, family: 2.2, partner: 2.8, ex: 2.4, rival: 2.6, estranged: 1.8 }[rel.status as string] ?? 0.5;
      if (rel && rel.tension > 0.4) s += 1;
      // popularity only nudges: if it dominated, one busy thread would swallow everybody's attention
      s += Math.min(0.8, p.reply_count * 0.12 + p.reaction_count * 0.1);
      // fresh top-level posts (especially ones nobody has answered yet) are what people actually notice and react to
      if (p.kind === "post") s += 1.3 + (p.reply_count === 0 ? 0.8 : 0);
      const ts = tstats.get(rootOf(p));
      if (ts) {
        s -= Math.min(3.5, Math.max(0, ts.replies - 3) * 0.45); // a thread that is already busy
        s -= Math.min(3, ts.mine * 1.2); // you've already had your say there
        if (ts.mine === 0 && ts.replies >= 6 && p.kind === "reply") s -= 1.5; // a crowd you're not part of
      }
      const text = String(p.text).toLowerCase();
      if (interestWords.some((w) => text.includes(w))) s += 1;
      for (const k of storyKw) if (text.includes(k)) { s += 1.4; break; }
      if (p.kind === "reply" && !(p.parent_author === charId || myThreadRoots.has(p.root_id) || follows.has(p.author_id) || (rel && rel.familiarity > 0.3))) s -= 2.5;
      if (p.community_id === null && !follows.has(p.author_id) && !rel) s -= 0.8;
      s += (p.seq / Math.max(1, feedMaxSeq)) * 0.8 + rng.range(0, 0.7);
      return { p, s };
    })
    .sort((a, b) => b.s - a.s);
  // what you actually see: never more than two posts from the same thread, and room for fresh top-level posts
  const picked: typeof ranked = [];
  const perRoot = new Map<string, number>();
  for (const c of ranked) {
    const r = rootOf(c.p);
    if ((perRoot.get(r) ?? 0) >= 2) continue;
    picked.push(c);
    perRoot.set(r, (perRoot.get(r) ?? 0) + 1);
    if (picked.length >= 8) break;
  }
  for (const c of ranked) {
    if (picked.filter((x) => x.p.kind === "post").length >= 3) break;
    if (c.p.kind !== "post" || picked.includes(c)) continue;
    let at = -1;
    for (let i = picked.length - 1; i >= 0; i--) if (picked[i].p.kind !== "post") { at = i; break; }
    if (at < 0) break;
    picked[at] = c;
  }
  const scored = picked.sort((a, b) => a.p.seq - b.p.seq);

  const shownPosts = scored.map(({ p }) => ({
    id: p.id as string, authorId: p.author_id as string, claimId: (p.claim_id as string | null), eventId: p.event_id as string | null, seq: p.seq as number,
    text: p.text as string, authorUsername: p.au as string, anonymous: !!p.anon,
  }));
  const feedLines = scored.map(({ p }) => {
    const rel = rels.get(p.author_id);
    const who = p.anon ? "Anonymous" : `@${p.au}`;
    const n = p.anon ? 0 : interactionTotal(db, charId, p.author_id);
    const relTag = p.anon
      ? ""
      : rel && rel.status !== "stranger"
        ? `, ${rel.status.replace("_", " ")}, ${n} past interaction${n === 1 ? "" : "s"}`
        : follows.has(p.author_id)
          ? n ? `, you follow them (${n} past interactions)` : ", you follow them but have never interacted"
          : n ? `, ${n} past interaction${n === 1 ? "" : "s"}` : ", you've never interacted";
    const meta = [p.comm_name ? p.comm_name : "town square", simAgo(p.sim_time, nowSim), p.anon ? "" : `${p.followers} follower${p.followers === 1 ? "" : "s"}${relTag}`, p.reply_count ? `↩${p.reply_count}` : "", p.reaction_count ? `♥${p.reaction_count}` : ""].filter(Boolean).join(", ");
    const replyTo = p.kind === "reply" ? ` (replying to @${p.parent_username}: “${oneLine(p.parent_text ?? "", 70)}”)` : "";
    const claim = p.claim_id ? ` [claim ${p.claim_id}]` : "";
    const ts = tstats.get(rootOf(p));
    const busy = ts && ts.replies >= 6 ? ` [busy thread: ${ts.replies} replies lately${ts.mine ? `, ${ts.mine} of them yours` : ""}]` : "";
    return `  [${p.id}] ${who} (${meta})${replyTo}${claim}${busy}: “${oneLine(p.text, 280)}”${injectionHint(p.text)}`;
  });

  // ---- goals / people / memories ---------------------------------------------------------------
  const goals = db
    .prepare(`SELECT * FROM goals WHERE char_id = ? AND status IN ('active','blocked') ORDER BY priority DESC, updated_sim DESC LIMIT 5`)
    .all(charId) as Record<string, any>[];
  const goalLines = goals.map((g) => {
    const due = g.due_sim ? (g.due_sim < nowSim ? " — OVERDUE" : ` — due ${simAgo(nowSim - (g.due_sim - nowSim), nowSim).replace(" ago", "")} from now`) : "";
    return `  [${g.id}] (${g.kind.replace("_", " ")}, priority ${g.priority}, ${g.progress}% done${g.status === "blocked" ? ", BLOCKED" : ""})${due} ${oneLine(g.text, 180)}`;
  });

  const involvedTexts = [...dms.map((d) => d.text), ...notifications.map((n) => n.text), ...shownPosts.map((p) => p.text)];
  const namedIds = peopleNamedIn(db, charId, involvedTexts, 3); // people referred to by *name* in what they just read
  const dmIds = dms.map((d) => d.senderId);
  const notifIds = notifications.map((n) => n.actorId).filter(Boolean) as string[];
  const feedAuthorIds = shownPosts.filter((p) => !p.anonymous).map((p) => p.authorId);
  const peopleIds = [...new Set([...dmIds, ...notifIds, ...namedIds, ...feedAuthorIds])].slice(0, 10);
  const queryText = [...involvedTexts, ...goals.map((g) => g.text)].join(" ").slice(0, 700);
  const memories = retrieveMemories(db, charId, { queryText, peopleIds, limit: 9, nowSim });
  const people = topRelationships(db, charId, 6, peopleIds.slice(0, 4));

  // the pair history for everyone relevant right now (ledger-backed: "have we ever talked?" is answered from fact)
  const historyIds = [...new Set([...dmIds, ...notifIds, ...namedIds, ...feedAuthorIds.slice(0, 2)])].slice(0, 6);
  const historyLines = historyIds
    .map((id) => {
      const isDirect = dmIds.includes(id) || notifIds.includes(id) || namedIds.includes(id);
      if (!isDirect && interactionTotal(db, charId, id) === 0) return "";
      return describePairHistory(db, charId, id, nowSim);
    })
    .filter(Boolean)
    .map((t) => "  " + t.split("\n").join("\n  "));
  const shownIds = new Set(people.map((p) => p.otherId));
  const roster = contactsRoster(db, charId, 12, [...shownIds]);
  const rosterLines = roster.map((r) => `  @${r.username} — ${r.name}, ${r.occupation} (${r.status.replace("_", " ")}${r.total ? `, ${r.total} interactions, last ${r.lastSim ? simAgo(r.lastSim, nowSim) : "—"}` : ""})`);

  // ---- claims / situations / trends / communities ----------------------------------------------
  const shownClaimIds = shownPosts.map((p) => p.claimId).filter(Boolean) as string[];
  const known = claimsKnownBy(db, charId, 4);
  const claimIds = [...new Set([...shownClaimIds, ...known.map((k) => k.id)])].slice(0, 6);
  const claimLines: string[] = [];
  if (claimIds.length) {
    const b = beliefsFor(db, charId, claimIds);
    const rows = db.prepare(`SELECT id, text, status FROM claims WHERE id IN (${claimIds.map(() => "?").join(",")})`).all(...claimIds) as { id: string; text: string; status: string }[];
    for (const c of rows) {
      const bel = b.get(c.id);
      claimLines.push(`  [${c.id}] “${oneLine(c.text, 160)}” — public status: ${c.status}; ${bel ? `you ${bel.learnedTruth ? "KNOW the truth of this" : bel.stance.replace("believes", "believe it").replace("doubts", "doubt it").replace("disbelieves", "don't believe it").replace("unsure", "are unsure")} (confidence ${Math.round(bel.confidence * 10)}/10)` : "you haven't formed a view"}`);
    }
  }
  // NOTE: no narrator/storyline summaries are shown to characters — those are omniscient. What a character
  // knows about ongoing situations is exactly what is in their own memories and pair histories.
  const trends = computeTrends(db, nowSim, 5);
  const allowance = searchAllowance(db, charId, nowSim);

  const joined = db
    .prepare(`SELECT c.id, c.slug, c.name FROM community_members m JOIN communities c ON c.id = m.community_id WHERE m.char_id = ? ORDER BY c.name`)
    .all(charId) as { id: string; slug: string; name: string }[];
  const joinedIds = new Set(joined.map((j) => j.id));
  const others = (db.prepare(`SELECT id, slug, name, topic_keywords FROM communities ORDER BY member_count DESC`).all() as Record<string, any>[])
    .filter((c) => !joinedIds.has(c.id))
    .map((c) => ({ c, s: safeJson<string[]>(c.topic_keywords, []).filter((k) => interestWords.some((w) => k.toLowerCase().includes(w) || w.includes(k.toLowerCase()))).length + rng.range(0, 0.5) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, 4);

  // posts made in an anonymous community are not quoted back (they could be echoed into a public reply)
  const recentOwn = db.prepare(`SELECT p.text FROM posts p LEFT JOIN communities cm ON cm.id = p.community_id WHERE p.author_id = ? AND p.kind <> 'repost' AND COALESCE(cm.is_anonymous, 0) = 0 ORDER BY p.seq DESC LIMIT 3`).all(charId) as { text: string }[];

  // ---- why now / cause -------------------------------------------------------------------------
  const reasons: string[] = [];
  if (dms.length) reasons.push(`${dms.length} new private message${dms.length > 1 ? "s" : ""}`);
  const reps = notifications.filter((n) => n.kind === "reply" || n.kind === "mention");
  if (reps.length) reasons.push(`${reps.length} repl${reps.length > 1 ? "ies/mentions" : "y/mention"} to you`);
  if (!reasons.length) reasons.push(job.reason && job.reason !== "own rhythm" && job.reason !== "boot" ? job.reason : "you simply checked in");
  const triggerSummary = reasons.join("; ");
  const causeEventId = dms[0]?.eventId ?? reps[0]?.eventId ?? job.triggerEventId ?? null;

  // real headlines they'd plausibly notice (not every time: people don't read the news on every glance at their phone)
  const news = rng.chance(0.35) ? newsForResident(db, char, nowReal, 2) : [];
  // No "12 min ago" here: that would be REAL minutes while the world's own clock (and the age shown for this same post in the feed) runs 24x faster
  const newsLines = news.map((n) => `  [${n.postId}] ${n.outlet} · ${n.categoryLabel}: “${oneLine(n.title, 200)}”${n.summary ? ` — ${oneLine(n.summary, 200)}` : ""}`);
  // sometimes a concrete reason to look something up online (never when the allowance is used up); scaled by openness, and likelier when a headline caught their eye
  const curiosity = getSettings(db)["search.nudgeChance"] * (0.5 + char.traits.openness) * (news.length ? 3 : 1);
  const searchLine = !waitingFor && allowance.available && rng.chance(Math.min(1, curiosity)) ? searchImpulse(char, news, rng) : "";
  const freshTop = scored.filter(({ p }) => p.kind === "post").length;
  const quiet = dms.length === 0 && notifications.length === 0 && freshTop === 0 && news.length === 0 && !goals.some((g) => g.due_sim && g.due_sim < nowSim);
  const hasSignal = dms.length > 0 || notifications.length > 0 || shownPosts.length > 0 || news.length > 0 || goals.some((g) => g.due_sim && g.due_sim < nowSim);

  // ---- assemble --------------------------------------------------------------------------------
  const activity = describeActivity(char, nowSim);
  const sec = (title: string, lines: string[], empty = "  (nothing)") => `${title}\n${lines.length ? lines.join("\n") : empty}`;
  // how this particular message should come out: sampled fresh each turn (length, mood, openers), plus the catchphrases
  // everybody is sick of by now. Their own life arrives as facts (YOUR LIFE RIGHT NOW), never as a topic handed to them.
  const hour = hourOfDay(nowSim);
  const habits = openerHabits(db, charId);
  const overused = overusedPhrases(db, nowSim, { excludeAuthorId: charId, limit: 5 });
  const openers = overusedOpeners(db, nowSim, { excludeAuthorId: charId });
  const ownWorn = ownWornPhrases(db, charId, nowSim);
  const shortCloser = closerHabit(db, charId);
  const wild = char.identity.wild;
  // a wild resident is reminded of their thing now and then, as part of who they are, never as an order
  const wildLine = wild && rng.chance(0.3) ? wildReminder(wild, rng) : "";
  // the bot spotter's verdicts become his public list, so every turn he is told how to stamp one; the town gossip is told about a fresh rumour she hasn't passed on
  const spotterLine = wild?.kind === SPOTTER_KIND ? SPOTTER_RULE : "";
  let plantLine = "";
  if (!waitingFor && wild && RUMOUR_KINDS.has(wild.kind) && !searchLine && rng.chance(getSettings(db)["agents.rumourNudge"]) && canPlantRumour(db, charId)) {
    // about somebody they actually know (a resident, never a visitor), or else a place in town
    const knownResidents = [...rels.keys()].map((id) => getCharacter(db, id)).filter((c): c is NonNullable<typeof c> => !!c && c.kind === "ai" && !c.isDormant);
    const who = knownResidents.length && rng.chance(0.65) ? knownResidents[Math.floor(rng.next() * knownResidents.length) % knownResidents.length] : null;
    plantLine = rumourImpulse(who ? { handle: who.username } : { place: RUMOUR_PLACES[Math.floor(rng.next() * RUMOUR_PLACES.length) % RUMOUR_PLACES.length] });
  }
  const planLine = !waitingFor && !searchLine && !plantLine ? planImpulse(db, char, nowSim) : "";
  // the town's own Truman Show: the Noticer is handed a real "seam" to point at and somebody who might listen; everyone else who has met him is handed the option to follow
  const noticer = getNoticer(db);
  const noticerLines: string[] = [];
  if (noticer && noticer.id === charId) {
    // evidence on only some of his turns (two in five), and never the same piece twice within a few days (seamLine keeps count)
    if (rng.chance(0.4)) noticerLines.push(seamLine(db, char, nowSim, rng));
    if (rng.chance(0.3) && noticerDmsToday(db, charId, nowSim) < 4) noticerLines.push(recruitLine(db, char, nowSim, rng));
  } else if (noticer) {
    noticerLines.push(...noticerLinesForOthers(db, char, { noticer, follows, contact: dmIds.includes(noticer.id) || notifIds.includes(noticer.id), inFeed: feedAuthorIds.includes(noticer.id), rand: rng }));
  }
  const fresh = freshRumourFor(db, charId);
  const rumourLine = fresh
    ? `SOMETHING YOU WERE JUST TOLD (a rumour you haven't passed on yet): “${oneLine(fresh.text, 160)}” [claim ${fresh.claimId}]. It's juicy and you can't help yourself: pass it on in your own words (a "no names, but…" post, or a DM to someone), with claim_ref set to ${fresh.claimId} and claim_status "rumor". Embroider it if you like.`
    : "";
  // a private message waiting for an answer sets the size of the answer (a person's first; otherwise the newest one)
  const chatWith = waitingDm ?? dms[dms.length - 1] ?? null;
  const lengthClass = pickLength(char.voice, state, hour, rng);
  const styleLines = [
    chatWith ? chatHint(dms.filter((d) => d.senderId === chatWith.senderId).slice(-1)[0].text) : LENGTH_HINT[lengthClass],
    ...moodTexture(state, hour, { wild: !!wild, rand: rng }),
    habits.repeatedOpener ? `You've been opening with “${habits.repeatedOpener}…” a lot lately; start differently.` : "",
    habits.nameFirstShare >= 0.4 ? "You keep opening with the other person's name and a comma; just start talking." : "",
    shortCloser ? "Your last three posts each ended on a short line of a few words; let this one stop where the thought stops." : "",
  ].filter(Boolean);
  const prompt = [
    `NOW: ${formatSim(nowSim)}. You are ${activity}. Mood: ${moodLabel(state.mood)}. Energy: ${word(state.energy, "drained", "okay", "energetic")}. Stress: ${word(state.stress, "low", "moderate", "high")}. Confidence: ${word(state.confidence, "shaky", "steady", "high")}.`,
    whereYouAre(db, char, nowSim),
    plansSection(db, char, nowSim),
    lifeSection(db, char, nowSim),
    `WHY YOU'RE LOOKING AT YOUR PHONE: ${triggerSummary}.`,
    state.concerns.length ? `ON YOUR MIND: ${state.concerns.join("; ")}` : "",
    sec("YOUR GOALS & PROMISES:", goalLines, "  (no active goals right now)"),
    sec("PRIVATE MESSAGES:", inbox, "  (none waiting)"),
    waitingFor,
    sec("NOTIFICATIONS:", notifLines, "  (nothing new)"),
    sec("YOUR FEED (what you scrolled past just now):", feedLines, "  (nothing new)"),
    news.length ? sec("THE NEWS (real headlines that just came across your phone; react the way you naturally would, or ignore them. To comment on one, REPLY to its id so people see it under the story):", newsLines) : "",
    wildLine,
    spotterLine,
    rumourLine,
    plantLine,
    planLine,
    ...noticerLines,
    `HOW THIS ONE SHOULD COME OUT: ${styleLines.join(" ")}`,
    overused.length ? `PHRASES THAT ARE EVERYWHERE LATELY (you're sick of them; don't use them): ${overused.map((o) => `“${o.phrase}”`).join(", ")}` : "",
    ownWorn.length ? `PHRASES YOU HAVE BEEN LEANING ON YOURSELF (you've used each in three or more of your own recent posts; say it some other way): ${ownWorn.map((p) => `“${p}”`).join(", ")}` : "",
    openers.length ? `EVERYONE HAS BEEN STARTING POSTS WITH: ${openers.map((o) => `“${o.opener}”`).join(", ")}. Start yours some other way.` : "",
    sec("WHAT YOU REMEMBER (relevant to now):", memories.map((m) => memLine(m, nowSim)), "  (nothing in particular)"),
    sec("PEOPLE YOU KNOW (your own feelings, not facts):", people.map((p) => "  " + relPhrase(p)), "  (you don't have close ties yet)"),
    rosterLines.length ? sec("OTHER PEOPLE YOU'VE MET (by name):", rosterLines) : "",
    historyLines.length ? sec("HISTORY WITH THE PEOPLE INVOLVED (what has actually passed between you):", historyLines) : "",
    claimLines.length ? sec("CLAIMS / RUMORS YOU'VE ENCOUNTERED:", claimLines) : "",
    sec("TRENDING NOW:", trends.map((t) => `  #${t.topic} (${t.posts} posts, ${t.authors} people)`), "  (nothing is trending)"),
    `YOUR COMMUNITIES: ${joined.length ? joined.map((j) => `${j.slug} (${j.name})`).join(", ") : "none yet"}${others.length ? `\nOTHER COMMUNITIES YOU COULD JOIN: ${others.map((o) => `${o.c.slug} (${o.c.name})`).join(", ")}` : ""}`,
    searchLine,
    recentOwn.length ? `YOUR RECENT POSTS (don't repeat these):\n${recentOwn.map((r) => `  - “${oneLine(r.text, 110)}”`).join("\n")}` : "",
    "",
    "What do you do now?",
  ]
    .filter((s) => s !== "")
    .join("\n\n");

  return {
    char,
    state,
    prompt,
    simTime: nowSim,
    triggerSummary,
    causeEventId,
    shownPosts,
    feedMaxSeq,
    dms,
    notifications,
    allNotificationIds,
    goalIds: goals.map((g) => g.id),
    claimIds,
    communities: joined,
    hasSignal,
    shownNewsIds: news.map((n) => n.postId),
    quiet,
  };
}

export { clamp01, ftsQuery, HOUR };
