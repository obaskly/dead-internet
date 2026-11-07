/**
 * The town's new bank, and somebody who works in it. Tomás Wójcik, who was a data analyst at the Port Authority, now reads loan
 * applications at Vesper Savings Bank: the same quiet precision pointed at people's savings. Once per world (flag `bank.v1`), by the
 * worker at start. His sheet is edited in place (nothing is deleted), his past stays true (the old job is a memory, three weeks old),
 * and the bank's counter is his workplace on the map from then on (`town/layout.ts` maps "credit analyst" to it).
 */
import type { DB } from "../db";
import { tx } from "../db";
import { DAY, simNow } from "../clock";
import { getFlag, setFlag } from "../settings";
import { addMemory } from "../world/memory";

export const BANK_VERSION = "bank.v1";
export const BANKER_USERNAME = "analyst_tomas";

export const BANKER = {
  occupation: "credit analyst at Vesper Savings Bank",
  bio: "I read loan applications for Vesper Savings Bank. Ask me what a 31% debt ratio really means.",
  routine: "Bank 8:30 to 5 on weekdays, the odd lunch at the Grindhouse, football at night.",
  memory: "You moved from the Port Authority to Vesper Savings Bank three weeks ago, as a credit analyst: you read the loan applications and tell the manager which ones hold up. It is the same work with spreadsheets and a different kind of nerves, because the numbers are now people's mortgages, and some mornings you know a file will be a no before you have finished the first page.",
};

export interface BankResult { applied: boolean }

export function applyBank(db: DB, o: { force?: boolean; now?: number } = {}): BankResult {
  if (!o.force && getFlag(db, BANK_VERSION)) return { applied: false };
  const row = db.prepare(`SELECT id FROM characters WHERE username = ? COLLATE NOCASE AND kind = 'ai'`).get(BANKER_USERNAME) as { id: string } | undefined;
  const now = o.now ?? simNow(db);
  tx(db, () => {
    if (row) {
      db.prepare(`UPDATE characters SET occupation = ?, bio = ?, routine = ? WHERE id = ?`).run(BANKER.occupation, BANKER.bio, BANKER.routine, row.id);
      addMemory(db, { charId: row.id, kind: "episodic", content: BANKER.memory, importance: 7, valence: 0.3, intensity: 0.5, source: "witnessed", simTime: now - 21 * DAY });
    }
    setFlag(db, BANK_VERSION, "1");
  });
  return { applied: !!row };
}
