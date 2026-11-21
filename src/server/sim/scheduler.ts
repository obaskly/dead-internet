import type { DB } from "../db";
import { tx } from "../db";
import { ID } from "../util/ids";
import { rng } from "../util/rng";
import { safeJson } from "../util/text";
import { DAY, HOUR, MIN, hourOfDay, readClock, simNow, startOfSimDay } from "../clock";
import { getSettings } from "../settings";
import { monthlyPace, readPaceFactor } from "./pace";
import { PERSON_PRIORITY } from "../llm/budget";
import { chatPace, waitingRoom } from "../agents/waiting";
import { allowedByNow, dayIndexOf, firstWindowStart, nextOpening, snapToWindow, voiceFactor } from "./rhythm";
import { availabilityAt, dailyTurnBudget, getCharacter, getState, nextWakeTime, turnsInSimDay } from "../world/characters";
import type { Character } from "../world/types";

export type JobKind = "agent_turn" | "reflection" | "chronicle" | "scene";

export interface Job {
  id: string;
  kind: JobKind;
  charId: string | null;
  status: "queued" | "leased" | "done" | "dead" | "cancelled";
  priority: number;
  runAt: number;
  attempts: number;
  maxAttempts: number;
  payload: Record<string, unknown>;
  triggerEventId: string | null;
  reason: string;
  idempotencyKey: string | null;
}

function rowToJob(r: Record<string, any>): Job {
  return {
    id: r.id,
    kind: r.kind,
    charId: r.char_id,
    status: r.status,
    priority: r.priority,
    runAt: r.run_at,
    attempts: r.attempts,
    maxAttempts: r.max_attempts,
    payload: safeJson(r.payload, {}),
    triggerEventId: r.trigger_event_id,
    reason: r.reason,
    idempotencyKey: r.idempotency_key,
  };
}

export interface EnqueueOpts {
  kind: JobKind;
  charId?: string | null;
  priority?: number;
  runAt: number;
  payload?: Record<string, unknown>;
  idempotencyKey?: string;
  triggerEventId?: string | null;
  reason?: string;
  maxAttempts?: number;
  now?: number;
}

/** Returns the new job id, or null when an identical idempotency key already exists (or a turn is already open). */
export function enqueueJob(db: DB, o: EnqueueOpts): string | null {
  const now = o.now ?? Date.now();
  const id = ID.job();
  try {
    db.prepare(
      `INSERT INTO jobs (id, kind, char_id, status, priority, run_at, max_attempts, idempotency_key, payload, trigger_event_id, reason, created_real, updated_real)
       VALUES (?,?,?,'queued',?,?,?,?,?,?,?,?,?)`
    ).run(id, o.kind, o.charId ?? null, o.priority ?? 20, Math.round(o.runAt), o.maxAttempts ?? 4, o.idempotencyKey ?? null, JSON.stringify(o.payload ?? {}), o.triggerEventId ?? null, o.reason ?? "", now, now);
    return id;
  } catch (e) {
    if (String((e as Error).message).includes("UNIQUE")) return null;
    throw e;
  }
}

/** Atomically lease up to `limit` due jobs. Expired leases (crashed workers) are reclaimed or dead-lettered. */
export function claimJobs(db: DB, limit: number, now: number, owner: string, leaseMs: number, kinds?: JobKind[], minPriority = 0): Job[] {
  if (limit <= 0) return [];
  return tx(db, () => {
    db.prepare(
      `UPDATE jobs SET status='dead', last_error='lease expired too many times', finished_real=?, updated_real=?
        WHERE status='leased' AND lease_until < ? AND attempts >= max_attempts`
    ).run(now, now, now);
    const kindClause = kinds?.length ? `AND kind IN (${kinds.map(() => "?").join(",")})` : "";
    const ids = db
      .prepare(
        `SELECT id FROM jobs
          WHERE ((status='queued' AND run_at <= ?) OR (status='leased' AND lease_until < ?)) ${kindClause} AND priority >= ?
          ORDER BY priority DESC, run_at ASC LIMIT ?`
      )
      .all(now, now, ...(kinds ?? []), minPriority, limit) as { id: string }[];
    const out: Job[] = [];
    const up = db.prepare(`UPDATE jobs SET status='leased', lease_until=?, lease_owner=?, attempts=attempts+1, updated_real=? WHERE id=?`);
    const get = db.prepare(`SELECT * FROM jobs WHERE id = ?`);
    for (const { id } of ids) {
      up.run(now + leaseMs, owner, now, id);
      out.push(rowToJob(get.get(id) as Record<string, any>));
    }
    return out;
  });
}

