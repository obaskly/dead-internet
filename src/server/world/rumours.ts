import type { DB } from "../db";
import { tx } from "../db";
import { getSettings } from "../settings";
import { simNow } from "../clock";
import { cleanText, normalizeForDedupe, oneLine } from "../util/text";
import { contentViolation, looksLikeInjection } from "../agents/integrity";
import { createClaim, setBelief, type Stance } from "./claims";
import { getCharacter } from "./characters";
import { addMemory } from "./memory";
import { recordEvent } from "./events";
import { RuleError, sendMessage } from "./social";

/**
 * Plant a rumour: a visitor whispers something to the town gossip, and then everything that happens to it is the world's own
 * doing. Nothing here makes anyone repeat, believe or debunk it. The planter's words become a claim whose ground truth is "false"
 * (a visitor made it up, so a resident who digs can find that out), the gossip is told, and the existing claim machinery
 * (who passes it on, who believes, who changes their mind, who corrects it) does the rest. This file also reads that history back.
 */
export const GOSSIP_USERNAME = "leila_h";
export const RUMOUR_MIN = 15;
export const RUMOUR_MAX = 140;

const MENTIONS_MACHINERY = /\b(ai|a\.i\.|artificial|bots?|robots?|chatbots?|simulat\w*|llm|npc|algorithm\w*|fictional|not real|fake people|prompt|server|database)\b/i;
/** The same words with the usual disguises: zero-width characters, accents, look-alike digits (r0b0t, s1mulation), letters spaced apart (b.o.t). */
const MACHINERY_RUN_TOGETHER = /(robot|chatbot|simulat|artificialintelligence|languagemodel|algorithm|notreal|fictional|fakepeople|systemprompt)/;
const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", $: "s", "!": "i" };
function mentionsMachinery(text: string): boolean {
  const flat = text.normalize("NFKD").replace(/[\u0300-\u036f\u200b-\u200f\u2060\u00ad\ufeff]/g, "").toLowerCase();
  const unleet = flat.replace(/[013457$!]/g, (c) => LEET[c]);
  if (MENTIONS_MACHINERY.test(flat) || MENTIONS_MACHINERY.test(unleet)) return true;
  if (/\ba\.\s?i\b/.test(flat)) return true; // "A.I.": a full stop is not a word boundary, so the list above can never match it
  if (MACHINERY_RUN_TOGETHER.test(unleet.replace(/[^a-z]/g, ""))) return true;
  return /\bb[\W_]+o[\W_]+t\b/.test(unleet); // b.o.t, b o t
}
const LINKS = /https?:|www\.|\b[a-z0-9-]+\.(com|net|org|io|xyz|co|app|dev)\b/i;

/** Why this text can't be a rumour, or null. Kept narrow on purpose: it is a gossip's ear, not a megaphone. */
export function rumourProblem(raw: string): string | null {
  const text = oneLine(cleanText(raw, 400), 400);
  if (text.length < RUMOUR_MIN) return `Give the rumour some detail: at least ${RUMOUR_MIN} characters.`;
  if (text.length > RUMOUR_MAX) return `Keep it short, the way real rumours are: ${RUMOUR_MAX} characters at most.`;
  if (!/[a-z]{3}/i.test(text)) return "A rumour needs actual words.";
  if (text.includes("@")) return "Rumours are about the town, not about specific accounts: leave the @handles out.";
  if (LINKS.test(text)) return "No links in a rumour.";
  if (contentViolation(text)) return "That crosses a line (hateful, sexual or harmful language).";
  if (looksLikeInjection(text) || mentionsMachinery(text)) return "Keep it about life in Port Vesper: nothing about computers, bots or whether people are real.";
  return null;
}

export function findGossip(db: DB): { id: string; username: string; name: string } | null {
  const byName = db.prepare(`SELECT id, username, name FROM characters WHERE username = ? COLLATE NOCASE AND kind = 'ai'`).get(GOSSIP_USERNAME) as { id: string; username: string; name: string } | undefined;
  if (byName) return byName;
  return (db.prepare(`SELECT id, username, name FROM characters WHERE kind = 'ai' AND json_extract(identity, '$.wild.kind') = 'gossip' ORDER BY seq LIMIT 1`).get() as { id: string; username: string; name: string } | undefined) ?? null;
}

export const PLANTER_DAILY = 3;

