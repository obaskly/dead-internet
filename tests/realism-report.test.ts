import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const fs = require("node:fs") as typeof import("node:fs");
  const os = require("node:os") as typeof import("node:os");
  const path = require("node:path") as typeof import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "di-realism-report-"));
  process.env.DATA_DIR = dir;
  process.env.ADMIN_TOKEN = "test-operator-token-0123456789";
  process.env.SESSION_SECRET = "test-session-secret-0123456789abcdef";
  return { dir };
});

import type { DB } from "@/server/db";
import { getDb } from "@/server/db";
import { seedWorld } from "@/server/seed/world";
import { DAY, HOUR, simNow } from "@/server/clock";
import { setRng, seededRng } from "@/server/util/rng";
import { getFlag } from "@/server/settings";
import { getPublicStatus } from "@/server/queries/world";
import { getRealismOverview, getRealismReport, isoWeek, realismTrend, recordRealismTrend, sentencesOf, type RealismReport } from "@/server/world/realismReport";
import { blankDb, seededDb } from "./helpers";

import * as status from "@/app/api/status/route";
import * as adminLogin from "@/app/api/admin/login/route";
import * as adminOverview from "@/app/api/admin/overview/route";

// ---- fixtures -------------------------------------------------------------------------------------------------------------------------
let n = 0;
const NOW = () => Date.now();

function wipe(db: DB) {
  db.exec(`DELETE FROM messages; DELETE FROM conversations; DELETE FROM agent_actions; DELETE FROM posts;`);
  db.prepare(`DELETE FROM settings WHERE key LIKE 'flag.realism.%'`).run();
}
const residents = (db: DB) => db.prepare(`SELECT id, username FROM characters WHERE kind = 'ai' ORDER BY username`).all() as { id: string; username: string }[];
/** midnight UTC of yesterday (sim time): every fixture time sits inside the 7-day window whatever hour the test runs at */
const yesterday = (db: DB) => Math.floor(simNow(db, NOW()) / DAY) * DAY - DAY;