export function renewLeases(db: DB, ids: string[], now: number, leaseMs: number): void {
  if (!ids.length) return;
  const up = db.prepare(`UPDATE jobs SET lease_until = ?, updated_real = ? WHERE id = ? AND status = 'leased'`);
  for (const id of ids) up.run(now + leaseMs, now, id);
}

export function completeJob(db: DB, id: string, now = Date.now()): void {
  db.prepare(`UPDATE jobs SET status='done', finished_real=?, updated_real=?, lease_until=NULL WHERE id=?`).run(now, now, id);
}

/** Failure with bounded retries; exhausted jobs go to the dead-letter state. `free` retries don't consume an attempt. */
export function failJob(db: DB, job: Job, error: string, now = Date.now(), opts: { retryDelayMs?: number; free?: boolean } = {}): "retry" | "dead" {
  const err = error.slice(0, 500);
  const attempts = opts.free ? Math.max(0, job.attempts - 1) : job.attempts;
  if (opts.free || job.attempts < job.maxAttempts) {
    const delay = opts.retryDelayMs ?? Math.min(10 * MIN, 8_000 * 2 ** (job.attempts - 1)) * rng.range(0.8, 1.3);
    db.prepare(`UPDATE jobs SET status='queued', run_at=?, attempts=?, lease_until=NULL, lease_owner=NULL, last_error=?, updated_real=? WHERE id=?`).run(Math.round(now + delay), attempts, err, now, job.id);
    return "retry";
  }
  db.prepare(`UPDATE jobs SET status='dead', last_error=?, finished_real=?, updated_real=?, lease_until=NULL WHERE id=?`).run(err, now, now, job.id);
  return "dead";
}

export function cancelJob(db: DB, id: string): void {
  db.prepare(`UPDATE jobs SET status='cancelled', finished_real=?, updated_real=? WHERE id=? AND status IN ('queued','leased')`).run(Date.now(), Date.now(), id);
}

/** Return in-flight jobs to the queue (graceful shutdown). */
export function releaseLeasedBy(db: DB, owner: string): number {
  return db.prepare(`UPDATE jobs SET status='queued', lease_until=NULL, lease_owner=NULL, attempts=MAX(0, attempts-1), updated_real=? WHERE status='leased' AND lease_owner=?`).run(Date.now(), owner).changes;
}

export function queueStats(db: DB): { queued: number; leased: number; due: number; dead: number; done: number } {
  const now = Date.now();
  const r = db
    .prepare(
      `SELECT SUM(status='queued') AS queued, SUM(status='leased') AS leased, SUM(status='queued' AND run_at <= ?) AS due,
              SUM(status='dead') AS dead, SUM(status='done') AS done FROM jobs`
    )
    .get(now) as Record<string, number | null>;
  return { queued: r.queued ?? 0, leased: r.leased ?? 0, due: r.due ?? 0, dead: r.dead ?? 0, done: r.done ?? 0 };
}

// ---------------------------------------------------------------------------------------------
// Activation (event-driven) & next-turn scheduling (personality/schedule-driven)
// ---------------------------------------------------------------------------------------------

export interface ActivateOpts {
  reason: string;
  priority: number;
  eventId?: string | null;
  now?: number;
  /** don't run before this real timestamp (e.g. a message that is still "being typed") */
  notBefore?: number;
  /** the visitor whose private message this is about: a conversation in full swing is picked up quickly */
  from?: string;
}
export type ActivateResult = "scheduled" | "pulled_forward" | "queued_already" | "busy" | "skipped";

function openTurn(db: DB, charId: string): { id: string; status: string; run_at: number; priority: number } | undefined {
  return db.prepare(`SELECT id, status, run_at, priority FROM jobs WHERE char_id = ? AND kind='agent_turn' AND status IN ('queued','leased')`).get(charId) as any;
}

