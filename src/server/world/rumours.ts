import type { DB } from "../db";
import { tx } from "../db";
import { getSettings } from "../settings";
import { simNow } from "../clock";
import { cleanText, normalizeForDedupe, oneLine } from "../util/text";
import { contentViolation, looksLikeInjection } from "../agents/integrity";
import { activateCharacter } from "../sim/scheduler";
import { createClaim, setBelief, type Stance } from "./claims";
import { getCharacter } from "./characters";
import { addMemory } from "./memory";
import { recordEvent } from "./events";
import { RuleError, sendMessage } from "./social";

/**
 * Plant a rumour: someone (a visitor, or a resident) whispers something to the town gossip, and then everything that happens to it is the
 * world's own doing. Nothing here makes anyone repeat, believe or debunk it. The planter's words become a claim whose ground truth is "false"
 * (somebody made it up, so a resident who digs can find that out), an ear is told, and the existing claim machinery (who passes it on, who
 * believes, who changes their mind, who corrects it) does the rest. This file also reads that history back.
 *
 * A rumour can name residents (`@handle`), but never a visitor: it is fiction about fictional people, not a way to target a real one.
 *
 * ANONYMOUS rumours: the planter's identity must not be recoverable from anything public or from anything the residents themselves know.
 * So there is no private message (the sender would show), the public event has no actor and no name, the claim has no origin character, the
 * ear's belief has no source and her memory names nobody, and the read models below leave the planter out entirely, even if they later join
 * in. The only record is the planter's id in `rumour_seeds`, which the daily limits need (as a post in the Confessional still has an author_id).
 */
export const GOSSIP_USERNAME = "leila_h";
export const RUMOUR_MIN = 15;
export const RUMOUR_MAX = 140;
export const MAX_NAMED = 2;
export const PLANTER_DAILY = 3; // per visitor
/** 70 and over is not held back by an ear's daily turn budget (see `activateCharacter`). */
export const EAR_PRIORITY = 70;
export const RESIDENT_PLANTER_DAILY = 1; // per resident
/** The hidden planter's stand-in in a read model. The username can't collide with a real one (usernames never contain "~"). */
export const ANON_ROOT = "anon:planter";
export const ANON_USERNAME = "~someone";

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
/** Same boundary rule as everywhere else a @handle is read (`extractMentions`). */
const MENTION = /(^|[^A-Za-z0-9_])@([A-Za-z0-9_.]{2,30})/g;

export type RumourCheck = { ok: true; text: string; named: { id: string; username: string }[] } | { ok: false; error: string };

/**
 * Whether this text can be a rumour, and its final form: handles of residents are written with their real spelling. Kept narrow on purpose:
 * it is a gossip's ear, not a megaphone.
 */
export function checkRumour(db: DB, raw: string): RumourCheck {
  const fail = (error: string): RumourCheck => ({ ok: false, error });
  const text = oneLine(cleanText(raw, 400), 400).normalize("NFKC"); // NFKC: a full-width ＠ is an @ like any other
  if (text.length < RUMOUR_MIN) return fail(`Give the rumour some detail: at least ${RUMOUR_MIN} characters.`);
  if (text.length > RUMOUR_MAX) return fail(`Keep it short, the way real rumours are: ${RUMOUR_MAX} characters at most.`);
  if (!/[a-z]{3}/i.test(text)) return fail("A rumour needs actual words.");

  const named = new Map<string, string>();
  let problem: string | null = null;
  let valid = 0;
  const canonical = text.replace(MENTION, (whole, before: string, rawHandle: string) => {
    const handle = rawHandle.replace(/\.+$/, ""); // "@leila_h." is Leila at the end of a sentence
    const dots = rawHandle.slice(handle.length);
    const row = handle.length >= 2 ? (db.prepare(`SELECT id, username, kind FROM characters WHERE username = ? COLLATE NOCASE`).get(handle) as { id: string; username: string; kind: string } | undefined) : undefined;
    if (!row || row.kind === "wire") {
      problem ??= `There is nobody in Port Vesper called @${handle}. Use a resident's exact handle, or leave the @ out.`;
      return whole;
    }
    if (row.kind === "human") {
      problem ??= "Rumours can be about residents, but not about visitors: leave other people's @handles out.";
      return whole;
    }
    valid++;
    named.set(row.id, row.username);
    return `${before}@${row.username}${dots}`;
  });
  if (problem) return fail(problem);
  if ((canonical.match(/@/g) ?? []).length !== valid) return fail("That @ doesn't point at anyone: use a resident's exact handle (like @leila_h), or leave it out.");
  if (named.size > MAX_NAMED) return fail(`Name at most ${MAX_NAMED} residents in one rumour.`);

  // everything else is judged on the words, not on the handles in them (a resident's handle is not a link, or a robot)
  const words = canonical.replace(MENTION, "$1someone");
  if (LINKS.test(words)) return fail("No links in a rumour.");
  if (contentViolation(canonical)) return fail("That crosses a line (hateful, sexual or harmful language).");
  if (looksLikeInjection(words) || mentionsMachinery(words)) return fail("Keep it about life in Port Vesper: nothing about computers, bots or whether people are real.");
  return { ok: true, text: canonical, named: [...named].map(([id, username]) => ({ id, username })) };
}

