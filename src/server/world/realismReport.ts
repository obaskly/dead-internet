/**
 * Operator-only realism meters: "do the residents read like real people?" Everything here is counted from the database (posts, private
 * messages, the action log) over a window of simulated time, so a change to how they behave can be judged by numbers and not by eye.
 *
 * NOT PUBLIC. It is served only by /api/admin/overview and drawn only by the operator panel. Residents only (`characters.kind = 'ai'`):
 * wire accounts and visitors are left out, except that a visitor's private messages are what the answer-rate meter measures. Posts in an
 * ANONYMOUS community are counted in every total but never attributed: the per-resident meters (self-repetition, posts per resident, the
 * Noticer's share) leave them out, so even this panel cannot tell who wrote one.
 *
 * Cost: every query is bounded by the window. The first row of the window is found by a binary search on `seq` (sim_time grows with
 * seq), then each table is read as a rowid range; the text analysis is plain JS over at most MAX_POSTS rows. The answer is kept for
 * five minutes per database (`{ fresh: true }` bypasses it, tests use that).
 */
import type { DB } from "../db";
import { DAY, HOUR, simNow } from "../clock";
import { getFlag, setFlag } from "../settings";
import { safeSlice } from "../util/text";
import { getNoticer } from "../agents/noticer";

export const WINDOW_DAYS = 7;
const MAX_POSTS = 30_000;
const MAX_WAVES = 2_000;
/** a message younger than this that has no answer yet is "pending", not "ignored" */
const PENDING_GRACE_MS = 2 * HOUR;
const CACHE_TTL_MS = 5 * 60_000;
const MIN_POSTS_FOR_REPETITION = 5;
/** the Noticer's own words: how much of the town has picked them up */
const SEAM_WORDS = /\b(seams?|the set|cues?|stages?|audience|rehearsals?|rehears(?:e|ed|ing)|backstage|scripted)\b/i;

const round = (n: number, d = 3) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : 0);
const share = (a: number, b: number) => (b > 0 ? round(a / b) : 0);
const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const nearestRank = (xs: number[], q: number): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

// ---- types --------------------------------------------------------------------------------------------------------------------------
export interface Opener { text: string; count: number; authors: number }
export interface ResidentShare { username: string; share: number; posts: number }
export interface ResidentCount { username: string; posts: number }

export interface RealismReport {
  windowDays: number;
  /** simulated time the window ends at, and the first moment it covers */
  untilSim: number;
  sinceSim: number;
  /** residents' posts and replies in the window (reposts and wire posts excluded); `anonymous` of them are in anonymous communities */
  posts: { total: number; roots: number; replies: number; anonymous: number; truncated: boolean };
  /** false when there is too little to judge anything */
  enough: boolean;
  tone: { tone: string; count: number; share: number }[];
  questionShare: number;
  roots: {
    count: number;
    noReplyShare: number;
    noReactionShare: number;
    /** direct replies per root post: none / one / two / three or more */
    replies: { "0": number; "1": number; "2": number; "3+": number };
    repliesShare: { "0": number; "1": number; "2": number; "3+": number };
  };
  /** roots of two or more sentences whose last sentence is at most `maxChars` characters (the tidy "button" line) */
  closers: { rootsWithTwoSentences: number; shortShare: number; maxChars: number };
  openers: { firstWords: Opener[]; twoWords: Opener[] };
  selfRepetition: { residents: number; median: number | null; worst: ResidentShare[]; minPosts: number };
  hours: { posts: number[]; morningShare: number; eveningShare: number; morning: string; evening: string };
  perResident: { residents: number; top: ResidentCount[]; bottom: ResidentCount[]; zeroPosters: number; ratio: number | null };
  rooms: { top: { room: string; posts: number; share: number }[]; topTwoShare: number; roomsUsed: number };
  dms: {
    /** a "wave" = a visitor's message that does not directly follow another message from the same visitor (a run counts once) */
    waves: number;
    messages: number;
    answered: number;
    unanswered: number;
    pending: number;
    answeredShare: number | null;
    delayMinutesMedian: number | null;
    delayMinutesP90: number | null;
  };
  actions: {
    total: number;
    byStatus: Record<"executed" | "rejected" | "invalid" | "skipped" | "failed", number>;
    rejectionReasons: { reason: string; count: number }[];
    replyTargetRejections: number;
    skipReasons: { reason: string; total: number; byHour: number[] }[];
    skippedByHour: number[];
    actedByHour: number[];
  };
  noticer: {
    present: boolean;
    username: string | null;
    /** share of everyone ELSE's attributable posts that use the vocabulary */
    othersUseShare: number;
    othersPostsUsing: number;
    othersAuthorsUsing: number;
    /** his share of all attributable posts */
    ownShareOfPosts: number;
    ownUseShare: number | null;
  };
}

