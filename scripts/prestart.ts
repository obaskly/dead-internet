/**
 * Runs before the web app and worker start (in `npm start`). If this host has no database yet (for example a
 * fresh Railway volume) and a bucket is configured, restore the world and every character's memory from it.
 * Must complete before anything opens the database.
 *
 * Safety: if a bucket is configured, the local disk is empty AND the bucket cannot be reached, we exit non-zero
 * (so the host retries) instead of seeding a brand-new world that would shadow the saved one.
 */
import { PATHS } from "../src/server/config";
import { objectStoreFromEnv } from "../src/server/storage/bucket";
import { localHasWorld, restoreIfEmpty } from "../src/server/storage/backup";
import { openDb } from "../src/server/db";
import { applyWorldGeneration } from "../src/server/storage/generation";
import { realignToUtc } from "../src/server/sim/utc";
import { redact } from "../src/server/util/redact";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const store = objectStoreFromEnv();
  const generation = process.env.WORLD_GENERATION?.trim();
  if (generation) {
    let done = false;
    for (const wait of [0, 3000, 8000, 15000]) {
      if (wait) await sleep(wait);
      try {
        const g = await applyWorldGeneration(store, PATHS.dbPath, generation);
        console.log(`[prestart] world generation "${generation}": ${g.action}${g.purged ? ` (${g.purged} bucket objects removed)` : ""}`);
        done = true;
        break;
      } catch (e) {
        console.error(`[prestart] world-generation reset attempt failed: ${redact(e).slice(0, 200)}`);
      }
    }
    if (!done) {
      console.error("[prestart] refusing to start: could not complete the requested world reset (the bucket is unreachable). Nothing was deleted locally.");
      process.exit(1);
    }
  }
  if (!store) {
    console.log("[prestart] no bucket configured; using local database only");
  } else {
    let lastErr: unknown = null;
    for (const wait of [0, 3000, 8000, 15000]) {
      if (wait) await sleep(wait);
      try {
        const r = await restoreIfEmpty(store, PATHS.dbPath);
        console.log(`[prestart] bucket ${store.describe()}: ${r.reason}${r.restored ? ` (replayed ${r.replayed} newer rows)` : ""}`);
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        console.error(`[prestart] bucket restore attempt failed: ${redact(e).slice(0, 200)}`);
      }
    }
    if (lastErr && !localHasWorld(PATHS.dbPath)) {
      console.error("[prestart] refusing to start: the bucket is unreachable and this disk has no world. Not seeding a new one over the saved memory.");
      process.exit(1);
    }
  }
  const db = openDb(); // migrations are applied here, before the web app and worker start
  try {
    const clock = realignToUtc(db);
    if (clock.status === "done") console.log(`[prestart] world clock set to real UTC: history moved ${(clock.shiftedMs / 3_600_000).toFixed(1)}h back (${clock.rows} rows in ${clock.columns} columns)${clock.backup ? `, safety copy at ${clock.backup}` : ""}`);
    else if (clock.status !== "already") console.log(`[prestart] world clock: ${clock.status}`);
  } finally {
    db.close();
  }
}
main().catch((e) => {
  console.error(redact(e));
  process.exit(1);
});
