import type { DB } from "../db";
import { MIN } from "../clock";
import { seeded } from "./geometry";

/**
 * A plan two residents made ("coffee at Grindhouse tomorrow at 10:00") puts each of them at that place for a while. This file answers one
 * question for the whereabouts code: which confirmed plans is this person due at, and when do they really turn up? Nothing here knows about
 * the map: it only reads the `plans` table and a seeded roll, so a plan's outcome is the same however many times it is asked.
 *
 * Whether somebody goes at all, and whether they are late, is decided ONCE per plan and person from a seeded roll (a small chance of a flake,
 * a larger one of ten or twenty minutes late), so the map, the resident's own prompt and the resolver all agree.
 */

/** How long a plan keeps the two of them there. */
export const STAY_MS = 75 * MIN;
/** The moment the resolver looks at who actually showed up. */
export const CHECK_AFTER_MS = 35 * MIN;

export interface Stint {
  planId: string;
  place: string;
  /** when this person actually arrives (the plan's start plus any lateness) */
  from: number;
  to: number;
  /** the other party */
  withId: string;
  lateMs: number;
}

export interface Attendance {
  goes: boolean;
  lateMs: number;
}

/** Does this person turn up for this plan, and how late? Stable: the same answer every time it is asked. */
export function attendance(planId: string, charId: string, flakeChance: number): Attendance {
  const r = seeded(`plan-turnup:${planId}:${charId}`);
  if (r() < flakeChance) return { goes: false, lateMs: 0 };
  const late = r() < 0.22;
  return { goes: true, lateMs: late ? Math.round((8 + r() * 17) * MIN) : 0 };
}

interface PlanRow {
  id: string;
  proposer_id: string;
  invitee_id: string;
  place: string;
  start_sim: number;
}

/** Plans further than this from now (either way) change nobody's whereabouts for the questions asked of the map. */
const WINDOW_MS = 36 * 60 * MIN;

/**
 * Every plan that is confirmed, or was and has played out lately, as a per-person list of stints. Only plans within a day and a half of
 * `nowSim` are read (a plan that is long over, or days away, changes nobody's whereabouts).
 */
export function loadStints(db: DB, nowSim: number, flakeChance: number): Map<string, Stint[]> {
  const out = new Map<string, Stint[]>();
  const rows = db
    .prepare(`SELECT id, proposer_id, invitee_id, place, start_sim FROM plans WHERE status IN ('confirmed','kept','late','stood_up') AND start_sim <= ? AND start_sim >= ?`)
    .all(nowSim + WINDOW_MS, nowSim - WINDOW_MS) as PlanRow[];
  for (const p of rows) {
    for (const [me, them] of [[p.proposer_id, p.invitee_id], [p.invitee_id, p.proposer_id]] as const) {
      const a = attendance(p.id, me, flakeChance);
      if (!a.goes) continue;
      const list = out.get(me) ?? [];
      list.push({ planId: p.id, place: p.place, from: p.start_sim + a.lateMs, to: p.start_sim + STAY_MS, withId: them, lateMs: a.lateMs });
      out.set(me, list);
    }
  }
  return out;
}

/** The stint this person is in at `now`, if any. */
export function stintAt(stints: Map<string, Stint[]> | undefined, charId: string, now: number): Stint | null {
  const list = stints?.get(charId);
  if (!list) return null;
  for (const s of list) if (now >= s.from && now < s.to) return s;
  return null;
}
