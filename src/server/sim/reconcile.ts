import type { DB } from "../db";
import { advanceClock, HOUR, readClock, simNow } from "../clock";
import { getSettings } from "../settings";
import { recordEvent } from "../world/events";
import { staggerOverdue } from "./scheduler";

export interface ReconcileResult {
  offlineMs: number;
  naturalSimMs: number;
  appliedSimMs: number;
  staggered: number;
}

/**
 * Startup reconciliation. The world is NOT simulated while the server is down. Instead the clock is allowed
 * to advance by the offline time (×speed) but at most `world.offlineCapSimHours`; overdue work is spread
 * out rather than fired in one burst, expired job leases are reclaimed by the normal claim path, and a clear
 * "server was offline" event is recorded so nobody is misled about what happened.
 */
export function reconcileOnStart(db: DB, now = Date.now(), previousHeartbeat?: number): ReconcileResult {
  const ws = db.prepare(`SELECT heartbeat_real FROM worker_status WHERE id = 1`).get() as { heartbeat_real: number | null } | undefined;
  const last = previousHeartbeat ?? ws?.heartbeat_real ?? 0;
  const clock = readClock(db);
  const offlineMs = last ? Math.max(0, now - last) : 0;
  let applied = 0;
  let natural = 0;
  if (offlineMs > 60_000 && clock.running) {
    natural = offlineMs * clock.speed;
    // A real-time clock (speed 1) is the real UTC time and is never pulled back; only a compressed clock needs a cap
    const realTime = clock.speed === 1;
    const cap = realTime ? Infinity : getSettings(db)["world.offlineCapSimHours"] * HOUR;
    applied = Math.min(natural, cap);
    if (natural > cap) advanceClock(db, applied - natural, now); // pull the anchor back: only `cap` of sim time passes
    const hours = Math.round((applied / HOUR) * 10) / 10;
    recordEvent(db, {
      kind: "offline_gap",
      summary: realTime
        ? `The server was offline for ${Math.round(offlineMs / 60_000)} minutes. Nothing was simulated meanwhile.`
        : `The server was offline for ${Math.round(offlineMs / 60_000)} minutes. Nothing was simulated meanwhile; the world clock skipped ahead ${hours}h.`,
      significance: 3,
      simTime: simNow(db, now),
      storylineId: null,
    });
  }
  // Everything that came due while we were away is spread across the next few minutes. How wide depends on how overdue the queue is, not only on how long
  // THIS restart took: after a long pause (say the budget ran out for hours) a two-minute deploy must not release every resident in the same half minute.
  const oldest = (db.prepare(`SELECT MIN(run_at) AS t FROM jobs WHERE status = 'queued' AND kind = 'agent_turn' AND run_at < ?`).get(now) as { t: number | null }).t;
  const overdueMs = oldest === null ? 0 : now - oldest;
  const staggered = staggerOverdue(db, now, Math.min(10 * 60_000, Math.max(30_000, Math.max(offlineMs, overdueMs) / 20)));
  return { offlineMs, naturalSimMs: natural, appliedSimMs: applied, staggered };
}
