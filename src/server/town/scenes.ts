import type { DB } from "../db";
import { tx } from "../db";
import { DAY, HOUR, MIN } from "../clock";
import { getSettings } from "../settings";
import { ID } from "../util/ids";
import { readPaceFactor } from "../sim/pace";
import { enqueueJob } from "../sim/scheduler";
import { contentViolation, integrityViolation } from "../agents/integrity";
import { listAiCharacters } from "../world/characters";
import type { Character } from "../world/types";
import { seeded } from "./layout";
import { townContext } from "./whereabouts";

/**
 * Scenes: the few lines two residents said to each other when they really were in the same place (a kept plan, or a run-in between people
 * who like each other). This file decides WHICH meetings get one and reads them back; agents/scene.ts writes the words (one small model call).
 * A meeting that does not get a scene is still remembered, in plain words, exactly as before: a scene only adds to it.
 *
 * Nothing here is public. The operator sees counts; the map may show one ordinary line as a speech bubble while the two are still there.
 */

export const SCENE_PRIORITY = 22; // below PERSON_PRIORITY: scenes wait for the reserve, and never push a person's message back
export const SCENE_BUBBLE_MS = 40 * MIN;
const PLAN_WINDOW_MS = 4 * HOUR;
const ENCOUNTER_WINDOW_MS = 2 * HOUR;
const PER_RESIDENT_PER_DAY = 2;
const MAX_PER_TICK = 4;
const ENCOUNTER_SHARE = 0.35; // of the run-ins that qualify, how many get a scene
const STALE_REAL_MS = 2 * HOUR;

/** What no resident may be given a reason to talk about: the town's mysteries are for them to notice themselves. */
const MYSTERY = /\b(walls?|bricked|ferr(?:y|ies)|lighthouse|boats?)\b/i;
/** Words that would break the illusion that these are ordinary people. Narrow on purpose: "machine" (an espresso machine), "model" (a train model) and "code" (a postcode) are everyday. */
const MACHINE =
  /\bAI\b|\ba\.i\.|\bbots?\b|\brobots?\b|\bchatbots?\b|artificial|language model|simulat\w*|\bLLM\b|\bNPC\b|algorithm\w*|\bprompt\b|\bdatabase\b|\bprogrammed\b|anthropic|openai|chatgpt|DEAD (WORLD|INTERNET)/i;

/** Why a line may not be used, or null. Applies to every word a scene writes. */
export function sceneProblem(text: string): string | null {
  if (!text) return null;
  if (MYSTERY.test(text)) return "touches on something the town does not talk about";
  if (MACHINE.test(text)) return "breaks the illusion";
  return integrityViolation(text) ?? contentViolation(text);
}

/** The profile text a scene writer is handed for one resident (agents/scene.ts `sheet`): what could make them talk about a mystery. */
function profileText(c: Character): string {
  return [c.name, c.occupation, c.location ?? "", c.personalitySummary, c.interests.join(" "), JSON.stringify(c.voice), c.identity.wild?.persona ?? ""].join("\n");
}

/**
 * Residents whose own profile names one of the town's mysteries (a retired ferry captain, a deckhand): the writer is given that profile and
 * talks about it, and the check then drops the whole scene. They are left out up front, so no call and no slot of the day is spent on a scene
 * that cannot be used. A meeting of theirs is still remembered in plain words, exactly as before.
 */
export function mysteryProne(db: DB): Set<string> {
  const out = new Set<string>();
  for (const c of listAiCharacters(db)) if (MYSTERY.test(profileText(c))) out.add(c.id);
  return out;
}

export interface SceneRow {
  seq: number;
  id: string;
  kind: "plan" | "encounter";
  refId: string;
  aId: string;
  bId: string;
  place: string;
  simTime: number;
  status: "queued" | "done" | "filtered" | "failed";
  transcript: { who: "a" | "b"; text: string }[];
  overheard: { who: "a" | "b"; text: string }[];
}

function parseLines(raw: string): { who: "a" | "b"; text: string }[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((l) => l && (l.who === "a" || l.who === "b") && typeof l.text === "string") : [];
  } catch {
    return [];
  }
}

export function loadScene(db: DB, id: string): SceneRow | null {
  const r = db.prepare(`SELECT * FROM scenes WHERE id = ?`).get(id) as Record<string, any> | undefined;
  if (!r) return null;
  return { seq: r.seq, id: r.id, kind: r.kind, refId: r.ref_id, aId: r.a_id, bId: r.b_id, place: r.place, simTime: r.sim_time, status: r.status, transcript: parseLines(r.transcript), overheard: parseLines(r.overheard) };
}

