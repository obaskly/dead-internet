import fs from "node:fs";
import path from "node:path";
import type { DB } from "../db";
import { tx } from "../db";
import { DEFAULT_SIM_SPEED } from "../config";
import { simNow } from "../clock";
import { getFlag, setFlag, setSetting } from "../settings";
import { recordEvent } from "../world/events";
import { logger } from "../util/log";

const log = logger("utc");

/** Set once the world's clock has been put on real UTC. */
export const UTC_FLAG = "clock.utc1";

/**
 * Every stored simulated timestamp is named `*_sim`, `sim_time` or `sim_ms` (the convention in db/migrations.ts), so a new
 * column that follows it is covered automatically. The test suite checks that nothing "sim"-named slips through.
 */
const SIM_COLUMN = /(_sim|^sim_time|^sim_ms)$/;
/** Real sim times are epoch milliseconds (around 1.8e12). Anything far smaller is a "none yet" placeholder (0) and stays as it is. */
const PLACEHOLDER_CEILING = 1e11;

export function simTimeColumns(db: DB): { table: string; column: string }[] {
  const out: { table: string; column: string }[] = [];
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('sim_clock', '_migrations')`).all() as { name: string }[];
  for (const { name } of tables) {
    for (const col of db.prepare(`PRAGMA table_info("${name}")`).all() as { name: string; type: string }[]) {
      if (SIM_COLUMN.test(col.name) && /^(INTEGER|REAL)$/i.test(col.type)) out.push({ table: name, column: col.name });
    }
  }
  return out;
}

export interface RealignResult {
  status: "done" | "already" | "fresh" | "aligned" | "compressed";
  /** How far the world's clock was ahead of the real time (negative: behind), in ms. */
  shiftedMs: number;
  columns: number;
  rows: number;
  backup: string | null;
}

const none = (status: RealignResult["status"]): RealignResult => ({ status, shiftedMs: 0, columns: 0, rows: 0, backup: null });

/**
 * Some tables forbid UPDATE on purpose (the interaction ledger is append-only: a trigger aborts any update). Re-basing the clock
 * changes only timestamps, uniformly, never what anyone said, so it is the one legitimate exception. The guards are lifted and put
 * back (from their exact stored SQL) inside the caller's transaction, so if anything fails they are restored along with everything else.
 */
function withUpdateGuardsLifted(db: DB, tables: Set<string>, fn: () => void): void {
  const guards = (db.prepare(`SELECT name, tbl_name AS tbl, sql FROM sqlite_master WHERE type = 'trigger'`).all() as { name: string; tbl: string; sql: string }[])
    .filter((t) => tables.has(t.tbl) && /\bUPDATE\b(?!\s+OF\b)/i.test(t.sql)); // fires on ANY update of the table (the full-text-index triggers only fire on text columns, which we never touch)
  for (const g of guards) db.exec(`DROP TRIGGER "${g.name}"`);
  try {
    fn();
  } finally {
    for (const g of guards) db.exec(g.sql);
  }
}

/** A safety copy of the whole database next to it, only if there is plenty of room. Never throws. */
function backupBeforeShift(db: DB): string | null {
  try {
    if (!db.name || db.name === ":memory:" || !fs.existsSync(db.name)) return null;
    const dir = path.dirname(db.name);
    const size = fs.statSync(db.name).size;
    const free = fs.statfsSync(dir);
    if (free.bavail * free.bsize < size * 3) {
      log.warn("not enough free disk for a safety copy before the clock change; relying on the bucket snapshot", { dbBytes: size });
      return null;
    }
    const file = `${db.name}.before-utc.bak`;
    fs.rmSync(file, { force: true });
    db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    return file;
  } catch (e) {
    log.warn("could not write the safety copy before the clock change", { err: String((e as Error).message).slice(0, 160) });
    return null;
  }
}

/**
 * Put the world on real UTC, once, WITHOUT losing anything.
 *
 * The world used to run 24x faster than real time, so its calendar sat days ahead of the real date. To make the date and time
 * real, every simulated timestamp (posts, memories, relationships, plans...) is moved back by exactly the amount the clock was
 * ahead. Nothing is deleted, and every gap and ordering between things is unchanged: the history simply becomes "the last few
 * days", ending where the clock now is. Then the clock is re-anchored to the real time at speed 1.
 *
 * Runs from prestart (before the web app and the worker open the database). A copy of the database is made first.
 */
export function realignToUtc(db: DB, o: { now?: number; backup?: boolean } = {}): RealignResult {
  const now = o.now ?? Date.now();
  if (getFlag(db, UTC_FLAG)) return none("already");
  if (DEFAULT_SIM_SPEED !== 1) return none("compressed"); // SIM_SPEED was set on purpose: the operator wants a compressed calendar
  if (!db.prepare(`SELECT 1 FROM sim_clock WHERE id = 1`).get()) {
    setFlag(db, UTC_FLAG, "fresh"); // nothing has been simulated yet: a new world starts on real time anyway
    return none("fresh");
  }

  const delta = simNow(db, now) - now;
  const shifting = Math.abs(delta) > 1000;
  const backup = shifting && o.backup !== false ? backupBeforeShift(db) : null;
  let columns = 0;
  let rows = 0;

  tx(db, () => {
    if (shifting) {
      const cols = simTimeColumns(db);
      withUpdateGuardsLifted(db, new Set(cols.map((c) => c.table)), () => {
        for (const { table, column } of cols) {
          rows += db.prepare(`UPDATE "${table}" SET "${column}" = "${column}" - ? WHERE "${column}" > ?`).run(delta, PLACEHOLDER_CEILING).changes;
          columns++;
        }
      });
      const tension = Number(getFlag(db, "maint.tensionSim") ?? 0); // the one sim time kept outside a table
      if (tension > PLACEHOLDER_CEILING) setFlag(db, "maint.tensionSim", String(Math.round(tension - delta)));
    }
    db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 1 WHERE id = 1`).run(now, now);
    setSetting(db, "sim.speed", 1);
    setFlag(db, UTC_FLAG, JSON.stringify({ at: now, shiftedMs: Math.round(delta) }));
  });

  if (shifting) {
    recordEvent(db, {
      kind: "world",
      summary: "The world now runs on real time (UTC): its calendar and clock are the real ones, and everyone sleeps, works and wakes by them.",
      significance: 3,
      storylineId: null,
      dedupeKey: "clock-utc-1",
      simTime: now,
    });
  }
  log.info("world clock set to real UTC", { shiftedHours: Math.round((delta / 3_600_000) * 10) / 10, columns, rows, backup: backup ? path.basename(backup) : null });
  return { status: shifting ? "done" : "aligned", shiftedMs: delta, columns, rows, backup };
}
