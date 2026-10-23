/**
 * Pull real headlines from the public feeds.
 *
 *   npm run news                      preview what would be relayed (nothing is written)
 *   npm run news -- --post            relay them into the local world, as the worker would
 *   npm run news -- --post --n=4      relay up to 4
 *   npm run news -- --category=tech   only that category (world, politics, business, tech, science, health, sport, entertainment, environment)
 */
import { openDb } from "../src/server/db";
import { FEEDS, CATEGORIES, type NewsCategory } from "../src/server/news/feeds";
import { eligible, httpFetcher, ingestNews } from "../src/server/news/ingest";
import { parseFeed } from "../src/server/news/rss";

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1];
const post = process.argv.includes("--post");
const only = arg("category") as NewsCategory | undefined;
const n = Number(arg("n") ?? 3);

async function main() {
  const feeds = FEEDS.filter((f) => !only || f.category === only);
  if (only && !CATEGORIES.includes(only)) {
    console.error(`unknown category "${only}". Choose from: ${CATEGORIES.join(", ")}`);
    process.exit(1);
  }
  if (post) {
    const db = openDb();
    const r = await ingestNews(db, { fetch: httpFetcher(), feeds }, { perRun: n });
    console.log(`relayed ${r.posted.length}:`);
    for (const p of r.posted) console.log(`  [${p.category}] ${p.outlet}: ${p.title}`);
    if (r.errors.length) console.log("problems:", r.errors.join(" | "));
    if (r.capped) console.log("(daily cap reached)");
    db.close();
    return;
  }
  const fetch = httpFetcher();
  for (const f of feeds) {
    try {
      const items = parseFeed(await fetch(f.url));
      const ok = items.filter((i) => eligible(i, [], Date.now()).ok);
      console.log(`\n${f.outlet} · ${f.category} (${f.key}): ${items.length} items, ${ok.length} fit to relay`);
      for (const i of ok.slice(0, 3)) console.log(`  - ${i.title}`);
    } catch (e) {
      console.log(`\n${f.outlet} · ${f.category} (${f.key}): FAILED ${(e as Error).message}`);
    }
  }
}
main();
