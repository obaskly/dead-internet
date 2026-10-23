import type { DB } from "../db";
import { ID } from "../util/ids";
import { safeJson } from "../util/text";
import { noteStorylineEvent, pickStoryline } from "./storylines";

export type EventKind =
  | "post_published" | "reply_posted" | "repost" | "message_sent" | "relationship_changed" | "friendship_formed" | "rivalry_formed" | "estrangement"
  | "promise_made" | "rumor_spread" | "claim_corroborated" | "claim_debunked" | "investigation_started" | "project_started" | "goal_achieved" | "goal_abandoned"
  | "community_joined" | "community_created" | "controversy" | "controversy_escalated" | "public_apology" | "hiatus_started" | "returned" | "storyline_born"
  | "world" | "offline_gap" | "profile_joined";

const BASE_SIGNIFICANCE: Partial<Record<EventKind, number>> = {
  post_published: 1, reply_posted: 1, repost: 1, message_sent: 0, relationship_changed: 3, friendship_formed: 5, rivalry_formed: 5, estrangement: 5,
  promise_made: 4, rumor_spread: 5, claim_corroborated: 7, claim_debunked: 7, investigation_started: 5, project_started: 5, goal_achieved: 6, goal_abandoned: 4,
  community_joined: 1, community_created: 6, controversy: 6, controversy_escalated: 8, public_apology: 5, hiatus_started: 2, returned: 2, storyline_born: 6,
  world: 5, offline_gap: 3, profile_joined: 2,
};

export interface NewEvent {
  kind: EventKind;
  actorId?: string | null;
  subjectIds?: string[];
  communityId?: string | null;
  postId?: string | null;
  summary: string;
  significance?: number;
  causeEventId?: string | null;
  storylineId?: string | null;
  isPublic?: boolean;
  payload?: Record<string, unknown>;
  dedupeKey?: string;
  simTime: number;
  topics?: string[];
}

/** Insert an event. With `dedupeKey`, a repeat returns the existing id (idempotent). */
export function recordEvent(db: DB, e: NewEvent): string {
  if (e.dedupeKey) {
    const ex = db.prepare(`SELECT id FROM events WHERE dedupe_key = ?`).get(e.dedupeKey) as { id: string } | undefined;
    if (ex) return ex.id;
  }
  const id = ID.event();
  const sig = e.significance ?? BASE_SIGNIFICANCE[e.kind] ?? 2;
  const storylineId =
    e.storylineId !== undefined
      ? e.storylineId
      : e.kind === "message_sent"
        ? null // private messages never join public storylines
        : pickStoryline(db, { text: e.summary, actorId: e.actorId, subjectIds: e.subjectIds, causeEventId: e.causeEventId, communityId: e.communityId, topics: e.topics });
  db.prepare(
    `INSERT INTO events (id, kind, actor_id, subject_ids, community_id, post_id, summary, significance, cause_event_id, storyline_id, is_public, payload, dedupe_key, sim_time, created_real)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    e.kind,
    e.actorId ?? null,
    JSON.stringify(e.subjectIds ?? []),
    e.communityId ?? null,
    e.postId ?? null,
    e.summary,
    sig,
    e.causeEventId ?? null,
    storylineId,
    e.isPublic === false || e.kind === "message_sent" ? 0 : 1,
    JSON.stringify(e.payload ?? {}),
    e.dedupeKey ?? null,
    e.simTime,
    Date.now()
  );
  if (storylineId) {
    // never record WHO acted inside an anonymous community as a storyline participant
    const anon = e.communityId ? !!db.prepare(`SELECT 1 FROM communities WHERE id = ? AND is_anonymous = 1`).get(e.communityId) : false;
    noteStorylineEvent(db, storylineId, e.simTime, sig, anon ? null : e.actorId ?? null);
  }
  return id;
}

export interface EventRow {
  id: string;
  seq: number;
  kind: EventKind;
  actorId: string | null;
  subjectIds: string[];
  communityId: string | null;
  postId: string | null;
  summary: string;
  significance: number;
  causeEventId: string | null;
  storylineId: string | null;
  isPublic: boolean;
  simTime: number;
}

export function rowToEvent(r: Record<string, any>): EventRow {
  return {
    id: r.id,
    seq: r.seq,
    kind: r.kind,
    actorId: r.actor_id,
    subjectIds: safeJson<string[]>(r.subject_ids, []),
    communityId: r.community_id,
    postId: r.post_id,
    summary: r.summary,
    significance: r.significance,
    causeEventId: r.cause_event_id,
    storylineId: r.storyline_id,
    isPublic: !!r.is_public,
    simTime: r.sim_time,
  };
}

export function getEvent(db: DB, id: string): EventRow | null {
  const r = db.prepare(`SELECT * FROM events WHERE id = ?`).get(id);
  return r ? rowToEvent(r as Record<string, any>) : null;
}

/** Walk causes upward (oldest first) and effects downward (breadth-first, bounded). Public events only. */
export function eventChain(db: DB, id: string, maxDown = 40): { causes: EventRow[]; effects: EventRow[] } {
  const causes: EventRow[] = [];
  const seen = new Set<string>([id]);
  let cur = getEvent(db, id);
  for (let i = 0; i < 15 && cur?.causeEventId; i++) {
    const parent = getEvent(db, cur.causeEventId);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    if (parent.isPublic) causes.unshift(parent);
    cur = parent;
  }
  const effects: EventRow[] = [];
  const rows = db
    .prepare(
      `WITH RECURSIVE down(id, depth) AS (
         SELECT id, 1 FROM events WHERE cause_event_id = ?
         UNION
         SELECT e.id, d.depth + 1 FROM events e JOIN down d ON e.cause_event_id = d.id WHERE d.depth < 8
       )
       SELECT e.* FROM events e JOIN down d ON e.id = d.id WHERE e.is_public = 1 ORDER BY e.sim_time ASC LIMIT ?`
    )
    .all(id, maxDown) as Record<string, any>[];
  for (const r of rows) effects.push(rowToEvent(r));
  return { causes, effects };
}