interface P { by: string; text: string; h?: number; kind?: "post" | "reply" | "repost"; tone?: string; replies?: number; reactions?: number; room?: string; source?: string; at?: number }
function addPost(db: DB, base: number, p: P) {
  const id = `pst_t${++n}`;
  const room = p.room ? (db.prepare(`SELECT id FROM communities WHERE slug = ?`).get(p.room) as { id: string } | undefined)?.id ?? null : null;
  db.prepare(
    `INSERT INTO posts (id, author_id, community_id, kind, text, tone, source, sim_time, created_real, reply_count, reaction_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, p.by, room, p.kind ?? "post", p.text, p.tone ?? "neutral", p.source ?? "agent", p.at ?? base + (p.h ?? 12) * HOUR + n, NOW(), p.replies ?? 0, p.reactions ?? 0);
  return id;
}
function addRoom(db: DB, slug: string, anonymous = false) {
  db.prepare(`INSERT INTO communities (id, slug, name, description, is_anonymous, created_sim) VALUES (?, ?, ?, 'x', ?, 0)`).run(`com_t_${slug}`, slug, slug, anonymous ? 1 : 0);
}
function addVisitor(db: DB, username: string) {
  const id = `chr_t_${username}`;
  db.prepare(`INSERT INTO characters (id, username, name, kind, age, occupation, created_sim, created_real) VALUES (?, ?, ?, 'human', 30, 'visitor', 0, ?)`).run(id, username, username, NOW());
  return id;
}
function addMessage(db: DB, conv: string, sender: string, o: { simAt: number; realAt: number; visibleAt?: number }) {
  db.prepare(`INSERT INTO messages (id, conversation_id, sender_id, text, sim_time, created_real, visible_at_real) VALUES (?, ?, ?, 'hi', ?, ?, ?)`).run(`msg_t${++n}`, conv, sender, o.simAt, o.realAt, o.visibleAt ?? o.realAt);
}
function addConversation(db: DB, a: string, b: string) {
  const [x, y] = a < b ? [a, b] : [b, a];
  const id = `cnv_t${++n}`;
  db.prepare(`INSERT INTO conversations (id, a_id, b_id, created_sim) VALUES (?, ?, ?, 0)`).run(id, x, y);
  return id;
}
function addAction(db: DB, charId: string, status: string, o: { action?: string; reason?: string; simAt: number }) {
  db.prepare(`INSERT INTO agent_actions (id, char_id, action, status, reason, sim_time, created_real) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(`act_t${++n}`, charId, o.action ?? "post", status, o.reason ?? "", o.simAt, NOW());
}
const report = (db: DB, o: { windowDays?: number } = {}): RealismReport => getRealismReport(db, { fresh: true, nowReal: NOW(), ...o });

/** every number anywhere in the object is finite (JSON.stringify would silently turn NaN/Infinity into null) */
function allFinite(v: unknown, path = "$"): string[] {
  if (typeof v === "number") return Number.isFinite(v) ? [] : [path];
  if (Array.isArray(v)) return v.flatMap((x, i) => allFinite(x, `${path}[${i}]`));
  if (v && typeof v === "object") return Object.entries(v).flatMap(([k, x]) => allFinite(x, `${path}.${k}`));
  return [];
}

// ---- tests ----------------------------------------------------------------------------------------------------------------------------
describe("realism report: edge cases", () => {
  let db: DB;
  beforeEach(() => { db = blankDb(); wipe(db); });

  it("an empty world gives zeros and nulls, never NaN or a division by zero", () => {
    const r = report(db);
    expect(allFinite(r)).toEqual([]);
    expect(r.enough).toBe(false);
    expect(r.posts).toMatchObject({ total: 0, roots: 0, replies: 0, anonymous: 0, truncated: false });
    expect(r.tone).toEqual([]);
    expect(r.questionShare).toBe(0);
    expect(r.roots).toMatchObject({ count: 0, noReplyShare: 0, noReactionShare: 0 });
    expect(r.closers.shortShare).toBe(0);
    expect(r.openers).toEqual({ firstWords: [], twoWords: [] });
    expect(r.selfRepetition).toMatchObject({ residents: 0, median: null, worst: [] });
    expect(r.hours.posts).toEqual(new Array(24).fill(0));
    expect(r.perResident.ratio).toBeNull();
    expect(r.perResident.zeroPosters).toBe(r.perResident.residents);
    expect(r.rooms).toMatchObject({ top: [], topTwoShare: 0 });
    expect(r.dms).toMatchObject({ waves: 0, answeredShare: null, delayMinutesMedian: null, delayMinutesP90: null });
    expect(r.actions.total).toBe(0);
    expect(r.noticer).toMatchObject({ present: false, username: null, othersUseShare: 0, ownShareOfPosts: 0, ownUseShare: null });
    expect(realismTrend(db)).toEqual([]);
  });

  it("an empty world writes no trend row and the overview still builds", () => {
    expect(recordRealismTrend(db, simNow(db, NOW()), { nowReal: NOW() })).toBe(false);
    expect(getRealismOverview(db, { fresh: true }).trend).toEqual([]);
  });

  it("a single resident posting is counted and ranked, without crashing on the rest", () => {
    const [a] = residents(db);
    const base = yesterday(db);
    addPost(db, base, { by: a.id, text: "Only me here today.", h: 9 });
    const r = report(db);
    expect(allFinite(r)).toEqual([]);
    expect(r.posts.total).toBe(1);
    expect(r.perResident.top[0]).toEqual({ username: a.username, posts: 1 });
    expect(r.perResident.ratio).toBeNull(); // the quietest ten posted nothing
    expect(r.selfRepetition.residents).toBe(0); // one post is nothing to compare
  });

  it("emoji-only posts count as posts but make no openers and no phrases", () => {
    const [a] = residents(db);
    const base = yesterday(db);
    for (let i = 0; i < 6; i++) addPost(db, base, { by: a.id, text: "😀😀😀 🎉", h: 8 + i });
    const r = report(db);
    expect(allFinite(r)).toEqual([]);
    expect(r.posts.total).toBe(6);
    expect(r.openers.firstWords).toEqual([]);
    expect(r.openers.twoWords).toEqual([]);
    expect(r.selfRepetition.worst[0]).toMatchObject({ username: a.username, share: 0 });
    expect(r.closers.rootsWithTwoSentences).toBe(0);
  });

  it("a resident with fewer than 5 posts is left out of self-repetition even when every post repeats", () => {
    const [a] = residents(db);
    const base = yesterday(db);
    for (let i = 0; i < 4; i++) addPost(db, base, { by: a.id, text: "Coffee is gone again today.", h: 8 + i });
    const r = report(db);
    expect(r.selfRepetition.residents).toBe(0);
    expect(r.selfRepetition.worst).toEqual([]);
    expect(r.selfRepetition.median).toBeNull();
    addPost(db, base, { by: a.id, text: "Coffee is gone again today.", h: 14 });
    const r5 = report(db);
    expect(r5.selfRepetition.residents).toBe(1);
    expect(r5.selfRepetition.worst[0]).toMatchObject({ username: a.username, share: 0.8, posts: 5 }); // posts 2..5 repeat post 1
  });

  it("reposts, wire posts, visitors and dormant residents are not counted as residents' writing", () => {
    const [a, b] = residents(db);
    const v = addVisitor(db, "visitor_x");
    const base = yesterday(db);
    addPost(db, base, { by: a.id, text: "A real post here.", h: 9 });
    addPost(db, base, { by: a.id, text: "A repost row.", kind: "repost", h: 9 });
    addPost(db, base, { by: a.id, text: "Headline from the wire.", source: "news", h: 9 });
    addPost(db, base, { by: v, text: "A visitor writes this.", source: "user", h: 9 });
    db.prepare(`UPDATE characters SET is_dormant = 1 WHERE id = ?`).run(b.id);
    const r = report(db);
    expect(r.posts.total).toBe(1);
    expect(r.perResident.residents).toBe(residents(db).length - 1);
    expect(r.perResident.bottom.map((x) => x.username)).not.toContain(b.username);
  });

  it("posts older than the window are ignored", () => {
    const [a] = residents(db);
    const now = simNow(db, NOW());
    addPost(db, 0, { by: a.id, text: "Ancient history.", at: now - 20 * DAY });
    addPost(db, 0, { by: a.id, text: "Last week-ish.", at: now - 6 * DAY });
    addPost(db, 0, { by: a.id, text: "Today.", at: now - HOUR });
    expect(report(db).posts.total).toBe(2);
    expect(report(db, { windowDays: 30 }).posts.total).toBe(3);
    expect(report(db, { windowDays: 1 }).posts.total).toBe(1);
  });

  it("the cache keeps one answer per database for a while, and fresh bypasses it", () => {
    const [a] = residents(db);
    const base = yesterday(db);
    addPost(db, base, { by: a.id, text: "First one.", h: 9 });
    const first = getRealismReport(db, { fresh: true, nowReal: NOW() });
    addPost(db, base, { by: a.id, text: "Second one.", h: 10 });
    expect(getRealismReport(db, { nowReal: NOW() })).toBe(first);
    expect(getRealismReport(db, { nowReal: NOW() }).posts.total).toBe(1);
    expect(getRealismReport(db, { fresh: true, nowReal: NOW() }).posts.total).toBe(2);
    // a different database never sees another one's cache, even though both are called ":memory:"
    const other = blankDb();
    wipe(other);
    expect(getRealismReport(other, { nowReal: NOW() }).posts.total).toBe(0);
    // and an old answer expires
    expect(getRealismReport(db, { nowReal: NOW() + 10 * 60_000 }).posts.total).toBe(2);
  });

  it("answers the same on a world with years of history behind the window", () => {
    const s = seededDb();
    const r = getRealismReport(s, { fresh: true, nowReal: NOW() });
    expect(allFinite(r)).toEqual([]);
    expect(r.posts.total).toBeGreaterThanOrEqual(0);
  });
});

describe("realism report: known answers", () => {
  let db: DB;
  let a: { id: string; username: string };
  let b: { id: string; username: string };
  let r: RealismReport;
  beforeAll(() => {
    db = blankDb();
    wipe(db);
    [a, b] = residents(db);
    addRoom(db, "night-owls");
    addRoom(db, "fog-club");
    const base = yesterday(db);
    // A: five posts; B: a reply and a root
    addPost(db, base, { by: a.id, text: "Coffee is gone. Again.", h: 7, tone: "playful", replies: 0, reactions: 0 });
    addPost(db, base, { by: a.id, text: "Who left the lights on at the pier?", h: 8, replies: 2, reactions: 1, room: "night-owls" });
    addPost(db, base, { by: a.id, text: "Coffee is gone. Again.", h: 7, tone: "playful", replies: 0, reactions: 0 });
    addPost(db, base, { by: a.id, text: "The harbour was quiet this morning and the gulls were loud. I walked home slowly along the water.", h: 18, replies: 3 });
    addPost(db, base, { by: a.id, text: "Anyone seen my umbrella around here?", h: 19, replies: 5, room: "night-owls" });
    addPost(db, base, { by: b.id, text: "Same here, honestly.", h: 7, kind: "reply", tone: "supportive" });
    addPost(db, base, { by: b.id, text: "Fog again today.", h: 12, room: "fog-club" });
    r = report(db);
  });

  it("counts roots, replies and finite numbers", () => {
    expect(allFinite(r)).toEqual([]);
    expect(r.posts).toMatchObject({ total: 7, roots: 6, replies: 1, anonymous: 0 });
  });
  it("tone spread and the question share", () => {
    expect(r.tone).toEqual([
      { tone: "neutral", count: 4, share: 0.571 },
      { tone: "playful", count: 2, share: 0.286 },
      { tone: "supportive", count: 1, share: 0.143 },
    ]);
    expect(r.questionShare).toBe(0.286); // 2 of 7
  });
  it("root posts: no reply, no reaction, replies per root", () => {
    expect(r.roots.count).toBe(6);
    expect(r.roots.replies).toEqual({ "0": 3, "1": 0, "2": 1, "3+": 2 });
    expect(r.roots.noReplyShare).toBe(0.5);
    expect(r.roots.noReactionShare).toBe(0.833); // only one root drew a reaction
  });
  it("closer lines: roots with 2+ sentences ending on a short line", () => {
    expect(r.closers).toEqual({ rootsWithTwoSentences: 3, shortShare: 0.667, maxChars: 28 });
  });
  it("openers: first words and two-word openers with distinct authors", () => {
    expect(r.openers.firstWords[0]).toEqual({ text: "coffee", count: 2, authors: 1 });
    expect(r.openers.firstWords.slice(1).map((o) => o.text)).toEqual(["anyone", "fog", "same", "the", "who"]);
    expect(r.openers.twoWords[0]).toEqual({ text: "coffee is", count: 2, authors: 1 });
  });
  it("self-repetition: the median and the worst, residents with 5+ posts only", () => {
    expect(r.selfRepetition).toMatchObject({ residents: 1, median: 0.2, minPosts: 5 });
    expect(r.selfRepetition.worst).toEqual([{ username: a.username, share: 0.2, posts: 5 }]);
  });
  it("posts by UTC hour and the morning and evening shares", () => {
    expect(r.hours.posts[7]).toBe(3);
    expect(r.hours.posts[8]).toBe(1);
    expect(r.hours.posts[12]).toBe(1);
    expect(r.hours.posts[18]).toBe(1);
    expect(r.hours.posts[19]).toBe(1);
    expect(r.hours.posts.reduce((x, y) => x + y, 0)).toBe(7);
    expect(r.hours.morningShare).toBe(0.571); // 06-12: 7, 8 (noon is outside)
    expect(r.hours.eveningShare).toBe(0.286); // 17-23
  });
  it("posts per resident: top 5 with the busiest first, the whole town counted", () => {
    expect(r.perResident.top[0]).toEqual({ username: a.username, posts: 5 });
    expect(r.perResident.top[1]).toEqual({ username: b.username, posts: 2 });
    expect(r.perResident.zeroPosters).toBe(r.perResident.residents - 2);
    expect(r.perResident.bottom).toHaveLength(10);
    expect(r.perResident.ratio).toBeNull(); // the quietest ten posted nothing: no ratio rather than infinity
  });
  it("rooms: the share held by the two busiest", () => {
    expect(r.rooms.top).toEqual([
      { room: "town square", posts: 4, share: 0.571 },
      { room: "night-owls", posts: 2, share: 0.286 },
    ]);
    expect(r.rooms.topTwoShare).toBe(0.857);
    expect(r.rooms.roomsUsed).toBe(3);
  });

  it("the busy-to-quiet ratio when everyone posts", () => {
    const d = blankDb();
    wipe(d);
    const base = yesterday(d);
    residents(d).forEach((c, i) => { for (let k = 0; k < (i < 5 ? 4 : 1); k++) addPost(d, base, { by: c.id, text: `Post number ${i} and ${k}.`, h: 8 + (k % 8) }); });
    const x = report(d);
    expect(x.perResident.zeroPosters).toBe(0);
    expect(x.perResident.ratio).toBe(4);
  });

  it("an anonymous room counts in the totals but never in anything per resident", () => {
    const d = blankDb();
    wipe(d);
    const [c, e] = residents(d);
    addRoom(d, "anon-test-room", true);
    const base = yesterday(d);
    for (let i = 0; i < 6; i++) addPost(d, base, { by: c.id, text: "I sneak the same secret line every time.", h: 8 + i, room: "anon-test-room" });
    addPost(d, base, { by: e.id, text: "A normal post in the square.", h: 9 });
    const x = report(d);
    expect(x.posts).toMatchObject({ total: 7, anonymous: 6 });
    expect(x.selfRepetition.residents).toBe(0);
    expect(x.perResident.top.find((t) => t.username === c.username)?.posts ?? 0).toBe(0);
    expect(x.hours.posts.reduce((p, q) => p + q, 0)).toBe(7);
    expect(JSON.stringify(x)).not.toContain(c.username);
    expect(x.rooms.top.map((t) => t.room)).toContain("anon-test-room"); // the room's size is a count, not a person
  });

  it("visitor messages: waves, answered share, median and p90 delay, pending ones left out", () => {
    const d = blankDb();
    wipe(d);
    const [r1, r2, r3, r4] = residents(d);
    const v = addVisitor(d, "visitor_dm");
    const simNowMs = simNow(d, NOW());
    const real = NOW();
    const at = (minsAgo: number) => ({ simAt: simNowMs - minsAgo * 60_000, realAt: real - minsAgo * 60_000 });
    // 1: two messages in a row (one wave), answered 12 minutes after the first
    const c1 = addConversation(d, v, r1.id);
    addMessage(d, c1, v, at(300));
    addMessage(d, c1, v, at(299));
    addMessage(d, c1, r1.id, { ...at(288), visibleAt: real - 288 * 60_000 });
    // 2: never answered, old enough to count
    const c2 = addConversation(d, v, r2.id);
    addMessage(d, c2, v, at(280));
    // 3: unanswered but only 10 minutes old: pending, not ignored
    const c3 = addConversation(d, v, r3.id);
    addMessage(d, c3, v, at(10));
    // 4: answered after 60 minutes
    const c4 = addConversation(d, v, r4.id);
    addMessage(d, c4, v, at(200));
    addMessage(d, c4, r4.id, { ...at(140), visibleAt: real - 140 * 60_000 });
    const x = report(d);
    expect(x.dms).toMatchObject({ waves: 4, messages: 5, answered: 2, unanswered: 1, pending: 1, answeredShare: 0.667, delayMinutesMedian: 36, delayMinutesP90: 60 });
  });

  it("the action log: status counts, normalised rejection reasons, the reply-target count, skips by hour", () => {
    const d = blankDb();
    wipe(d);
    const [c] = residents(d);
    const base = yesterday(d);
    const t = (h: number) => base + h * HOUR + 5;
    for (let i = 0; i < 3; i++) addAction(d, c.id, "executed", { simAt: t(9 + i) });
    addAction(d, c.id, "executed", { action: "do_nothing", simAt: t(12) });
    addAction(d, c.id, "rejected", { action: "reply", reason: "reply needs a post id as target", simAt: t(10) });
    addAction(d, c.id, "rejected", { action: "reply", reason: "reply needs a post id as target", simAt: t(11) });
    addAction(d, c.id, "rejected", { action: "post", reason: "daily posting cap reached (14)", simAt: t(15) });
    addAction(d, c.id, "rejected", { action: "post", reason: "daily posting cap reached (12)", simAt: t(16) });
    addAction(d, c.id, "skipped", { action: "none", reason: "asleep", simAt: t(3) });
    addAction(d, c.id, "skipped", { action: "none", reason: "asleep", simAt: t(3) + 1000 });
    addAction(d, c.id, "skipped", { action: "none", reason: "asleep", simAt: t(4) });
    addAction(d, c.id, "skipped", { action: "none", reason: "quiet feed", simAt: t(14) });
    const x = report(d).actions;
    expect(x.byStatus).toEqual({ executed: 4, rejected: 4, invalid: 0, skipped: 4, failed: 0 });
    expect(x.total).toBe(12);
    expect(x.replyTargetRejections).toBe(2);
    expect(x.rejectionReasons).toEqual([
      { reason: "daily posting cap reached (#)", count: 2 },
      { reason: "reply needs a post id as target", count: 2 },
    ]);
    expect(x.skipReasons.map((s) => [s.reason, s.total])).toEqual([["asleep", 3], ["quiet feed", 1]]);
    expect(x.skipReasons[0].byHour[3]).toBe(2);
    expect(x.skipReasons[0].byHour[4]).toBe(1);
    expect(x.skipReasons[1].byHour[14]).toBe(1);
    expect(x.skippedByHour[3]).toBe(2);
    expect(x.actedByHour[9]).toBe(1); // do_nothing is not an act
    expect(x.actedByHour[12]).toBe(0);
  });

  it("the Noticer's vocabulary: how far it has spread beyond him, and his own share", () => {
    const d = blankDb();
    wipe(d);
    const [nz, x1, y1] = residents(d);
    d.prepare(`UPDATE characters SET identity = json_set(COALESCE(identity, '{}'), '$.wild.kind', 'noticer') WHERE id = ?`).run(nz.id);
    const base = yesterday(d);
    addPost(d, base, { by: nz.id, text: "Look for the seam, friend.", h: 8 });
    addPost(d, base, { by: nz.id, text: "Lovely day.", h: 9 });
    addPost(d, base, { by: x1.id, text: "Funny, it felt like a rehearsal today.", h: 10 });
    addPost(d, base, { by: y1.id, text: "Bread was good.", h: 11 });
    const x = report(d).noticer;
    expect(x).toMatchObject({ present: true, username: nz.username, othersUseShare: 0.5, othersPostsUsing: 1, othersAuthorsUsing: 1, ownShareOfPosts: 0.5, ownUseShare: 0.5 });
  });
});

describe("realism report: helpers", () => {
  it("splits sentences after . ! ? and on line breaks", () => {
    expect(sentencesOf("One. Two! Three?\nFour")).toEqual(["One.", "Two!", "Three?", "Four"]);
    expect(sentencesOf("No stop")).toEqual(["No stop"]);
    expect(sentencesOf("")).toEqual([]);
  });
  it("ISO weeks, including the year boundaries", () => {
    expect(isoWeek(Date.UTC(2026, 10, 15))).toBe("2026-W46"); // a Sunday
    expect(isoWeek(Date.UTC(2026, 10, 16))).toBe("2026-W47"); // the Monday after
    expect(isoWeek(Date.UTC(2026, 0, 1))).toBe("2026-W01");
    expect(isoWeek(Date.UTC(2027, 0, 1))).toBe("2026-W53");
    expect(isoWeek(Date.UTC(2024, 11, 30))).toBe("2025-W01");
  });
});

describe("realism report: weekly trend", () => {
  let db: DB;
  beforeEach(() => {
    db = blankDb();
    wipe(db);
    const [a] = residents(db);
    const base = yesterday(db);
    for (let i = 0; i < 6; i++) addPost(db, base, { by: a.id, text: `Trend post ${i} here.`, h: 8 + i });
  });

  it("writes one row per ISO week and starts a new row when the week rolls over", () => {
    const sun = Date.UTC(2026, 10, 15, 12);
    const mon = Date.UTC(2026, 10, 16, 12);
    expect(recordRealismTrend(db, sun, { nowReal: NOW() })).toBe(true);
    expect(realismTrend(db).map((t) => t.week)).toEqual(["2026-W46"]);
    expect(recordRealismTrend(db, mon, { nowReal: NOW() })).toBe(true);
    expect(realismTrend(db).map((t) => t.week)).toEqual(["2026-W47", "2026-W46"]); // newest first
  });

  it("does real work once per day, and a forced rerun updates the row instead of adding one", () => {
    const day = Date.UTC(2026, 10, 17, 9);
    expect(recordRealismTrend(db, day, { nowReal: NOW() })).toBe(true);
    expect(recordRealismTrend(db, day + 3 * HOUR, { nowReal: NOW() })).toBe(false); // same day: nothing
    expect(realismTrend(db)).toHaveLength(1);
    const [a] = residents(db);
    addPost(db, yesterday(db), { by: a.id, text: "One more.", h: 20 });
    expect(recordRealismTrend(db, day + 3 * HOUR, { nowReal: NOW(), force: true })).toBe(true);
    const rows = realismTrend(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].posts).toBe(7);
    expect(rows[0].updatedSim).toBe(day + 3 * HOUR);
    // the next day in the same week overwrites the same row
    expect(recordRealismTrend(db, day + DAY, { nowReal: NOW() })).toBe(true);
    expect(realismTrend(db)).toHaveLength(1);
  });

  it("keeps only the newest rows when asked, and skips a damaged one", () => {
    for (let w = 0; w < 14; w++) recordRealismTrend(db, Date.UTC(2026, 5, 1, 12) + w * 7 * DAY, { nowReal: NOW(), force: true });
    expect(realismTrend(db, 12)).toHaveLength(12);
    expect(getRealismOverview(db, { fresh: true }).trend).toHaveLength(12);
    db.prepare(`UPDATE settings SET value = '"not json"' WHERE key = (SELECT MAX(key) FROM settings WHERE key LIKE 'flag.realism.week.%')`).run();
    expect(realismTrend(db, 12)).toHaveLength(11);
  });

  it("needs no migration: it lives in the settings flag store", () => {
    recordRealismTrend(db, Date.UTC(2026, 10, 17, 9), { nowReal: NOW() });
    expect(getFlag(db, "realism.week.2026-W47")).toContain("\"week\":\"2026-W47\"");
    expect(db.prepare(`SELECT COUNT(*) AS n FROM _migrations`).get()).toBeTruthy();
  });
});