/** Real-ms delay (and sim-ms) before this character would plausibly notice something now. `scale` is the pace setting (below 1 = quicker). */
export function reactionDelaySimMs(c: Character, availability: ReturnType<typeof availabilityAt>, scale = 1): number {
  const eager = 0.5 + c.traits.extraversion * 0.4 + c.traits.impulsivity * 0.3 - c.traits.conscientiousness * 0.1;
  const base = availability === "working" ? rng.range(25, 140) : rng.range(4, 42);
  return Math.max(Math.min(2, 2 * scale), (base / Math.max(0.3, eager)) * scale) * MIN;
}

/**
 * How much slower than usual people get answered, 1 (not at all) to 5. Answering people is never refused, but when many residents are
 * already answering people at once, or the month's budget is running short, a reply takes a while longer. In the fiction that is simply
 * a busy town: nobody is ever told why, and an asleep or at-work resident is slower anyway.
 */
export function personLoadStretch(db: DB): number {
  const depth = (db.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE kind = 'agent_turn' AND status IN ('queued','leased') AND priority >= ?`).get(PERSON_PRIORITY) as { n: number }).n;
  const byLoad = 1 + Math.max(0, depth - 12) / 12; // a dozen residents answering people at the same moment is a busy town
  const byPace = Math.min(2, Math.sqrt(readPaceFactor(db)));
  return Math.min(5, byLoad * byPace);
}

export function activateCharacter(db: DB, charId: string, o: ActivateOpts): ActivateResult {
  const now = o.now ?? Date.now();
  const c = getCharacter(db, charId);
  if (!c || c.kind !== "ai") return "skipped";
  const settings = getSettings(db);
  const st = getState(db, charId);
  if (!st) return "skipped";
  const sNow = simNow(db, now);
  const clock = readClock(db);
  if (!clock.running) return "skipped";
  // While the month's budget is running short, low-priority nudges ("so-and-so just posted", a headline) are thinned out in proportion; replies and messages from people never are
  if (o.priority < 40) {
    const f = readPaceFactor(db);
    if (f > 1.25 && rng.chance(1 - 1 / f)) return "skipped";
  }

  if (c.diedSim) return "skipped"; // the dead are not woken by anyone
  if (c.isDormant) {
    if (o.priority < 40) return "skipped";
    const active = (db.prepare(`SELECT COUNT(*) AS n FROM characters WHERE kind='ai' AND is_dormant=0`).get() as { n: number }).n;
    if (active >= settings["agents.maxActive"]) {
      // somebody is trying to reach this person (e.g. a visitor's DM): free a slot by parking the quietest idle resident
      if (o.priority < 60 || !parkQuietest(db, charId, now)) return "skipped";
    }
    db.prepare(`UPDATE characters SET is_dormant = 0 WHERE id = ?`).run(charId);
  }
  if (st.hiatusUntilSim && st.hiatusUntilSim > sNow && o.priority < 90) return "skipped";

  // action budget (event-driven nudges may exceed it modestly for important things)
  const budget = dailyTurnBudget(c, settings["agents.turnsPerSimDay"], settings["agents.dayRhythm"]);
  if (o.priority < 70) {
    const used = turnsInSimDay(db, charId, sNow);
    // a visitor waiting on a private answer buys a few turns above the ceiling (bounded: see waitingRoom)
    if (used >= Math.ceil(budget * 1.5) && (o.priority < PERSON_PRIORITY || used >= Math.ceil(budget * 1.5) + waitingRoom(db, charId, now, sNow))) return "skipped";
  }

  const avail = availabilityAt(c, sNow);
  let simTarget: number;
  let pace: ReturnType<typeof chatPace> = null;
  if (avail === "asleep") simTarget = nextWakeTime(c, sNow) + rng.range(3, 55) * MIN;
  else if (o.from && (pace = chatPace(db, charId, o.from, sNow, now))) {
    // in the middle of a conversation with a visitor: seconds when they are taken with it, about a minute otherwise (a busy town is still a little slower)
    const [lo, hi] = pace === "absorbed" ? [6, 24] : [25, 85];
    simTarget = sNow + rng.range(lo, hi) * 1000 * Math.min(2, personLoadStretch(db)) * clock.speed;
  } else {
    const personal = o.priority >= PERSON_PRIORITY;
    // a person messaging them directly gets a quicker answer (less so when the whole town is answering people at once)
    simTarget = sNow + reactionDelaySimMs(c, avail, settings["agents.rhythmScale"] * (personal ? 0.5 * personLoadStretch(db) : 1));
  }
  let realTarget = now + (simTarget - sNow) / clock.speed;
  const minGap = settings["agents.minTurnGapSec"] * 1000;
  if (st.lastTurnReal) realTarget = Math.max(realTarget, st.lastTurnReal + (pace ? Math.min(minGap, 8000) : minGap));
  realTarget = Math.max(realTarget, now + 1500);
  if (o.notBefore) realTarget = Math.max(realTarget, o.notBefore + 800);

  const open = openTurn(db, charId);
  if (open) {
    if (open.status === "leased") return "busy"; // will see the new notification on its next turn
    if (open.run_at <= Math.round(realTarget) && open.priority >= o.priority) return "queued_already"; // run_at is stored rounded: compare like with like (two activations in one millisecond used to disagree by a fraction)
    db.prepare(`UPDATE jobs SET run_at = MIN(run_at, ?), priority = MAX(priority, ?), reason = ?, trigger_event_id = COALESCE(?, trigger_event_id), updated_real = ? WHERE id = ? AND status='queued'`).run(
      Math.round(realTarget), o.priority, o.reason, o.eventId ?? null, now, open.id
    );
    return "pulled_forward";
  }
  enqueueJob(db, { kind: "agent_turn", charId, priority: o.priority, runAt: realTarget, reason: o.reason, triggerEventId: o.eventId ?? null, now });
  return "scheduled";
}

/** Park the least-active resident that has nothing pending, to make room. Never touches someone mid-turn or with unread notifications. */
export function parkQuietest(db: DB, exceptId: string, now = Date.now()): boolean {
  const row = db
    .prepare(
      `SELECT c.id FROM characters c
        WHERE c.kind='ai' AND c.is_dormant=0 AND c.id <> ?
          AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.char_id = c.id AND j.status = 'leased')
          AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.char_id = c.id AND n.seen = 0)
        ORDER BY c.activity_level ASC, c.seq DESC LIMIT 1`
    )
    .get(exceptId) as { id: string } | undefined;
  if (!row) return false;
  db.prepare(`UPDATE characters SET is_dormant = 1 WHERE id = ?`).run(row.id);
  db.prepare(`UPDATE jobs SET status='cancelled', finished_real=?, updated_real=? WHERE char_id=? AND kind='agent_turn' AND status='queued'`).run(now, now, row.id);
  return true;
}

export type NextHint = "soon" | "a_few_hours" | "tomorrow" | "several_days" | null | undefined;

/** Pick the next sim-time gap for a character from their personality, schedule, budget and own hint. */
export function planNextTurnSim(db: DB, c: Character, hint: NextHint, now = Date.now()): number {
  const s = getSettings(db);
  const st = getState(db, c.id);
  const sNow = simNow(db, now);
  const rhythm = s["agents.dayRhythm"];
  let gapH: number;
  switch (hint) {
    case "soon": gapH = rng.range(0.4, 1.4); break;
    case "a_few_hours": gapH = rng.range(2, 5); break;
    case "tomorrow": gapH = rng.range(10, 20); break;
    case "several_days": gapH = rng.range(40, 90); break;
    default: gapH = rng.jitter(14 - 11.5 * c.activityLevel, 0.4);
  }
  if (c.socialMode === "lurker" && !hint) gapH *= 1.3;
  if (c.socialMode === "poster" && !hint) gapH *= 0.8;
  // a quiet resident checks in less often, a loud one more (their own gaps only: what they said themselves keeps its length)
  if (rhythm && !hint) gapH /= voiceFactor(c);
  // The pace setting speeds up everyday check-ins; a resident who said "tomorrow" or "in a few days" keeps their own long gap. The monthly pace slows everyone when the month's budget is running short.
  if (hint !== "tomorrow" && hint !== "several_days") gapH *= s["agents.rhythmScale"];
  gapH *= monthlyPace(db, now).factor;
  let t = sNow + Math.max(0.25, gapH) * HOUR;

  // fit the schedule
  const avail = availabilityAt(c, t);
  if (avail === "asleep") t = nextWakeTime(c, t) + rng.range(2, 70) * MIN;
  else if (avail === "working" && rng.chance(0.45) && c.schedule.workEnd !== null) {
    const dayStart = startOfSimDay(t);
    t = dayStart + c.schedule.workEnd * HOUR + rng.range(0, 70) * MIN;
  }
  if (rhythm) {
    if (st?.hiatusUntilSim && t < st.hiatusUntilSim) t = st.hiatusUntilSim + rng.range(5, 120) * MIN;
    t = fitToDay(db, c, t, sNow, dailyTurnBudget(c, s["agents.turnsPerSimDay"], true), !!st);
    return t;
  }
  // action budget → roll to tomorrow morning
  if (st && turnsInSimDay(db, c.id, sNow) >= dailyTurnBudget(c, s["agents.turnsPerSimDay"], false)) {
    const tomorrow = startOfSimDay(sNow) + DAY;
    if (t < tomorrow) t = nextWakeTime(c, tomorrow) + rng.range(5, 90) * MIN;
  }
  if (st?.hiatusUntilSim && t < st.hiatusUntilSim) t = st.hiatusUntilSim + rng.range(5, 120) * MIN;
  return t;
}

/**
 * Own turns only (people-driven turns never come through here): put the planned time `t` on the resident's own day. A time outside their phone
 * windows (at work, mid-afternoon, just after waking) mostly moves to the next window; and the day's allowance is released along the windows, so
 * a turn that would be over what the day has released by then waits until it is allowed, and a spent day rolls to tomorrow's first window
 * (not "a little after waking") with the evening still ahead for the allowance that is left.
 */
function fitToDay(db: DB, c: Character, t0: number, sNow: number, budget: number, hasState: boolean): number {
  let t = t0;
  // outside a window: asleep always moves, the rest mostly (a post at work now and then is still a post at work)
  const snap = snapToWindow(c, t);
  if (!snap.inside && (availabilityAt(c, t) === "asleep" || rng.chance(0.8))) t = snap.t + rng.range(0, 25) * MIN;
  const today = dayIndexOf(sNow);
  const tDay = dayIndexOf(t);
  const used = hasState && tDay === today ? turnsInSimDay(db, c.id, sNow) : 0; // another day's allowance has not been touched
  if (used >= budget) {
    // the whole day is spent: tomorrow's first window (when t is already on a later day there is nothing to roll)
    if (tDay <= today) t = firstWindowStart(c, today + 1) + rng.range(0, 25) * MIN;
  } else if (allowedByNow(c, t, budget) <= used) {
    t = nextOpening(c, t, used, budget) + rng.range(0, 6) * MIN;
  }
  return Math.max(t, t0);
}

export function scheduleNextTurn(db: DB, charId: string, hint?: NextHint, now = Date.now()): string | null {
  const c = getCharacter(db, charId);
  if (!c || c.kind !== "ai" || c.isDormant) return null;
  if (openTurn(db, charId)) return null;
  const settings = getSettings(db);
  const clock = readClock(db);
  const sNow = simNow(db, now);
  const t = planNextTurnSim(db, c, hint, now);
  let runAt = now + (t - sNow) / clock.speed;
  runAt = Math.max(runAt, now + settings["agents.minTurnGapSec"] * 1000 * rng.range(0.8, 1.4));

  // unseen notifications pull the next turn in
  const unseen = db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE char_id = ? AND seen = 0 AND kind IN ('dm','reply','mention')`).get(charId) as { n: number };
  let priority = 20 + rng.int(0, 8);
  const st = getState(db, charId);
  if (unseen.n > 0) {
    // Somebody who can't act right now (asleep, on a break, or past their day's allowance) can't read them either. Pulling the turn in anyway made
    // every attempt skip itself and re-plan ~45 s later for as long as the gate lasted: harmless-looking when a day lasted an hour, hours of junk at real speed.
    const avail = availabilityAt(c, sNow);
    let openAt = sNow;
    if (avail === "asleep") openAt = nextWakeTime(c, sNow);
    if (st?.hiatusUntilSim && st.hiatusUntilSim > openAt) openAt = st.hiatusUntilSim;
    if (turnsInSimDay(db, charId, sNow) >= Math.ceil(dailyTurnBudget(c, settings["agents.turnsPerSimDay"], settings["agents.dayRhythm"]) * 1.5)) openAt = Math.max(openAt, nextWakeTime(c, startOfSimDay(sNow) + DAY));
    const waitSim = Math.max(0, openAt - sNow);
    const react = reactionDelaySimMs(c, avail === "asleep" ? "free" : avail, settings["agents.rhythmScale"]);
    runAt = Math.min(runAt, now + Math.max(settings["agents.minTurnGapSec"] * 1000, (waitSim + react) / clock.speed));
    priority = 55;
  }
  return enqueueJob(db, {
    kind: "agent_turn",
    charId,
    priority,
    runAt,
    // Unique per scheduling, by construction (a random token, not a counter or a timestamp). It used to be just turn:<id>:<turns so far + 1>, but a SKIPPED
    // turn (asleep, on a break, over the day's allowance) does not count as a turn, so the next scheduling reused the same key, the insert silently failed
    // (UNIQUE), and the "residents with no pending turn" fallback re-woke the resident ~30 s later, again and again. (A millisecond timestamp was the first
    // fix and still collided when two schedulings land in the same millisecond.) openTurn above already guarantees one open turn per resident.
    idempotencyKey: `turn:${charId}:${(st?.turnsTotal ?? 0) + 1}:${ID.correlation()}`,
    reason: unseen.n ? "unread notifications" : "own rhythm",
    now,
  });
}

