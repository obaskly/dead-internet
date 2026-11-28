import type { DB } from "../db";
import { tx } from "../db";
import { HOUR } from "../clock";
import { getFlag, getSettings, setFlag } from "../settings";
import { oneLine } from "../util/text";
import { availabilityAt, rowToCharacter } from "../world/characters";
import { recordEvent } from "../world/events";
import { consolidateMemories } from "../world/memory";
import { decayTensions } from "../world/relationships";
import { decayStorylines, emergeStorylines } from "../world/storylines";
import { activateCharacter, enqueueJob, rebalanceActiveSet, scheduleMissingTurns } from "./scheduler";
import { ensureHomes } from "../town/homes";
import { resolveEncounters } from "../town/encounters";
import { resolvePlans } from "../town/plans";
import { resolveErrands } from "../town/errandLife";
import { enqueueScenes } from "../town/scenes";
import { resolveLife } from "../life/resolve";
import { resolveEconomy } from "../economy/resolve";
import { resolveHealth } from "../health/ailments";
import { resolveKin } from "../kin/kin";
import { resolveProjects } from "../projects/projects";
import { resolveGatherings } from "../town/gatherings";
import { resolveWorks } from "../town/worksLife";
import { recordRealismTrend } from "../world/realismReport";

/** Per-character emotional / energy drift. Pure arithmetic — never a model call. */
export function decayStates(db: DB, nowSim: number): number {
  const rows = db
    .prepare(
      `SELECT c.*, s.mood, s.baseline_mood, s.energy, s.stress, s.last_decay_sim,
              COALESCE((SELECT MAX(tension) FROM relationships r WHERE r.char_id = c.id), 0) AS max_tension
         FROM characters c JOIN character_state s ON s.char_id = c.id
        WHERE c.kind = 'ai' AND (s.last_decay_sim IS NULL OR ? - s.last_decay_sim >= ?)`
    )
    .all(nowSim, HOUR) as Record<string, any>[];
  const up = db.prepare(`UPDATE character_state SET mood=?, stress=?, energy=?, last_decay_sim=? WHERE char_id=?`);
  let n = 0;
  tx(db, () => {
    for (const r of rows) {
      const c = rowToCharacter(r);
      const hours = Math.min(72, Math.max(1, (nowSim - (r.last_decay_sim ?? nowSim - HOUR)) / HOUR));
      const mood = r.baseline_mood + (r.mood - r.baseline_mood) * Math.pow(0.9, hours);
      const floor = Math.min(0.6, r.max_tension * 0.45);
      const stress = Math.max(floor, r.stress * Math.pow(0.93, hours));
      const asleep = availabilityAt(c, nowSim) === "asleep";
      const energy = asleep ? Math.min(1, r.energy + 0.12 * hours) : Math.max(0.25, r.energy - 0.012 * hours);
      up.run(mood, stress, energy, nowSim, c.id);
      n++;
    }
  });
  return n;
}

export function decayRelationshipsGlobal(db: DB, nowSim: number): void {
  const last = Number(getFlag(db, "maint.tensionSim") ?? 0);
  if (!last) return void setFlag(db, "maint.tensionSim", String(nowSim));
  if (nowSim - last < 6 * HOUR) return;
  decayTensions(db, Math.min(nowSim - last, 72 * HOUR));
  setFlag(db, "maint.tensionSim", String(nowSim));
}