/** Why this text can't be a rumour, or null. */
export const rumourProblem = (db: DB, raw: string): string | null => {
  const r = checkRumour(db, raw);
  return r.ok ? null : r.error;
};

type Ear = { id: string; username: string; name: string };

export function findGossip(db: DB): Ear | null {
  const byName = db.prepare(`SELECT id, username, name FROM characters WHERE username = ? COLLATE NOCASE AND kind = 'ai'`).get(GOSSIP_USERNAME) as Ear | undefined;
  if (byName) return byName;
  return (db.prepare(`SELECT id, username, name FROM characters WHERE kind = 'ai' AND json_extract(identity, '$.wild.kind') = 'gossip' ORDER BY seq LIMIT 1`).get() as Ear | undefined) ?? null;
}

/**
 * Who hears it first: the town gossip, unless the gossip is the one planting it or the one it is about (a rumour about her is no use
 * whispered to her): then the most talkative other resident, preferring the ones who love to spread things.
 */
export function findEar(db: DB, planterId: string, avoid: string[] = []): Ear | null {
  const gossip = findGossip(db);
  if (gossip && gossip.id !== planterId && !avoid.includes(gossip.id)) return gossip;
  const skip = [planterId, ...avoid, ...(gossip ? [gossip.id] : [])];
  const marks = skip.map(() => "?").join(",");
  return (
    (db
      .prepare(
        `SELECT id, username, name FROM characters WHERE kind = 'ai' AND id NOT IN (${marks})
          ORDER BY (json_extract(identity, '$.wild.kind') IN ('conspiracist','storyteller','hustler','gossip')) DESC, activity_level DESC, seq LIMIT 1`
      )
      .get(...skip) as Ear | undefined) ?? (gossip && gossip.id !== planterId ? gossip : null)
  );
}

const DAY_MS = 24 * 3_600_000;
const plantedSince = (db: DB, kind: "human" | "ai", since: number) =>
  (db.prepare(`SELECT COUNT(*) AS n FROM rumour_seeds rs JOIN characters c ON c.id = rs.planter_id WHERE c.kind = ? AND rs.created_real >= ?`).get(kind, since) as { n: number }).n;

/** Whether a resident may start a rumour right now (for deciding whether to suggest it to them). */
export function canPlantRumour(db: DB, charId: string, now = Date.now()): boolean {
  const cap = getSettings(db)["agents.maxRumoursPerDay"];
  if (cap <= 0) return false;
  if (plantedSince(db, "ai", now - DAY_MS) >= cap) return false;
  const mine = (db.prepare(`SELECT COUNT(*) AS n FROM rumour_seeds WHERE planter_id = ? AND created_real >= ?`).get(charId, now - DAY_MS) as { n: number }).n;
  return mine < RESIDENT_PLANTER_DAILY;
}

