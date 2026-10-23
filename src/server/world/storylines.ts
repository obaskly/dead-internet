import type { DB } from "../db";
import { ID } from "../util/ids";
import { keywords as extractKeywords, safeJson } from "../util/text";
import { HOUR } from "../clock";

export interface StorylineRow {
  id: string;
  title: string;
  description: string;
  status: string;
  keywords: string[];
  unresolved: string[];
  summary: string;
  heat: number;
  origin: string;
  eventCount: number;
  createdSim: number;
  lastDevelopmentSim: number;
}

export function rowToStoryline(r: Record<string, any>): StorylineRow {
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    status: r.status,
    keywords: safeJson<string[]>(r.keywords, []),
    unresolved: safeJson<string[]>(r.unresolved, []),
    summary: r.summary,
    heat: r.heat,
    origin: r.origin,
    eventCount: r.event_count,
    createdSim: r.created_sim,
    lastDevelopmentSim: r.last_development_sim,
  };
}

export function createStoryline(
  db: DB,
  s: {
    title: string;
    description: string;
    keywords: string[];
    unresolved?: string[];
    origin?: "seed" | "emergent";
    status?: string;
    members?: { charId: string; role?: string }[];
    communityIds?: string[];
    simTime: number;
  }
): string {
  const id = ID.storyline();
  db.prepare(
    `INSERT INTO storylines (id, title, description, status, keywords, unresolved, origin, created_sim, last_development_sim)
     VALUES (?,?,?,?,?,?,?,?,?)`
  ).run(id, s.title, s.description, s.status ?? "active", JSON.stringify(s.keywords.map((k) => k.toLowerCase())), JSON.stringify(s.unresolved ?? []), s.origin ?? "seed", s.simTime, s.simTime);
  for (const m of s.members ?? []) addStorylineMember(db, id, m.charId, m.role ?? "");
  for (const c of s.communityIds ?? []) db.prepare(`INSERT OR IGNORE INTO storyline_communities (storyline_id, community_id) VALUES (?,?)`).run(id, c);
  return id;
}

export function addStorylineMember(db: DB, storylineId: string, charId: string, role = ""): void {
  db.prepare(`INSERT INTO storyline_members (storyline_id, char_id, role) VALUES (?,?,?) ON CONFLICT DO NOTHING`).run(storylineId, charId, role);
}

/**
 * Decide which storyline (if any) an event belongs to. Inheritance from the causing event wins; otherwise
 * keyword overlap + participant overlap against active storylines. Purely deterministic.
 */
export function pickStoryline(
  db: DB,
  ev: { text: string; actorId?: string | null; subjectIds?: string[]; causeEventId?: string | null; communityId?: string | null; topics?: string[] }
): string | null {
  if (ev.causeEventId) {
    const c = db.prepare(`SELECT storyline_id FROM events WHERE id = ?`).get(ev.causeEventId) as { storyline_id: string | null } | undefined;
    if (c?.storyline_id) return c.storyline_id;
  }
  const rows = db.prepare(`SELECT * FROM storylines WHERE status <> 'resolved'`).all() as Record<string, any>[];
  if (!rows.length) return null;
  const text = ev.text.toLowerCase();
  const topics = new Set((ev.topics ?? []).map((t) => t.toLowerCase()));
  const people = new Set([ev.actorId, ...(ev.subjectIds ?? [])].filter(Boolean) as string[]);
  let best: { id: string; score: number } | null = null;
  for (const r of rows) {
    const kws = safeJson<string[]>(r.keywords, []);
    let score = 0;
    for (const k of kws) {
      if (topics.has(k)) score += 2;
      else if (text.includes(k)) score += 1;
    }
    if (score === 0) continue; // need at least one content signal
    const members = db.prepare(`SELECT char_id FROM storyline_members WHERE storyline_id = ?`).all(r.id) as { char_id: string }[];
    for (const m of members) if (people.has(m.char_id)) score += 0.75;
    if (ev.communityId) {
      const hit = db.prepare(`SELECT 1 FROM storyline_communities WHERE storyline_id = ? AND community_id = ?`).get(r.id, ev.communityId);
      if (hit) score += 0.5;
    }
    if (!best || score > best.score) best = { id: r.id, score };
  }
  return best && best.score >= 1.5 ? best.id : null;
}

