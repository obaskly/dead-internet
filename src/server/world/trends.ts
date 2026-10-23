import type { DB } from "../db";
import { HOUR } from "../clock";

export interface Trend {
  topic: string;
  score: number;
  posts: number;
  authors: number;
  communities: number;
  growth: number; // relative to the previous window
}

/**
 * Trends are computed from real stored activity only: volume, distinct authors, growth versus the
 * previous 24h window, community spread and recency. Nothing is invented.
 */
export function computeTrends(db: DB, nowSim: number, limit = 10): Trend[] {
  const w = 24 * HOUR;
  const cur = db
    .prepare(
      `SELECT topic, COUNT(*) AS posts, COUNT(DISTINCT author_id) AS authors, COUNT(DISTINCT community_id) AS comms,
              SUM(CASE WHEN sim_time >= ? THEN 1 ELSE 0 END) AS recent6
         FROM post_topics WHERE sim_time >= ? AND sim_time <= ? GROUP BY topic HAVING posts >= 2 AND authors >= 2`
    )
    .all(nowSim - 6 * HOUR, nowSim - w, nowSim) as { topic: string; posts: number; authors: number; comms: number; recent6: number }[];
  if (!cur.length) return [];
  const prev = new Map(
    (db
      .prepare(`SELECT topic, COUNT(*) AS posts FROM post_topics WHERE sim_time >= ? AND sim_time < ? GROUP BY topic`)
      .all(nowSim - 2 * w, nowSim - w) as { topic: string; posts: number }[]).map((r) => [r.topic, r.posts])
  );
  return cur
    .map((r) => {
      const before = prev.get(r.topic) ?? 0;
      const growth = Math.min(5, (r.posts - before) / Math.max(1, before));
      const score = Math.log2(1 + r.posts) * (1 + 0.35 * Math.max(0, growth)) * (0.6 + 0.4 * Math.log2(1 + r.authors)) + 0.3 * r.comms + 0.5 * r.recent6;
      return { topic: r.topic, score: Math.round(score * 100) / 100, posts: r.posts, authors: r.authors, communities: r.comms, growth: Math.round(growth * 100) / 100 };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
