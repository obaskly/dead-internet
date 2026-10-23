/**
 * The news desk: pulls real headlines from public RSS feeds and relays them into the world as posts by "wire" accounts
 * (one per outlet). Each one is attributed, carries a link to the original, and is shown to residents who would plausibly
 * notice it; a few of the most interested are nudged to take a look. Everything external is treated as untrusted input.
 */
import { randomBytes } from "node:crypto";
import type { DB } from "../db";
import { activateCharacter } from "../sim/scheduler";
import { getFlag, getSettings, setFlag } from "../settings";
import { logger, type Logger } from "../util/log";
import { redact } from "../util/redact";
import { rng } from "../util/rng";
import { cleanText, oneLine } from "../util/text";
import { contentViolation, looksLikeInjection } from "../agents/integrity";
import { simNow } from "../clock";
import { insertCharacter } from "../world/characters";
import { createPost } from "../world/social";
import { communityIdBySlug } from "../seed/install";
import { CATEGORIES, CATEGORY_COMMUNITY, FEEDS, type FeedDef, type NewsCategory } from "./feeds";
import { parseFeed, type FeedItem } from "./rss";
import { affinity } from "./relevance";

export type Fetcher = (url: string) => Promise<string>;

const UA = "DeadInternet/1.0 (+https://dead-world.xyz; reads public headlines)";

