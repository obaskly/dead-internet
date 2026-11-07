import type { DB } from "../db";
import { tx } from "../db";
import { DAY, hourOfDay, simNow } from "../clock";
import { getFlag, getSettings, setFlag } from "../settings";
import { listAiCharacters } from "../world/characters";
import { addMemory } from "../world/memory";
import type { Character } from "../world/types";
import { OWNERS, TILL_PLACES, monthlyBills, monthlyHousing, monthlyIncome, purchasesOn, startingBalance, weeklyPay } from "./income";
import { BANK, LANDLORDS, WORLD, balance, didTransfer, tillOf, totalOfAll, transfer } from "./money";

/**
 * Pay, rent, bills, shopping and the shops' takings, one day at a time, from a "last day done" flag. Every move is a keyed transfer, so a
 * day that is run twice (or a restart half way through) pays nothing twice, and a worker that was off for a while catches up at most 14
 * days. Missing a payment is real: a resident with too little in the account does not pay, and the rent is tried again each day until it
 * goes through. No model calls.
 */

const CATCH_UP_DAYS = 14;
const FLAG = "economy.day";

const ymd = (day: number) => {
  const d = new Date(day * DAY);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, dom: d.getUTCDate(), dow: d.getUTCDay() };
};
export const monthKey = (day: number) => {
  const { year, month } = ymd(day);
  return `${year}-${String(month).padStart(2, "0")}`;
};
export const rentKey = (c: Character, day: number) => `rent:${c.id}:${monthKey(day)}`;
const billKey = (c: Character, day: number) => `bill:${c.id}:${monthKey(day)}`;

function livingAdults(db: DB): Character[] {
  return listAiCharacters(db).filter((c) => !c.isDormant && !c.diedSim && c.age >= 18);
}

function endow(db: DB, simTime: number): number {
  let n = 0;
  for (const c of livingAdults(db)) if (transfer(db, { key: `seed:${c.id}`, from: WORLD, to: c.id, cents: startingBalance(c), reason: "starting balance", simTime })) n++;
  for (const p of TILL_PLACES) db.prepare(`INSERT OR IGNORE INTO accounts (owner, balance_cents) VALUES (?, 0)`).run(tillOf(p));
  for (const o of [BANK, LANDLORDS, WORLD]) db.prepare(`INSERT OR IGNORE INTO accounts (owner, balance_cents) VALUES (?, 0)`).run(o);
  return n;
}

function processDay(db: DB, day: number, residents: Character[]): number {
  const t = day * DAY + 12 * 3600_000;
  const { dow, dom } = ymd(day);
  let moves = 0;
  const ok = (r: boolean) => { if (r) moves++; };
  for (const c of residents) {
    if (dow === 5) ok(transfer(db, { key: `pay:${c.id}:${day}`, from: WORLD, to: c.id, cents: weeklyPay(c), reason: "pay", simTime: t }));
    const housing = monthlyHousing(c);
    if (housing > 0 && !didTransfer(db, rentKey(c, day))) {
      ok(transfer(db, { key: rentKey(c, day), from: c.id, to: /mortgage/i.test(c.socioeconomic) ? BANK : LANDLORDS, cents: housing, reason: "rent", simTime: t }));
    }
    const bills = monthlyBills(c);
    if (dom >= 5 && bills > 0 && !didTransfer(db, billKey(c, day))) ok(transfer(db, { key: billKey(c, day), from: c.id, to: WORLD, cents: bills, reason: "bills", simTime: t }));
    purchasesOn(c, day, dow).forEach((p, i) => ok(transfer(db, { key: `buy:${c.id}:${day}:${i}`, from: c.id, to: tillOf(p.place), cents: p.cents, reason: p.what, simTime: t })));
  }
  if (dow === 0) {
    const byName = new Map(listAiCharacters(db).map((c) => [c.username, c]));
    for (const place of TILL_PLACES) {
      const till = balance(db, tillOf(place));
      if (till <= 0) continue;
      const o = OWNERS[place];
      const owner = o ? byName.get(o.username) : undefined;
      const toOwner = owner && !owner.isDormant && !owner.diedSim ? Math.round(till * o.share) : 0;
      if (toOwner > 0) ok(transfer(db, { key: `takings:${place}:${day}:owner`, from: tillOf(place), to: owner!.id, cents: toOwner, reason: "takings", simTime: t }));
      ok(transfer(db, { key: `takings:${place}:${day}:rest`, from: tillOf(place), to: WORLD, cents: till - toOwner, reason: "suppliers and staff", simTime: t }));
    }
  }
  return moves;
}