export interface TrendRow {
  week: string;
  /** simulated ms of the last update that wrote this row */
  updatedSim: number;
  posts: number;
  playful: number;
  friction: number;
  question: number;
  noReply: number;
  noReaction: number;
  closer: number;
  selfRepMedian: number | null;
  morning: number;
  evening: number;
  ratio: number | null;
  topTwoRooms: number;
  dmAnswered: number | null;
  dmDelayMedian: number | null;
  rejected: number;
  replyTargetRejections: number;
  noticerOthers: number;
  noticerOwn: number;
}

// ---- helpers ------------------------------------------------------------------------------------------------------------------------
/** The first `seq` whose sim_time is inside the window (a rowid range for the real query). sim_time only ever grows with seq. */
function firstSeqSince(db: DB, table: "posts" | "messages" | "agent_actions", cutoffSim: number): number {
  const max = (db.prepare(`SELECT MAX(seq) AS m FROM ${table}`).get() as { m: number | null }).m;
  if (max === null) return 0;
  const probe = db.prepare(`SELECT seq, sim_time FROM ${table} WHERE seq >= ? ORDER BY seq LIMIT 1`);
  let lo = 0;
  let hi = max + 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const row = probe.get(mid) as { seq: number; sim_time: number } | undefined;
    if (!row) hi = mid;
    else if (row.sim_time >= cutoffSim) hi = mid;
    else lo = row.seq + 1;
  }
  return lo;
}

