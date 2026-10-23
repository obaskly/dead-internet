import { openDb } from "../src/server/db";
import { PATHS } from "../src/server/config";

const db = openDb();
const n = (db.prepare(`SELECT COUNT(*) AS n FROM _migrations`).get() as { n: number }).n;
console.log(`database: ${PATHS.dbPath}\nmigrations applied: ${n}`);
db.close();