interface Candidate {
  kind: "plan" | "encounter";
  refId: string;
  a: string;
  b: string;
  place: string;
  simTime: number;
}

const START = (nowSim: number) => nowSim - DAY;

/**
 * Pick the meetings that deserve a conversation and queue one job for each. Cheap (a few small queries), idempotent (a meeting has at most
 * one scene), and bounded: `town.maxScenesPerDay` for the town, two a day for any one resident. Kept plans always come before run-ins.
 * Called from the slow maintenance tick. Returns how many were queued.
 */
export function enqueueScenes(db: DB, nowSim: number, nowReal: number): number {
  const s = getSettings(db);
  if (!s["town.scenes"]) return 0;

  // a scene whose job died or never ran must not hold a slot forever
  db.prepare(`UPDATE scenes SET status = 'failed' WHERE status = 'queued' AND created_real < ?`).run(nowReal - STALE_REAL_MS);

  const dayCap = s["town.maxScenesPerDay"];
  if (dayCap <= 0) return 0;
  const today = (db.prepare(`SELECT COUNT(*) AS n FROM scenes WHERE sim_time > ? AND status IN ('queued', 'done', 'filtered')`).get(START(nowSim)) as { n: number }).n;
  let room = Math.min(MAX_PER_TICK, dayCap - today);
  if (room <= 0) return 0;

  const perPerson = new Map<string, number>();
  for (const r of db
    .prepare(`SELECT who, COUNT(*) AS n FROM (SELECT a_id AS who FROM scenes WHERE sim_time > ? AND status IN ('queued','done','filtered') UNION ALL SELECT b_id FROM scenes WHERE sim_time > ? AND status IN ('queued','done','filtered')) GROUP BY who`)
    .all(START(nowSim), START(nowSim)) as { who: string; n: number }[]) perPerson.set(r.who, r.n);

  const usable = new Set(
    (db.prepare(`SELECT id FROM characters WHERE kind = 'ai' AND is_dormant = 0`).all() as { id: string }[]).map((r) => r.id)
  );
  const prone = mysteryProne(db);
  const ctx = townContext(db, nowSim);
  const placeOk = (id: string) => {
    const name = ctx.places.get(id)?.name ?? id;
    return !MYSTERY.test(name) && !MYSTERY.test(id);
  };
  const free = (a: string, b: string) => usable.has(a) && usable.has(b) && !prone.has(a) && !prone.has(b) && (perPerson.get(a) ?? 0) < PER_RESIDENT_PER_DAY && (perPerson.get(b) ?? 0) < PER_RESIDENT_PER_DAY;

  const picked: Candidate[] = [];
  const take = (c: Candidate) => {
    picked.push(c);
    perPerson.set(c.a, (perPerson.get(c.a) ?? 0) + 1);
    perPerson.set(c.b, (perPerson.get(c.b) ?? 0) + 1);
    room--;
  };

  // 1. plans that were kept (on time or late): the two came to talk, so there is always something said
  const plans = db
    .prepare(
      `SELECT id, proposer_id, invitee_id, place, start_sim FROM plans
        WHERE status IN ('kept', 'late') AND resolved_sim > ? AND NOT EXISTS (SELECT 1 FROM scenes sc WHERE sc.kind = 'plan' AND sc.ref_id = plans.id)
        ORDER BY resolved_sim ASC LIMIT 12`
    )
    .all(nowSim - PLAN_WINDOW_MS) as { id: string; proposer_id: string; invitee_id: string; place: string; start_sim: number }[];
  for (const p of plans) {
    if (room <= 0) break;
    if (!free(p.proposer_id, p.invitee_id) || !placeOk(p.place)) continue;
    take({ kind: "plan", refId: p.id, a: p.proposer_id < p.invitee_id ? p.proposer_id : p.invitee_id, b: p.proposer_id < p.invitee_id ? p.invitee_id : p.proposer_id, place: p.place, simTime: p.start_sim + 35 * MIN });
  }

  // 2. run-ins between people who get on: only some, and not while the world is already stretching to afford itself
  if (room > 0 && readPaceFactor(db) < 3) {
    const rel = db.prepare(`SELECT familiarity, affection, tension FROM relationships WHERE char_id = ? AND other_id = ?`);
    const encs = db
      .prepare(
        `SELECT e.id, e.a_id, e.b_id, e.place, e.sim_time FROM encounters e
          WHERE e.sim_time > ? AND e.sim_time <= ? AND e.kind <> 'work' AND NOT EXISTS (SELECT 1 FROM scenes sc WHERE sc.kind = 'encounter' AND sc.ref_id = e.id)
          ORDER BY e.sim_time DESC LIMIT 40`
      )
      .all(nowSim - ENCOUNTER_WINDOW_MS, nowSim) as { id: string; a_id: string; b_id: string; place: string; sim_time: number }[];
    for (const e of encs) {
      if (room <= 0) break;
      if (seeded(`scene-roll:${e.id}`)() >= ENCOUNTER_SHARE) continue;
      if (!free(e.a_id, e.b_id) || !placeOk(e.place)) continue;
      const ab = rel.get(e.a_id, e.b_id) as { familiarity: number; affection: number; tension: number } | undefined;
      const ba = rel.get(e.b_id, e.a_id) as { familiarity: number; affection: number; tension: number } | undefined;
      if (!ab || !ba) continue;
      const warm = (r: { familiarity: number; affection: number; tension: number }) => r.familiarity >= 0.3 && r.affection >= 0.1 && r.tension <= 0.4;
      if (!warm(ab) || !warm(ba)) continue;
      take({ kind: "encounter", refId: e.id, a: e.a_id, b: e.b_id, place: e.place, simTime: e.sim_time });
    }
  }
  if (!picked.length) return 0;

  let queued = 0;
  tx(db, () => {
    for (const c of picked) {
      const id = ID.action().replace("act_", "scn_");
      const r = db
        .prepare(`INSERT OR IGNORE INTO scenes (id, kind, ref_id, a_id, b_id, place, sim_time, status, created_real) VALUES (?,?,?,?,?,?,?,'queued',?)`)
        .run(id, c.kind, c.refId, c.a, c.b, c.place, c.simTime, nowReal);
      if (!r.changes) continue;
      enqueueJob(db, {
        kind: "scene",
        priority: SCENE_PRIORITY,
        runAt: nowReal + 2_000 + Math.floor(seeded(`scene-at:${id}`)() * 20_000),
        payload: { sceneId: id },
        idempotencyKey: `scene:${c.kind}:${c.refId}`,
        maxAttempts: 3,
        reason: "scene",
        now: nowReal,
      });
      queued++;
    }
  });
  return queued;
}