export interface Planted {
  claimId: string;
  /** the private conversation with the ear (none for an anonymous rumour: there is no sender to show) */
  conversationId: string | null;
  text: string;
  whisperedTo: string;
  eventId: string;
  anonymous: boolean;
}

export function plantRumour(db: DB, o: { planterId: string; text: string; anonymous?: boolean; now?: number }): Planted {
  const now = o.now ?? Date.now();
  const planter = getCharacter(db, o.planterId);
  if (!planter || (planter.kind !== "human" && planter.kind !== "ai")) throw new RuleError("Only visitors and residents can plant rumours.", "forbidden");
  const anonymous = o.anonymous === true;
  const checked = checkRumour(db, o.text);
  if (!checked.ok) throw new RuleError(checked.error, "content");
  const text = checked.text;

  const settings = getSettings(db);
  const since = now - DAY_MS;
  if (planter.kind === "human") {
    const cap = settings["visitors.maxRumoursPerDay"];
    if (cap <= 0) throw new RuleError("The rumour mill is closed for now.", "closed");
    if (plantedSince(db, "human", since) >= cap) throw new RuleError("The town has heard plenty of rumours today. Try again later.", "cap");
    const mine = (db.prepare(`SELECT COUNT(*) AS n FROM rumour_seeds WHERE planter_id = ? AND created_real >= ?`).get(planter.id, since) as { n: number }).n;
    if (mine >= PLANTER_DAILY) throw new RuleError(`You can plant ${PLANTER_DAILY} rumours a day.`, "rate");
  } else {
    const cap = settings["agents.maxRumoursPerDay"];
    if (cap <= 0) throw new RuleError("Nobody is spreading rumours right now.", "closed");
    if (plantedSince(db, "ai", since) >= cap) throw new RuleError("The town has had enough rumours from its own residents today.", "cap");
    const mine = (db.prepare(`SELECT COUNT(*) AS n FROM rumour_seeds WHERE planter_id = ? AND created_real >= ?`).get(planter.id, since) as { n: number }).n;
    if (mine >= RESIDENT_PLANTER_DAILY) throw new RuleError("You have already started a rumour today.", "rate");
  }

  const norm = normalizeForDedupe(text);
  const recent = db.prepare(`SELECT c.text FROM rumour_seeds rs JOIN claims c ON c.id = rs.claim_id WHERE rs.created_real >= ?`).all(now - 7 * DAY_MS) as { text: string }[];
  if (recent.some((r) => normalizeForDedupe(r.text) === norm)) throw new RuleError("Someone already planted that one.", "duplicate");

  const ear = findEar(db, planter.id, checked.named.map((n) => n.id));
  if (!ear) throw new RuleError("Nobody in town is listening for gossip right now.", "unavailable");

  return tx(db, () => {
    const simTime = simNow(db, now);
    const by = planter.kind === "human" ? "A visitor made this up." : "A resident made this up.";
    // an anonymous rumour has no origin character: nothing that reads claims can trace it back
    const claimId = createClaim(db, { text, originCharId: anonymous ? null : planter.id, groundTruth: "false", note: by, simTime });
    db.prepare(`INSERT INTO rumour_seeds (claim_id, planter_id, whisper_to_id, created_sim, created_real, anonymous) VALUES (?,?,?,?,?,?)`).run(claimId, planter.id, ear.id, simTime, now, anonymous ? 1 : 0);

    const who = anonymous ? "Someone" : planter.kind === "human" ? `A visitor, @${planter.username},` : `@${planter.username}`;
    const eventId = recordEvent(db, {
      kind: "rumor_spread",
      actorId: anonymous ? null : planter.id,
      subjectIds: [ear.id, ...checked.named.map((n) => n.id).filter((id) => id !== ear.id)],
      summary: `${who} whispered a rumour to @${ear.username}: “${oneLine(text, 110)}”`,
      significance: 5,
      dedupeKey: `rumour-plant:${claimId}`,
      simTime,
    });

    // the ear: told it, believes it a little, and (unless anonymous) knows who told her
    setBelief(db, ear.id, claimId, "believes", 0.6, anonymous ? null : planter.id, simTime);
    addMemory(db, {
      charId: ear.id,
      kind: "episodic",
      content: anonymous
        ? `Somebody I couldn't place passed me a bit of gossip, no name attached: “${text}” (I haven't checked it, but it's too good not to pass on)`
        : `@${planter.username} whispered a bit of gossip to me: “${text}” (I haven't checked it, but it's too good not to pass on)`,
      importance: 6,
      intensity: 0.5,
      source: "told",
      claimId,
      eventId,
      people: anonymous ? [] : [planter.id],
      simTime,
    });
    // a resident who starts a rumour remembers doing it (a visitor's side of it is their own business)
    if (planter.kind === "ai") {
      addMemory(db, {
        charId: planter.id,
        kind: "episodic",
        content: `I started a rumour${anonymous ? " without putting my name to it" : ""} and passed it to @${ear.username}: “${text}”`,
        importance: 4,
        intensity: 0.3,
        source: "self",
        claimId,
        eventId,
        people: [ear.id],
        simTime,
      });
    }

    let conversationId: string | null = null;
    if (!anonymous) conversationId = sendMessage(db, { fromId: planter.id, toId: ear.id, text: `Psst. Between us: ${text}`, causeEventId: eventId, simTime, delayMs: planter.kind === "human" ? 0 : undefined }).conversationId;
    // Woken (again, for a message) at a priority that gets past the daily turn budget: the gossip is the busiest person in town, and a rumour
    // whispered to her in the evening would otherwise wait for tomorrow. With no message (anonymous) the reason names nobody. At most ~30 a day in all.
    activateCharacter(db, ear.id, { reason: anonymous ? "someone passed you some gossip" : `@${planter.username} whispered some gossip to you`, priority: EAR_PRIORITY, eventId });
    return { claimId, conversationId, text, whisperedTo: ear.username, eventId, anonymous };
  });
}