/** Notice threads that have turned into arguments. Idempotent per thread via dedupe keys. */
export function detectControversies(db: DB, nowSim: number): number {
  const rows = db
    .prepare(
      `SELECT root_id, COUNT(DISTINCT author_id) AS people, COUNT(*) AS replies,
              SUM(CASE WHEN tone IN ('disagree','hostile','dismissive') THEN 1 ELSE 0 END) AS sharp
         FROM posts WHERE kind='reply' AND root_id IS NOT NULL AND sim_time >= ?
        GROUP BY root_id HAVING people >= 3 AND sharp >= 2`
    )
    .all(nowSim - 48 * HOUR) as { root_id: string; people: number; replies: number; sharp: number }[];
  let n = 0;
  for (const r of rows) {
    const root = db.prepare(`SELECT p.id, p.text, p.event_id, p.author_id, p.community_id, c.is_anonymous AS anon FROM posts p LEFT JOIN communities c ON c.id = p.community_id WHERE p.id = ?`).get(r.root_id) as Record<string, any> | undefined;
    if (!root) continue;
    const label = root.anon ? "an anonymous post" : `@${(db.prepare(`SELECT username FROM characters WHERE id = ?`).get(root.author_id) as { username: string }).username}'s post`;
    const before = db.prepare(`SELECT 1 FROM events WHERE dedupe_key = ?`).get(`controversy:${r.root_id}`);
    recordEvent(db, {
      kind: "controversy", actorId: root.anon ? null : root.author_id, communityId: root.community_id, postId: root.id, causeEventId: root.event_id,
      summary: `A thread is getting heated under ${label}: “${oneLine(root.text, 90)}” (${r.people} people, ${r.sharp} sharp replies)`,
      dedupeKey: `controversy:${r.root_id}`, simTime: nowSim,
    });
    if (!before) n++;
    if (r.people >= 7 && r.sharp >= 5) {
      recordEvent(db, {
        kind: "controversy_escalated", actorId: root.anon ? null : root.author_id, communityId: root.community_id, postId: root.id, causeEventId: root.event_id,
        summary: `The argument under ${label} has blown up: ${r.people} people, ${r.replies} replies`, dedupeKey: `controversy2:${r.root_id}`, simTime: nowSim,
      });
    }
  }
  return n;
}

export function wakeFromHiatus(db: DB, nowSim: number, nowReal: number): number {
  const rows = db.prepare(`SELECT c.id, c.username FROM character_state s JOIN characters c ON c.id = s.char_id WHERE s.hiatus_until_sim IS NOT NULL AND s.hiatus_until_sim <= ?`).all(nowSim) as { id: string; username: string }[];
  for (const r of rows) {
    db.prepare(`UPDATE character_state SET hiatus_until_sim = NULL WHERE char_id = ?`).run(r.id);
    recordEvent(db, { kind: "returned", actorId: r.id, summary: `@${r.username} is back online`, simTime: nowSim });
    activateCharacter(db, r.id, { reason: "just got back online", priority: 42, now: nowReal });
  }
  return rows.length;
}

/** Characters remember promises: overdue ones nudge their owner once. */
export function nudgeOverdueGoals(db: DB, nowSim: number, nowReal: number): number {
  const rows = db.prepare(`SELECT id, char_id FROM goals WHERE status='active' AND due_sim IS NOT NULL AND due_sim < ? AND notes NOT LIKE '%[due-notified]%' LIMIT 20`).all(nowSim) as { id: string; char_id: string }[];
  for (const r of rows) {
    db.prepare(`UPDATE goals SET notes = notes || ' [due-notified]' WHERE id = ?`).run(r.id);
    activateCharacter(db, r.char_id, { reason: "remembered something they promised", priority: 46, now: nowReal });
  }
  return rows.length;
}

export function queueChronicles(db: DB, nowSim: number, nowReal: number): number {
  if (!getSettings(db)["chronicle.enabled"]) return 0;
  const rows = db
    .prepare(
      `SELECT id, event_count FROM storylines WHERE status <> 'resolved' AND event_count - chronicle_event_count >= 4
          AND (last_chronicle_sim IS NULL OR ? - last_chronicle_sim >= ?) ORDER BY heat DESC LIMIT 2`
    )
    .all(nowSim, 4 * HOUR) as { id: string; event_count: number }[];
  let n = 0;
  for (const r of rows) if (enqueueJob(db, { kind: "chronicle", priority: 8, runAt: nowReal + 2000, payload: { storylineId: r.id }, idempotencyKey: `chron:${r.id}:${r.event_count}`, maxAttempts: 2, now: nowReal })) n++;
  return n;
}

