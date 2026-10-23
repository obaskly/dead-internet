/**
 * Runs before the web app and worker start (in `npm start`). If this host has no database yet (for example a
 * fresh Railway volume) and a bucket is configured, restore the world and every character's memory from it.
 * Must complete before anything opens the database.
 */
import { PATHS } from "../src/server/config";
import { objectStoreFromEnv } from "../src/server/storage/bucket";
import { restoreIfEmpty } from "../src/server/storage/backup";
import { openDb } from "../src/server/db";
import { redact } from "../src/server/util/redact";

async function main() {
  const store = objectStoreFromEnv();
  if (store) {
    try {
      const r = await restoreIfEmpty(store, PATHS.dbPath);
      console.log(`[prestart] bucket ${store.describe()}: ${r.reason}${r.restored ? ` (replayed ${r.replayed} newer rows)` : ""}`);
    } catch (e) {
      console.error(`[prestart] bucket restore failed: ${redact(e)}`);
    }
  } else {
    console.log("[prestart] no bucket configured; using local database only");
  }
  openDb().close(); // make sure migrations are applied before the web app and worker start
}
main().catch((e) => {
  console.error(redact(e));
  process.exit(1);
});