export function plantRumour(db: DB, o: { planterId: string; text: string; now?: number }): { claimId: string; conversationId: string; text: string; whisperedTo: string } {
  const now = o.now ?? Date.now();
  const planter = getCharacter(db, o.planterId);
  if (!planter || planter.kind !== "human") throw new RuleError("Only visitors can plant rumours.", "forbidden");
  const problem = rumourProblem(o.text);
  if (problem) throw new RuleError(problem, "content");
  const text = oneLine(cleanText(o.text, 400), RUMOUR_MAX);

  const cap = getSettings(db)["visitors.maxRumoursPerDay"];
  if (cap <= 0) throw new RuleError("The rumour mill is closed for now.", "closed");
  const dayAgo = now - 24 * 3_600_000;
  const today = (db.prepare(`SELECT COUNT(*) AS n FROM rumour_seeds WHERE created_real >= ?`).get(dayAgo) as { n: number }).n;
  if (today >= cap) throw new RuleError("The town has heard plenty of rumours today. Try again later.", "cap");
  const mine = (db.prepare(`SELECT COUNT(*) AS n FROM rumour_seeds WHERE planter_id = ? AND created_real >= ?`).get(o.planterId, dayAgo) as { n: number }).n;
  if (mine >= PLANTER_DAILY) throw new RuleError(`You can plant ${PLANTER_DAILY} rumours a day.`, "rate");

  const norm = normalizeForDedupe(text);
  const recent = db.prepare(`SELECT c.text FROM rumour_seeds rs JOIN claims c ON c.id = rs.claim_id WHERE rs.created_real >= ?`).all(now - 7 * 24 * 3_600_000) as { text: string }[];
  if (recent.some((r) => normalizeForDedupe(r.text) === norm)) throw new RuleError("Someone already planted that one.", "duplicate");

  const gossip = findGossip(db);
  if (!gossip) throw new RuleError("Nobody in town is listening for gossip right now.", "unavailable");

  return tx(db, () => {
    const simTime = simNow(db, now);
    const claimId = createClaim(db, { text, originCharId: planter.id, groundTruth: "false", note: "A visitor made this up.", simTime });
    db.prepare(`INSERT INTO rumour_seeds (claim_id, planter_id, whisper_to_id, created_sim, created_real) VALUES (?,?,?,?,?)`).run(claimId, planter.id, gossip.id, simTime, now);
    const eventId = recordEvent(db, {
      kind: "rumor_spread",
      actorId: planter.id,
      subjectIds: [gossip.id],
      summary: `A visitor, @${planter.username}, whispered a rumour to @${gossip.username}: “${oneLine(text, 110)}”`,
      significance: 5,
      dedupeKey: `rumour-plant:${claimId}`,
      simTime,
    });
    setBelief(db, gossip.id, claimId, "believes", 0.6, planter.id, simTime);
    addMemory(db, {
      charId: gossip.id,
      kind: "episodic",
      content: `@${planter.username} whispered a bit of gossip to me: “${text}” (I haven't checked it, but it's too good not to pass on)`,
      importance: 6,
      intensity: 0.5,
      source: "told",
      claimId,
      eventId,
      people: [planter.id],
      simTime,
    });
    const sent = sendMessage(db, { fromId: planter.id, toId: gossip.id, text: `Psst. Between us: ${text}`, causeEventId: eventId, simTime, delayMs: 0 });
    return { claimId, conversationId: sent.conversationId, text, whisperedTo: gossip.username };
  });
}

/** A rumour the gossip was told and hasn't passed on yet (for her prompt). Only fresh ones: after half a day it has gone stale. */
export function freshRumourFor(db: DB, charId: string, now = Date.now()): { claimId: string; text: string } | null {
  const r = db
    .prepare(
      `SELECT c.id AS id, c.text AS text FROM rumour_seeds rs JOIN claims c ON c.id = rs.claim_id
        WHERE rs.whisper_to_id = ? AND rs.created_real >= ?
          AND NOT EXISTS (SELECT 1 FROM posts p WHERE p.claim_id = rs.claim_id AND p.author_id = ?)
        ORDER BY rs.created_real LIMIT 1`
    )
    .get(charId, now - 12 * 3_600_000, charId) as { id: string; text: string } | undefined;
  return r ? { claimId: r.id, text: r.text } : null;
}

// ----- reading a rumour's life back --------------------------------------------------------------------

export interface RumourSummary {
  id: string;
  text: string;
  status: string;
  /** posts that repeated it */
  spread: number;
  /** residents who have come across it */
  heard: number;
  createdSim: number;
  planted: boolean;
  planter: { username: string; name: string } | null;
}

/** A claim whose first post was in an anonymous community stays out of every public view: its origin must not be traceable. */
const NOT_ANON_ORIGIN = `NOT EXISTS (SELECT 1 FROM posts op JOIN communities oc ON oc.id = op.community_id WHERE op.id = c.origin_post_id AND oc.is_anonymous = 1)`;

