import type { DB } from "../db";
import { DAY } from "../clock";
import { getSettings } from "../settings";
import { seeded } from "../town/layout";
import { moneyIsComfortable } from "../life/profile";
import type { Character } from "../world/types";
import { monthlyHousing, monthlyIncome } from "./income";
import { aboutDollars, balance, didTransfer } from "./money";
import { rentKey } from "./resolve";

/** What a resident knows about their own money today, as plain facts (at most two). Rounded, the way a person remembers it. */
export function moneyLines(db: DB, c: Character, nowSim: number): string[] {
  if (!getSettings(db)["economy.enabled"] || c.age < 18 || c.isDormant || c.diedSim) return [];
  const day = Math.floor(nowSim / DAY);
  const d = new Date(nowSim);
  const dom = d.getUTCDate();
  const dow = d.getUTCDay();
  const bal = balance(db, c.id);
  const income = monthlyIncome(c);
  const rent = monthlyHousing(c);
  const out: string[] = [];
  if (rent > 0 && dom >= 2 && !didTransfer(db, rentKey(c, day))) out.push("You are behind on the rent this month and it is on your mind.");
  else if (rent > 0 && dom >= 27 && bal < rent * 1.3) out.push(`Rent is due on the first and the account is thin: ${aboutDollars(bal)} in it, ${aboutDollars(rent)} to find.`);
  if (out.length < 2 && bal < income * 0.12) {
    const wait = dow === 5 ? "It is payday today." : `Payday is ${dow === 6 || dow === 0 ? "Friday, a few days off" : dow === 4 ? "tomorrow" : "Friday"}.`;
    out.push(`Money is tight: ${aboutDollars(bal)} in the account. ${wait}`);
  } else if (out.length < 2 && moneyIsComfortable(c) && bal > income * 2.5 && seeded(`cushion:${c.id}:${day}`)() < 0.3) {
    out.push(`There is a comfortable cushion in the bank, ${aboutDollars(bal)}, and no money worry at the moment.`);
  }
  return out;
}
