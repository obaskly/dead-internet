import type { DB } from "../db";
import { DAY, simNow } from "../clock";
import { oneLine } from "../util/text";
import { heatOf } from "./timeline";
import { plantedByOf, retellings, type PlantedBy } from "../world/rumours";

/**
 * The Dead Internet Report: one month of the town in numbers (most-hated resident, longest grudge, most-spread rumour, friendships that
 * died). Every figure is counted from the public record (posts, public replies and their tone, claims); no model is involved, and nothing
 * private (messages, anonymous communities, anyone's private feelings) is read. Visitors are never named in the hostile statistics.
 */
export interface ReportPerson {
  username: string;
  name: string;
  avatarSeed: string;
}
export interface Report {
  month: string;
  label: string;
  /** the month isn't over yet */
  partial: boolean;
  months: string[];
  totals: { posts: number; replies: number; people: number; newVisitors: number; rumoursPlanted: number; clashes: number };
  mostHated: (ReportPerson & { clashes: number; haters: number; worst: { text: string; by: string; postId: string | null } | null })[];
  grudge: { a: ReportPerson; b: ReportPerson; days: number; clashes: number; ongoing: boolean; quote: { text: string; by: string; postId: string | null } | null } | null;
  died: { a: ReportPerson; b: ReportPerson; kindWords: number; diedSim: number; lastKind: { text: string; by: string } | null; turned: { text: string; by: string } | null }[];
  rumour: { id: string; text: string; status: string; spread: number; heard: number; planted: boolean; plantedBy: PlantedBy | null } | null;
  mostRepliedPost: { id: string; text: string; replies: number; author: ReportPerson | null } | null;
  busiestHour: { hour: number; posts: number } | null;
  mostActive: (ReportPerson & { posts: number }) | null;
  /** whether the month has anything in it worth printing */
  hasContent: boolean;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const pad = (n: number) => String(n).padStart(2, "0");
export const monthKey = (ms: number) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`; };
export const parseMonth = (m: string): { start: number; next: number; label: string } | null => {
  const x = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(m);
  if (!x) return null;
  const y = Number(x[1]);
  const mo = Number(x[2]) - 1;
  if (y < 2000 || y > 2200) return null;
  return { start: Date.UTC(y, mo, 1), next: Date.UTC(y, mo + 1, 1), label: `${MONTHS[mo]} ${y}` };
};

/** The page and its share image both ask for the same month within seconds of each other: keep the answer for a minute. */
const memo = new WeakMap<DB, Map<string, { at: number; v: Report }>>();
const TTL_MS = 60_000;

export function getReport(db: DB, month?: string | null, o: { fresh?: boolean } = {}): Report | null {
  const nowSim = simNow(db);
  const key = month || monthKey(nowSim);
  const m = parseMonth(key);
  if (!m) return null;
  // only months that can have a history: from the month of the very first post to this one. (Each distinct month is a scan of the ledger,
  // so "any year from 2000 to 2200" would be a free way to make the server work.)
  const firstEver = (db.prepare(`SELECT MIN(sim_time) AS t FROM posts`).get() as { t: number | null }).t;
  const thisMonthStart = parseMonth(monthKey(nowSim))!.start;
  const earliest = firstEver === null ? thisMonthStart : Math.min(thisMonthStart, parseMonth(monthKey(firstEver))!.start);
  if (m.start > thisMonthStart || m.next <= earliest) return null;
  const cache = memo.get(db) ?? memo.set(db, new Map()).get(db)!;
  const hit = cache.get(key);
  if (hit && !o.fresh && Date.now() - hit.at < TTL_MS) return hit.v;

  const start = m.start;
  const end = Math.min(m.next, nowSim + 1);
  const partial = nowSim < m.next;
  const firstPost = (db.prepare(`SELECT MIN(sim_time) AS t FROM posts`).get() as { t: number | null }).t;
  const months: string[] = [];
  if (firstPost !== null) {
    for (let t = Date.UTC(new Date(nowSim).getUTCFullYear(), new Date(nowSim).getUTCMonth(), 1); t >= Date.UTC(new Date(firstPost).getUTCFullYear(), new Date(firstPost).getUTCMonth(), 1); ) {
      months.push(monthKey(t));
      const d = new Date(t);
      t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1);
      if (months.length > 60) break;
    }
  }

  const person = (id: string): ReportPerson | null => {
    const r = db.prepare(`SELECT username, name, avatar_seed FROM characters WHERE id = ? AND kind <> 'wire'`).get(id) as { username: string; name: string; avatar_seed: string } | undefined;
    return r ? { username: r.username, name: r.name, avatarSeed: r.avatar_seed } : null;
  };

  const inRange = `p.sim_time >= ? AND p.sim_time < ? AND p.source <> 'news'`;
  const count = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;
  const posts = count(`SELECT COUNT(*) AS n FROM posts p WHERE ${inRange} AND p.kind = 'post'`, start, end);
  const replies = count(`SELECT COUNT(*) AS n FROM posts p WHERE ${inRange} AND p.kind = 'reply'`, start, end);
  const people = count(`SELECT COUNT(DISTINCT p.author_id) AS n FROM posts p WHERE ${inRange}`, start, end);
  const newVisitors = count(`SELECT COUNT(*) AS n FROM characters WHERE kind = 'human' AND created_sim >= ? AND created_sim < ?`, start, end);
  const rumoursPlanted = count(`SELECT COUNT(*) AS n FROM rumour_seeds WHERE created_sim >= ? AND created_sim < ?`, start, end);

  // ----- who got the most hostility (residents only), from the tone of public replies aimed at them
  const hostile = db
    .prepare(
      `SELECT CASE WHEN i.actor_id = i.a_id THEN i.b_id ELSE i.a_id END AS target, i.actor_id, i.tone, i.text, i.ref_id, i.sim_time
         FROM interactions i LEFT JOIN posts p ON p.id = i.ref_id LEFT JOIN communities c ON c.id = p.community_id
        WHERE i.is_private = 0 AND i.kind IN ('reply','mention','repost') AND i.tone IN ('hostile','dismissive','disagree') AND i.sim_time >= ? AND i.sim_time < ? AND COALESCE(c.is_anonymous, 0) = 0`
    )
    .all(start, end) as Record<string, any>[];
  const byTarget = new Map<string, { score: number; clashes: number; haters: Set<string>; worst: Record<string, any> | null }>();
  for (const r of hostile) {
    const t = byTarget.get(r.target) ?? byTarget.set(r.target, { score: 0, clashes: 0, haters: new Set(), worst: null }).get(r.target)!;
    const h = heatOf("reply", r.tone, r.text);
    t.score += h;
    t.clashes++;
    t.haters.add(r.actor_id);
    if (r.text && (!t.worst || h > heatOf("reply", t.worst.tone, t.worst.text) || (h === heatOf("reply", t.worst.tone, t.worst.text) && r.sim_time > t.worst.sim_time))) t.worst = r;
  }
  const mostHated = [...byTarget.entries()]
    .filter(([id]) => (db.prepare(`SELECT 1 FROM characters WHERE id = ? AND kind = 'ai'`).get(id) ? true : false))
    .filter(([, t]) => t.clashes >= 2)
    .sort((a, b) => b[1].score - a[1].score || b[1].haters.size - a[1].haters.size)
    .slice(0, 3)
    .flatMap(([id, t]) => {
      const p = person(id);
      if (!p) return [];
      const by = t.worst ? person(t.worst.actor_id) : null;
      return [{ ...p, clashes: t.clashes, haters: t.haters.size, worst: t.worst && by ? { text: oneLine(t.worst.text, 200), by: by.name, postId: t.worst.ref_id ?? null } : null }];
    });

  // ----- grudges and dead friendships: scan every resident-to-resident public exchange up to the end of the month
  const rows = db
    .prepare(
      `SELECT i.a_id, i.b_id, i.actor_id, i.tone, i.text, i.ref_id, i.sim_time
         FROM interactions i JOIN characters ca ON ca.id = i.a_id AND ca.kind = 'ai' JOIN characters cb ON cb.id = i.b_id AND cb.kind = 'ai'
         LEFT JOIN posts p ON p.id = i.ref_id LEFT JOIN communities c ON c.id = p.community_id
        WHERE i.is_private = 0 AND i.kind IN ('reply','mention','repost') AND i.text <> '' AND i.sim_time < ? AND COALESCE(c.is_anonymous, 0) = 0
        ORDER BY i.a_id, i.b_id, i.seq LIMIT 60000`
    )
    .all(end) as Record<string, any>[];
  const pairs = new Map<string, Record<string, any>[]>();
  for (const r of rows) {
    const k = `${r.a_id}|${r.b_id}`;
    (pairs.get(k) ?? pairs.set(k, []).get(k)!).push({ ...r, heat: heatOf("reply", r.tone, r.text) });
  }
  let grudge: Report["grudge"] = null;
  let grudgeSpan = -1;
  const died: Report["died"] = [];
  for (const [k, seq] of pairs) {
    const [aId, bId] = k.split("|");
    // a grudge runs from a clash until the next kind word (or the end of the month); it needs at least two clashes to be one
    let segStart: Record<string, any> | null = null;
    let segClashes = 0;
    let segLast: Record<string, any> | null = null;
    const closeSeg = (until: number, ongoing: boolean) => {
      if (segStart && segClashes >= 2 && segLast) {
        const span = until - segStart.sim_time;
        if (span > grudgeSpan && segLast.sim_time >= start) {
          const a = person(aId);
          const b = person(bId);
          if (a && b) {
            grudgeSpan = span;
            const by = person(segLast.actor_id);
            grudge = { a, b, days: Math.round((span / DAY) * 10) / 10, clashes: segClashes, ongoing, quote: by ? { text: oneLine(segLast.text, 200), by: by.name, postId: segLast.ref_id ?? null } : null };
          }
        }
      }
      segStart = null;
      segClashes = 0;
      segLast = null;
    };
    for (const e of seq) {
      if (e.heat >= 1) {
        if (!segStart) segStart = e;
        segClashes++;
        segLast = e;
      } else if (e.heat <= -1) closeSeg(e.sim_time, false);
    }
    closeSeg(end, true);

    // a friendship that died: three or more kind words, then nothing kind again and at least two clashes after the last one
    const warm = seq.filter((e) => e.heat <= -1);
    if (warm.length >= 3) {
      const lastWarm = warm[warm.length - 1];
      const after = seq.filter((e) => e.sim_time > lastWarm.sim_time && e.heat >= 1);
      if (after.length >= 2 && after[1].sim_time >= start && after[1].sim_time < end) {
        const a = person(aId);
        const b = person(bId);
        const lw = person(lastWarm.actor_id);
        const tn = person(after[0].actor_id);
        if (a && b) died.push({ a, b, kindWords: warm.length, diedSim: after[1].sim_time, lastKind: lw ? { text: oneLine(lastWarm.text, 160), by: lw.name } : null, turned: tn ? { text: oneLine(after[0].text, 160), by: tn.name } : null });
      }
    }
  }
  died.sort((x, y) => y.kindWords - x.kindWords || y.diedSim - x.diedSim);

  // ----- the most-spread rumour of the month (never one that began in an anonymous community)
  const rumourRow = db
    .prepare(
      `SELECT c.id, c.text, c.status, c.spread_count, rs.claim_id AS seeded, COALESCE(rs.anonymous, 0) AS anon, pl.kind AS pkind,
              (SELECT COUNT(*) FROM beliefs b JOIN characters x ON x.id = b.char_id WHERE b.claim_id = c.id AND x.kind <> 'wire') AS heard
         FROM claims c LEFT JOIN rumour_seeds rs ON rs.claim_id = c.id LEFT JOIN characters pl ON pl.id = rs.planter_id
        WHERE ((rs.claim_id IS NOT NULL AND c.spread_count >= 1) OR c.spread_count >= 2) AND c.created_sim < ? AND c.updated_sim >= ?
          AND NOT EXISTS (SELECT 1 FROM posts op JOIN communities oc ON oc.id = op.community_id WHERE op.id = c.origin_post_id AND oc.is_anonymous = 1)
        ORDER BY c.spread_count DESC, heard DESC LIMIT 1`
    )
    .get(end, start) as Record<string, any> | undefined;

  const replied = db
    .prepare(
      `SELECT p.id, p.text, p.reply_count, p.author_id FROM posts p LEFT JOIN communities c ON c.id = p.community_id
        WHERE ${inRange} AND p.reply_count > 0 AND COALESCE(c.is_anonymous, 0) = 0 ORDER BY p.reply_count DESC, p.seq DESC LIMIT 1`
    )
    .get(start, end) as Record<string, any> | undefined;
  const hour = db
    .prepare(`SELECT CAST((p.sim_time / 3600000) % 24 AS INTEGER) AS h, COUNT(*) AS n FROM posts p WHERE ${inRange} GROUP BY h ORDER BY n DESC, h LIMIT 1`)
    .get(start, end) as { h: number; n: number } | undefined;
  const active = db
    .prepare(
      `SELECT p.author_id, COUNT(*) AS n FROM posts p JOIN characters a ON a.id = p.author_id LEFT JOIN communities c ON c.id = p.community_id
        WHERE ${inRange} AND a.kind = 'ai' AND COALESCE(c.is_anonymous, 0) = 0 GROUP BY p.author_id ORDER BY n DESC LIMIT 1`
    )
    .get(start, end) as { author_id: string; n: number } | undefined;
  const activePerson = active ? person(active.author_id) : null;

  const report: Report = {
    month: key,
    label: m.label,
    partial,
    months,
    totals: { posts, replies, people, newVisitors, rumoursPlanted, clashes: hostile.length },
    mostHated,
    grudge,
    died: died.slice(0, 5),
    rumour: rumourRow ? { id: rumourRow.id, text: oneLine(rumourRow.text, 200), status: rumourRow.status, spread: retellings(rumourRow.spread_count, !!rumourRow.seeded), heard: rumourRow.heard, planted: !!rumourRow.seeded, plantedBy: plantedByOf(!!rumourRow.seeded, !!rumourRow.anon, rumourRow.pkind) } : null,
    mostRepliedPost: replied ? { id: replied.id, text: oneLine(replied.text, 220), replies: replied.reply_count, author: person(replied.author_id) } : null,
    busiestHour: hour ? { hour: hour.h, posts: hour.n } : null,
    mostActive: active && activePerson ? { ...activePerson, posts: active.n } : null,
    hasContent: posts + replies > 0,
  };
  cache.set(key, { at: Date.now(), v: report });
  if (cache.size > 24) for (const [k, v] of cache) if (Date.now() - v.at > TTL_MS * 2) cache.delete(k);
  return report;
}