const clean = (t: string) => t.toLowerCase().replace(/[’‘]/g, "'").replace(/https?:\/\/\S+/g, " ");
/** words of a post; a handle becomes "@name" when `keepHandles`, otherwise it is dropped (a name is not a phrase) */
function words(text: string, keepHandles: boolean): string[] {
  const t = clean(text).replace(/@[a-z0-9_.-]+/g, keepHandles ? " @name " : " ");
  return t.match(/@name|[\p{L}\p{N}']+/gu) ?? [];
}

/** Sentences of a post: split after . ! ? … and on line breaks. */
export function sentencesOf(text: string): string[] {
  return text.split(/\n+|(?<=[.!?…])\s+/u).map((s) => s.trim()).filter(Boolean);
}
const length = (s: string) => [...s].length;

/** ISO 8601 week of a UTC date, e.g. "2026-W47". */
export function isoWeek(ms: number): string {
  const d = new Date(ms);
  const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const day = new Date(t).getUTCDay() || 7;
  const thursday = t + (4 - day) * DAY;
  const year = new Date(thursday).getUTCFullYear();
  const week = Math.ceil(((thursday - Date.UTC(year, 0, 1)) / DAY + 1) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** Make a reason comparable: ids, handles and numbers out, one line, bounded. */
function reasonKey(reason: string): string {
  const s = reason.replace(/\b(pst|cnv|chr|cmt|clm|pln|msg|evt|grp|com)_[a-z0-9]+/gi, "<id>").replace(/@[\w.-]+/g, "@x").replace(/"[^"]*"/g, '"…"').replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
  return safeSlice(s || "(no reason)", 90);
}

interface PostRow {
  seq: number;
  author_id: string;
  username: string;
  kind: string;
  tone: string;
  text: string;
  sim_time: number;
  reply_count: number;
  reaction_count: number;
  slug: string | null;
  anon: number;
}

const memo = new WeakMap<DB, Map<number, { at: number; v: RealismReport }>>();

export function getRealismReport(db: DB, o: { fresh?: boolean; windowDays?: number; nowReal?: number } = {}): RealismReport {
  const windowDays = Math.max(1, Math.min(60, Math.floor(o.windowDays ?? WINDOW_DAYS)));
  const nowReal = o.nowReal ?? Date.now();
  const cache = memo.get(db) ?? memo.set(db, new Map()).get(db)!;
  const hit = cache.get(windowDays);
  if (hit && !o.fresh && nowReal - hit.at < CACHE_TTL_MS) return hit.v;
  const v = compute(db, windowDays, nowReal);
  cache.set(windowDays, { at: nowReal, v });
  return v;
}

function compute(db: DB, windowDays: number, nowReal: number): RealismReport {
  const until = simNow(db, nowReal);
  const since = until - windowDays * DAY;

  // ---- posts ----------------------------------------------------------------------------------------------------------------------
  const firstPost = firstSeqSince(db, "posts", since);
  const rows = db
    .prepare(
      `SELECT p.seq, p.author_id, c.username, p.kind, p.tone, p.text, p.sim_time, p.reply_count, p.reaction_count, cm.slug, COALESCE(cm.is_anonymous, 0) AS anon
         FROM posts p JOIN characters c ON c.id = p.author_id LEFT JOIN communities cm ON cm.id = p.community_id
        WHERE p.seq >= ? AND p.sim_time >= ? AND c.kind = 'ai' AND p.kind <> 'repost' AND p.source <> 'news'
        ORDER BY p.seq LIMIT ?`
    )
    .all(firstPost, since, MAX_POSTS + 1) as PostRow[];
  const truncated = rows.length > MAX_POSTS;
  if (truncated) rows.length = MAX_POSTS;

  const roots = rows.filter((r) => r.kind === "post");
  const total = rows.length;
  const anonymous = rows.filter((r) => r.anon).length;
  // attributable = everything the per-resident meters may use
  const named = rows.filter((r) => !r.anon);

  // 1. tone and questions
  const toneCount = new Map<string, number>();
  for (const r of rows) toneCount.set(r.tone || "neutral", (toneCount.get(r.tone || "neutral") ?? 0) + 1);
  const tone = [...toneCount].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t, n]) => ({ tone: safeSlice(t, 24), count: n, share: share(n, total) }));
  const questionShare = share(rows.filter((r) => r.text.includes("?")).length, total);

  // 2. roots: replies and reactions
  const rep = { "0": 0, "1": 0, "2": 0, "3+": 0 };
  for (const r of roots) rep[r.reply_count >= 3 ? "3+" : (String(Math.max(0, r.reply_count)) as "0" | "1" | "2")]++;
  const rootsOut = {
    count: roots.length,
    noReplyShare: share(rep["0"], roots.length),
    noReactionShare: share(roots.filter((r) => r.reaction_count <= 0).length, roots.length),
    replies: rep,
    repliesShare: { "0": share(rep["0"], roots.length), "1": share(rep["1"], roots.length), "2": share(rep["2"], roots.length), "3+": share(rep["3+"], roots.length) },
  };

  // 3. closer lines
  const CLOSER_MAX = 28;
  let twoPlus = 0;
  let shortClose = 0;
  for (const r of roots) {
    const s = sentencesOf(r.text);
    if (s.length < 2) continue;
    twoPlus++;
    if (length(s[s.length - 1]) <= CLOSER_MAX) shortClose++;
  }

  // 4. openers
  const first = new Map<string, { n: number; a: Set<string> }>();
  const two = new Map<string, { n: number; a: Set<string> }>();
  const bump = (m: Map<string, { n: number; a: Set<string> }>, k: string, who: string) => {
    const e = m.get(k) ?? m.set(k, { n: 0, a: new Set() }).get(k)!;
    e.n++;
    e.a.add(who);
  };
  for (const r of rows) {
    const w = words(r.text, true);
    if (w.length >= 1) bump(first, w[0], r.author_id);
    if (w.length >= 2) bump(two, `${w[0]} ${w[1]}`, r.author_id);
  }
  const top = (m: Map<string, { n: number; a: Set<string> }>): Opener[] =>
    [...m].sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).slice(0, 10).map(([text, e]) => ({ text: safeSlice(text, 40), count: e.n, authors: e.a.size }));

  // 5. self-repetition (attributable posts only, per resident, in time order)
  const byAuthor = new Map<string, PostRow[]>();
  for (const r of named) (byAuthor.get(r.author_id) ?? byAuthor.set(r.author_id, []).get(r.author_id)!).push(r);
  const repShares: ResidentShare[] = [];
  for (const list of byAuthor.values()) {
    if (list.length < MIN_POSTS_FOR_REPETITION) continue;
    const seen = new Set<string>();
    let repeating = 0;
    for (const p of list) {
      const w = words(p.text, false);
      const grams: string[] = [];
      for (let i = 0; i + 4 <= w.length; i++) grams.push(w.slice(i, i + 4).join(" "));
      if (grams.some((g) => seen.has(g))) repeating++;
      for (const g of grams) seen.add(g);
    }
    repShares.push({ username: list[0].username, share: share(repeating, list.length), posts: list.length });
  }
  const medianRep = median(repShares.map((r) => r.share));

  // 6. hour of day
  const hourPosts = new Array<number>(24).fill(0);
  for (const r of rows) hourPosts[new Date(r.sim_time).getUTCHours()]++;
  const sumHours = (a: number, b: number) => hourPosts.slice(a, b).reduce((x, y) => x + y, 0);

  // 7. posts per resident (the whole population, so quiet and silent residents show)
  const residents = db.prepare(`SELECT id, username FROM characters WHERE kind = 'ai' AND is_dormant = 0 ORDER BY username`).all() as { id: string; username: string }[];
  const perCount = residents.map((c) => ({ username: c.username, posts: byAuthor.get(c.id)?.length ?? 0 }));
  const desc = [...perCount].sort((a, b) => b.posts - a.posts || a.username.localeCompare(b.username));
  const topFive = desc.filter((x) => x.posts > 0).slice(0, 5);
  const bottomTen = [...desc].reverse().slice(0, 10);
  const bottomMean = mean(bottomTen.map((x) => x.posts));

  // 8. rooms
  const roomCount = new Map<string, number>();
  for (const r of rows) roomCount.set(r.slug ?? "town square", (roomCount.get(r.slug ?? "town square") ?? 0) + 1);
  const rooms = [...roomCount].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  // 11. the Noticer's vocabulary
  const noticer = getNoticer(db);
  const usesWords = (p: PostRow) => SEAM_WORDS.test(p.text);
  const others = named.filter((r) => r.author_id !== noticer?.id);
  const mine = named.filter((r) => r.author_id === noticer?.id);
  const othersUsing = others.filter(usesWords);

  const dms = measureDms(db, since, nowReal);
  const actions = measureActions(db, since);

  return {
    windowDays,
    untilSim: until,
    sinceSim: since,
    posts: { total, roots: roots.length, replies: total - roots.length, anonymous, truncated },
    enough: total >= 20,
    tone,
    questionShare,
    roots: rootsOut,
    closers: { rootsWithTwoSentences: twoPlus, shortShare: share(shortClose, twoPlus), maxChars: CLOSER_MAX },
    openers: { firstWords: top(first), twoWords: top(two) },
    selfRepetition: {
      residents: repShares.length,
      median: medianRep === null ? null : round(medianRep),
      worst: [...repShares].sort((a, b) => b.share - a.share || a.username.localeCompare(b.username)).slice(0, 5),
      minPosts: MIN_POSTS_FOR_REPETITION,
    },
    hours: { posts: hourPosts, morningShare: share(sumHours(6, 12), total), eveningShare: share(sumHours(17, 23), total), morning: "06-12 UTC", evening: "17-23 UTC" },
    perResident: { residents: residents.length, top: topFive, bottom: bottomTen, zeroPosters: perCount.filter((x) => x.posts === 0).length, ratio: bottomMean > 0 ? round(mean(topFive.map((x) => x.posts)) / bottomMean, 2) : null },
    rooms: { top: rooms.slice(0, 2).map(([room, n]) => ({ room: safeSlice(room, 40), posts: n, share: share(n, total) })), topTwoShare: share(rooms.slice(0, 2).reduce((a, r) => a + r[1], 0), total), roomsUsed: rooms.length },
    dms,
    actions,
    noticer: {
      present: !!noticer,
      username: noticer?.username ?? null,
      othersUseShare: share(othersUsing.length, others.length),
      othersPostsUsing: othersUsing.length,
      othersAuthorsUsing: new Set(othersUsing.map((r) => r.author_id)).size,
      ownShareOfPosts: noticer ? share(mine.length, named.length) : 0,
      ownUseShare: noticer && mine.length ? share(mine.filter(usesWords).length, mine.length) : null,
    },
  };
}

