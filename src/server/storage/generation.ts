import fs from "node:fs";
import { openDb } from "../db";
import { getFlag } from "../settings";
import { logger } from "../util/log";
import type { ObjectStore } from "./bucket";
import { localHasWorld } from "./backup";

const log = logger("generation");

/**
 * A "world generation" is an operator-controlled epoch. Setting WORLD_GENERATION to a value that differs from the one the
 * stored world was born under wipes the old world COMPLETELY (the database, every snapshot and every per-character
 * journal in the bucket) so the next start seeds a brand-new one. It is one-shot and idempotent: once the new world
 * carries the same value, nothing happens on later restarts.
 *
 * Ordering is deliberate so a crash can never resurrect or half-mix an old world: the bucket is purged first (journals
 * before snapshots, the snapshot manifest last, so a leftover manifest means "purge incomplete, do it again"), and local
 * files are only removed after the bucket purge succeeded. If the bucket cannot be reached the caller refuses to start.
 */

export function readLocalGeneration(dbPath: string): string | null {
  if (!fs.existsSync(dbPath) || fs.statSync(dbPath).size === 0) return null;
  try {
    const d = openDb(dbPath, { migrate: false });
    try {
      return getFlag(d, "world.generation");
    } finally {
      d.close();
    }
  } catch {
    return null;
  }
}

export function wipeLocalWorld(dbPath: string): void {
  for (const suffix of ["", "-wal", "-shm", ".restoring", ".restoring-wal", ".restoring-shm"]) fs.rmSync(dbPath + suffix, { force: true });
}

/** Delete every object that belongs to a world. Returns how many were removed. */
export async function purgeBucketWorld(store: ObjectStore, concurrency = 8): Promise<number> {
  let removed = 0;
  const wipe = async (prefix: string, keepLast: string[] = []) => {
    const keys = (await store.list(prefix)).map((o) => o.key).filter((k) => !keepLast.includes(k));
    for (let i = 0; i < keys.length; i += concurrency) {
      await Promise.all(keys.slice(i, i + concurrency).map((k) => store.delete(k)));
      removed += Math.min(concurrency, keys.length - i);
    }
  };
  await wipe("characters/");
  await wipe("snapshots/", ["snapshots/latest.json"]);
  await store.delete("snapshots/latest.json"); // last: while it exists, an interrupted purge is detectable
  return removed + 1;
}

export async function bucketGeneration(store: ObjectStore): Promise<{ exists: boolean; generation: string | null }> {
  const raw = await store.get("snapshots/latest.json");
  if (!raw) return { exists: false, generation: null };
  try {
    const g = (JSON.parse(raw.toString("utf8")) as { generation?: string | null }).generation ?? null;
    return { exists: true, generation: g };
  } catch {
    return { exists: true, generation: null };
  }
}

export type GenerationAction = "none" | "current" | "reset" | "purged-bucket";

export async function applyWorldGeneration(store: ObjectStore | null, dbPath: string, generation: string | undefined): Promise<{ action: GenerationAction; purged: number }> {
  const want = generation?.trim();
  if (!want) return { action: "none", purged: 0 };
  const hasWorld = localHasWorld(dbPath);
  const have = hasWorld ? readLocalGeneration(dbPath) : null;
  if (hasWorld && have === want) return { action: "current", purged: 0 };

  if (hasWorld) {
    // an older world (or one that predates generations): start over, completely
    const purged = store ? await purgeBucketWorld(store) : 0;
    wipeLocalWorld(dbPath);
    log.warn("world generation changed: the previous world was wiped", { from: have ?? "(none)", to: want, bucketObjectsRemoved: purged });
    return { action: "reset", purged };
  }

  if (store) {
    const b = await bucketGeneration(store);
    if (b.exists && b.generation !== want) {
      const purged = await purgeBucketWorld(store);
      log.warn("a stale world was found in the bucket and removed", { found: b.generation ?? "(none)", to: want, removed: purged });
      return { action: "purged-bucket", purged };
    }
  }
  return { action: "none", purged: 0 };
}