/** Bookkeeping when an event lands in a storyline: heat, counters, membership, status. */
export function noteStorylineEvent(db: DB, storylineId: string, simTime: number, significance: number, actorId: string | null): void {
  db.prepare(
    `UPDATE storylines SET event_count = event_count + 1, last_development_sim = ?, heat = MIN(100, heat + ?),
       status = CASE WHEN status IN ('brewing','cooling') THEN 'active' ELSE status END
     WHERE id = ?`
  ).run(simTime, 1 + significance * 0.8, storylineId);
  if (actorId) addStorylineMember(db, storylineId, actorId, "");
}

/** Heat decays with simulated time; stale storylines cool off and eventually go quiet. */
export function decayStorylines(db: DB, simNow: number): void {
  const rows = db.prepare(`SELECT id, heat, status, last_development_sim FROM storylines WHERE status <> 'resolved'`).all() as { id: string; heat: number; status: string; last_development_sim: number }[];
  const up = db.prepare(`UPDATE storylines SET heat = ?, status = ? WHERE id = ?`);
  for (const r of rows) {
    const idleH = (simNow - r.last_development_sim) / HOUR;
    const heat = Math.max(0, r.heat * 0.97);
    let status = r.status;
    if (heat >= 55 && status !== "escalating") status = "escalating";
    else if (heat < 55 && status === "escalating") status = "active";
    if (idleH > 72 && status !== "cooling") status = "cooling";
    up.run(heat, status, r.id);
  }
}

/**
 * Emergence: when many distinct authors use the same topic in a short window and no storyline covers it,
 * a new (emergent) storyline is born. Nothing is scripted — this only *notices* what characters did.
 */
export function emergeStorylines(db: DB, simNow: number): string[] {
  const since = simNow - 36 * HOUR;
  const notAnon = `(community_id IS NULL OR community_id NOT IN (SELECT id FROM communities WHERE is_anonymous = 1))`;
  const topics = db
    .prepare(
      `SELECT topic, COUNT(*) AS posts, COUNT(DISTINCT author_id) AS authors FROM post_topics
        WHERE sim_time >= ? AND ${notAnon} GROUP BY topic HAVING posts >= 5 AND authors >= 3 ORDER BY posts DESC LIMIT 5`
    )
    .all(since) as { topic: string; posts: number; authors: number }[];
  const created: string[] = [];
  for (const t of topics) {
    const existing = db
      .prepare(`SELECT id FROM storylines WHERE status <> 'resolved' AND (keywords LIKE ? OR lower(title) LIKE ?)`)
      .get(`%"${t.topic}"%`, `%${t.topic}%`);
    if (existing) continue;
    const sample = db
      .prepare(
        `SELECT p.text, p.author_id, p.community_id FROM post_topics pt JOIN posts p ON p.id = pt.post_id
          WHERE pt.topic = ? AND pt.sim_time >= ? AND (pt.community_id IS NULL OR pt.community_id NOT IN (SELECT id FROM communities WHERE is_anonymous = 1)) ORDER BY p.seq DESC LIMIT 8`
      )
      .all(t.topic, since) as { text: string; author_id: string; community_id: string | null }[];
    const kws = new Set<string>([t.topic]);
    for (const s of sample) for (const k of extractKeywords(s.text, 3)) kws.add(k);
    const id = createStoryline(db, {
      title: `#${t.topic}`,
      description: `An emergent conversation: ${t.authors} people have posted ${t.posts} times about “${t.topic}” in the last day and a half.`,
      keywords: [...kws].slice(0, 6),
      origin: "emergent",
      status: "brewing",
      members: [...new Set(sample.map((s) => s.author_id))].map((charId) => ({ charId, role: "participant" })),
      communityIds: [...new Set(sample.map((s) => s.community_id).filter(Boolean) as string[])],
      simTime: simNow,
    });
    db.prepare(`UPDATE storylines SET heat = 18 WHERE id = ?`).run(id);
    created.push(id);
  }
  return created;
}

export function storylinesFor(db: DB, charId: string, limit = 3): StorylineRow[] {
  const rows = db
    .prepare(
      `SELECT s.* FROM storylines s JOIN storyline_members m ON m.storyline_id = s.id
        WHERE m.char_id = ? AND s.status <> 'resolved' ORDER BY s.heat DESC, s.last_development_sim DESC LIMIT ?`
    )
    .all(charId, limit) as Record<string, any>[];
  return rows.map(rowToStoryline);
}
