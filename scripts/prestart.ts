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
import { redact } from "../src/server/util/redact";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const store = objectStoreFromEnv();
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
  openDb().close(); // make sure migrations are applied before the web app and worker start
}
main().catch((e) => {
  console.error(redact(e));
  process.exit(1);
});
