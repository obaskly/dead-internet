/**
 * Steering for the Noticer (Hollis Greaves) and for the people who come to share his view. Like the rumour and search hooks, a bare
 * instruction in the persona is never acted on by a low-effort model: each of these is a concrete, in-character reason to do one specific
 * thing THIS turn, built from the actual state of the town, with no extra model call.
 *
 *  - HIS evidence is real. A "seam" is a phrase that several different residents used lately (the same data the town uses to stop its
 *    own catchphrases spreading), so when he points at one you can go and check it.
 *  - HIS recruiting is aimed. He is handed one resident who might listen (open to odd ideas, not already with him) and a small, specific way in.
 *  - THEIR conversion is theirs to make. A resident he has actually spoken to, or whose feed he showed up in, is handed the concrete option to
 *    follow him, leaning the way their own temperament leans. Nothing makes anyone follow: it's an action they choose.
 *  - Followers sometimes notice a seam of their own and say so, which is how a view spreads through a town.
 *
 * Everything stays inside the fiction: the town is what is doubted, never the person; the words are the theatre's. (Nothing here ever names
 * what a person is NOT: tests/noticer.test.ts scans every line for that vocabulary, because a prompt that mentions a word invites it.)
 */
import type { DB } from "../db";
import { HOUR } from "../clock";
import { getFlag, setFlag } from "../settings";
import { overusedOpeners, overusedPhrases } from "../world/texture";
import type { Character } from "../world/types";
import type { Rand } from "./style";

export const NOTICER_KIND = "noticer";

/** The Noticer's id, or null in a world he hasn't moved to. */
export function getNoticer(db: DB): { id: string; username: string; name: string } | null {
  return (db.prepare(`SELECT id, username, name FROM characters WHERE kind = 'ai' AND json_extract(identity, '$.wild.kind') = ? LIMIT 1`).get(NOTICER_KIND) as { id: string; username: string; name: string } | undefined) ?? null;
}

/** How many residents are following him (the movement's size). */
export function noticerFollowers(db: DB, noticerId: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM follows f JOIN characters c ON c.id = f.follower_id WHERE f.followee_id = ? AND c.kind = 'ai'`).get(noticerId) as { n: number }).n;
}

const WORDS_RULE = "Say it in the theatre's words (the set, the stage, a flat, a cue, a seam, the dark seats): you are a real person, it's the TOWN that looks built.";

const pick = <T>(a: readonly T[], r: Rand): T => a[Math.floor(r.next() * a.length) % a.length];

/** How long a piece of evidence, once handed to him, is not handed to him again. */
export const SEAM_REST_DAYS = 4;
const SEAM_FLAG = "noticer.seams";

/** What has been handed to him lately: evidence key -> sim time it was handed over. Kept in one setting; entries older than the rest period are dropped. */
function recentSeams(db: DB, nowSim: number): Record<string, number> {
  try {
    const raw = JSON.parse(getFlag(db, SEAM_FLAG) ?? "{}") as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw)) if (typeof v === "number" && nowSim - v < SEAM_REST_DAYS * 24 * HOUR && v <= nowSim + HOUR) out[k] = v;
    return out;
  } catch {
    return {};
  }
}

/** The same fact in a few sentence shapes, so what he is handed never has one fixed form. Plain statements of what is in the feed: no instruction on what to do with it. */
const PHRASE_SHAPES: readonly ((p: string, n: number) => string)[] = [
  (p, n) => `In the last day “${p}” has turned up in the posts of ${n} different people.`,
  (p, n) => `${n} people have written “${p}” since yesterday.`,
  (p, n) => `Reading back through the feed, “${p}” shows up from ${n} separate people.`,
  (p, n) => `“${p}”: ${n} different people have used it in the last day.`,
];
const OPENER_SHAPES: readonly ((o: string, n: number) => string)[] = [
  (o, n) => `${n} different people have started a post with “${o}” in the last day.`,
  (o, n) => `The feed keeps opening on “${o}”: ${n} different people so far.`,
  (o, n) => `“${o}” has begun posts for ${n} separate people since yesterday.`,
];
const NOTHING_NEW: readonly string[] = [
  "Nothing in the feed has come round twice today.",
  "Nobody has repeated anybody in the last day, as far as the feed shows.",
  "The last day of posts has no phrase that turns up twice.",
];

/**
 * What he has noticed in the feed: a phrase or an opening that several different residents used lately, as a plain observation in one of
 * several sentence shapes (real and checkable: it is the same data that stops the town's own catchphrases from spreading). Nothing says how to
 * word it or what to ask. A piece of evidence he was handed in the last SEAM_REST_DAYS is not handed again (kept in one setting); when
 * everything on offer has been handed over lately he is told, plainly, that nothing new has come round.
 */
export function seamLine(db: DB, char: Pick<Character, "id">, nowSim: number, r: Rand): string {
  const phrases = overusedPhrases(db, nowSim, { hours: 24, limit: 6, excludeAuthorId: char.id });
  const openers = overusedOpeners(db, nowSim, { hours: 24, minAuthors: 3, excludeAuthorId: char.id, limit: 4 });
  const seen = recentSeams(db, nowSim);
  const fresh: { key: string; line: (r: Rand) => string }[] = [];
  for (const p of phrases) if (!seen[`p:${p.phrase}`]) fresh.push({ key: `p:${p.phrase}`, line: (rr) => pick(PHRASE_SHAPES, rr)(p.phrase, p.authors) });
  for (const o of openers) if (!seen[`o:${o.opener}`]) fresh.push({ key: `o:${o.opener}`, line: (rr) => pick(OPENER_SHAPES, rr)(o.opener, o.authors) });
  if (!fresh.length) return pick(NOTHING_NEW, r);
  const chosen = pick(fresh, r);
  const line = chosen.line(r);
  setFlag(db, SEAM_FLAG, JSON.stringify({ ...seen, [chosen.key]: nowSim }));
  return line;
}

const OPEN_KINDS = new Set(["conspiracist", "time-traveller", "prophet", "quitter", "edgelord", "fixation", "romantic"]);

interface Candidate {
  id: string;
  username: string;
  name: string;
  occupation: string;
  traits: string;
  identity: string;
}

/** One resident who might listen: curious, odd-ideas-friendly, not with him yet, not somebody he has already written to lately. */
export function recruitLine(db: DB, char: Pick<Character, "id">, nowSim: number, r: Rand): string {
  const rows = db
    .prepare(
      `SELECT c.id, c.username, c.name, c.occupation, c.traits, c.identity FROM characters c
        WHERE c.kind = 'ai' AND c.is_dormant = 0 AND c.id <> ?
          AND c.id NOT IN (SELECT follower_id FROM follows WHERE followee_id = ?)
          AND c.id NOT IN (SELECT CASE WHEN cv.a_id = ? THEN cv.b_id ELSE cv.a_id END FROM messages m JOIN conversations cv ON cv.id = m.conversation_id WHERE m.sender_id = ? AND m.sim_time >= ?)`
    )
    .all(char.id, char.id, char.id, char.id, nowSim - 3 * 24 * HOUR) as Candidate[];
  if (!rows.length) return "";
  const scored = rows
    .map((c) => {
      let openness = 0.5;
      let kind = "";
      try {
        openness = Number((JSON.parse(c.traits) as { openness?: number }).openness ?? 0.5);
        kind = String((JSON.parse(c.identity) as { wild?: { kind?: string } }).wild?.kind ?? "");
      } catch {
        /* a malformed sheet scores as an ordinary person */
      }
      return { c, s: openness + (OPEN_KINDS.has(kind) ? 0.35 : 0) + r.next() * 0.5 };
    })
    .sort((a, b) => b.s - a.s);
  const top = pick(scored.slice(0, 4), r).c;
  return `SOMEONE WHO MIGHT STAND WITH YOU: @${top.username} (${top.name}, ${top.occupation}). Reply to something they posted, or message them (send_message), with ONE small, specific thing you've noticed that touches THEIR day: an offer to compare notes, never a lecture. If they have already brushed you off, let it lie. ${WORDS_RULE}`;
}

