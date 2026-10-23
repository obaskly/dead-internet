import type { DB } from "../db";
import { ID } from "../util/ids";
import { clamp, ftsQuery, oneLine, normalizeForDedupe } from "../util/text";
import { HOUR } from "../clock";
import type { Memory, MemoryKind, MemorySource, TruthStatus } from "./types";

export interface NewMemory {
  charId: string;
  kind: MemoryKind;
  content: string;
  importance?: number; // 0..10
  valence?: number; // -1..1
  intensity?: number; // 0..1
  source?: MemorySource;
  truthStatus?: TruthStatus;
  eventId?: string | null;
  storylineId?: string | null;
  claimId?: string | null;
  goalId?: string | null;
  people?: string[];
  simTime: number;
}

function rowToMemory(r: Record<string, any>): Memory {
  return {
    id: r.id,
    charId: r.char_id,
    kind: r.kind,
    content: r.content,
    importance: r.importance,
    valence: r.valence,
    intensity: r.intensity,
    source: r.source,
    truthStatus: r.truth_status,
    eventId: r.event_id,
    storylineId: r.storyline_id,
    claimId: r.claim_id,
    simTime: r.sim_time,
  };
}

/**
 * Store a memory for ONE character. Everything in this module is scoped by `char_id` — that is the
 * knowledge boundary: a character can only ever recall what was written into their own memory.
 * Returns null if an equivalent memory was stored very recently (cheap dedupe).
 */
