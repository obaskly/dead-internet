import fs from "node:fs";
import { PATHS } from "../src/server/config";

/** Deletes the local development database. Refuses while a worker is alive unless --force. */
const yes = process.argv.includes("--yes");
const force = process.argv.includes("--force");
const file = PATHS.dbPath;
if (!fs.existsSync(file)) {
  console.log(`Nothing to delete (${file} does not exist).`);
  process.exit(0);
}
if (!yes) {
  console.log(`This will permanently delete ${file} (the whole fictional world and every character's memory).\nRe-run with --yes to confirm:  npm run db:reset -- --yes`);
  process.exit(1);
}
if (!force) {
  try {
    const Database = require("better-sqlite3");
    const db = new Database(file, { readonly: true });
    const r = db.prepare(`SELECT heartbeat_real FROM worker_status WHERE id = 1`).get() as { heartbeat_real: number | null } | undefined;
    db.close();
    if (r?.heartbeat_real && Date.now() - r.heartbeat_real < 15_000) {
      console.log("A worker looks alive (recent heartbeat). Stop it first, or pass --force.");
      process.exit(1);
    }
  } catch {
    /* unreadable or no table: fine to delete */
  }
}
for (const ext of ["", "-wal", "-shm"]) fs.rmSync(file + ext, { force: true });
console.log("Deleted. The next start will seed a brand-new world.");
