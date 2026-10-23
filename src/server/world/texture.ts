/**
 * What makes text and threads feel human rather than uniformly polite: how long people actually write, what they open
 * with, the catchphrases that spread like a virus through a community, and how crowded a conversation already is.
 * Pure analysis over the database; nothing here calls the model.
 */
import type { DB } from "../db";
import { HOUR } from "../clock";
import { normalizeForDedupe } from "../util/text";

const STOP = new Set(
  "a an the and or but if so to of in on at by for with from is are was were be been i you he she it we they that this these those my your his her our their me him them us just really very not no yes ok okay lol like can will would should could do does did have has had its i'm i'll you're that's don't can't it's we'll we're what when how why who all any some more most too also as up out about into than then there here get got go going one".split(" ")
);

const tokens = (text: string): string[] => text.toLowerCase().replace(/https?:\/\/\S+/g, " ").match(/[a-z0-9][a-z0-9']*/g) ?? [];

export interface Phrase {
  phrase: string;
  authors: number;
  uses: number;
}

/**
 * Phrases (2-3 words) that many DIFFERENT residents have used lately: the "sad crisps" effect, where one person's joke
 * becomes everyone's. Residents are told to drop them; extreme ones are refused outright.
 */
export function overusedPhrases(db: DB, nowSim: number, o: { hours?: number; minAuthors?: number; limit?: number; excludeAuthorId?: string } = {}): Phrase[] {
  const rows = db
    .prepare(`SELECT p.author_id, p.text FROM posts p JOIN characters c ON c.id = p.author_id WHERE c.kind = 'ai' AND p.kind <> 'repost' AND p.sim_time >= ? ORDER BY p.seq DESC LIMIT 220`)
    .all(nowSim - (o.hours ?? 12) * HOUR) as { author_id: string; text: string }[];
  const byGram = new Map<string, { authors: Set<string>; uses: number }>();
  for (const r of rows) {
    if (o.excludeAuthorId && r.author_id === o.excludeAuthorId) continue;
    const t = tokens(r.text);
    const seen = new Set<string>();
    for (const n of [3, 2]) {
      for (let i = 0; i + n <= t.length; i++) {
        const w = t.slice(i, i + n);
        // a phrase starts and ends on a real word: "sad crisps" and "friday after eight", never "the sad crisps" or "bring the"
        if (STOP.has(w[0]) || STOP.has(w[n - 1])) continue;
        if (n === 2 && !w.some((x) => x.length >= 4)) continue;
        const g = w.join(" ");
        if (seen.has(g)) continue;
        seen.add(g);
        const e = byGram.get(g) ?? { authors: new Set<string>(), uses: 0 };
        e.authors.add(r.author_id);
        e.uses++;
        byGram.set(g, e);
      }
    }
  }
  const min = o.minAuthors ?? 3;
  const hits = [...byGram].filter(([, e]) => e.authors.size >= min).map(([phrase, e]) => ({ phrase, authors: e.authors.size, uses: e.uses }));
  hits.sort((a, b) => b.authors - a.authors || b.phrase.split(" ").length - a.phrase.split(" ").length);
  const out: Phrase[] = [];
  for (const h of hits) {
    if (out.some((o2) => o2.phrase.includes(h.phrase) || h.phrase.includes(o2.phrase))) continue; // keep the longest/strongest form only
    out.push(h);
    if (out.length >= (o.limit ?? 6)) break;
  }
  return out;
}

/** Does `text` contain `phrase` as whole words? */
export function containsPhrase(text: string, phrase: string): boolean {
  const hay = ` ${tokens(text).join(" ")} `;
  return hay.includes(` ${phrase} `);
}

export interface ThreadStat {
  root: string;
  replies: number;
  authors: number;
  mine: number;
}

/** How busy each thread is lately, and how much `charId` has already said in it. */
export function threadStats(db: DB, roots: string[], charId: string, nowSim: number, hours = 6): Map<string, ThreadStat> {
  const out = new Map<string, ThreadStat>();
  if (!roots.length) return out;
  const ph = roots.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT root_id AS root, COUNT(*) AS replies, COUNT(DISTINCT author_id) AS authors,
              SUM(author_id = ?) AS mine FROM posts WHERE kind = 'reply' AND root_id IN (${ph}) AND sim_time >= ? GROUP BY root_id`
    )
    .all(charId, ...roots, nowSim - hours * HOUR) as { root: string; replies: number; authors: number; mine: number | null }[];
  for (const r of rows) out.set(r.root, { root: r.root, replies: r.replies, authors: r.authors, mine: r.mine ?? 0 });
  return out;
}

export const THREAD_CAP_PER_PERSON = 3; // how many times one resident may speak in one thread (per sim day)
export const THREAD_CROWDED_REPLIES = 14; // a thread this busy (in 6 sim hours) is closed to newcomers

/** Hard limits on thread behaviour, enforced no matter what the model says. Returns a reason when a reply must be refused. */
export function threadViolation(db: DB, authorId: string, rootId: string, nowSim: number): string | null {
  const rootAuthor = (db.prepare(`SELECT author_id FROM posts WHERE id = ?`).get(rootId) as { author_id: string } | undefined)?.author_id;
  const mine = (db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE author_id = ? AND root_id = ? AND kind = 'reply' AND sim_time >= ?`).get(authorId, rootId, nowSim - 24 * HOUR) as { n: number }).n;
  if (mine >= THREAD_CAP_PER_PERSON && rootAuthor !== authorId) return "you've already said your piece in that thread";
  if (mine >= THREAD_CAP_PER_PERSON * 2) return "you've already said your piece in that thread";
  if (rootAuthor === authorId) return null; // your own post: answering the people who replied to it is always fine
  const recent = (db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE root_id = ? AND kind = 'reply' AND sim_time >= ?`).get(rootId, nowSim - 6 * HOUR) as { n: number }).n;
  if (recent >= THREAD_CROWDED_REPLIES && mine === 0) return "that thread is already crowded; nobody needs one more voice in it";
  return null;
}

/** If this text leans on a phrase that is already everywhere (many other residents used it), say which. */
export function contagionViolation(db: DB, authorId: string, text: string, nowSim: number): string | null {
  if (!text) return null;
  const strong = overusedPhrases(db, nowSim, { excludeAuthorId: authorId, minAuthors: 5, limit: 12 }).filter((p) => p.phrase.split(" ").length >= 3 || p.authors >= 7);
  const hit = strong.find((p) => containsPhrase(text, p.phrase));
  return hit ? `“${hit.phrase}” is already everywhere right now; say it your own way` : null;
}

/** How a resident has been opening their messages lately (for gentle variation hints). */
export function openerHabits(db: DB, charId: string): { repeatedOpener: string | null; nameFirstShare: number } {
  const rows = db.prepare(`SELECT text FROM posts WHERE author_id = ? AND kind <> 'repost' ORDER BY seq DESC LIMIT 8`).all(charId) as { text: string }[];
  if (rows.length < 3) return { repeatedOpener: null, nameFirstShare: 0 };
  const counts = new Map<string, number>();
  let nameFirst = 0;
  for (const r of rows) {
    const t = r.text.trim();
    if (/^@?[A-Z][\p{L}'’-]{1,18},/u.test(t)) nameFirst++;
    const key = tokens(t).slice(0, 2).join(" ");
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const top = [...counts].sort((a, b) => b[1] - a[1])[0];
  return { repeatedOpener: top && top[1] >= 3 ? top[0] : null, nameFirstShare: nameFirst / rows.length };
}

export { normalizeForDedupe };
