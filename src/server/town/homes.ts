import type { DB } from "../db";
import type { TownHome, TownLayout } from "@/lib/town";
import type { Character } from "../world/types";
import { listAiCharacters } from "../world/characters";
import { buildLayout, lotIds } from "./layout";

/**
 * Where each resident lives, for good. The 3D town lays the houses out from the roster; without a record, a change to the roster
 * (someone leaves, someone moves, the plan grows) could hand a resident a different street number than the one they have been
 * saying for weeks. `character_homes` keeps the lot; the layout honours it first. The address itself is always read from the layout, so
 * the map and every prompt agree.
 */

export interface HomeRow {
  charId: string;
  lotId: string;
  address: string;
  district: string;
}

export function loadHomeRows(db: DB): Map<string, HomeRow> {
  const rows = db.prepare(`SELECT char_id, lot_id, address, district FROM character_homes`).all() as { char_id: string; lot_id: string; address: string; district: string }[];
  return new Map(rows.map((r) => [r.char_id, { charId: r.char_id, lotId: r.lot_id, address: r.address, district: r.district }]));
}

/** The town for these residents, with every frozen lot honoured. */
export function layoutFor(chars: Character[], frozen: Map<string, HomeRow>): TownLayout {
  return buildLayout(chars.map((c) => ({ seq: c.seq, username: c.username, location: c.location, lot: frozen.get(c.id)?.lotId })));
}

/**
 * Give every resident a home on record. Idempotent: a resident who has one keeps it (unless the plan no longer has that lot at all, which only
 * a change to the town's design can cause). Returns how many were written.
 */
export function ensureHomes(db: DB, nowReal = Date.now()): number {
  const chars = listAiCharacters(db, { includeDormant: true });
  const have = loadHomeRows(db);
  if (chars.every((c) => have.has(c.id))) {
    // everybody has a row; only look further if one of them points at a lot the layout could not honour
    const layout = layoutFor(chars, have);
    const lots = lotIds(layout);
    if (chars.every((c) => lots.get(c.username) === have.get(c.id)!.lotId)) return 0;
  }
  const layout = layoutFor(chars, have);
  const lots = lotIds(layout);
  const homeOf = new Map(layout.homes.map((h) => [h.owner, h]));
  const put = db.prepare(
    `INSERT INTO character_homes (char_id, lot_id, address, district, assigned_real) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(char_id) DO UPDATE SET lot_id = excluded.lot_id, address = excluded.address, district = excluded.district`
  );
  let n = 0;
  db.transaction(() => {
    for (const c of chars) {
      const lot = lots.get(c.username);
      const home = homeOf.get(c.username);
      if (!lot || !home) continue; // the plan is full: this resident has no house to draw
      const row = have.get(c.id);
      if (row && row.lotId === lot && row.address === home.address) continue;
      put.run(c.id, lot, home.address, home.district, nowReal);
      n++;
    }
  })();
  return n;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// addresses and neighbours

export interface Address {
  number: number;
  street: string;
}

export function parseAddress(address: string): Address | null {
  const m = /^(\d+)\s+(.+)$/.exec(address.trim());
  return m ? { number: Number(m[1]), street: m[2] } : null;
}

/** How far apart two door numbers can be and still be neighbours (odd and even are the two sides of the road). */
export const NEIGHBOUR_REACH = 5;

/** The residents who live on the same street within a few doors of this one, nearest first. */
export function neighboursOf(layout: TownLayout, username: string): { username: string; address: string; doors: number }[] {
  const mine = layout.homes.find((h) => h.owner === username);
  const a = mine && parseAddress(mine.address);
  if (!mine || !a) return [];
  const out: { username: string; address: string; doors: number }[] = [];
  for (const h of layout.homes) {
    if (h.owner === username) continue;
    const b = parseAddress(h.address);
    if (!b || b.street !== a.street) continue;
    const doors = Math.abs(b.number - a.number);
    if (doors <= NEIGHBOUR_REACH) out.push({ username: h.owner, address: h.address, doors });
  }
  return out.sort((x, y) => x.doors - y.doors || (x.username < y.username ? -1 : 1));
}

export function homeOf(layout: TownLayout, username: string): TownHome | null {
  return layout.homes.find((h) => h.owner === username) ?? null;
}