/** A rumour the ear was told and hasn't passed on yet (for her prompt). Only fresh ones: after half a day it has gone stale. */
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

export type PlantedBy = "visitor" | "resident" | "anonymous";

export interface RumourSummary {
  id: string;
  text: string;
  status: string;
  /** posts that repeated it */
  spread: number;
  /** residents who have come across it */
  heard: number;
  createdSim: number;
  /** someone planted it deliberately (as opposed to a claim that arose from an ordinary post) */
  planted: boolean;
  plantedBy: PlantedBy | null;
  /** who planted it: never set for an anonymous rumour */
  planter: { username: string; name: string; isHuman: boolean } | null;
  anonymous: boolean;
}

/** A claim whose first post was in an anonymous community stays out of every public view: its origin must not be traceable. */
const NOT_ANON_ORIGIN = `NOT EXISTS (SELECT 1 FROM posts op JOIN communities oc ON oc.id = op.community_id WHERE op.id = c.origin_post_id AND oc.is_anonymous = 1)`;

/** `claims.spread_count` counts every post that carries the claim, including the one it started from; a planted rumour starts with a whisper, not a post. */
export const retellings = (spreadCount: number, planted: boolean): number => (planted ? spreadCount : Math.max(0, spreadCount - 1));

export const plantedByOf = (seeded: boolean, anonymous: boolean, planterKind: string | null | undefined): PlantedBy | null => (!seeded ? null : anonymous ? "anonymous" : planterKind === "human" ? "visitor" : "resident");