/** Give every non-dormant AI without a pending turn one, spread out so startup is not a thundering herd. */
export function scheduleMissingTurns(db: DB, now = Date.now(), spreadMs = 90_000): number {
  const rows = db
    .prepare(
      `SELECT id FROM characters c WHERE kind='ai' AND is_dormant=0
         AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.char_id = c.id AND j.kind='agent_turn' AND j.status IN ('queued','leased'))`
    )
    .all() as { id: string }[];
  let n = 0;
  const shuffled = rng.shuffle(rows);
  shuffled.forEach((r, i) => {
    const jitter = (i / Math.max(1, shuffled.length)) * spreadMs + rng.range(0, 8000);
    const st = getState(db, r.id);
    const id = enqueueJob(db, { kind: "agent_turn", charId: r.id, priority: 20, runAt: now + 2000 + jitter, idempotencyKey: `turn:${r.id}:${(st?.turnsTotal ?? 0) + 1}:boot${Math.floor(now)}`, reason: "boot", now });
    if (id) n++;
  });
  return n;
}

/** After downtime / pause: spread overdue queued turns across a window instead of firing them all at once. */
export function staggerOverdue(db: DB, now: number, windowMs: number): number {
  const rows = db.prepare(`SELECT id FROM jobs WHERE status='queued' AND kind='agent_turn' AND run_at < ? ORDER BY priority DESC, run_at`).all(now) as { id: string }[];
  const up = db.prepare(`UPDATE jobs SET run_at = ?, updated_real = ? WHERE id = ?`);
  rows.forEach((r, i) => up.run(Math.round(now + 1500 + (i / Math.max(1, rows.length)) * windowMs + rng.range(0, 3000)), now, r.id));
  return rows.length;
}

