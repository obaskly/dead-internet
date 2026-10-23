import { openDb, isFresh } from "../src/server/db";
import { seedWorld } from "../src/server/seed/world";

const db = openDb();
if (!isFresh(db) && !process.argv.includes("--force")) {
  console.log("Database already contains a world. Use `npm run db:reset` first (or pass --force to seed on top, not recommended).");
  process.exit(0);
}
const i = process.argv.indexOf("--population");
const population = i > -1 ? Number(process.argv[i + 1]) : undefined;
console.log(seedWorld(db, { population, prehistory: process.argv.includes("--prehistory") }));
db.close();
