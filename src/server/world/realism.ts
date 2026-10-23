/**
 * "Does this look like a town or like a group chat?" Cheap, honest measurements over what residents recently wrote,
 * shown on the Observatory and used to judge whether a change to how they behave actually helped.
 */
import type { DB } from "../db";
import { HOUR } from "../clock";
import { overusedPhrases, type Phrase } from "./texture";

export interface Realism {
  windowHours: number;
  posts: number;
  topLevel: number;
  replies: number;
  /** share of recent posts that are replies (a feed that is ~all replies has no life of its own) */
  replyShare: number;
  /** distinct residents who spoke / residents in the world */
  authorShare: number;
  /** the busiest single thread and how much of all replies it holds */
  biggestThread: { replies: number; share: number } | null;
  tone: { warm: number; friction: number; other: number };
  length: { median: number; p10: number; p90: number; shortShare: number };
  nameFirstShare: number;
  /** the single most common first word, and the share of posts that start with it */
  topOpener: { word: string; share: number } | null;
  repeatedPhrases: Phrase[];
  warnings: string[];
  enough: boolean;
}

const WARM = new Set(["supportive", "playful", "flirty", "apologetic"]);
const FRICTION = new Set(["disagree", "hostile", "dismissive"]);
const pct = (xs: number[], q: number) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(q * xs.length))] : 0);
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

export function computeRealism(db: DB, nowSim: number, windowHours = 12): Realism {
  const rows = db
    .prepare(
      `SELECT p.author_id, p.kind, p.root_id, p.tone, p.text FROM posts p JOIN characters c ON c.id = p.author_id
        WHERE c.kind = 'ai' AND p.source = 'agent' AND p.kind <> 'repost' AND p.sim_time >= ? ORDER BY p.seq DESC LIMIT 250`
    )
    .all(nowSim - windowHours * HOUR) as { author_id: string; kind: string; root_id: string | null; tone: string; text: string }[];
  const residents = (db.prepare(`SELECT COUNT(*) AS n FROM characters WHERE kind = 'ai'`).get() as { n: number }).n || 1;
  const replies = rows.filter((r) => r.kind === "reply");
  const perThread = new Map<string, number>();
  for (const r of replies) if (r.root_id) perThread.set(r.root_id, (perThread.get(r.root_id) ?? 0) + 1);
  const top = [...perThread.values()].sort((a, b) => b - a)[0] ?? 0;
  const lens = rows.map((r) => r.text.length).sort((a, b) => a - b);
  const warm = rows.filter((r) => WARM.has(r.tone)).length;
  const friction = rows.filter((r) => FRICTION.has(r.tone)).length;
  const nameFirst = replies.filter((r) => /^@?[A-Z][\p{L}'’-]{1,18},/u.test(r.text.trim())).length;
  const phrases = overusedPhrases(db, nowSim, { hours: windowHours, limit: 4 });
  const openCount = new Map<string, number>();
  for (const r of rows) {
    const w = (r.text.toLowerCase().match(/[a-z0-9']+/) ?? [""])[0];
    if (w.length >= 2) openCount.set(w, (openCount.get(w) ?? 0) + 1);
  }
  const topOpen = [...openCount].sort((a, b) => b[1] - a[1])[0];
  const n = rows.length || 1;
  const out: Realism = {
    windowHours,
    posts: rows.length,
    topLevel: rows.length - replies.length,
    replies: replies.length,
    replyShare: round(replies.length / n),
    authorShare: round(new Set(rows.map((r) => r.author_id)).size / residents),
    biggestThread: top ? { replies: top, share: round(top / Math.max(1, replies.length)) } : null,
    tone: { warm: round(warm / n), friction: round(friction / n), other: round((rows.length - warm - friction) / n) },
    length: { median: pct(lens, 0.5), p10: pct(lens, 0.1), p90: pct(lens, 0.9), shortShare: round(lens.filter((l) => l <= 40).length / n) },
    nameFirstShare: round(nameFirst / Math.max(1, replies.length)),
    topOpener: topOpen ? { word: topOpen[0], share: round(topOpen[1] / n) } : null,
    repeatedPhrases: phrases,
    warnings: [],
    enough: rows.length >= 20,
  };
  if (out.enough) {
    if (out.replyShare > 0.8) out.warnings.push("The feed is almost all replies: too little original posting.");
    if (out.biggestThread && out.biggestThread.share > 0.35) out.warnings.push("One thread holds over a third of all replies.");
    if (out.tone.friction < 0.08) out.warnings.push("Hardly any disagreement: everyone is getting along suspiciously well.");
    if (out.length.shortShare < 0.1) out.warnings.push("Almost nothing is short: replies are all polished paragraphs.");
    if (out.authorShare < 0.4) out.warnings.push("Only a small part of the town is talking.");
    if (out.repeatedPhrases.length >= 3) out.warnings.push("The same phrases are spreading between residents.");
    if (out.topOpener && out.topOpener.share > 0.2 && out.topOpener.word.length > 2) out.warnings.push(`Too many posts start with the same word (“${out.topOpener.word}”).`);
    if (out.nameFirstShare > 0.3) out.warnings.push("Too many replies open with the other person's name.");
  }
  return out;
}