/** For the operator's overview: how scenes have gone lately. */
export function sceneStats(db: DB, nowSim: number): { last24h: Record<string, number>; byKind: Record<string, number>; total: number } {
  const rows = db.prepare(`SELECT status, kind, COUNT(*) AS n FROM scenes WHERE sim_time > ? GROUP BY status, kind`).all(START(nowSim)) as { status: string; kind: string; n: number }[];
  const last24h: Record<string, number> = {};
  const byKind: Record<string, number> = {};
  for (const r of rows) {
    last24h[r.status] = (last24h[r.status] ?? 0) + r.n;
    if (r.status === "done") byKind[r.kind] = (byKind[r.kind] ?? 0) + r.n;
  }
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM scenes`).get() as { n: number }).n;
  return { last24h, byKind, total };
}

export interface SceneBubble {
  place: string;
  text: string;
  ago: number;
}

/**
 * Who is saying something, right now, at the place they met: one ordinary line of a finished scene, changing every few minutes while
 * they stay. The writer picked the lines that are pure small talk and the code checked them again; anything private is never in here.
 * Returned by the speaker's id; the caller still has to check they really are at that place (the map knows where everybody is).
 */
export function sceneBubbles(db: DB, nowSim: number): Map<string, SceneBubble> {
  const out = new Map<string, SceneBubble>();
  if (!getSettings(db)["town.sceneBubbles"]) return out;
  const rows = db
    .prepare(`SELECT id, a_id, b_id, place, sim_time, overheard FROM scenes WHERE status = 'done' AND sim_time > ? AND sim_time <= ? ORDER BY sim_time DESC LIMIT 20`)
    .all(nowSim - SCENE_BUBBLE_MS, nowSim) as { id: string; a_id: string; b_id: string; place: string; sim_time: number; overheard: string }[];
  for (const r of rows) {
    const lines = parseLines(r.overheard).filter((l) => !sceneProblem(l.text));
    if (!lines.length) continue;
    const step = Math.max(0, Math.floor((nowSim - r.sim_time) / (3 * MIN)));
    const line = lines[step % lines.length];
    const speaker = line.who === "a" ? r.a_id : r.b_id;
    if (out.has(speaker)) continue;
    out.set(speaker, { place: r.place, text: line.text, ago: Math.floor(((nowSim - r.sim_time) % (3 * MIN)) / MIN) });
  }
  return out;
}