export function addMemory(db: DB, m: NewMemory): string | null {
  const content = oneLine(m.content, 1500); // generous: memories are verbatim detail, not a lossy digest
  if (!content) return null;
  const norm = normalizeForDedupe(content);
  const recent = db
    .prepare(`SELECT content FROM memories WHERE char_id = ? AND active = 1 AND sim_time >= ? ORDER BY sim_time DESC LIMIT 25`)
    .all(m.charId, m.simTime - 6 * HOUR) as { content: string }[];
  if (recent.some((r) => normalizeForDedupe(r.content) === norm)) return null;

  const id = ID.memory();
  const importance = clamp(m.importance ?? 3, 0, 10);
  db.prepare(
    `INSERT INTO memories (id, char_id, kind, content, importance, valence, intensity, source, truth_status, event_id, storyline_id, claim_id, goal_id, sim_time, created_real)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, m.charId, m.kind, content, importance, clamp(m.valence ?? 0, -1, 1), clamp(m.intensity ?? 0.2, 0, 1),
    m.source ?? "witnessed", m.truthStatus ?? "n/a", m.eventId ?? null, m.storylineId ?? null, m.claimId ?? null, m.goalId ?? null, m.simTime, Date.now()
  );
  const ins = db.prepare(`INSERT OR IGNORE INTO memory_people (memory_id, person_id) VALUES (?,?)`);
  for (const p of new Set((m.people ?? []).filter((p) => p && p !== m.charId))) ins.run(id, p);
  db.prepare(`UPDATE character_state SET importance_accum = importance_accum + ? WHERE char_id = ?`).run(importance, m.charId);
  return id;
}

export interface RetrieveOpts {
  queryText?: string;
  peopleIds?: string[];
  limit?: number;
  nowSim: number;
  touch?: boolean;
}

/**
 * Hybrid retrieval. Candidates come from: recency, importance, people involved, goal memories and
 * full-text matches; each is scored on relevance + recency + importance + emotional significance.
 * Only a small, bounded set is returned, never the whole history.
 */
export function retrieveMemories(db: DB, charId: string, o: RetrieveOpts): Memory[] {
  const limit = o.limit ?? 8;
  const cands = new Map<string, { m: Memory; rel: number }>();
  const add = (rows: Record<string, any>[], rel: (i: number) => number) =>
    rows.forEach((r, i) => {
      const cur = cands.get(r.id);
      const add = rel(i);
      if (cur) cur.rel = Math.min(1.2, cur.rel + add);
      else cands.set(r.id, { m: rowToMemory(r), rel: add });
    });

  add(db.prepare(`SELECT * FROM memories WHERE char_id = ? AND active = 1 ORDER BY sim_time DESC LIMIT 10`).all(charId) as any[], () => 0.15);
  add(db.prepare(`SELECT * FROM memories WHERE char_id = ? AND active = 1 ORDER BY importance DESC, sim_time DESC LIMIT 8`).all(charId) as any[], () => 0.1);
  add(db.prepare(`SELECT * FROM memories WHERE char_id = ? AND active = 1 AND kind = 'goal' ORDER BY importance DESC LIMIT 4`).all(charId) as any[], () => 0.45);

  const people = (o.peopleIds ?? []).filter((p) => p !== charId).slice(0, 6);
  if (people.length) {
    const rows = db
      .prepare(
        `SELECT DISTINCT m.* FROM memories m JOIN memory_people mp ON mp.memory_id = m.id
          WHERE m.char_id = ? AND m.active = 1 AND mp.person_id IN (${people.map(() => "?").join(",")})
          ORDER BY m.importance DESC, m.sim_time DESC LIMIT 14`
      )
      .all(charId, ...people) as any[];
    add(rows, () => 0.55);
    const latest = db
      .prepare(
        `SELECT DISTINCT m.* FROM memories m JOIN memory_people mp ON mp.memory_id = m.id
          WHERE m.char_id = ? AND m.active = 1 AND mp.person_id IN (${people.map(() => "?").join(",")})
          ORDER BY m.sim_time DESC LIMIT 8`
      )
      .all(charId, ...people) as any[];
    add(latest, () => 0.5);
  }

  const q = o.queryText ? ftsQuery(o.queryText) : null;
  if (q) {
    try {
      const rows = db
        .prepare(
          `SELECT m.*, bm25(memories_fts) AS rk FROM memories_fts JOIN memories m ON m.seq = memories_fts.rowid
            WHERE memories_fts MATCH ? AND m.char_id = ? AND m.active = 1 ORDER BY rk LIMIT 12`
        )
        .all(q, charId) as any[];
      add(rows, (i) => Math.max(0.35, 0.85 - i * 0.05));
    } catch {
      /* malformed query → just skip full-text */
    }
  }

  const scored = [...cands.values()].map(({ m, rel }) => {
    const ageH = Math.max(0, (o.nowSim - m.simTime) / HOUR);
    const recency = Math.exp(-ageH / 72);
    const score = 0.38 * Math.min(1, rel) + 0.22 * recency + 0.28 * (m.importance / 10) + 0.12 * m.intensity;
    return { ...m, score };
  });
  scored.sort((a, b) => b.score! - a.score!);
  const out = scored.slice(0, limit);

  if (o.touch !== false && out.length) {
    const up = db.prepare(`UPDATE memories SET last_accessed_sim = ?, access_count = access_count + 1 WHERE id = ?`);
    for (const m of out) up.run(o.nowSim, m.id);
  }
  return out;
}

export function countMemories(db: DB, charId: string): { active: number; total: number } {
  const r = db.prepare(`SELECT COALESCE(SUM(active),0) AS active, COUNT(*) AS total FROM memories WHERE char_id = ?`).get(charId) as { active: number; total: number };
  return r;
}

/**
 * Deterministic consolidation that NEVER forgets: clusters of older, minor episodic memories about the
 * same person get an extra higher-level *summary* memory layered on top. The originals stay active,
 * searchable and recallable (by person, by keyword); only the summary is added. Nothing is retired
 * or deleted — the full record also lives in the interaction ledger, the posts/messages tables and,
 * when configured, the bucket.
 */
export function consolidateMemories(db: DB, charId: string, nowSim: number): { merged: number; summaries: number; retired: number } {
  let merged = 0;
  let summaries = 0;
  const retired = 0;
  const cutoff = nowSim - 36 * HOUR;
  const rows = db
    .prepare(
      `SELECT m.*, (SELECT person_id FROM memory_people WHERE memory_id = m.id ORDER BY person_id LIMIT 1) AS main_person
         FROM memories m
        WHERE m.char_id = ? AND m.active = 1 AND m.kind = 'episodic' AND m.importance < 4 AND m.sim_time < ? AND m.consolidated_into IS NULL
        ORDER BY m.sim_time`
    )
    .all(charId, cutoff) as Record<string, any>[];

  const groups = new Map<string, Record<string, any>[]>();
  for (const r of rows) {
    const key = r.main_person ?? "_";
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(r);
  }
  for (const [person, items] of groups) {
    if (items.length < 4) continue;
    const uname = person === "_" ? null : (db.prepare(`SELECT username FROM characters WHERE id = ?`).get(person) as { username: string } | undefined)?.username;
    const samples = items.slice(-3).map((r) => `“${oneLine(r.content, 70)}”`).join("; ");
    const avgVal = items.reduce((s, r) => s + r.valence, 0) / items.length;
    const content = uname
      ? `Over the past while I had ${items.length} minor exchanges involving @${uname}${avgVal < -0.25 ? " (mostly tense)" : avgVal > 0.25 ? " (mostly pleasant)" : ""}. Recent ones: ${samples}`
      : `A stretch of ordinary days: ${items.length} small things happened, nothing major. For example ${samples}`;
    const sid = ID.memory();
    db.transaction(() => {
      db.prepare(
        `INSERT INTO memories (id, char_id, kind, content, importance, valence, intensity, source, sim_time, created_real)
         VALUES (?,?,?,?,?,?,?,?,?,?)`
      ).run(sid, charId, uname ? "relationship" : "episodic", oneLine(content, 1500), Math.min(5, 2 + items.length / 4), avgVal, 0.2, "inferred", items[items.length - 1].sim_time, Date.now());
      if (person !== "_") db.prepare(`INSERT OR IGNORE INTO memory_people (memory_id, person_id) VALUES (?,?)`).run(sid, person);
      // link originals to their summary (so they aren't summarised twice) but keep them fully active
      const up = db.prepare(`UPDATE memories SET consolidated_into = ? WHERE id = ?`);
      for (const r of items) up.run(sid, r.id);
    })();
    merged += items.length;
    summaries++;
  }
  return { merged, summaries, retired };
}

export function recentMemoriesForReflection(db: DB, charId: string, limit = 14): Memory[] {
  const rows = db
    .prepare(`SELECT * FROM memories WHERE char_id = ? AND active = 1 ORDER BY (importance * 1.0) DESC, sim_time DESC LIMIT ?`)
    .all(charId, limit) as Record<string, any>[];
  return rows.map(rowToMemory).sort((a, b) => a.simTime - b.simTime);
}