// ---- 9. private messages from visitors -----------------------------------------------------------------------------------------------
function measureDms(db: DB, since: number, nowReal: number): RealismReport["dms"] {
  const first = firstSeqSince(db, "messages", since);
  const sent = db
    .prepare(
      `SELECT m.seq, m.conversation_id AS conv, m.sender_id AS sender, m.created_real AS at,
              CASE WHEN cv.a_id = m.sender_id THEN cv.b_id ELSE cv.a_id END AS resident
         FROM messages m JOIN characters s ON s.id = m.sender_id AND s.kind = 'human'
         JOIN conversations cv ON cv.id = m.conversation_id
         JOIN characters r ON r.id = (CASE WHEN cv.a_id = m.sender_id THEN cv.b_id ELSE cv.a_id END) AND r.kind = 'ai'
        WHERE m.seq >= ? AND m.sim_time >= ? ORDER BY m.seq LIMIT ?`
    )
    .all(first, since, MAX_WAVES * 5) as { seq: number; conv: string; sender: string; at: number; resident: string }[];
  const prev = db.prepare(`SELECT sender_id FROM messages WHERE conversation_id = ? AND seq < ? ORDER BY seq DESC LIMIT 1`);
  const answer = db.prepare(`SELECT visible_at_real AS v FROM messages WHERE conversation_id = ? AND seq > ? AND sender_id = ? ORDER BY seq LIMIT 1`);
  let waves = 0;
  let answered = 0;
  let pending = 0;
  const delays: number[] = [];
  for (const m of sent) {
    const p = prev.get(m.conv, m.seq) as { sender_id: string } | undefined;
    if (p && p.sender_id === m.sender) continue; // the same visitor's earlier message already opened this wave
    if (waves >= MAX_WAVES) break;
    waves++;
    const a = answer.get(m.conv, m.seq, m.resident) as { v: number | null } | undefined;
    if (a) {
      answered++;
      delays.push(Math.max(0, ((a.v ?? m.at) - m.at) / 60_000));
    } else if (nowReal - m.at < PENDING_GRACE_MS) pending++;
  }
  const settled = waves - pending;
  return {
    waves,
    messages: sent.length,
    answered,
    unanswered: settled - answered,
    pending,
    answeredShare: settled > 0 ? round(answered / settled) : null,
    delayMinutesMedian: delays.length ? round(median(delays)!, 1) : null,
    delayMinutesP90: delays.length ? round(nearestRank(delays, 0.9)!, 1) : null,
  };
}

