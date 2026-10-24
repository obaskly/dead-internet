import type { DB } from "../db";
import { ID } from "../util/ids";
import { oneLine } from "../util/text";
import { formatSim, simAgo } from "../clock";
import { addMemory } from "./memory";

/**
 * The interaction ledger is the character-level source of truth for "what happened between A and B".
 * It is append-only and verbatim (full text, never trimmed), shared by both participants (it is a
 * record of what objectively occurred), while each character's *interpretation* lives in their own
 * relationships row and memories. Private rows (DMs) only ever surface to the two people involved.
 */
export type InteractionKind = "dm" | "reply" | "mention" | "repost" | "reaction" | "follow" | "backstory" | "meeting";

export interface InteractionInput {
  actorId: string;
  otherId: string;
  kind: InteractionKind;
  refId?: string | null;
  eventId?: string | null;
  text?: string;
  tone?: string;
  isPrivate?: boolean;
  simTime: number;
}

export interface Interaction {
  id: string;
  seq: number;
  aId: string;
  bId: string;
  actorId: string;
  kind: InteractionKind;
  refId: string | null;
  eventId: string | null;
  text: string;
  tone: string;
  isPrivate: boolean;
  simTime: number;
}

const rowToInteraction = (r: Record<string, any>): Interaction => ({
  id: r.id, seq: r.seq, aId: r.a_id, bId: r.b_id, actorId: r.actor_id, kind: r.kind, refId: r.ref_id, eventId: r.event_id,
  text: r.text, tone: r.tone, isPrivate: !!r.is_private, simTime: r.sim_time,
});

export const pair = (x: string, y: string): [string, string] => (x < y ? [x, y] : [y, x]);

/** Remember a concrete fact one character learned about another. Deduplicated; never deleted. */
export function addPersonFact(
  db: DB,
  f: { charId: string; aboutId: string; fact: string; source?: "profile" | "told" | "observed" | "inferred" | "rumor"; confidence?: number; simTime: number }
): boolean {
  if (f.charId === f.aboutId) return false;
  const fact = oneLine(f.fact, 300);
  if (!fact) return false;
  const r = db
    .prepare(`INSERT OR IGNORE INTO person_facts (id, char_id, about_id, fact, source, confidence, sim_time, created_real) VALUES (?,?,?,?,?,?,?,?)`)
    .run(ID.action().replace("act_", "fct_"), f.charId, f.aboutId, fact, f.source ?? "told", f.confidence ?? 0.7, f.simTime, Date.now());
  return r.changes > 0;
}

export function factsAbout(db: DB, charId: string, aboutId: string, limit = 5): { fact: string; source: string }[] {
  return db
    .prepare(`SELECT fact, source FROM person_facts WHERE char_id = ? AND about_id = ? ORDER BY (source = 'profile') ASC, confidence DESC, seq DESC LIMIT ?`)
    .all(charId, aboutId, limit) as { fact: string; source: string }[];
}

const VERB: Record<InteractionKind, [string, string]> = {
  dm: ["messaged me privately", "I messaged them privately"],
  reply: ["replied to me publicly", "I replied to them publicly"],
  mention: ["mentioned me", "I mentioned them"],
  repost: ["reposted me", "I reposted them"],
  reaction: ["reacted to my post", "I reacted to their post"],
  follow: ["followed me", "I followed them"],
  backstory: ["knew me already", "I already knew them"],
  meeting: ["we ran into each other", "we ran into each other"],
};