// ---- hours: the clock may be faked (FAKE_UTC_HOUR=3.5 / 14.5 / 23.5) -------------------------------------------------------------------------
describe("realism report at any hour of the day", () => {
  it("reads the UTC hour of each post's own time, whatever time the clock says", () => {
    const db = blankDb();
    wipe(db);
    const [a] = residents(db);
    const base = yesterday(db);
    for (const h of [0, 5, 6, 11, 12, 16, 17, 22, 23]) addPost(db, base, { by: a.id, text: `At hour ${h} ok.`, h });
    const r = report(db);
    expect(r.hours.posts.filter((x) => x === 1)).toHaveLength(9);
    expect(r.hours.morningShare).toBe(0.222); // 6, 11
    expect(r.hours.eveningShare).toBe(0.222); // 17, 22
    expect(allFinite(r)).toEqual([]);
  });
});

// ---- not public ---------------------------------------------------------------------------------------------------------------------------
const MY_KEYS = ["realismReport", "selfRepetition", "perResident", "closers", "replyTargetRejections", "skipReasons", "othersUseShare", "dmDelayMedian", "noticerOthers", "rejectionReasons", "zeroPosters"];

describe("realism report is operator-only", () => {
  beforeAll(() => {
    setRng(seededRng(5));
    seedWorld(getDb(), { now: Date.now(), prehistory: true });
    setRng(null);
  });
  const get = async (h: (req: Request) => Promise<Response> | Response, url: string, cookie?: string) => {
    const res = await h(new Request(`http://localhost:3000${url}`, { headers: { host: "localhost:3000", "x-forwarded-for": `10.9.${++n % 250}.1`, ...(cookie ? { cookie } : {}) } }));
    const text = await res.text();
    let data: any = null;
    try { data = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, text, data };
  };
  const operator = async () => {
    const res = await adminLogin.POST(new Request("http://localhost:3000/api/admin/login", { method: "POST", headers: { host: "localhost:3000", origin: "http://localhost:3000", "content-type": "application/json", "x-forwarded-for": `10.8.${++n % 250}.1` }, body: JSON.stringify({ token: process.env.ADMIN_TOKEN }) }));
    expect(res.status).toBe(200);
    return res.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("di_admin="))!;
  };

  it("the public status object has none of its keys or numbers", () => {
    const text = JSON.stringify(getPublicStatus(getDb()));
    for (const k of MY_KEYS) expect(text).not.toContain(`"${k}"`);
  });

  it("GET /api/status has none of it", async () => {
    const r = await get(status.GET, "/api/status");
    expect(r.status).toBe(200);
    for (const k of MY_KEYS) expect(r.text).not.toContain(k);
  });

  it("GET /api/admin/overview without an operator session returns nothing of it", async () => {
    const r = await get(adminOverview.GET, "/api/admin/overview");
    expect([401, 403, 404]).toContain(r.status);
    for (const k of MY_KEYS) expect(r.text).not.toContain(k);
    const forged = await get(adminOverview.GET, "/api/admin/overview", "di_admin=0.deadbeef");
    expect([401, 403, 404]).toContain(forged.status);
    for (const k of MY_KEYS) expect(forged.text).not.toContain(k);
  });

  it("the operator does get it, under one new key", async () => {
    const r = await get(adminOverview.GET, "/api/admin/overview", await operator());
    expect(r.status, r.text.slice(0, 200)).toBe(200);
    const rr = r.data.realismReport;
    expect(rr).toMatchObject({ windowDays: 7, enough: expect.any(Boolean), posts: expect.any(Object), dms: expect.any(Object), actions: expect.any(Object), noticer: expect.any(Object), trend: expect.any(Array) });
    expect(allFinite(rr)).toEqual([]);
    // the older panel is untouched
    expect(r.data.status.realism).toMatchObject({ windowHours: expect.any(Number) });
  });
});