/** Run every day not yet done. Returns how many transfers were made. */
export function resolveEconomy(db: DB, nowSim: number, nowReal: number): number {
  if (!getSettings(db)["economy.enabled"]) return 0;
  const today = Math.floor(nowSim / DAY);
  const last = hourOfDay(nowSim) >= 18 ? today : today - 1;
  const done = getFlag(db, FLAG);
  let moves = 0;
  tx(db, () => {
    if (done === null) {
      moves += endow(db, nowSim);
      setFlag(db, FLAG, String(last - 1));
    }
    const from = Math.max(Number(getFlag(db, FLAG)) + 1, last - CATCH_UP_DAYS + 1);
    if (from > last) return;
    const residents = livingAdults(db);
    for (let d = from; d <= last; d++) moves += processDay(db, d, residents);
    setFlag(db, FLAG, String(last));
    noteMoney(db, residents, last, nowSim, nowReal);
  });
  return moves;
}

/** Memories for the weeks money really hurt, once each (`life_log` UNIQUE keys). */
function noteMoney(db: DB, residents: Character[], day: number, nowSim: number, nowReal: number): void {
  const insert = db.prepare(`INSERT OR IGNORE INTO life_log (char_id, key, kind, sim_time, data, created_real) VALUES (?,?,?,?,?,?)`);
  const stress = db.prepare(`UPDATE character_state SET stress = MAX(0, MIN(1, stress + ?)), mood = MAX(-1, MIN(1, mood + ?)) WHERE char_id = ?`);
  const { dom } = ymd(day);
  for (const c of residents) {
    if (dom >= 2 && monthlyHousing(c) > 0 && !didTransfer(db, rentKey(c, day))) {
      if (insert.run(c.id, `missed-rent:${monthKey(day)}`, "money", nowSim, JSON.stringify({ stress: 0.1, mood: -0.08 }), nowReal).changes) {
        addMemory(db, { charId: c.id, kind: "episodic", content: "The rent went out late this month because there was not enough in the account on the day, and you spent the next few days working out how to cover it.", importance: 5, valence: -0.6, intensity: 0.4, source: "witnessed", simTime: nowSim });
        stress.run(0.1, -0.08, c.id);
      }
    }
    const week = Math.floor(day / 7);
    if (balance(db, c.id) < monthlyIncome(c) * 0.05) {
      if (insert.run(c.id, `broke:${week}`, "money", nowSim, JSON.stringify({ stress: 0.05, mood: -0.04 }), nowReal).changes) {
        addMemory(db, { charId: c.id, kind: "episodic", content: "Money got very tight this week: you counted what was left before buying anything, and put a few things back.", importance: 3.5, valence: -0.4, intensity: 0.3, source: "witnessed", simTime: nowSim });
        stress.run(0.05, -0.04, c.id);
      }
    }
  }
}

/** For the operator's overview. Never public. */
export function economyStats(db: DB): { people: number; averageCents: number; lowest: number; behindOnRent: number; sumOfAll: number; movedLast7d: number } {
  const rows = livingAdults(db).map((c) => ({ c, b: balance(db, c.id) }));
  const today = Math.floor(simNow(db) / DAY);
  const behind = rows.filter(({ c }) => monthlyHousing(c) > 0 && !didTransfer(db, rentKey(c, today)) && ymd(today).dom >= 2).length;
  const moved = (db.prepare(`SELECT COUNT(*) AS n FROM money_tx WHERE sim_time >= ?`).get((today - 7) * DAY) as { n: number }).n;
  return {
    people: rows.length,
    averageCents: rows.length ? Math.round(rows.reduce((s, r) => s + r.b, 0) / rows.length) : 0,
    lowest: rows.length ? Math.min(...rows.map((r) => r.b)) : 0,
    behindOnRent: behind,
    sumOfAll: totalOfAll(db),
    movedLast7d: moved,
  };
}

/** A dead resident's money goes back into the wider world. */
export function settleEstate(db: DB, charId: string, simTime: number): void {
  const b = balance(db, charId);
  if (b > 0) transfer(db, { key: `estate:${charId}`, from: charId, to: WORLD, cents: b, reason: "estate", simTime });
}
