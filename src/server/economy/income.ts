import { seeded } from "../town/layout";
import { isAdult, isRetired, isStudent, moneyIsComfortable, moneyIsTight, rents } from "../life/profile";
import type { Character } from "../world/types";

/** What a resident earns, owes and spends: read from the free text of their sheet, the same way `life/profile.ts` does. Pure. */

/** Gross income per month, in cents. */
export function monthlyIncome(c: Character): number {
  if (!isAdult(c)) return 0;
  const s = c.socioeconomic;
  const wobble = 0.9 + seeded(`pay:${c.id}`)() * 0.2;
  let base: number;
  if (isRetired(c)) base = /decent pension|comfortable/i.test(s) ? 2900 : 2200;
  else if (isStudent(c)) base = 1150;
  else if (/very comfortable/i.test(s)) base = 9500;
  else if (/high income|upper-middle/i.test(s)) base = 6400;
  else if (moneyIsComfortable(c)) base = 4800;
  else if (moneyIsTight(c)) base = 2300;
  else base = 3500;
  return Math.round(base * wobble) * 100;
}

/** Paid every Friday; four and a bit weeks to the month. */
export const weeklyPay = (c: Character) => Math.round((monthlyIncome(c) * 12) / 52);

/** Rent (or mortgage) due on the first of the month. */
export function monthlyHousing(c: Character): number {
  if (!isAdult(c)) return 0;
  if (/mortgage/i.test(c.socioeconomic)) return Math.round(monthlyIncome(c) * 0.32);
  if (!rents(c)) return 0;
  return Math.max(60000, Math.round(monthlyIncome(c) * 0.34));
}

/** Bills and the odds and ends a month always has (power, phone, transport), paid on the fifth. */
export function monthlyBills(c: Character): number {
  if (!isAdult(c)) return 0;
  const kids = /\b(kids?|daughters?|sons?|children|teenagers?|toddler|baby)\b/i.test(c.family) && !/\bno (kids|children)\b/i.test(c.family) ? 22000 : 0;
  return Math.round(monthlyIncome(c) * (moneyIsTight(c) ? 0.2 : 0.12)) + 9000 + kids;
}

/** What is in the account the day the money starts: a fraction of a month to a few months of income, less for the cash-poor. */
export function startingBalance(c: Character): number {
  if (!isAdult(c)) return 0;
  const r = seeded(`start:${c.id}`)();
  const months = moneyIsTight(c) ? 0.25 + r * 0.5 : moneyIsComfortable(c) ? 1.5 + r * 3 : 0.6 + r * 1.2;
  return Math.round((monthlyIncome(c) * months) / 100) * 100;
}

export interface Purchase {
  what: string;
  place: string;
  cents: number;
}

/** What this resident buys on this day, if anything: a coffee, bread, the shopping, a round on a Friday. Seeded by resident and day. */
export function purchasesOn(c: Character, day: number, dow: number): Purchase[] {
  if (!isAdult(c)) return [];
  const r = seeded(`buy:${c.id}:${day}`);
  const out: Purchase[] = [];
  const thrifty = moneyIsTight(c) ? 0.6 : 1;
  const rich = moneyIsComfortable(c) ? 1.5 : 1;
  const likes = `${c.interests.join(" ")} ${c.hobbies.join(" ")}`;
  if (r() < 0.45 * thrifty * (/coffee|caf[eé]|espresso|latte/i.test(likes) ? 1.8 : 1)) out.push({ what: "a coffee", place: "grindhouse", cents: 380 + Math.floor(r() * 220) });
  if (r() < 0.3 * thrifty) out.push({ what: "bread", place: "bakery", cents: 320 + Math.floor(r() * 500) });
  if (r() < 0.22) out.push({ what: "lunch from the truck", place: "tacos", cents: 900 + Math.floor(r() * 500) });
  if (r() < 0.32) out.push({ what: "the shopping", place: "market", cents: Math.round((3800 + r() * 5200) * rich) });
  if ((dow === 5 || dow === 6) && r() < 0.34 * thrifty * (/beer|pub|jazz|band|music|quiz/i.test(likes) ? 1.6 : 1)) out.push({ what: "drinks", place: "anchor", cents: Math.round((1800 + r() * 2600) * rich) });
  if (r() < 1 / 35) out.push({ what: "a haircut", place: "fade", cents: Math.round(2600 * rich) + Math.floor(r() * 800) });
  return out;
}

/** Who keeps a place's takings (the rest goes to suppliers and the staff, that is, back out to the wider world). */
export const OWNERS: Record<string, { username: string; share: number }> = {
  grindhouse: { username: "leila_h", share: 0.5 },
  fade: { username: "barber_deshawn", share: 0.55 },
  tacos: { username: "tacos_sergio", share: 0.6 },
};

export const TILL_PLACES = ["grindhouse", "bakery", "tacos", "market", "anchor", "fade"];
