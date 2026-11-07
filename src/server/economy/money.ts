import type { DB } from "../db";
import { tx } from "../db";

/**
 * Money in Port Vesper. Every cent is somewhere: residents, the shops' tills, the landlords, the bank and `inst:world` (employers, the state,
 * suppliers, the rest of the country) are all accounts, and money only ever MOVES between them. `inst:world` goes negative to pay wages, so
 * the sum of every balance is always zero: `tests/economy.test.ts` checks it. A transfer carries a unique key, so running the same day twice
 * pays nothing twice. No model calls.
 */

export const WORLD = "inst:world";
export const BANK = "inst:bank";
export const LANDLORDS = "inst:landlords";
export const tillOf = (place: string) => `inst:shop:${place}`;

/** "about $140": amounts are said roughly, the way a person would. */
export function aboutDollars(cents: number): string {
  const d = Math.abs(cents) / 100;
  const step = d < 100 ? 10 : d < 1000 ? 50 : 100;
  return `about $${(Math.max(step, Math.round(d / step) * step)).toLocaleString("en-US")}`;
}

export function balance(db: DB, owner: string): number {
  return (db.prepare(`SELECT balance_cents AS b FROM accounts WHERE owner = ?`).get(owner) as { b: number } | undefined)?.b ?? 0;
}

export interface Transfer {
  key: string;
  from: string;
  to: string;
  cents: number;
  reason: string;
  simTime: number;
  /** a person cannot spend what they do not have unless this is set; an institution (`inst:*`) always can */
  allowOverdraft?: boolean;
}

/** Move money. Returns false when it was already done (same key) or when the payer cannot cover it. */
export function transfer(db: DB, t: Transfer): boolean {
  const cents = Math.round(t.cents);
  if (cents <= 0 || t.from === t.to) return false;
  return tx(db, () => {
    if (db.prepare(`SELECT 1 FROM money_tx WHERE key = ?`).get(t.key)) return false;
    if (t.from.startsWith("chr_") && !t.allowOverdraft && balance(db, t.from) < cents) return false;
    db.prepare(`INSERT OR IGNORE INTO accounts (owner, balance_cents) VALUES (?, 0)`).run(t.from);
    db.prepare(`INSERT OR IGNORE INTO accounts (owner, balance_cents) VALUES (?, 0)`).run(t.to);
    db.prepare(`UPDATE accounts SET balance_cents = balance_cents - ? WHERE owner = ?`).run(cents, t.from);
    db.prepare(`UPDATE accounts SET balance_cents = balance_cents + ? WHERE owner = ?`).run(cents, t.to);
    db.prepare(`INSERT INTO money_tx (key, from_owner, to_owner, cents, reason, sim_time) VALUES (?,?,?,?,?,?)`).run(t.key, t.from, t.to, cents, t.reason, t.simTime);
    return true;
  });
}

export function didTransfer(db: DB, key: string): boolean {
  return !!db.prepare(`SELECT 1 FROM money_tx WHERE key = ?`).get(key);
}

/** Zero if the books are right. */
export function totalOfAll(db: DB): number {
  return (db.prepare(`SELECT COALESCE(SUM(balance_cents), 0) AS s FROM accounts`).get() as { s: number }).s;
}
