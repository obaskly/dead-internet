import type { DB } from "../db";
import { clamp, clamp01 } from "../util/text";
import { DAY } from "../clock";
import type { RelStatus, Relationship, Tone, Traits } from "./types";

function rowToRel(r: Record<string, any>): Relationship {
  return {
    charId: r.char_id,
    otherId: r.other_id,
    familiarity: r.familiarity,
    trust: r.trust,
    affection: r.affection,
    respect: r.respect,
    tension: r.tension,
    status: r.status,
    label: r.label,
    summary: r.summary,
    interactionCount: r.interaction_count,
    lastInteractionSim: r.last_interaction_sim,
    isPublic: !!r.is_public,
    pinnedStatus: !!r.pinned_status,
  };
}

export function getRel(db: DB, a: string, b: string): Relationship | null {
  const r = db.prepare(`SELECT * FROM relationships WHERE char_id = ? AND other_id = ?`).get(a, b);
  return r ? rowToRel(r as Record<string, any>) : null;
}

export function ensureRel(db: DB, a: string, b: string, simTime: number): Relationship {
  db.prepare(`INSERT INTO relationships (char_id, other_id, updated_sim) VALUES (?,?,?) ON CONFLICT DO NOTHING`).run(a, b, simTime);
  return getRel(db, a, b)!;
}

/** Seed / override a directed relationship. */
export function setRelationship(
  db: DB,
  a: string,
  b: string,
  v: Partial<Pick<Relationship, "familiarity" | "trust" | "affection" | "respect" | "tension" | "status" | "label" | "summary" | "isPublic">> & { pinned?: boolean },
  simTime: number
): void {
  const cur = ensureRel(db, a, b, simTime);
  db.prepare(
    `UPDATE relationships SET familiarity=?, trust=?, affection=?, respect=?, tension=?, status=?, label=?, summary=?, is_public=?, pinned_status=?, updated_sim=?, last_interaction_sim=COALESCE(last_interaction_sim, ?)
      WHERE char_id=? AND other_id=?`
  ).run(
    v.familiarity ?? cur.familiarity, v.trust ?? cur.trust, v.affection ?? cur.affection, v.respect ?? cur.respect, v.tension ?? cur.tension,
    v.status ?? cur.status, v.label ?? cur.label, v.summary ?? cur.summary, (v.isPublic ?? cur.isPublic) ? 1 : 0, (v.pinned ?? cur.pinnedStatus) ? 1 : 0, simTime, simTime, a, b
  );
  logRelationship(db, getRel(db, a, b)!, "established backstory", simTime);
}

export function deriveStatus(r: Pick<Relationship, "familiarity" | "affection" | "trust" | "tension" | "respect" | "status" | "pinnedStatus">): RelStatus {
  const prev = r.status;
  if (r.pinnedStatus) {
    if (prev === "partner" && r.tension >= 0.75 && r.affection <= -0.2) return "ex";
    if (prev === "colleague" && r.tension >= 0.6 && r.respect < 0.45) return "rival";
    if (prev === "family" && r.tension >= 0.85 && r.affection <= -0.4) return "estranged";
    return prev;
  }
  if (r.tension >= 0.65 && r.affection < 0) return "rival";
  if ((prev === "friend" || prev === "close_friend") && r.affection < 0.05 && r.tension > 0.35) return "estranged";
  if (r.familiarity < 0.1) return "stranger";
  if (r.affection >= 0.55 && r.trust >= 0.65 && r.familiarity >= 0.5) return "close_friend";
  if (r.affection >= 0.25 && r.familiarity >= 0.25) return "friend";
  if (prev === "estranged" && r.tension > 0.2) return "estranged";
  return "acquaintance";
}

export interface RelDelta {
  trust?: number;
  affection?: number;
  respect?: number;
  tension?: number;
}

/** Append one row to the relationship timeline (never updated, never deleted). */
export function logRelationship(db: DB, rel: Relationship, cause: string, simTime: number): void {
  db.prepare(
    `INSERT INTO relationship_history (char_id, other_id, familiarity, trust, affection, respect, tension, status, cause, sim_time, created_real)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`
  ).run(rel.charId, rel.otherId, rel.familiarity, rel.trust, rel.affection, rel.respect, rel.tension, rel.status, cause.slice(0, 200), simTime, Date.now());
}

/** Apply bounded deltas to the directed relationship a→b; returns before/after status. Every meaningful change is logged with its cause. */
export function applyDelta(db: DB, a: string, b: string, d: RelDelta, simTime: number, cause = ""): { before: RelStatus; after: RelStatus; rel: Relationship } {
  const cur = ensureRel(db, a, b, simTime);
  const next = {
    trust: clamp01(cur.trust + (d.trust ?? 0)),
    affection: clamp(cur.affection + (d.affection ?? 0), -1, 1),
    respect: clamp01(cur.respect + (d.respect ?? 0)),
    tension: clamp01(cur.tension + (d.tension ?? 0)),
  };
  const status = deriveStatus({ ...cur, ...next });
  db.prepare(`UPDATE relationships SET trust=?, affection=?, respect=?, tension=?, status=?, updated_sim=? WHERE char_id=? AND other_id=?`).run(
    next.trust, next.affection, next.respect, next.tension, status, simTime, a, b
  );
  const moved = Math.abs(next.trust - cur.trust) + Math.abs(next.affection - cur.affection) + Math.abs(next.respect - cur.respect) + Math.abs(next.tension - cur.tension);
  const rel = { ...cur, ...next, status };
  if (moved >= 0.015 || status !== cur.status) logRelationship(db, rel, cause || (status !== cur.status ? `became ${status}` : "interaction"), simTime);
  return { before: cur.status, after: status, rel };
}

