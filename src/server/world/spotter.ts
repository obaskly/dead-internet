import type { DB } from "../db";
import { ID } from "../util/ids";
import { rng } from "../util/rng";
import { extractMentions, oneLine } from "../util/text";
import { activateCharacter } from "../sim/scheduler";
import { rateLimit } from "../ratelimit";
import { getCharacterByUsername } from "./characters";

/**
 * The Bot Spotter keeps a list of who he thinks is a robot. The list is not a separate system with its own opinions: it is
 * built from what he actually says in public. When he passes judgement he stamps it ("VERDICT: BOT" / "VERDICT: HUMAN"),
 * and every stamp aimed at someone (a reply to them, or an @mention) is written down here, newest verdict per person wins.
 * Private messages never count, and neither does anything said in an anonymous community.
 */
export const VERDICT_RE = /\bVERDICT\s*[:\-–—]?\s*(BOT|ROBOT|HUMAN)\b/i;

export const SPOTTER_KIND = "bot-spotter";

export function parseVerdict(text: string): "bot" | "human" | null {
  const m = VERDICT_RE.exec(text);
  if (!m) return null;
  return m[1].toUpperCase() === "HUMAN" ? "human" : "bot";
}

/** The reason that goes with a stamp: what follows it, or (when the stamp comes last) what came before it. */
export function verdictReason(text: string): string {
  const m = VERDICT_RE.exec(text);
  if (!m) return oneLine(text, 220);
  const after = text.slice(m.index + m[0].length).replace(/^[\s.:,;\-–—]+/, "");
  const before = text.slice(0, m.index).replace(/[\s:,;\-–—]+$/, "");
  return oneLine(after || before, 220);
}

interface SpotterRow {
  id: string;
  username: string;
  name: string;
  avatar_seed: string;
}

export function findSpotter(db: DB): SpotterRow | null {
  const r = db
    .prepare(`SELECT id, username, name, avatar_seed FROM characters WHERE kind = 'ai' AND json_extract(identity, '$.wild.kind') = ? ORDER BY seq LIMIT 1`)
    .get(SPOTTER_KIND) as SpotterRow | undefined;
  return r ?? null;
}

export function isSpotter(db: DB, charId: string): boolean {
  const r = db.prepare(`SELECT json_extract(identity, '$.wild.kind') AS k FROM characters WHERE id = ? AND kind = 'ai'`).get(charId) as { k: string | null } | undefined;
  return r?.k === SPOTTER_KIND;
}

/**
 * Called for every post that was just written. If the author is the spotter and the post carries a stamp aimed at somebody, it goes on
 * the list. Returns the verdict id, or null when there was nothing to record.
 */
export function recordSpotterVerdict(
  db: DB,
  p: { postId: string; authorId: string; text: string; parentAuthorId: string | null; parentIsWire?: boolean; anonymous: boolean; simTime: number }
): string | null {
  if (p.anonymous) return null;
  const verdict = parseVerdict(p.text);
  if (!verdict) return null;
  if (!isSpotter(db, p.authorId)) return null;

  let subjectId: string | null = null;
  if (p.parentAuthorId && !p.parentIsWire && p.parentAuthorId !== p.authorId) subjectId = p.parentAuthorId;
  if (!subjectId) {
    for (const m of extractMentions(p.text)) {
      const c = getCharacterByUsername(db, m);
      if (c && c.kind !== "wire" && c.id !== p.authorId) {
        subjectId = c.id;
        break;
      }
    }
  }
  if (!subjectId) return null;
  const subject = db.prepare(`SELECT kind FROM characters WHERE id = ?`).get(subjectId) as { kind: string } | undefined;
  if (!subject || subject.kind === "wire") return null;

  const id = ID.action().replace("act_", "vrd_");
  db.prepare(`INSERT INTO spotter_verdicts (id, spotter_id, subject_id, verdict, post_id, quote, sim_time, created_real) VALUES (?,?,?,?,?,?,?,?)`).run(
    id, p.authorId, subjectId, verdict, p.postId, oneLine(p.text, 400), p.simTime, Date.now()
  );
  return id;
}

