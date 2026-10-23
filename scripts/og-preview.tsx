/**
 * Draws the share cards for a sample world into a folder so they can be looked at: `npm run og:preview` (default /tmp/opencode/og).
 * Uses the demo backstory world in memory; nothing is written to the real database and no model is called.
 */
import fs from "node:fs";
import path from "node:path";
import { openDb } from "../src/server/db";
import { seedWorld } from "../src/server/seed/world";
import { receiptPng } from "../src/server/og/render";
import { reportReceipt, rumourReceipt, siteReceipt, spotterReceipt, threadReceipt, versusReceipt } from "../src/server/og/receipt";
import { getPairTimeline } from "../src/server/queries/timeline";
import { getReport } from "../src/server/queries/report";
import { getRumourSpread, listRumours } from "../src/server/world/rumours";
import { getSpotterList } from "../src/server/world/spotter";

async function main() {
  const out = process.argv[2] || "/tmp/opencode/og";
  fs.mkdirSync(out, { recursive: true });
  const db = openDb(":memory:");
  seedWorld(db, { now: Date.now(), prehistory: true });
  const write = async (name: string, r: ReturnType<typeof siteReceipt> | null) => {
    if (!r) return console.log(`skipped ${name}`);
    fs.writeFileSync(path.join(out, `${name}.png`), await receiptPng(r));
    console.log(`${name}: ${r.headline}`);
  };
  await write("site", siteReceipt());
  const roots = db.prepare(`SELECT id FROM posts WHERE parent_id IS NULL AND kind = 'post' ORDER BY reply_count DESC LIMIT 6`).all() as { id: string }[];
  for (const [i, r] of roots.entries()) await write(`thread-${i + 1}`, threadReceipt(db, r.id));
  const pairRow = db.prepare(`SELECT a_id, b_id, COUNT(*) AS n FROM interactions WHERE kind = 'reply' AND is_private = 0 GROUP BY a_id, b_id ORDER BY n DESC LIMIT 1`).get() as { a_id: string; b_id: string } | undefined;
  if (pairRow) {
    const name = (id: string) => (db.prepare(`SELECT username FROM characters WHERE id = ?`).get(id) as { username: string }).username;
    const t = getPairTimeline(db, name(pairRow.a_id), name(pairRow.b_id));
    await write("versus", t ? versusReceipt(t) : null);
  }
  const rum = listRumours(db, { sort: "spread", limit: 1 })[0];
  await write("rumour", rum ? rumourReceipt(getRumourSpread(db, rum.id)!) : null);
  const rep = getReport(db, null, { fresh: true });
  await write("report", rep ? reportReceipt(rep) : null);
  await write("spotter", spotterReceipt(getSpotterList(db)));
  console.log(`\nwrote cards to ${out}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
