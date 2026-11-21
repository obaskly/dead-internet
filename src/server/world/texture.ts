/**
 * What makes text and threads feel human rather than uniformly polite: how long people actually write, what they open
 * with, the catchphrases that spread like a virus through a community, and how crowded a conversation already is.
 * Pure analysis over the database; nothing here calls the model.
 */
import type { DB } from "../db";
import { HOUR } from "../clock";
import { normalizeForDedupe, safeSlice } from "../util/text";
import { DISTRICTS, PLACE_DEFS, STREETS } from "../town/plan";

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
export function overusedPhrases(db: DB, nowSim: number, o: { hours?: number; minAuthors?: number; minAuthors2?: number; minAuthors3?: number; limit?: number; excludeAuthorId?: string } = {}): Phrase[] {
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
  // a three-word phrase shared by two different people is already a pattern; a two-word one needs three
  const min2 = o.minAuthors2 ?? o.minAuthors ?? 3;
  const min3 = o.minAuthors3 ?? o.minAuthors ?? 2;
  const hits = [...byGram].filter(([g, e]) => e.authors.size >= (g.split(" ").length >= 3 ? min3 : min2)).map(([phrase, e]) => ({ phrase, authors: e.authors.size, uses: e.uses }));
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
  const strong = overusedPhrases(db, nowSim, { excludeAuthorId: authorId, minAuthors2: 7, minAuthors3: 4, limit: 12 });
  const hit = strong.find((p) => containsPhrase(text, p.phrase));
  return hit ? `“${hit.phrase}” is already everywhere right now; say it your own way` : null;
}

const OPENER_SKIP = new Set([...STOP, "and", "so", "well", "yeah", "yes", "no", "oh", "um", "hey"]);

/**
 * Words people open a post with out of habit, that say nothing. They are counted ON THEIR OWN: "lol the ..." and "lol ok ..." are both
 * "lol" (the first word alone is the habit), even though most of these are stop-words and skipped as openers otherwise.
 */
const FILLER_OPENERS = new Set(
  "lol lmao ha haha ok okay honestly listen look well so oh ah right anyway anyways hmm ugh wow alright actually seriously basically frankly obviously apparently literally imagine".split(" ")
);

/** The opener of a post as a habit would see it: a filler word alone ("lol"), "hot take", or the first real word; null if there is none. */
export function openerOf(text: string): string | null {
  const t = tokens(text);
  if (!t.length) return null;
  let w = t[0];
  if (/^(ha){2,}h?$/.test(w)) w = "haha";
  else if (/^lo{2,}l$/.test(w)) w = "lol";
  else if (/^l?m+a+o+$/.test(w)) w = "lmao";
  else if (w === "hot" && t[1] === "take") return "hot take";
  if (FILLER_OPENERS.has(w)) return w;
  if (w.length < 2 || OPENER_SKIP.has(w)) return null;
  return w;
}

/** The first word many different residents have been starting their posts with lately (one big "Morning." at launch; "lol", "honestly"...). */
export function overusedOpeners(db: DB, nowSim: number, o: { hours?: number; minAuthors?: number; excludeAuthorId?: string; limit?: number } = {}): { opener: string; authors: number }[] {
  const rows = db
    .prepare(`SELECT p.author_id, p.text FROM posts p JOIN characters c ON c.id = p.author_id WHERE c.kind = 'ai' AND p.kind <> 'repost' AND p.sim_time >= ? ORDER BY p.seq DESC LIMIT 160`)
    .all(nowSim - (o.hours ?? 12) * HOUR) as { author_id: string; text: string }[];
  const by = new Map<string, Set<string>>();
  for (const r of rows) {
    if (o.excludeAuthorId && r.author_id === o.excludeAuthorId) continue;
    const w = openerOf(r.text);
    if (!w) continue;
    (by.get(w) ?? by.set(w, new Set()).get(w)!).add(r.author_id);
  }
  return [...by].filter(([, a]) => a.size >= (o.minAuthors ?? 4)).map(([opener, a]) => ({ opener, authors: a.size })).sort((a, b) => b.authors - a.authors).slice(0, o.limit ?? 3);
}

const sentencesOf = (text: string): string[] =>
  text.split(/(?<=[.!?…])\s+|\n+/).map((s) => tokens(s).join(" ")).filter((s) => s.split(" ").length >= 3 && s.length >= 14);

/** If a sentence in this text was already posted word for word by a DIFFERENT resident lately, return it. */
export function sentenceEcho(db: DB, authorId: string, text: string, nowSim: number, hours = 24): string | null {
  const mine = sentencesOf(text);
  if (!mine.length) return null;
  const rows = db
    .prepare(`SELECT p.text FROM posts p JOIN characters c ON c.id = p.author_id WHERE c.kind = 'ai' AND p.author_id <> ? AND p.kind <> 'repost' AND p.sim_time >= ? ORDER BY p.seq DESC LIMIT 300`)
    .all(authorId, nowSim - hours * HOUR) as { text: string }[];
  const said = new Set(rows.flatMap((r) => sentencesOf(r.text)));
  return mine.find((s) => said.has(s)) ?? null;
}