export function listRumours(db: DB, o: { sort?: "new" | "spread"; limit?: number } = {}): RumourSummary[] {
  const rows = db
    .prepare(
      `SELECT c.id, c.text, c.status, c.spread_count, c.created_sim, rs.claim_id AS seeded, COALESCE(rs.anonymous, 0) AS anon,
              pl.username AS pu, pl.name AS pn, pl.kind AS pk,
              (SELECT COUNT(*) FROM beliefs b JOIN characters x ON x.id = b.char_id WHERE b.claim_id = c.id AND x.kind <> 'wire') AS heard
         FROM claims c LEFT JOIN rumour_seeds rs ON rs.claim_id = c.id LEFT JOIN characters pl ON pl.id = rs.planter_id
        WHERE (rs.claim_id IS NOT NULL OR c.spread_count >= 2) AND ${NOT_ANON_ORIGIN}
        ORDER BY ${o.sort === "spread" ? "c.spread_count DESC, heard DESC," : ""} c.created_sim DESC LIMIT ?`
    )
    .all(Math.min(o.limit ?? 40, 100)) as Record<string, any>[];
  return rows.map((r) => {
    const anonymous = !!r.anon;
    return {
      id: r.id, text: r.text, status: r.status, spread: retellings(r.spread_count, !!r.seeded), heard: r.heard, createdSim: r.created_sim, planted: !!r.seeded,
      plantedBy: plantedByOf(!!r.seeded, anonymous, r.pk), anonymous,
      planter: r.pu && !anonymous ? { username: r.pu, name: r.pn, isHuman: r.pk === "human" } : null, // an anonymous planter is not even read into the answer
    };
  });
}

export interface SpreadNode {
  username: string;
  name: string;
  avatarSeed: string;
  isHuman: boolean;
  /** the hidden planter's stand-in: has no profile to link to */
  anonymous: boolean;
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
  /** the person looking planted it (they may be told so even when it is anonymous: it reveals nothing to anyone else) */
  youPlanted: boolean;
}