/** Both sides grow more familiar with every interaction (diminishing returns). */
export function touchInteraction(db: DB, a: string, b: string, simTime: number, weight = 1): void {
  for (const [x, y] of [[a, b], [b, a]] as const) {
    const cur = ensureRel(db, x, y, simTime);
    const fam = clamp01(cur.familiarity + 0.045 * weight * (1 - cur.familiarity));
    const status = deriveStatus({ ...cur, familiarity: fam });
    db.prepare(`UPDATE relationships SET familiarity=?, interaction_count=interaction_count+1, last_interaction_sim=?, status=?, updated_sim=? WHERE char_id=? AND other_id=?`).run(fam, simTime, status, simTime, x, y);
  }
}

/** How a message tone lands on the *recipient's* view of the sender. Scaled by the recipient's personality. */
const TONE_EFFECT: Record<Tone, Required<RelDelta>> = {
  supportive: { trust: 0.04, affection: 0.05, respect: 0.02, tension: -0.04 },
  neutral: { trust: 0.005, affection: 0.005, respect: 0, tension: -0.005 },
  disagree: { trust: -0.01, affection: -0.015, respect: 0.01, tension: 0.07 },
  hostile: { trust: -0.07, affection: -0.09, respect: -0.05, tension: 0.2 },
  playful: { trust: 0.02, affection: 0.04, respect: 0, tension: -0.03 },
  curious: { trust: 0.015, affection: 0.02, respect: 0.02, tension: -0.01 },
  apologetic: { trust: 0.03, affection: 0.03, respect: 0.01, tension: -0.12 },
  flirty: { trust: 0.01, affection: 0.05, respect: 0, tension: 0 },
  dismissive: { trust: -0.03, affection: -0.04, respect: -0.03, tension: 0.07 },
};

export function toneDeltaForRecipient(tone: Tone, recipient: Traits): RelDelta {
  const t = TONE_EFFECT[tone] ?? TONE_EFFECT.neutral;
  const negative = tone === "hostile" || tone === "dismissive" || tone === "disagree";
  const sens = negative ? 0.7 + recipient.neuroticism * 0.8 - recipient.agreeableness * 0.25 : 0.8 + recipient.trusting * 0.5;
  return { trust: t.trust * sens, affection: t.affection * sens, respect: t.respect * sens, tension: t.tension * (negative ? sens : 1) };
}

/** The sender's own gut reaction to what they just said (small). */
export function toneDeltaForSender(tone: Tone): RelDelta {
  const t = TONE_EFFECT[tone] ?? TONE_EFFECT.neutral;
  return { affection: t.affection * 0.3, tension: tone === "hostile" ? 0.12 : tone === "disagree" ? 0.04 : t.tension * 0.4, trust: 0 };
}

/** Grudges soften and awkwardness fades as simulated time passes. */
export function decayTensions(db: DB, simElapsedMs: number): void {
  const days = simElapsedMs / DAY;
  if (days <= 0) return;
  // a real grudge (tension above half) fades slowly; ordinary awkwardness fades at the usual pace
  db.prepare(`UPDATE relationships SET tension = tension * ? WHERE tension > 0.5`).run(Math.pow(0.98, days));
  db.prepare(`UPDATE relationships SET tension = tension * ? WHERE tension > 0.005 AND tension <= 0.5`).run(Math.pow(0.94, days));
  db.prepare(`UPDATE relationships SET familiarity = MAX(0, familiarity - ?) WHERE familiarity > 0.05 AND pinned_status = 0 AND status IN ('acquaintance','friend')`).run(0.002 * days);
}

export interface RelWithName extends Relationship {
  username: string;
  name: string;
}

export function topRelationships(db: DB, charId: string, limit = 6, mustInclude: string[] = []): RelWithName[] {
  const rows = db
    .prepare(
      `SELECT r.*, c.username, c.name FROM relationships r JOIN characters c ON c.id = r.other_id
        WHERE r.char_id = ? AND (r.familiarity > 0.08 OR r.status NOT IN ('stranger'))
        ORDER BY (r.familiarity + ABS(r.affection) + r.tension) DESC, r.last_interaction_sim DESC LIMIT ?`
    )
    .all(charId, limit) as Record<string, any>[];
  const out = rows.map((r) => ({ ...rowToRel(r), username: r.username, name: r.name }));
  for (const id of mustInclude) {
    if (out.some((o) => o.otherId === id)) continue;
    const r = db.prepare(`SELECT r.*, c.username, c.name FROM relationships r JOIN characters c ON c.id = r.other_id WHERE r.char_id = ? AND r.other_id = ?`).get(charId, id) as Record<string, any> | undefined;
    if (r) out.push({ ...rowToRel(r), username: r.username, name: r.name });
  }
  return out;
}