/** The real network fetcher: bounded time and size, https/http only. */
export function httpFetcher(timeoutMs = 12_000, maxBytes = 2_000_000): Fetcher {
  return async (url) => {
    if (!/^https?:\/\//i.test(url)) throw new Error("only http(s) feeds are allowed");
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctl.signal, redirect: "follow", headers: { "user-agent": UA, accept: "application/rss+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const reader = res.body?.getReader();
      if (!reader) return await res.text();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          throw new Error("feed too large");
        }
        chunks.push(value);
      }
      return new TextDecoder("utf-8").decode(Buffer.concat(chunks));
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Headlines we simply don't relay: abuse, suicide, graphic violence. */
const SENSITIVE = /\b(child(?:ren)? (?:abuse|sex)|sexual(?:ly)? (?:assault|abus)|rape[ds]?|paedophil\w*|pedophil\w*|suicide|self-harm|behead\w*|decapitat\w*|tortur\w*|mutilat\w*|molest\w*|gang-?rape|porn\w*)\b/i;
const STOP = new Set("the a an and or but of to in on at for with from by is are was were be been as it its this that these those after before over into amid new says say said will would could can has have had not no yes".split(" "));
const words = (t: string) => new Set((t.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !STOP.has(w)));
function similar(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const w of x) if (y.has(w)) inter++;
  return inter / (x.size + y.size - inter);
}

export interface Eligibility {
  ok: boolean;
  why?: string;
}

/** Is this item fit to relay? (pure; tested on its own) */
export function eligible(item: FeedItem, recentTitles: string[], nowMs: number, maxAgeHours = 36): Eligibility {
  if (item.title.length < 15 || item.title.length > 220) return { ok: false, why: "title length" };
  if (item.publishedMs !== null) {
    if (nowMs - item.publishedMs > maxAgeHours * 3_600_000) return { ok: false, why: "too old" };
    if (item.publishedMs - nowMs > 6 * 3_600_000) return { ok: false, why: "dated in the future" };
  }
  const text = `${item.title} ${item.summary}`;
  if (SENSITIVE.test(text)) return { ok: false, why: "sensitive" };
  if (contentViolation(text)) return { ok: false, why: "language" };
  if (looksLikeInjection(text)) return { ok: false, why: "looks like an instruction aimed at a model" };
  if (recentTitles.some((t) => similar(t, item.title) >= 0.6)) return { ok: false, why: "same story already posted" };
  return { ok: true };
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/** One wire account per outlet (never a resident: no turns, no memories, no relationships). */
export function ensureWireAccount(db: DB, outlet: string, simTime: number): string {
  const username = `wire_${slug(outlet)}`;
  const row = db.prepare(`SELECT id FROM characters WHERE username = ? COLLATE NOCASE`).get(username) as { id: string } | undefined;
  if (row) return row.id;
  return insertCharacter(
    db,
    { username, name: outlet, kind: "wire", age: 30, occupation: "news wire", location: "", bio: `Headlines from ${outlet}, relayed automatically with a link to the original. Not a resident.`, origin: "wire", activityLevel: 0, avatarSeed: `wire:${slug(outlet)}` },
    simTime
  );
}

export interface NewsDeps {
  fetch: Fetcher;
  feeds?: FeedDef[];
  log?: Logger;
  now?: () => number;
}

export interface IngestResult {
  posted: { title: string; outlet: string; category: NewsCategory; postId: string }[];
  skipped: Record<string, number>;
  errors: string[];
  capped: boolean;
}

export function newsPostedSince(db: DB, sinceReal: number): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM news_items WHERE post_id IS NOT NULL AND fetched_real >= ?`).get(sinceReal) as { n: number }).n;
}

function postText(item: FeedItem): string {
  const head = item.title;
  const body = item.summary && !item.summary.toLowerCase().startsWith(head.toLowerCase().slice(0, 40)) ? oneLine(item.summary, 220) : "";
  return cleanText(body ? `${head}\n${body}` : head, 480);
}

/** Interested, awake, active residents who'd plausibly go and look at this headline. */
function nudgeInterested(db: DB, category: NewsCategory, eventId: string, now: number, max: number): number {
  const rows = db
    .prepare(`SELECT id, interests, hobbies, occupation, traits FROM characters WHERE kind = 'ai' AND is_dormant = 0`)
    .all() as { id: string; interests: string; hobbies: string; occupation: string; traits: string }[];
  const scored = rows
    .map((r) => {
      let traits = { openness: 0.5 } as any;
      let interests: string[] = [];
      let hobbies: string[] = [];
      try { traits = JSON.parse(r.traits); interests = JSON.parse(r.interests); hobbies = JSON.parse(r.hobbies); } catch { /* defaults */ }
      return { id: r.id, s: affinity({ interests, hobbies, occupation: r.occupation, traits }, category) + rng.range(0, 1.2) };
    })
    .sort((a, b) => b.s - a.s)
    .slice(0, max);
  let n = 0;
  for (const c of scored) if (activateCharacter(db, c.id, { reason: "a headline caught their eye", priority: 28, eventId, now }) === "scheduled") n++;
  return n;
}

/**
 * Fetch from the next category (or few) in rotation and relay at most `perRun` fresh, fit headlines. Respects the
 * daily cap. A failing feed never stops the others and never throws.
 */
export async function ingestNews(db: DB, deps: NewsDeps, o: { perRun?: number; maxNudges?: number } = {}): Promise<IngestResult> {
  const log = deps.log ?? logger("news");
  const now = (deps.now ?? Date.now)();
  const s = getSettings(db, 0);
  const result: IngestResult = { posted: [], skipped: {}, errors: [], capped: false };
  const skip = (why: string) => void (result.skipped[why] = (result.skipped[why] ?? 0) + 1);
  const perRun = Math.max(1, o.perRun ?? s["news.perRun"]);
  const room = s["news.perDay"] - newsPostedSince(db, now - 24 * 3_600_000);
  if (room <= 0) return { ...result, capped: true };
  const feeds = deps.feeds ?? FEEDS;
  const want = Math.min(perRun, room);
  const sim = simNow(db, now);
  const recentTitles = (db.prepare(`SELECT title FROM news_items WHERE post_id IS NOT NULL ORDER BY seq DESC LIMIT 80`).all() as { title: string }[]).map((r) => r.title);

  let cursor = Number(getFlag(db, "news.cursor") ?? 0) || 0;
  let tried = 0;
  for (; tried < CATEGORIES.length && result.posted.length < want; tried++) {
    const category = CATEGORIES[(cursor + tried) % CATEGORIES.length];
    const options = feeds.filter((f) => f.category === category);
    if (!options.length) continue;
    const start = (cursor + tried) % options.length;
    for (let k = 0; k < options.length; k++) {
      const feed = options[(start + k) % options.length];
      let items: FeedItem[];
      try {
        items = parseFeed(await deps.fetch(feed.url));
      } catch (e) {
        result.errors.push(`${feed.key}: ${redact(e).slice(0, 120)}`);
        continue;
      }
      if (!items.length) {
        result.errors.push(`${feed.key}: no items`);
        continue;
      }
      let done = false;
      for (const item of items) {
        const seen = db.prepare(`SELECT 1 FROM news_items WHERE feed = ? AND guid = ?`).get(feed.key, item.guid);
        if (seen) { skip("already seen"); continue; }
        const e = eligible(item, recentTitles, now);
        if (!e.ok) {
          skip(e.why ?? "ineligible");
          // remember rejects so they aren't re-evaluated every run (without a post)
          db.prepare(`INSERT OR IGNORE INTO news_items (id, feed, outlet, category, guid, title, summary, url, published_real, fetched_real) VALUES (?,?,?,?,?,?,?,?,?,?)`)
            .run(`nws_${randomBytes(5).toString("hex")}`, feed.key, feed.outlet, category, item.guid, item.title.slice(0, 220), "", item.url, item.publishedMs, now);
          continue;
        }
        try {
          const authorId = ensureWireAccount(db, feed.outlet, sim);
          const communityId = communityIdBySlug(db, CATEGORY_COMMUNITY[category]);
          const created = createPost(db, { authorId, text: postText(item), communityId, topics: [category], source: "news", simTime: sim });
          db.prepare(`INSERT INTO news_items (id, feed, outlet, category, guid, title, summary, url, published_real, fetched_real, post_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
            .run(`nws_${randomBytes(5).toString("hex")}`, feed.key, feed.outlet, category, item.guid, item.title.slice(0, 220), oneLine(item.summary, 280), item.url, item.publishedMs, now, created.postId);
          recentTitles.unshift(item.title);
          result.posted.push({ title: item.title, outlet: feed.outlet, category, postId: created.postId });
          nudgeInterested(db, category, created.eventId, now, o.maxNudges ?? 2);
          done = true;
          break;
        } catch (err) {
          result.errors.push(`${feed.key}: could not post (${redact(err).slice(0, 100)})`);
        }
      }
      if (done) break;
    }
  }
  setFlag(db, "news.cursor", String((cursor + Math.max(1, tried)) % CATEGORIES.length));
  if (result.posted.length) log.info("news relayed", { n: result.posted.length, titles: result.posted.map((p) => oneLine(p.title, 60)) });
  if (result.errors.length) log.warn("some news feeds failed", { errors: result.errors.slice(0, 4) });
  return result;
}
