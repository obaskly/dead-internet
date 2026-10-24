import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import type { DB } from "../db";
import { openDb } from "../db";
import { getFlag, setFlag } from "../settings";
import { logger } from "../util/log";
import { redact } from "../util/redact";
import type { BackgroundService } from "../sim/engine";
import type { ObjectStore } from "./bucket";

const log = logger("backup");

/**
 * What is kept in the bucket, so nothing a character has ever learned depends on one disk:
 *
 *   snapshots/latest.db.gz, snapshots/history/<iso>.db.gz   full SQLite snapshots (authoritative restore point)
 *   characters/<id>/<table>/<fromSeq>-<toSeq>.jsonl.gz       append-only per-character segments, written every few
 *                                                            minutes, so even the minutes after the last snapshot survive
 *   characters/<id>/profile.json                             each character's identity, state, goals and relationships
 *
 * Restore = latest snapshot, then replay any segments newer than it.
 */

interface JournalTable {
  table: string;
  /** which character(s) own a row */
  owners: (r: Record<string, any>) => string[];
  extra?: (db: DB, rows: Record<string, any>[]) => void;
}

const TABLES: JournalTable[] = [
  {
    table: "memories",
    owners: (r) => [r.char_id],
    extra: (db, rows) => {
      if (!rows.length) return;
      const q = db.prepare(`SELECT person_id FROM memory_people WHERE memory_id = ?`);
      for (const r of rows) r.people = (q.all(r.id) as { person_id: string }[]).map((p) => p.person_id);
    },
  },
  { table: "interactions", owners: (r) => [r.a_id, r.b_id] },
  { table: "encounters", owners: (r) => [r.a_id, r.b_id] },
  { table: "person_facts", owners: (r) => [r.char_id] },
  { table: "relationship_history", owners: (r) => [r.char_id] },
  { table: "belief_history", owners: (r) => [r.char_id] },
  { table: "state_history", owners: (r) => [r.char_id] },
];

const BATCH = 2000;
const cursorKey = (t: string) => `journal.${t}`;
export const pad = (n: number) => String(n).padStart(10, "0");

export async function flushJournal(db: DB, store: ObjectStore): Promise<{ rows: number; files: number }> {
  let rows = 0;
  let files = 0;
  for (const t of TABLES) {
    for (let guard = 0; guard < 20; guard++) {
      const cursor = Number(getFlag(db, cursorKey(t.table)) ?? 0);
      const batch = db.prepare(`SELECT * FROM ${t.table} WHERE seq > ? ORDER BY seq LIMIT ?`).all(cursor, BATCH) as Record<string, any>[];
      if (!batch.length) break;
      t.extra?.(db, batch);
      const groups = new Map<string, Record<string, any>[]>();
      for (const r of batch) for (const o of new Set(t.owners(r))) (groups.get(o) ?? groups.set(o, []).get(o)!).push(r);
      for (const [owner, list] of groups) {
        const key = `characters/${owner}/${t.table}/${pad(list[0].seq)}-${pad(list[list.length - 1].seq)}.jsonl.gz`;
        await store.put(key, gzipSync(list.map((r) => JSON.stringify(r)).join("\n")), "application/gzip");
        files++;
      }
      // advance only after every segment of the batch is safely stored (at-least-once; replay is idempotent)
      setFlag(db, cursorKey(t.table), String(batch[batch.length - 1].seq));
      rows += batch.length;
      if (batch.length < BATCH) break;
    }
  }
  return { rows, files };
}