let consolidateCursor = 0;
let lastPrune = 0;
/** API usage rows older than 90 days are only accounting history (budgets look at ≤ 1 month): drop them. Memories are NEVER pruned. */
export function pruneUsage(db: DB, nowReal: number): number {
  if (nowReal - lastPrune < 3_600_000) return 0;
  lastPrune = nowReal;
  return db.prepare(`DELETE FROM api_usage WHERE created_real < ?`).run(nowReal - 90 * 86_400_000).changes;
}

let lastSessionPrune = 0;
/** Expired sign-in sessions are dead rows (every lookup already requires `expires_real > now`): drop them hourly so the table doesn't grow forever. Memories are untouched. */
export function pruneSessions(db: DB, nowReal: number): number {
  if (nowReal - lastSessionPrune < 3_600_000) return 0;
  lastSessionPrune = nowReal;
  return db.prepare(`DELETE FROM sessions WHERE expires_real < ?`).run(nowReal).changes;
}

export function consolidateSome(db: DB, nowSim: number, batch = 3): number {
  const ids = (db.prepare(`SELECT id FROM characters WHERE kind='ai' ORDER BY seq`).all() as { id: string }[]).map((r) => r.id);
  if (!ids.length) return 0;
  let n = 0;
  for (let i = 0; i < Math.min(batch, ids.length); i++) {
    const id = ids[(consolidateCursor++) % ids.length];
    n += consolidateMemories(db, id, nowSim).summaries;
  }
  return n;
}

/** The operator's weekly realism row: does real work at most once per simulated day, and a failure here never stops the tick. */
function safeTrend(db: DB, nowSim: number, nowReal: number): number {
  try {
    return recordRealismTrend(db, nowSim, { nowReal }) ? 1 : 0;
  } catch {
    return 0;
  }
}

/** Everything cheap and deterministic the world does on its own between model calls. */
export function runMaintenance(db: DB, nowSim: number, nowReal: number, which: "fast" | "slow"): Record<string, number> {
  const out: Record<string, number> = {};
  if (which === "fast") {
    out.decayed = decayStates(db, nowSim);
    out.returned = wakeFromHiatus(db, nowSim, nowReal);
    out.promises = nudgeOverdueGoals(db, nowSim, nowReal);
  } else {
    decayRelationshipsGlobal(db, nowSim);
    decayStorylines(db, nowSim);
    out.controversies = detectControversies(db, nowSim);
    out.storylinesBorn = emergeStorylines(db, nowSim).length;
    out.chronicles = queueChronicles(db, nowSim, nowReal);
    out.consolidated = consolidateSome(db, nowSim);
    out.homes = ensureHomes(db, nowReal);
    out.encounters = resolveEncounters(db, nowSim, nowReal);
    out.plans = resolvePlans(db, nowSim, nowReal).length;
    out.errands = resolveErrands(db, nowSim, nowReal).length;
    out.scenes = enqueueScenes(db, nowSim, nowReal);
    out.life = resolveLife(db, nowSim, nowReal);
    out.economy = resolveEconomy(db, nowSim, nowReal);
    out.health = resolveHealth(db, nowSim, nowReal);
    out.kin = resolveKin(db, nowSim);
    out.projects = resolveProjects(db, nowSim, nowReal);
    out.gatherings = resolveGatherings(db, nowSim);
    out.works = resolveWorks(db, nowSim, nowReal);
    out.realismTrend = safeTrend(db, nowSim, nowReal);
    out.pruned = pruneUsage(db, nowReal);
    out.sessionsPruned = pruneSessions(db, nowReal);
    const r = rebalanceActiveSet(db, nowReal);
    out.parked = r.parked;
    out.woken = r.woken;
    out.scheduled = scheduleMissingTurns(db, nowReal, 30_000);
  }
  return out;
}
