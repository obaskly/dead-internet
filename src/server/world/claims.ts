import type { DB } from "../db";
import { ID } from "../util/ids";
import { rng } from "../util/rng";
import { clamp, keywords, oneLine } from "../util/text";
import { recordEvent } from "./events";
import { addMemory } from "./memory";
import { getCharacter, usernameOf } from "./characters";

export type Stance = "believes" | "doubts" | "disbelieves" | "unsure";

export interface Claim {
  id: string;
  text: string;
  status: "unverified" | "corroborated" | "debunked" | "disputed";
  spreadCount: number;
  originCharId: string | null;
  createdSim: number;
}

export function createClaim(
  db: DB,
  c: { text: string; originPostId?: string | null; originCharId?: string | null; groundTruth?: "true" | "false" | "partial" | "unknowable"; note?: string; storylineId?: string | null; keywords?: string[]; simTime: number }
): string {
  const id = ID.claim();
  db.prepare(
    `INSERT INTO claims (id, text, origin_post_id, origin_char_id, ground_truth, ground_truth_note, storyline_id, keywords, created_sim, updated_sim)
     VALUES (?,?,?,?,?,?,?,?,?,?)`
  ).run(id, oneLine(c.text, 300), c.originPostId ?? null, c.originCharId ?? null, c.groundTruth ?? "unknowable", c.note ?? "", c.storylineId ?? null, JSON.stringify(c.keywords ?? keywords(c.text, 6)), c.simTime, c.simTime);
  return id;
}

export function getClaim(db: DB, id: string): (Claim & { groundTruth: string }) | null {
  const r = db.prepare(`SELECT * FROM claims WHERE id = ?`).get(id) as Record<string, any> | undefined;
  return r ? { id: r.id, text: r.text, status: r.status, spreadCount: r.spread_count, originCharId: r.origin_char_id, createdSim: r.created_sim, groundTruth: r.ground_truth } : null;
}

export function setBelief(db: DB, charId: string, claimId: string, stance: Stance, confidence: number, sourceCharId: string | null, simTime: number, learnedTruth = false, reason = ""): void {
  db.prepare(`INSERT INTO belief_history (char_id, claim_id, stance, confidence, reason, sim_time, created_real) VALUES (?,?,?,?,?,?,?)`).run(
    charId, claimId, stance, clamp(confidence, 0, 1), (reason || (learnedTruth ? "verified the truth" : sourceCharId ? "heard it from someone" : "reconsidered")).slice(0, 200), simTime, Date.now()
  );
  db.prepare(
    `INSERT INTO beliefs (char_id, claim_id, stance, confidence, source_char_id, learned_truth, updated_sim) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(char_id, claim_id) DO UPDATE SET stance=excluded.stance, confidence=excluded.confidence,
       source_char_id=COALESCE(excluded.source_char_id, beliefs.source_char_id), learned_truth=MAX(beliefs.learned_truth, excluded.learned_truth), updated_sim=excluded.updated_sim`
  ).run(charId, claimId, stance, clamp(confidence, 0, 1), sourceCharId, learnedTruth ? 1 : 0, simTime);
}

export function beliefsFor(db: DB, charId: string, claimIds: string[]): Map<string, { stance: Stance; confidence: number; learnedTruth: boolean }> {
  const out = new Map<string, { stance: Stance; confidence: number; learnedTruth: boolean }>();
  if (!claimIds.length) return out;
  const rows = db.prepare(`SELECT claim_id, stance, confidence, learned_truth FROM beliefs WHERE char_id = ? AND claim_id IN (${claimIds.map(() => "?").join(",")})`).all(charId, ...claimIds) as any[];
  for (const r of rows) out.set(r.claim_id, { stance: r.stance, confidence: r.confidence, learnedTruth: !!r.learned_truth });
  return out;
}

export function claimsKnownBy(db: DB, charId: string, limit = 5): { id: string; text: string; status: string; stance: Stance; confidence: number }[] {
  return db
    .prepare(
      `SELECT c.id, c.text, c.status, b.stance, b.confidence FROM beliefs b JOIN claims c ON c.id = b.claim_id
        WHERE b.char_id = ? ORDER BY b.updated_sim DESC LIMIT ?`
    )
    .all(charId, limit) as any[];
}

