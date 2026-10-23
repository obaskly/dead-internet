import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../config";
import { createHash } from "node:crypto";
import { MIGRATIONS, type Migration } from "./migrations";
import { logger } from "../util/log";

export type DB = Database.Database;

const g = globalThis as unknown as { __diDb?: DB; __diDbPath?: string };

export function openDb(file: string = PATHS.dbPath, opts: { migrate?: boolean } = {}): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 8000");
  db.pragma("wal_autocheckpoint = 1000");
  if (opts.migrate !== false) migrate(db);
  return db;
}

/** Process-wide singleton (survives Next.js dev HMR via globalThis). */
export function getDb(): DB {
  if (!g.__diDb || g.__diDbPath !== PATHS.dbPath) {
    g.__diDb = openDb(PATHS.dbPath);
    g.__diDbPath = PATHS.dbPath;
  }
  return g.__diDb;
}

export function closeDb(): void {
  if (g.__diDb) {
    try {
      g.__diDb.pragma("wal_checkpoint(TRUNCATE)");
      g.__diDb.close();
    } catch {
      /* ignore */
    }
    g.__diDb = undefined;
  }
}

export const migrationChecksum = (m: Migration): string => createHash("sha256").update(m.sql).digest("hex");

/** Migrations whose recorded checksum differs from the SQL in this build: the database was built from something else. */
export function driftedMigrations(db: DB): string[] {
  const rows = db.prepare(`SELECT id, checksum FROM _migrations`).all() as { id: string; checksum: string | null }[];
  const stored = new Map(rows.map((r) => [r.id, r.checksum]));
  return MIGRATIONS.filter((m) => stored.get(m.id) && stored.get(m.id) !== migrationChecksum(m)).map((m) => m.id);
}

export function migrate(db: DB): string[] {
  db.exec(`CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, applied_real INTEGER NOT NULL)`);
  // databases created before checksums existed get the column; what they ran is recorded the first time we see it
  if (!(db.prepare(`PRAGMA table_info(_migrations)`).all() as { name: string }[]).some((c) => c.name === "checksum")) db.exec(`ALTER TABLE _migrations ADD COLUMN checksum TEXT`);
  const done = new Set((db.prepare(`SELECT id FROM _migrations`).all() as { id: string }[]).map((r) => r.id));
  const applied: string[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) {
      db.prepare(`UPDATE _migrations SET checksum = ? WHERE id = ? AND checksum IS NULL`).run(migrationChecksum(m), m.id);
      continue;
    }
    db.transaction(() => {
      db.exec(m.sql);
      db.prepare(`INSERT INTO _migrations (id, applied_real, checksum) VALUES (?, ?, ?)`).run(m.id, Date.now(), migrationChecksum(m));
    })();
    applied.push(m.id);
  }
  const drifted = driftedMigrations(db);
  if (drifted.length) logger("db").warn(`migration(s) ${drifted.join(", ")} differ from the SQL this database was built with: a shipped migration was edited. Add a new migration instead; this database may be missing that schema change.`);
  return applied;
}

/** Run `fn` inside a BEGIN IMMEDIATE transaction (safe with multiple processes sharing the file). */
export function tx<T>(db: DB, fn: () => T): T {
  if (db.inTransaction) return fn();
  return db.transaction(fn).immediate();
}

export function isFresh(db: DB): boolean {
  const r = db.prepare(`SELECT COUNT(*) AS n FROM characters`).get() as { n: number };
  return r.n === 0;
}
