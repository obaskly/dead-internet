import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../config";
import { MIGRATIONS } from "./migrations";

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

export function migrate(db: DB): string[] {
  db.exec(`CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, applied_real INTEGER NOT NULL)`);
  const done = new Set((db.prepare(`SELECT id FROM _migrations`).all() as { id: string }[]).map((r) => r.id));
  const applied: string[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    db.transaction(() => {
      db.exec(m.sql);
      db.prepare(`INSERT INTO _migrations (id, applied_real) VALUES (?, ?)`).run(m.id, Date.now());
    })();
    applied.push(m.id);
  }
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