/** Has he written to this resident lately? (A cap on how many people he can write to in a day lives in the caller.) */
export function noticerDmsToday(db: DB, noticerId: string, nowSim: number): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE sender_id = ? AND sim_time >= ?`).get(noticerId, nowSim - 24 * HOUR) as { n: number }).n;
}

/**
 * What a resident other than him is told this turn. `contact` is true when he has actually written to them or replied to them just now
 * (rather than only appearing in their feed).
 */
export function noticerLinesForOthers(
  db: DB,
  char: Pick<Character, "id" | "traits">,
  o: { noticer: { id: string; username: string; name: string }; follows: Set<string>; contact: boolean; inFeed: boolean; rand: Rand }
): string[] {
  const { noticer, follows, rand } = o;
  const out: string[] = [];
  if (follows.has(noticer.id)) {
    if (rand.next() < 0.12) {
      out.push(
        `YOU'VE BEEN FOLLOWING @${noticer.username}, AND HE HAS YOU NOTICING: if you've seen a repeat or something too tidy in your own day lately (a phrase you keep hearing, a thing that never changes), you may say so in your own words, and tag him if you like, or bring a friend into it. ${WORDS_RULE}`
      );
    }
    return out;
  }
  if (!o.contact && !(o.inFeed && rand.next() < 0.2)) return out;
  const open = char.traits.openness;
  const lean = open >= 0.65 ? "It has stuck with you more than you expected." : open <= 0.35 ? "It sounds like nonsense to you, and you can say so." : "You're not sure what to make of it.";
  out.push(
    `@${noticer.username} (${noticer.name}) has been going on about the town having “seams”: repeats, and things that look built, like a stage set. ${lean} You decide from who YOU are. If it has genuinely got you thinking you can follow him (action follow, target @${noticer.username}) and tell him what YOU have noticed, in your own words; if it's silly, say so, kindly or not. You may doubt the town a little, but never yourself: you are certain you're a real person. ${WORDS_RULE}`
  );
  return out;
}