// ---- 10. the action log -------------------------------------------------------------------------------------------------------------
function measureActions(db: DB, since: number): RealismReport["actions"] {
  const first = firstSeqSince(db, "agent_actions", since);
  const byStatus = { executed: 0, rejected: 0, invalid: 0, skipped: 0, failed: 0 };
  for (const r of db.prepare(`SELECT status, COUNT(*) AS n FROM agent_actions WHERE seq >= ? AND sim_time >= ? GROUP BY status`).all(first, since) as { status: keyof typeof byStatus; n: number }[]) {
    if (r.status in byStatus) byStatus[r.status] = r.n;
  }
  const rejections = new Map<string, number>();
  let replyTarget = 0;
  for (const r of db.prepare(`SELECT reason, COUNT(*) AS n FROM agent_actions WHERE seq >= ? AND sim_time >= ? AND status = 'rejected' GROUP BY reason ORDER BY n DESC LIMIT 300`).all(first, since) as { reason: string | null; n: number }[]) {
    const reason = r.reason ?? "";
    const k = reasonKey(reason);
    rejections.set(k, (rejections.get(k) ?? 0) + r.n);
    if (/reply needs a post id as target/i.test(reason)) replyTarget += r.n;
  }
  const skipped = new Map<string, number[]>();
  const skippedByHour = new Array<number>(24).fill(0);
  for (const r of db
    .prepare(`SELECT reason, (sim_time / 3600000) % 24 AS h, COUNT(*) AS n FROM agent_actions WHERE seq >= ? AND sim_time >= ? AND status = 'skipped' GROUP BY reason, h`)
    .all(first, since) as { reason: string | null; h: number; n: number }[]) {
    const k = reasonKey(r.reason ?? "");
    const hours = skipped.get(k) ?? skipped.set(k, new Array<number>(24).fill(0)).get(k)!;
    hours[r.h] += r.n;
    skippedByHour[r.h] += r.n;
  }
  const actedByHour = new Array<number>(24).fill(0);
  for (const r of db
    .prepare(`SELECT (sim_time / 3600000) % 24 AS h, COUNT(*) AS n FROM agent_actions WHERE seq >= ? AND sim_time >= ? AND status = 'executed' AND action <> 'do_nothing' GROUP BY h`)
    .all(first, since) as { h: number; n: number }[]) actedByHour[r.h] = r.n;
  return {
    total: Object.values(byStatus).reduce((a, b) => a + b, 0),
    byStatus,
    rejectionReasons: [...rejections].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8).map(([reason, count]) => ({ reason, count })),
    replyTargetRejections: replyTarget,
    skipReasons: [...skipped]
      .map(([reason, byHour]) => ({ reason, byHour, total: byHour.reduce((a, b) => a + b, 0) }))
      .sort((a, b) => b.total - a.total || a.reason.localeCompare(b.reason))
      .slice(0, 6),
    skippedByHour,
    actedByHour,
  };
}