export function listRumours(db: DB, o: { sort?: "new" | "spread"; limit?: number } = {}): RumourSummary[] {
  const rows = db
    .prepare(
      `SELECT c.id, c.text, c.status, c.spread_count, c.created_sim, rs.claim_id AS seeded, pl.username AS pu, pl.name AS pn,
              (SELECT COUNT(*) FROM beliefs b JOIN characters x ON x.id = b.char_id WHERE b.claim_id = c.id AND x.kind <> 'wire') AS heard
         FROM claims c LEFT JOIN rumour_seeds rs ON rs.claim_id = c.id LEFT JOIN characters pl ON pl.id = rs.planter_id
        WHERE (rs.claim_id IS NOT NULL OR c.spread_count >= 2) AND ${NOT_ANON_ORIGIN}
        ORDER BY ${o.sort === "spread" ? "c.spread_count DESC, heard DESC," : ""} c.created_sim DESC LIMIT ?`
    )
    .all(Math.min(o.limit ?? 40, 100)) as Record<string, any>[];
  return rows.map((r) => ({
    id: r.id, text: r.text, status: r.status, spread: r.spread_count, heard: r.heard, createdSim: r.created_sim, planted: !!r.seeded,
    planter: r.pu ? { username: r.pu, name: r.pn } : null,
  }));
}

export interface SpreadNode {
  username: string;
  name: string;
  avatarSeed: string;
  isHuman: boolean;
  role: "planter" | "origin" | "whisper" | "resident";
  /** where they stand now (what the world shows), never how sure they are or whether they know the truth */
  stance: Stance | null;
  heardSim: number;
  /** who they heard it from (a username that is also a node), or null */
  from: string | null;
  changedMind: number;
  /** their own versions of it: the rumour mutates as it travels */
  versions: { postId: string; text: string; simTime: number }[];
}
export interface SpreadStep {
  simTime: number;
  kind: "planted" | "heard" | "posted" | "changed" | "ruling";
  who: string;
  from?: string;
  stance?: Stance;
  prev?: Stance;
  text?: string;
  postId?: string;
  ruling?: "debunked" | "corroborated";
}
export interface RumourSpread {
  claim: RumourSummary;
  root: string | null;
  nodes: SpreadNode[];
  steps: SpreadStep[];
}