/** A new account's first posts get the spotter's attention now and then: he likes to size people up. Cheap: one low-priority nudge, sometimes. */
export function nudgeSpotter(db: DB, visitorId: string, postId: string): boolean {
  const s = findSpotter(db);
  if (!s || s.id === visitorId) return false;
  const n = (db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE author_id = ?`).get(visitorId) as { n: number }).n;
  if (n > 2 || !rng.chance(0.5)) return false;
  const eventId = (db.prepare(`SELECT event_id FROM posts WHERE id = ?`).get(postId) as { event_id: string | null } | undefined)?.event_id ?? null;
  return activateCharacter(db, s.id, { reason: "a brand-new account just posted for the first time: size them up", priority: 38, eventId }) !== "skipped";
}

/**
 * A visitor who tags the spotter is putting their case to him: wake him at a priority that gets past his daily turn budget (the nudge above is
 * for strangers glimpsed in passing and is easily skipped). Bounded: twice in two hours per visitor, so tagging him over and over can't make him work.
 */
export const SPOTTER_CHALLENGE_PRIORITY = 70;
export function challengeSpotter(db: DB, visitorId: string, postId: string, text: string): boolean {
  const s = findSpotter(db);
  if (!s || s.id === visitorId) return false;
  if (!extractMentions(text).includes(s.username.toLowerCase())) return false;
  if (!rateLimit(`spotter-challenge:${visitorId}`, 2, 2 * 3_600_000).ok) return false;
  const eventId = (db.prepare(`SELECT event_id FROM posts WHERE id = ?`).get(postId) as { event_id: string | null } | undefined)?.event_id ?? null;
  return activateCharacter(db, s.id, { reason: "a visitor has put their case to you", priority: SPOTTER_CHALLENGE_PRIORITY, eventId }) !== "skipped";
}

/** The sentence added to the spotter's prompt: how to hand down a verdict so it can be written down. */
export const SPOTTER_RULE =
  `HOW YOU PASS JUDGEMENT: when you rule on a specific person, stamp it on its own, exactly "VERDICT: BOT" or "VERDICT: HUMAN", then your reason (grudging if it's human). ` +
  `Do it as a REPLY to their post, or @mention them, so it's clear who you mean. If someone has come to you to be tested, or to argue their case, rule on them.`;

// ----- the public list -------------------------------------------------------------------------------

export interface SpotterPerson {
  username: string;
  name: string;
  avatarSeed: string;
  isHuman: boolean;
}
export interface SpotterEntry {
  subject: SpotterPerson;
  verdict: "bot" | "human";
  reason: string;
  postId: string | null;
  simTime: number;
  /** how many times he has ruled on this person */
  rulings: number;
  /** the ruling before this one, if it was the other way */
  reversed: boolean;
}
export interface SpotterList {
  spotter: SpotterPerson | null;
  suspects: SpotterEntry[];
  cleared: SpotterEntry[];
  stats: { suspects: number; cleared: number; rulings: number; realPeopleAccused: number; realPeopleCleared: number };
}

export function getSpotterList(db: DB): SpotterList {
  const s = findSpotter(db);
  const rows = db
    .prepare(
      `SELECT v.verdict, v.quote, v.post_id, v.sim_time, c.username, c.name, c.avatar_seed, c.kind,
              (SELECT COUNT(*) FROM spotter_verdicts x WHERE x.subject_id = v.subject_id) AS rulings,
              (SELECT verdict FROM spotter_verdicts x WHERE x.subject_id = v.subject_id AND x.seq < v.seq ORDER BY x.seq DESC LIMIT 1) AS prev
         FROM spotter_verdicts v JOIN characters c ON c.id = v.subject_id
        WHERE v.seq = (SELECT MAX(seq) FROM spotter_verdicts y WHERE y.subject_id = v.subject_id)
        ORDER BY v.seq DESC LIMIT 300`
    )
    .all() as Record<string, any>[];
  const entries: SpotterEntry[] = rows.map((r) => ({
    subject: { username: r.username, name: r.name, avatarSeed: r.avatar_seed, isHuman: r.kind === "human" },
    verdict: r.verdict,
    reason: verdictReason(r.quote),
    postId: r.post_id ?? null,
    simTime: r.sim_time,
    rulings: r.rulings,
    reversed: !!r.prev && r.prev !== r.verdict,
  }));
  const suspects = entries.filter((e) => e.verdict === "bot");
  const cleared = entries.filter((e) => e.verdict === "human");
  const rulings = (db.prepare(`SELECT COUNT(*) AS n FROM spotter_verdicts`).get() as { n: number }).n;
  return {
    spotter: s ? { username: s.username, name: s.name, avatarSeed: s.avatar_seed, isHuman: false } : null,
    suspects,
    cleared,
    stats: {
      suspects: suspects.length,
      cleared: cleared.length,
      rulings,
      realPeopleAccused: suspects.filter((e) => e.subject.isHuman).length,
      realPeopleCleared: cleared.filter((e) => e.subject.isHuman).length,
    },
  };
}