export function characterProfile(db: DB, id: string): Record<string, unknown> | null {
  const c = db.prepare(`SELECT * FROM characters WHERE id = ?`).get(id) as Record<string, any> | undefined;
  if (!c) return null;
  return {
    exportedAt: new Date().toISOString(),
    character: c,
    state: db.prepare(`SELECT * FROM character_state WHERE char_id = ?`).get(id),
    goals: db.prepare(`SELECT * FROM goals WHERE char_id = ?`).all(id),
    relationships: db.prepare(`SELECT r.*, o.username AS other_username, o.name AS other_name FROM relationships r JOIN characters o ON o.id = r.other_id WHERE r.char_id = ?`).all(id),
    communities: db.prepare(`SELECT c.slug, c.name, m.joined_sim FROM community_members m JOIN communities c ON c.id = m.community_id WHERE m.char_id = ?`).all(id),
    follows: db.prepare(`SELECT o.username, f.created_sim FROM follows f JOIN characters o ON o.id = f.followee_id WHERE f.follower_id = ?`).all(id),
    beliefs: db.prepare(`SELECT * FROM beliefs WHERE char_id = ?`).all(id),
    webSearches: db.prepare(`SELECT query, summary, sources, sim_time FROM web_searches WHERE char_id = ? AND status = 'ok' ORDER BY seq`).all(id),
    counts: {
      memories: (db.prepare(`SELECT COUNT(*) AS n FROM memories WHERE char_id = ?`).get(id) as { n: number }).n,
      interactions: (db.prepare(`SELECT COUNT(*) AS n FROM interactions WHERE a_id = ? OR b_id = ?`).get(id, id) as { n: number }).n,
      posts: (db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE author_id = ?`).get(id) as { n: number }).n,
    },
  };
}

const profileHashes = new Map<string, string>();
export async function flushProfiles(db: DB, store: ObjectStore): Promise<number> {
  let n = 0;
  const ids = (db.prepare(`SELECT id FROM characters`).all() as { id: string }[]).map((r) => r.id);
  for (const id of ids) {
    const p = characterProfile(db, id);
    if (!p) continue;
    const { exportedAt: _skip, ...stable } = p;
    const hash = createHash("sha1").update(JSON.stringify(stable)).digest("hex");
    if (profileHashes.get(id) === hash) continue;
    await store.put(`characters/${id}/profile.json`, JSON.stringify(p, null, 1), "application/json");
    profileHashes.set(id, hash);
    n++;
  }
  return n;
}

function maxSeqs(db: DB): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of TABLES) out[t.table] = (db.prepare(`SELECT COALESCE(MAX(seq),0) AS m FROM ${t.table}`).get() as { m: number }).m;
  return out;
}

export async function snapshotDatabase(db: DB, store: ObjectStore, now = Date.now()): Promise<{ bytes: number; key: string }> {
  const tmp = path.join(os.tmpdir(), `di-snapshot-${process.pid}-${now}.db`);
  try {
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    const gz = gzipSync(fs.readFileSync(tmp), { level: 6 });
    const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
    const key = `snapshots/history/${stamp}.db.gz`;
    await store.put(key, gz, "application/gzip");
    await store.put("snapshots/latest.db.gz", gz, "application/gzip");
    await store.put("snapshots/latest.json", JSON.stringify({ at: new Date(now).toISOString(), bytes: gz.length, worldId: getFlag(db, "world.id"), generation: getFlag(db, "world.generation"), maxSeqs: maxSeqs(db) }), "application/json");
    // keep the 8 newest history snapshots
    const hist = (await store.list("snapshots/history/")).sort((a, b) => b.key.localeCompare(a.key));
    for (const old of hist.slice(8)) await store.delete(old.key);
    return { bytes: gz.length, key };
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Safety net: if the bucket's "latest" snapshot belongs to a DIFFERENT world than the one running now (for example a
 * fresh volume that could not be restored), archive it before it is overwritten. A saved world is never destroyed.
 */
export async function archiveForeignSnapshot(db: DB, store: ObjectStore, now = Date.now()): Promise<boolean> {
  const mine = getFlag(db, "world.id");
  const raw = await store.get("snapshots/latest.json");
  if (!raw || !mine) return false;
  let theirs: string | null = null;
  try {
    theirs = (JSON.parse(raw.toString("utf8")) as { worldId?: string | null }).worldId ?? null;
  } catch {
    theirs = null;
  }
  if (!theirs || theirs === mine) return false;
  const snap = await store.get("snapshots/latest.db.gz");
  if (!snap) return false;
  await store.put(`snapshots/superseded/${theirs}-${new Date(now).toISOString().replace(/[:.]/g, "-")}.db.gz`, snap, "application/gzip");
  log.warn("bucket held a snapshot of a different world; archived it before overwriting", { world: theirs });
  return true;
}

export function localHasWorld(dbPath: string): boolean {
  if (!fs.existsSync(dbPath) || fs.statSync(dbPath).size === 0) return false;
  try {
    const d = openDb(dbPath, { migrate: false });
    const n = (d.prepare(`SELECT COUNT(*) AS n FROM characters`).get() as { n: number }).n;
    d.close();
    return n > 0;
  } catch {
    return false;
  }
}

/** Restore into `dbPath` if there is no database with characters in it. Must run BEFORE anything opens the DB. */
export async function restoreIfEmpty(store: ObjectStore, dbPath: string): Promise<{ restored: boolean; replayed: number; reason: string }> {
  const hasData = () => {
    if (!fs.existsSync(dbPath) || fs.statSync(dbPath).size === 0) return false;
    try {
      const d = openDb(dbPath, { migrate: false });
      const n = (d.prepare(`SELECT COUNT(*) AS n FROM characters`).get() as { n: number }).n;
      d.close();
      return n > 0;
    } catch {
      return false;
    }
  };
  if (hasData()) return { restored: false, replayed: 0, reason: "local database already has data" };
  const snap = await store.get("snapshots/latest.db.gz");
  if (!snap) return { restored: false, replayed: 0, reason: "no snapshot in bucket" };

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  // Build the restored database next to the real path and move it into place only when it is complete, so a crash
  // half-way through can never leave a partial world that the next start would mistake for a finished one.
  const building = `${dbPath}.restoring`;
  for (const ext of ["", "-wal", "-shm"]) fs.rmSync(building + ext, { force: true });
  fs.writeFileSync(building, gunzipSync(snap));
  const db = openDb(building); // runs any newer migrations
  const before = maxSeqs(db);
  let replayed = 0;
  let skippedSegments = 0;
  try {
    const owners = new Set((db.prepare(`SELECT id FROM characters`).all() as { id: string }[]).map((r) => r.id));
    // only this world's characters: journals left behind by some other world must never be mixed in
    const segs = (await store.list("characters/")).filter((s) => owners.has(s.key.split("/")[1]));
    for (const t of TABLES) {
      const mine = segs.filter((s) => s.key.includes(`/${t.table}/`) && s.key.endsWith(".jsonl.gz"));
      for (const s of mine.sort((a, b) => a.key.localeCompare(b.key))) {
        const to = Number(s.key.match(/-(\d{10})\.jsonl\.gz$/)?.[1] ?? 0);
        if (to <= before[t.table]) continue; // already inside the snapshot
        try {
          const body = await store.get(s.key);
          if (!body) continue;
          replayed += replaySegment(db, t.table, gunzipSync(body).toString("utf8"));
        } catch (e) {
          skippedSegments++; // one unreadable segment must not cost the whole world
          log.warn("skipped an unreadable journal segment", { key: s.key, err: redact(e).slice(0, 120) });
        }
      }
    }
    for (const t of TABLES) setFlag(db, cursorKey(t.table), String(maxSeqs(db)[t.table]));
  } finally {
    db.pragma("wal_checkpoint(TRUNCATE)");
    db.close();
  }
  for (const ext of ["", "-wal", "-shm"]) fs.rmSync(dbPath + ext, { force: true });
  fs.renameSync(building, dbPath);
  for (const ext of ["-wal", "-shm"]) fs.rmSync(building + ext, { force: true });
  return { restored: true, replayed, reason: `restored from bucket snapshot${skippedSegments ? ` (${skippedSegments} unreadable segment${skippedSegments === 1 ? "" : "s"} skipped)` : ""}` };
}

function replaySegment(db: DB, table: string, jsonl: string): number {
  let n = 0;
  const colsOf = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
  const cols = colsOf(table);
  db.transaction(() => {
    for (const line of jsonl.split("\n")) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as Record<string, any>;
        const people = r.people as string[] | undefined;
        const use = cols.filter((c) => c in r);
        const res = db.prepare(`INSERT OR IGNORE INTO ${table} (${use.join(",")}) VALUES (${use.map(() => "?").join(",")})`).run(...use.map((c) => r[c]));
        if (res.changes) n++;
        if (table === "memories" && people?.length) for (const p of people) db.prepare(`INSERT OR IGNORE INTO memory_people (memory_id, person_id) VALUES (?,?)`).run(r.id, p);
      } catch (e) {
        log.warn("skipped a row during replay", { table, err: redact(e).slice(0, 120) });
      }
    }
  })();
  return n;
}

/** Runs inside the worker: journal every few minutes, snapshot every half hour (when something changed). */
export class BackupService implements BackgroundService {
  private lastFlush = 0;
  private lastSnapshot = 0;
  private busy = false;
  private guarded = false;
  private info: Record<string, unknown> = {};

  constructor(private db: DB, private store: ObjectStore, private opts: { flushMs?: number; snapshotMs?: number } = {}) {
    this.info = { enabled: true, store: store.describe() };
  }

  status() {
    return this.info;
  }

  async tick(now: number): Promise<void> {
    if (this.busy) return;
    const flushMs = this.opts.flushMs ?? 5 * 60_000;
    const snapMs = this.opts.snapshotMs ?? 30 * 60_000;
    if (now - this.lastFlush < flushMs && now - this.lastSnapshot < snapMs) return;
    this.busy = true;
    try {
      if (now - this.lastFlush >= flushMs) {
        this.lastFlush = now;
        const j = await flushJournal(this.db, this.store);
        const p = await flushProfiles(this.db, this.store);
        this.info = { ...this.info, lastJournalAt: now, lastJournalRows: j.rows, lastJournalFiles: j.files, lastProfilesWritten: p, lastError: null };
        if (j.rows) log.info("journal flushed", j);
      }
      if (now - this.lastSnapshot >= snapMs) {
        this.lastSnapshot = now;
        if (!this.guarded) {
          await archiveForeignSnapshot(this.db, this.store, now);
          this.guarded = true;
        }
        const s = await snapshotDatabase(this.db, this.store, now);
        this.info = { ...this.info, lastSnapshotAt: now, lastSnapshotBytes: s.bytes };
        log.info("snapshot uploaded", { bytes: s.bytes });
      }
    } catch (e) {
      this.info = { ...this.info, lastError: redact(e).slice(0, 200) };
      log.warn("backup failed (will retry)", { err: redact(e).slice(0, 200) });
    } finally {
      this.busy = false;
    }
  }

  /** On graceful shutdown: write whatever has not been journaled yet. */
  async finalFlush(): Promise<void> {
    try {
      if (!this.guarded) {
        await archiveForeignSnapshot(this.db, this.store);
        this.guarded = true;
      }
      await flushJournal(this.db, this.store);
      await snapshotDatabase(this.db, this.store);
    } catch (e) {
      log.warn("final backup flush failed", { err: redact(e).slice(0, 200) });
    }
  }
}