/** How a resident has been opening their messages lately (for gentle variation hints). */
export function openerHabits(db: DB, charId: string): { repeatedOpener: string | null; nameFirstShare: number } {
  // anonymous-community posts are left out: the habit is quoted back to the resident, and that text could then surface in a public reply
  const rows = db.prepare(`SELECT p.text FROM posts p LEFT JOIN communities cm ON cm.id = p.community_id WHERE p.author_id = ? AND p.kind <> 'repost' AND COALESCE(cm.is_anonymous, 0) = 0 ORDER BY p.seq DESC LIMIT 8`).all(charId) as { text: string }[];
  if (rows.length < 3) return { repeatedOpener: null, nameFirstShare: 0 };
  const counts = new Map<string, number>();
  const fillers = new Map<string, number>();
  let nameFirst = 0;
  for (const r of rows) {
    const t = r.text.trim();
    if (/^@?[A-Z][\p{L}'’-]{1,18},/u.test(t)) nameFirst++;
    const key = tokens(t).slice(0, 2).join(" ");
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    const o = openerOf(t);
    if (o && (FILLER_OPENERS.has(o) || o === "hot take")) fillers.set(o, (fillers.get(o) ?? 0) + 1); // "lol the ..." and "lol ok ..." are both "lol"
  }
  const best = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1])[0];
  const two = best(counts);
  const top = two && two[1] >= 3 ? two : best(fillers);
  return { repeatedOpener: top && top[1] >= 3 ? top[0] : null, nameFirstShare: nameFirst / rows.length };
}

// ---- a resident's OWN worn-out phrases and closers ---------------------------------------------------------------------

/** Town names (places, streets, districts) in the form `tokens` produces, so a habit made of "friday at the anchor" is not reported as one. */
let townNames: string[] | null = null;
const townNameList = (): string[] => (townNames ??= [...PLACE_DEFS.map((p) => p.name), ...STREETS.map((x) => x.name), ...DISTRICTS.map((d) => d.name)].map((n) => tokens(n).join(" ")).filter((n) => n.length >= 4));

/** Pieces of a post a phrase must not run across: sentence and clause breaks, @handles, links. */
const BREAKS = /[.!?…,;:\n()"“”]+|@[\w.]+|https?:\/\/\S+/g;

/**
 * 3-5 word runs this resident has used in at least `minPosts` of their own posts over the last `days` days (top `limit`, most used first).
 * Runs made only of stop-words, or containing an @handle (a break) or a name from the town map, don't count. Posts made in an anonymous
 * community are left out entirely, so nothing from them can come back to the resident as a "habit" that might then be quoted in public.
 * One indexed query (posts_author), at most 120 posts, each cut to 1,200 characters.
 */
export function ownWornPhrases(db: DB, charId: string, nowSim: number, o: { days?: number; minPosts?: number; limit?: number } = {}): string[] {
  const rows = db
    .prepare(
      `SELECT p.text FROM posts p LEFT JOIN communities cm ON cm.id = p.community_id
       WHERE p.author_id = ? AND p.kind <> 'repost' AND p.sim_time >= ? AND COALESCE(cm.is_anonymous, 0) = 0 ORDER BY p.seq DESC LIMIT 120`
    )
    .all(charId, nowSim - (o.days ?? 14) * 24 * HOUR) as { text: string }[];
  if (rows.length < (o.minPosts ?? 3)) return [];
  const names = townNameList();
  const posts = new Map<string, number>();
  for (const r of rows) {
    const seen = new Set<string>();
    for (const seg of safeSlice(r.text ?? "", 1200).split(BREAKS)) {
      const t = tokens(seg);
      for (const n of [5, 4, 3]) {
        for (let i = 0; i + n <= t.length; i++) {
          const w = t.slice(i, i + n);
          if (w.every((x) => STOP.has(x) || /^\d+$/.test(x))) continue;
          seen.add(w.join(" "));
        }
      }
    }
    for (const g of seen) posts.set(g, (posts.get(g) ?? 0) + 1);
  }
  const hits = [...posts].filter(([g, n]) => n >= (o.minPosts ?? 3) && !names.some((nm) => ` ${g} `.includes(` ${nm} `)));
  hits.sort((a, b) => b[1] - a[1] || b[0].split(" ").length - a[0].split(" ").length || (a[0] < b[0] ? -1 : 1));
  const out: string[] = [];
  for (const [g] of hits) {
    if (out.some((k) => k.includes(g) || g.includes(k))) continue; // one form of each habit
    out.push(g);
    if (out.length >= (o.limit ?? 3)) break;
  }
  return out;
}

/** The last sentence of a post, trimmed; only posts with some letters in them and at least two sentences have a "closer". */
function closerOf(text: string): string | null {
  const t = (text ?? "").trim();
  if (!/\p{L}/u.test(t)) return null; // an emoji, a number or nothing at all
  const parts = t.split(/(?<=[.!?…])\s+|\n+/).map((x) => x.trim()).filter((x) => /\p{L}/u.test(x));
  return parts.length >= 2 ? parts[parts.length - 1] : null;
}

/**
 * True when each of the resident's last three posts ended on a short sentence (28 characters or fewer) of its own, after at least one longer
 * one: the tacked-on punchline that becomes a tic. A post that is a single sentence has no separate closer, and posts with no letters are skipped.
 * One indexed query, six rows.
 */
export function closerHabit(db: DB, charId: string): boolean {
  const rows = db.prepare(`SELECT p.text FROM posts p LEFT JOIN communities cm ON cm.id = p.community_id WHERE p.author_id = ? AND p.kind <> 'repost' AND COALESCE(cm.is_anonymous, 0) = 0 ORDER BY p.seq DESC LIMIT 6`).all(charId) as { text: string }[];
  const withLetters = rows.filter((r) => /\p{L}/u.test(r.text ?? "")).slice(0, 3);
  if (withLetters.length < 3) return false;
  return withLetters.every((r) => {
    const c = closerOf(r.text);
    return c !== null && c.length <= 28;
  });
}

export { normalizeForDedupe };