/** Append one interaction. Idempotent per (kind, ref, pair, actor). The very first one also becomes a permanent "first contact" memory for each AI participant. */
export function recordInteraction(db: DB, i: InteractionInput): string | null {
  if (i.actorId === i.otherId) return null;
  const [a, b] = pair(i.actorId, i.otherId);
  const first = !db.prepare(`SELECT 1 FROM interactions WHERE a_id = ? AND b_id = ? LIMIT 1`).get(a, b);
  const id = ID.action().replace("act_", "int_");
  const r = db
    .prepare(
      `INSERT OR IGNORE INTO interactions (id, a_id, b_id, actor_id, kind, ref_id, event_id, text, tone, is_private, sim_time, created_real)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(id, a, b, i.actorId, i.kind, i.refId ?? null, i.eventId ?? null, i.text ?? "", i.tone ?? "", i.isPrivate ? 1 : 0, i.simTime, Date.now());
  if (!r.changes) return null;

  if (first && i.kind !== "backstory") {
    for (const [me, them] of [[i.actorId, i.otherId], [i.otherId, i.actorId]] as const) {
      const who = db.prepare(`SELECT kind FROM characters WHERE id = ?`).get(me) as { kind: string } | undefined;
      if (who?.kind !== "ai") continue;
      const o = db.prepare(`SELECT username, name, occupation, location, bio, age FROM characters WHERE id = ?`).get(them) as
        | { username: string; name: string; occupation: string; location: string; bio: string; age: number }
        | undefined;
      if (!o) continue;
      // public-profile facts become things you know about them from the moment you meet
      addPersonFact(db, { charId: me, aboutId: them, fact: `${o.name} (@${o.username}) is a ${o.age}-year-old ${o.occupation}${o.location ? ` in ${o.location}` : ""}`, source: "profile", confidence: 0.95, simTime: i.simTime });
      if (o.bio) addPersonFact(db, { charId: me, aboutId: them, fact: `Their profile says: “${oneLine(o.bio, 200)}”`, source: "profile", confidence: 0.9, simTime: i.simTime });
      const v = VERB[i.kind][me === i.actorId ? 1 : 0];
      addMemory(db, {
        charId: me,
        kind: "relationship",
        content: `First contact with @${o.username} (${o.name}) on ${formatSim(i.simTime)}: ${v}${i.text ? ` — “${oneLine(i.text, 300)}”` : "."}`,
        // passing somebody in the street is a smaller thing to remember than a first message
        importance: i.kind === "meeting" ? 4 : 6.5,
        intensity: i.kind === "meeting" ? 0.3 : 0.5,
        source: "witnessed",
        eventId: i.eventId ?? null,
        people: [them],
        simTime: i.simTime,
      });
    }
  }
  return id;
}

export interface PairHistory {
  total: number;
  dms: number;
  replies: number;
  mentions: number;
  reactions: number;
  reposts: number;
  follows: number;
  backstory: number;
  meetings: number;
  everTalked: boolean;
  initiatedByMe: number;
  initiatedByThem: number;
  first: Interaction | null;
  last: Interaction | null;
  recent: Interaction[];
}

export function pairHistory(db: DB, viewerId: string, otherId: string, recentN = 3): PairHistory {
  const [a, b] = pair(viewerId, otherId);
  const rows = db
    .prepare(`SELECT kind, actor_id, COUNT(*) AS n FROM interactions WHERE a_id = ? AND b_id = ? GROUP BY kind, actor_id`)
    .all(a, b) as { kind: InteractionKind; actor_id: string; n: number }[];
  const sum = (k: InteractionKind) => rows.filter((r) => r.kind === k).reduce((s, r) => s + r.n, 0);
  const total = rows.reduce((s, r) => s + r.n, 0);
  const first = db.prepare(`SELECT * FROM interactions WHERE a_id = ? AND b_id = ? ORDER BY seq ASC LIMIT 1`).get(a, b) as Record<string, any> | undefined;
  const last = db.prepare(`SELECT * FROM interactions WHERE a_id = ? AND b_id = ? ORDER BY seq DESC LIMIT 1`).get(a, b) as Record<string, any> | undefined;
  const recent = (db.prepare(`SELECT * FROM interactions WHERE a_id = ? AND b_id = ? AND kind NOT IN ('reaction','follow') ORDER BY seq DESC LIMIT ?`).all(a, b, recentN) as Record<string, any>[]).map(rowToInteraction).reverse();
  const dms = sum("dm");
  const replies = sum("reply");
  const mentions = sum("mention");
  return {
    total,
    dms,
    replies,
    mentions,
    reactions: sum("reaction"),
    reposts: sum("repost"),
    follows: sum("follow"),
    backstory: sum("backstory"),
    meetings: sum("meeting"),
    everTalked: dms + replies + mentions + sum("backstory") + sum("meeting") > 0,
    initiatedByMe: rows.filter((r) => r.actor_id === viewerId).reduce((s, r) => s + r.n, 0),
    initiatedByThem: rows.filter((r) => r.actor_id === otherId).reduce((s, r) => s + r.n, 0),
    first: first ? rowToInteraction(first) : null,
    last: last ? rowToInteraction(last) : null,
    recent,
  };
}

function actDesc(viewerId: string, i: Interaction, uname: string): string {
  const who = i.actorId === viewerId ? "you" : `@${uname}`;
  if (i.kind === "backstory") return `you two already knew each other before this record begins${i.text ? ` (${oneLine(i.text, 120)})` : ""}`;
  // a meeting that was arranged (the plan's id is the reference) is a different thing from passing somebody in the street
  if (i.kind === "meeting" && i.refId?.startsWith("pln_")) return `you and @${uname} met up, as you had arranged${i.text ? ` — ${oneLine(i.text, 160)}` : ""}`;
  if (i.kind === "meeting") return `you and @${uname} ran into each other${i.text ? ` — ${oneLine(i.text, 160)}` : ""}`;
  const verb: Record<InteractionKind, string> = { dm: "messaged", reply: "replied to", mention: "mentioned", repost: "reposted", reaction: "reacted to", follow: "followed", backstory: "knew", meeting: "met" };
  const obj = i.actorId === viewerId ? `@${uname}` : "you";
  const priv = i.isPrivate ? " (privately)" : "";
  return `${who} ${verb[i.kind]} ${obj}${priv}${i.text ? ` — “${oneLine(i.text, 160)}”` : ""}`;
}

/** Prompt-ready history between a viewer and one other person. Answers "have we ever talked?" from the ledger. */
export function describePairHistory(db: DB, viewerId: string, otherId: string, nowSim: number): string {
  const o = db.prepare(`SELECT username, name FROM characters WHERE id = ?`).get(otherId) as { username: string; name: string } | undefined;
  if (!o) return "";
  const h = pairHistory(db, viewerId, otherId, 3);
  if (h.total === 0) return `You have never interacted with @${o.username} (${o.name}) — no messages, replies or reactions either way.`;
  const parts = [
    h.dms ? `${h.dms} private message${h.dms > 1 ? "s" : ""}` : "",
    h.replies ? `${h.replies} repl${h.replies > 1 ? "ies" : "y"}` : "",
    h.mentions ? `${h.mentions} mention${h.mentions > 1 ? "s" : ""}` : "",
    h.reposts ? `${h.reposts} repost${h.reposts > 1 ? "s" : ""}` : "",
    h.reactions ? `${h.reactions} reaction${h.reactions > 1 ? "s" : ""}` : "",
    h.follows ? "follow" : "",
    h.backstory ? "a shared past from before this record" : "",
    h.meetings ? `${h.meetings} time${h.meetings > 1 ? "s" : ""} you ran into each other in town` : "",
  ].filter(Boolean);
  const lines = [
    `@${o.username} (${o.name}): ${h.total} recorded interaction${h.total > 1 ? "s" : ""} since ${formatSim(h.first!.simTime, true)} (${parts.join(", ")}). ${
      h.everTalked ? `You HAVE talked${h.dms ? " directly" : ""} (you started ${h.initiatedByMe}, they started ${h.initiatedByThem}).` : "You have only had passive contact (reactions/follows), never a real exchange."
    }`,
    `   First: ${actDesc(viewerId, h.first!, o.username)}.`,
  ];
  if (h.last && h.last.id !== h.first!.id) lines.push(`   Latest (${simAgo(h.last.simTime, nowSim)}): ${actDesc(viewerId, h.last, o.username)}.`);
  const mid = h.recent.filter((r) => r.id !== h.first!.id && r.id !== h.last?.id).slice(-2);
  for (const r of mid) lines.push(`   Earlier (${simAgo(r.simTime, nowSim)}): ${actDesc(viewerId, r, o.username)}.`);
  const notable = db
    .prepare(
      `SELECT m.content FROM memories m JOIN memory_people mp ON mp.memory_id = m.id
        WHERE m.char_id = ? AND mp.person_id = ? AND m.active = 1 AND m.importance >= 5 AND m.content NOT LIKE 'First contact%'
        ORDER BY m.importance DESC, m.sim_time DESC LIMIT 2`
    )
    .all(viewerId, otherId) as { content: string }[];
  for (const n of notable) lines.push(`   You remember: ${oneLine(n.content, 200)}`);
  const facts = factsAbout(db, viewerId, otherId, 4);
  if (facts.length) lines.push(`   What you know about them: ${facts.map((f) => oneLine(f.fact, 140)).join(" · ")}`);
  return lines.join("\n");
}

export interface ContactLine {
  id: string;
  username: string;
  name: string;
  occupation: string;
  status: string;
  total: number;
  lastSim: number | null;
}

/** Everyone this character has any recorded contact with, newest first. Used so people are remembered by name. */
export function contactsRoster(db: DB, charId: string, limit = 12, exclude: string[] = []): ContactLine[] {
  const ex = new Set(exclude);
  const rows = db
    .prepare(
      `SELECT c.id, c.username, c.name, c.occupation, COALESCE(r.status, 'acquaintance') AS status,
              (SELECT COUNT(*) FROM interactions i WHERE i.a_id = MIN(?, c.id) AND i.b_id = MAX(?, c.id)) AS total,
              (SELECT MAX(sim_time) FROM interactions i WHERE i.a_id = MIN(?, c.id) AND i.b_id = MAX(?, c.id)) AS last_sim
         FROM characters c LEFT JOIN relationships r ON r.char_id = ? AND r.other_id = c.id
        WHERE c.id <> ? AND (total > 0 OR (r.familiarity IS NOT NULL AND r.familiarity > 0.05))
        ORDER BY (r.familiarity IS NULL), r.familiarity DESC, last_sim DESC LIMIT ?`
    )
    .all(charId, charId, charId, charId, charId, charId, limit + ex.size) as Record<string, any>[];
  return rows
    .filter((r) => !ex.has(r.id))
    .slice(0, limit)
    .map((r) => ({ id: r.id, username: r.username, name: r.name, occupation: r.occupation, status: r.status, total: r.total, lastSim: r.last_sim }));
}

/** Resolve people referred to by *name* in free text (first name or full name), restricted to people this character actually knows. */
export function peopleNamedIn(db: DB, charId: string, texts: string[], limit = 4): string[] {
  const blob = texts.join(" \n ");
  if (!blob.trim()) return [];
  const known = contactsRoster(db, charId, 60);
  const hits: string[] = [];
  for (const k of known) {
    const first = k.name.split(/\s+/)[0];
    const full = k.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?:\\b${full}\\b|\\b${first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b)`);
    if (first.length >= 3 && re.test(blob)) hits.push(k.id);
    if (hits.length >= limit) break;
  }
  return hits;
}

export function interactionTotal(db: DB, a: string, b: string): number {
  const [x, y] = pair(a, b);
  return (db.prepare(`SELECT COUNT(*) AS n FROM interactions WHERE a_id = ? AND b_id = ?`).get(x, y) as { n: number }).n;
}

export function everInteracted(db: DB, a: string, b: string): boolean {
  const [x, y] = pair(a, b);
  return !!db.prepare(`SELECT 1 FROM interactions WHERE a_id = ? AND b_id = ? LIMIT 1`).get(x, y);
}