// ---- 12. the weekly trend -----------------------------------------------------------------------------------------------------------
// One small JSON row per ISO week, kept in the control-plane flag store (settings table, key `flag.realism.week.<week>`): no migration.
const WEEK_PREFIX = "realism.week.";
const DAY_FLAG = "realism.trendDay";

export function trendRowOf(r: RealismReport, nowSim: number): TrendRow {
  const t = (name: string) => r.tone.find((x) => x.tone === name)?.share ?? 0;
  return {
    week: isoWeek(nowSim),
    updatedSim: nowSim,
    posts: r.posts.total,
    playful: t("playful"),
    friction: round(t("disagree") + t("hostile") + t("dismissive")),
    question: r.questionShare,
    noReply: r.roots.noReplyShare,
    noReaction: r.roots.noReactionShare,
    closer: r.closers.shortShare,
    selfRepMedian: r.selfRepetition.median,
    morning: r.hours.morningShare,
    evening: r.hours.eveningShare,
    ratio: r.perResident.ratio,
    topTwoRooms: r.rooms.topTwoShare,
    dmAnswered: r.dms.answeredShare,
    dmDelayMedian: r.dms.delayMinutesMedian,
    rejected: share(r.actions.byStatus.rejected, r.actions.total),
    replyTargetRejections: r.actions.replyTargetRejections,
    noticerOthers: r.noticer.othersUseShare,
    noticerOwn: r.noticer.ownShareOfPosts,
  };
}

/**
 * Store this week's headline numbers (the worker's slow tick calls it; it does real work at most once per simulated day). The row for the
 * current ISO week is overwritten by each later day's figures, so a week's row ends up holding its last day's trailing-7-day numbers.
 * Returns whether a row was written. An empty world writes nothing.
 */
export function recordRealismTrend(db: DB, nowSim: number, o: { force?: boolean; nowReal?: number } = {}): boolean {
  const day = String(Math.floor(nowSim / DAY));
  if (!o.force && getFlag(db, DAY_FLAG) === day) return false;
  const report = getRealismReport(db, { fresh: true, nowReal: o.nowReal });
  if (report.posts.total === 0) return false;
  const row = trendRowOf(report, nowSim);
  setFlag(db, `${WEEK_PREFIX}${row.week}`, JSON.stringify(row));
  setFlag(db, DAY_FLAG, day);
  return true;
}

/** The last `weeks` stored rows, newest first. */
export function realismTrend(db: DB, weeks = 12): TrendRow[] {
  const rows = db.prepare(`SELECT value FROM settings WHERE key LIKE ? ORDER BY key DESC LIMIT ?`).all(`flag.${WEEK_PREFIX}%`, Math.max(1, Math.min(52, weeks))) as { value: string }[];
  const out: TrendRow[] = [];
  for (const r of rows) {
    try {
      const row = JSON.parse(JSON.parse(r.value) as string) as TrendRow;
      if (row && typeof row.week === "string") out.push(row);
    } catch { /* a row somebody hand-edited: skip it */ }
  }
  return out;
}

export type RealismOverview = RealismReport & { trend: TrendRow[] };
/** What /api/admin/overview serves under `realismReport`. */
export function getRealismOverview(db: DB, o: { fresh?: boolean } = {}): RealismOverview {
  return { ...getRealismReport(db, o), trend: realismTrend(db, 12) };
}