/** Enforce `agents.maxActive`: park the quietest characters, wake others when there is room. */
export function rebalanceActiveSet(db: DB, now = Date.now()): { parked: number; woken: number } {
  const max = getSettings(db)["agents.maxActive"];
  const active = db.prepare(`SELECT id, activity_level FROM characters WHERE kind='ai' AND is_dormant=0`).all() as { id: string; activity_level: number }[];
  let parked = 0;
  let woken = 0;
  if (active.length > max) {
    const pressure = db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE char_id = ? AND seen = 0`);
    const ranked = active
      .map((a) => ({ ...a, score: a.activity_level + Math.min(1, ((pressure.get(a.id) as { n: number }).n) * 0.25) + rng.range(0, 0.1) }))
      .sort((a, b) => a.score - b.score);
    for (const r of ranked.slice(0, active.length - max)) {
      db.prepare(`UPDATE characters SET is_dormant = 1 WHERE id = ?`).run(r.id);
      db.prepare(`UPDATE jobs SET status='cancelled', finished_real=?, updated_real=? WHERE char_id=? AND kind='agent_turn' AND status='queued'`).run(now, now, r.id);
      parked++;
    }
  } else if (active.length < max) {
    const dormant = db.prepare(`SELECT id FROM characters WHERE kind='ai' AND is_dormant=1 AND died_sim IS NULL`).all() as { id: string }[];
    for (const r of rng.shuffle(dormant).slice(0, max - active.length)) {
      db.prepare(`UPDATE characters SET is_dormant = 0 WHERE id = ?`).run(r.id);
      woken++;
    }
    if (woken) scheduleMissingTurns(db, now, 60_000);
  }
  return { parked, woken };
}