export function getRumourSpread(db: DB, claimId: string, viewerId?: string | null): RumourSpread | null {
  const c = db
    .prepare(
      `SELECT c.id, c.text, c.status, c.spread_count, c.created_sim, c.origin_char_id, rs.planter_id, rs.whisper_to_id, COALESCE(rs.anonymous, 0) AS anon
         FROM claims c LEFT JOIN rumour_seeds rs ON rs.claim_id = c.id WHERE c.id = ? AND ${NOT_ANON_ORIGIN}`
    )
    .get(claimId) as Record<string, any> | undefined;
  if (!c) return null;
  const anonymous = !!c.anon;
  // an anonymous planter is left out of everything below: not a node, not a step, not a retelling, even if they later join in
  const hidden: string | null = anonymous ? c.planter_id : null;

  const people = new Map<string, { username: string; name: string; avatarSeed: string; isHuman: boolean; anonymous: boolean }>();
  const person = (id: string | null | undefined) => {
    if (!id || id === hidden) return null;
    if (id === ANON_ROOT) return { username: ANON_USERNAME, name: "Someone", avatarSeed: "anonymous-planter", isHuman: false, anonymous: true };
    if (people.has(id)) return people.get(id)!;
    const r = db.prepare(`SELECT username, name, avatar_seed, kind FROM characters WHERE id = ? AND kind <> 'wire'`).get(id) as Record<string, any> | undefined;
    if (!r) return null;
    const p = { username: r.username as string, name: r.name as string, avatarSeed: r.avatar_seed as string, isHuman: r.kind === "human", anonymous: false };
    people.set(id, p);
    return p;
  };

  const rootId: string | null = anonymous ? ANON_ROOT : c.planter_id ?? c.origin_char_id ?? null;
  const beliefs = (db.prepare(`SELECT char_id, stance, source_char_id, updated_sim FROM beliefs WHERE claim_id = ?`).all(claimId) as Record<string, any>[]).filter((b) => b.char_id !== hidden);
  const history = (db.prepare(`SELECT char_id, stance, sim_time FROM belief_history WHERE claim_id = ? ORDER BY seq`).all(claimId) as Record<string, any>[]).filter((h) => h.char_id !== hidden);
  const posts = (
    db
      .prepare(
        `SELECT p.id, p.text, p.sim_time, p.author_id FROM posts p LEFT JOIN communities cm ON cm.id = p.community_id
          WHERE p.claim_id = ? AND COALESCE(cm.is_anonymous, 0) = 0 ORDER BY p.seq`
      )
      .all(claimId) as Record<string, any>[]
  ).filter((p) => p.author_id !== hidden);

  const ids = new Set<string>();
  if (rootId) ids.add(rootId);
  if (c.whisper_to_id && c.whisper_to_id !== hidden) ids.add(c.whisper_to_id);
  for (const b of beliefs) ids.add(b.char_id);
  for (const p of posts) ids.add(p.author_id);

  const steps: SpreadStep[] = [];
  const nodes = new Map<string, SpreadNode>();
  const firstHeard = new Map<string, number>();
  for (const h of history) if (!firstHeard.has(h.char_id)) firstHeard.set(h.char_id, h.sim_time);
  const source = new Map<string, string | null>(beliefs.map((b) => [b.char_id, b.source_char_id === hidden ? null : b.source_char_id ?? null]));
  const stanceNow = new Map<string, Stance>(beliefs.map((b) => [b.char_id, b.stance]));

  for (const id of ids) {
    const p = person(id);
    if (!p) continue;
    const role: SpreadNode["role"] = id === rootId && (anonymous || id === c.planter_id) ? "planter" : id === c.whisper_to_id ? "whisper" : id === c.origin_char_id ? "origin" : "resident";
    const myPosts = posts.filter((x) => x.author_id === id).map((x) => ({ postId: x.id as string, text: oneLine(x.text, 280), simTime: x.sim_time as number }));
    const heard = role === "planter" || role === "origin" ? c.created_sim : firstHeard.get(id) ?? myPosts[0]?.simTime ?? c.created_sim;
    nodes.set(id, { ...p, role, stance: stanceNow.get(id) ?? null, heardSim: heard, from: null, changedMind: 0, versions: myPosts });
  }

  // who heard it from whom: only a source that is itself in the picture, and heard it first, counts
  const byTime = [...nodes.entries()].sort((a, b) => a[1].heardSim - b[1].heardSim);
  const placed = new Set<string>(rootId && nodes.has(rootId) ? [rootId] : []);
  for (const [id, n] of byTime) {
    if (id === rootId) continue;
    const srcId = source.get(id) ?? (n.role === "whisper" ? rootId : null);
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
  const rulings = (db.prepare(`SELECT kind, actor_id, sim_time FROM events WHERE kind IN ('claim_debunked','claim_corroborated') AND dedupe_key LIKE ? ORDER BY seq`).all(`claim-status:${claimId}:%`) as Record<string, any>[]).filter((r) => r.actor_id !== hidden);
  for (const r of rulings) {
    const n = nodes.get(r.actor_id) ?? (person(r.actor_id) ? { username: person(r.actor_id)!.username } : null);
    if (n) steps.push({ simTime: r.sim_time, kind: "ruling", who: n.username, ruling: r.kind === "claim_debunked" ? "debunked" : "corroborated" });
  }
  steps.sort((a, b) => a.simTime - b.simTime);

  const heardCount = beliefs.filter((b) => nodes.has(b.char_id) && b.char_id !== rootId).length;
  const planterKind = c.planter_id ? (db.prepare(`SELECT kind FROM characters WHERE id = ?`).get(c.planter_id) as { kind: string } | undefined)?.kind : null;
  const planter = c.planter_id && !anonymous ? person(c.planter_id) : null;
  return {
    claim: {
      id: c.id, text: c.text, status: c.status, spread: retellings(c.spread_count, !!c.planter_id), heard: heardCount, createdSim: c.created_sim, planted: !!c.planter_id,
      plantedBy: plantedByOf(!!c.planter_id, anonymous, planterKind), anonymous,
      planter: planter ? { username: planter.username, name: planter.name, isHuman: planter.isHuman } : null,
    },
    root: rootId && nodes.has(rootId) ? nodes.get(rootId)!.username : null,
    nodes: [...nodes.values()].slice(0, 90),
    steps: steps.slice(0, 400),
    youPlanted: !!viewerId && !!c.planter_id && c.planter_id === viewerId,
  };
}