export function getRumourSpread(db: DB, claimId: string): RumourSpread | null {
  const c = db
    .prepare(
      `SELECT c.id, c.text, c.status, c.spread_count, c.created_sim, c.origin_char_id, rs.planter_id, rs.whisper_to_id
         FROM claims c LEFT JOIN rumour_seeds rs ON rs.claim_id = c.id WHERE c.id = ? AND ${NOT_ANON_ORIGIN}`
    )
    .get(claimId) as Record<string, any> | undefined;
  if (!c) return null;

  const people = new Map<string, { username: string; name: string; avatarSeed: string; isHuman: boolean }>();
  const person = (id: string | null | undefined) => {
    if (!id) return null;
    if (people.has(id)) return people.get(id)!;
    const r = db.prepare(`SELECT username, name, avatar_seed, kind FROM characters WHERE id = ? AND kind <> 'wire'`).get(id) as Record<string, any> | undefined;
    if (!r) return null;
    const p = { username: r.username as string, name: r.name as string, avatarSeed: r.avatar_seed as string, isHuman: r.kind === "human" };
    people.set(id, p);
    return p;
  };

  const rootId: string | null = c.planter_id ?? c.origin_char_id ?? null;
  const beliefs = db.prepare(`SELECT char_id, stance, source_char_id, updated_sim FROM beliefs WHERE claim_id = ?`).all(claimId) as Record<string, any>[];
  const history = db.prepare(`SELECT char_id, stance, sim_time FROM belief_history WHERE claim_id = ? ORDER BY seq`).all(claimId) as Record<string, any>[];
  const posts = db
    .prepare(
      `SELECT p.id, p.text, p.sim_time, p.author_id FROM posts p LEFT JOIN communities cm ON cm.id = p.community_id
        WHERE p.claim_id = ? AND COALESCE(cm.is_anonymous, 0) = 0 ORDER BY p.seq`
    )
    .all(claimId) as Record<string, any>[];

  const ids = new Set<string>();
  if (rootId) ids.add(rootId);
  if (c.whisper_to_id) ids.add(c.whisper_to_id);
  for (const b of beliefs) ids.add(b.char_id);
  for (const p of posts) ids.add(p.author_id);

  const steps: SpreadStep[] = [];
  const nodes = new Map<string, SpreadNode>();
  const firstHeard = new Map<string, number>();
  for (const h of history) if (!firstHeard.has(h.char_id)) firstHeard.set(h.char_id, h.sim_time);
  const source = new Map<string, string | null>(beliefs.map((b) => [b.char_id, b.source_char_id ?? null]));
  const stanceNow = new Map<string, Stance>(beliefs.map((b) => [b.char_id, b.stance]));

  for (const id of ids) {
    const p = person(id);
    if (!p) continue;
    const role: SpreadNode["role"] = id === c.planter_id ? "planter" : id === c.whisper_to_id ? "whisper" : id === c.origin_char_id ? "origin" : "resident";
    const myPosts = posts.filter((x) => x.author_id === id).map((x) => ({ postId: x.id as string, text: oneLine(x.text, 280), simTime: x.sim_time as number }));
    const heard = role === "planter" || role === "origin" ? c.created_sim : firstHeard.get(id) ?? myPosts[0]?.simTime ?? c.created_sim;
    nodes.set(id, { ...p, role, stance: stanceNow.get(id) ?? null, heardSim: heard, from: null, changedMind: 0, versions: myPosts });
  }

  // who heard it from whom: only a source that is itself in the picture, and heard it first, counts
  const byTime = [...nodes.entries()].sort((a, b) => a[1].heardSim - b[1].heardSim);
  const placed = new Set<string>(rootId && nodes.has(rootId) ? [rootId] : []);
  for (const [id, n] of byTime) {
    if (id === rootId) continue;
    const srcId = source.get(id) ?? (n.role === "whisper" ? c.planter_id : null);
    if (srcId && placed.has(srcId) && srcId !== id) n.from = nodes.get(srcId)!.username;
    else if (rootId && nodes.has(rootId)) n.from = nodes.get(rootId)!.username;
    placed.add(id);
  }

  if (rootId && nodes.has(rootId)) steps.push({ simTime: c.created_sim, kind: "planted", who: nodes.get(rootId)!.username, from: c.whisper_to_id ? nodes.get(c.whisper_to_id)?.username : undefined, text: oneLine(c.text, 200) });
  const seenFirst = new Set<string>();
  const last = new Map<string, Stance>();
  for (const h of history) {
    const n = nodes.get(h.char_id);
    if (!n) continue;
    if (!seenFirst.has(h.char_id)) {
      seenFirst.add(h.char_id);
      last.set(h.char_id, h.stance);
      if (h.char_id !== rootId) steps.push({ simTime: h.sim_time, kind: "heard", who: n.username, from: n.from ?? undefined, stance: h.stance });
      continue;
    }
    const prev = last.get(h.char_id);
    if (prev && prev !== h.stance) {
      n.changedMind++;
      steps.push({ simTime: h.sim_time, kind: "changed", who: n.username, stance: h.stance, prev });
    }
    last.set(h.char_id, h.stance);
  }
  for (const p of posts) {
    const n = nodes.get(p.author_id);
    if (n) steps.push({ simTime: p.sim_time, kind: "posted", who: n.username, text: oneLine(p.text, 280), postId: p.id });
  }
  const rulings = db.prepare(`SELECT kind, actor_id, sim_time FROM events WHERE kind IN ('claim_debunked','claim_corroborated') AND dedupe_key LIKE ? ORDER BY seq`).all(`claim-status:${claimId}:%`) as Record<string, any>[];
  for (const r of rulings) {
    const n = nodes.get(r.actor_id) ?? (person(r.actor_id) ? { username: person(r.actor_id)!.username } : null);
    if (n) steps.push({ simTime: r.sim_time, kind: "ruling", who: n.username, ruling: r.kind === "claim_debunked" ? "debunked" : "corroborated" });
  }
  steps.sort((a, b) => a.simTime - b.simTime);

  const heardCount = beliefs.filter((b) => nodes.has(b.char_id) && b.char_id !== rootId).length;
  const planter = c.planter_id ? person(c.planter_id) : null;
  return {
    claim: {
      id: c.id, text: c.text, status: c.status, spread: c.spread_count, heard: heardCount, createdSim: c.created_sim, planted: !!c.planter_id,
      planter: planter ? { username: planter.username, name: planter.name } : null,
    },
    root: rootId && nodes.has(rootId) ? nodes.get(rootId)!.username : null,
    nodes: [...nodes.values()].slice(0, 90),
    steps: steps.slice(0, 400),
  };
}