const INVESTIGATIVE = /journalist|reporter|editor|analyst|researcher|detective|investigat|engineer|scientist|auditor|librarian/i;

/**
 * Deterministic resolution of an "investigate" action. The model decides *to* investigate; the world
 * decides whether the investigation finds anything. Unknowable (made-up) claims can never be proven.
 */
export function investigateClaim(
  db: DB,
  charId: string,
  claimId: string,
  simTime: number
): { outcome: "found_truth" | "inconclusive" | "nothing_to_find"; truth?: "true" | "false" | "partial"; note?: string } {
  const c = getCharacter(db, charId);
  const claim = db.prepare(`SELECT * FROM claims WHERE id = ?`).get(claimId) as Record<string, any> | undefined;
  if (!c || !claim) return { outcome: "nothing_to_find" };
  if (claim.ground_truth === "unknowable") return { outcome: "inconclusive" };
  const evidence = (db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE claim_id = ? AND claim_role IN ('evidence','correction')`).get(claimId) as { n: number }).n;
  const chance = clamp(0.14 + 0.3 * c.traits.curiosity + 0.18 * c.traits.conscientiousness + (INVESTIGATIVE.test(c.occupation) ? 0.2 : 0) + Math.min(0.2, evidence * 0.06), 0.1, 0.85);
  if (rng.next() >= chance) return { outcome: "inconclusive" };
  return { outcome: "found_truth", truth: claim.ground_truth, note: claim.ground_truth_note };
}

/**
 * When someone who *actually learned the truth* publishes evidence/correction, the claim's public
 * status can change. An unverified correction merely makes the claim "disputed".
 */
export function applyPublication(db: DB, claimId: string, authorId: string, role: "evidence" | "correction", simTime: number, causeEventId: string | null): void {
  const claim = db.prepare(`SELECT * FROM claims WHERE id = ?`).get(claimId) as Record<string, any> | undefined;
  if (!claim) return;
  const belief = db.prepare(`SELECT learned_truth FROM beliefs WHERE char_id = ? AND claim_id = ?`).get(authorId, claimId) as { learned_truth: number } | undefined;
  const who = usernameOf(db, authorId);
  if (belief?.learned_truth && claim.ground_truth !== "unknowable") {
    const status = claim.ground_truth === "false" ? "debunked" : "corroborated";
    if (claim.status !== status) {
      db.prepare(`UPDATE claims SET status = ?, updated_sim = ? WHERE id = ?`).run(status, simTime, claimId);
      recordEvent(db, {
        kind: status === "debunked" ? "claim_debunked" : "claim_corroborated",
        actorId: authorId,
        summary: `@${who} published evidence that ${status === "debunked" ? "debunks" : "corroborates"}: “${oneLine(claim.text, 120)}”`,
        causeEventId,
        dedupeKey: `claim-status:${claimId}:${status}`,
        storylineId: claim.storyline_id ?? undefined,
        simTime,
      });
    }
  } else if (role === "correction" && claim.status === "unverified") {
    db.prepare(`UPDATE claims SET status = 'disputed', updated_sim = ? WHERE id = ?`).run(simTime, claimId);
  }
}

export function noteSpread(db: DB, claimId: string, authorId: string, causeEventId: string | null, simTime: number): void {
  db.prepare(`UPDATE claims SET spread_count = spread_count + 1, updated_sim = ? WHERE id = ?`).run(simTime, claimId);
  const c = db.prepare(`SELECT spread_count, text, storyline_id FROM claims WHERE id = ?`).get(claimId) as { spread_count: number; text: string; storyline_id: string | null } | undefined;
  if (c && [3, 8, 20].includes(c.spread_count)) {
    recordEvent(db, {
      kind: "rumor_spread",
      actorId: authorId,
      summary: `A claim is spreading (${c.spread_count} posts): “${oneLine(c.text, 120)}”`,
      causeEventId,
      dedupeKey: `claim-spread:${claimId}:${c.spread_count}`,
      significance: c.spread_count >= 8 ? 7 : 5,
      storylineId: c.storyline_id ?? undefined,
      simTime,
    });
  }
}

export { addMemory };
