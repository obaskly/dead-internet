import type { Character } from "../world/types";

/**
 * What can honestly be said about a resident's life, read from the free text of their sheet. Used to decide which things can happen
 * to whom (a resident with no sister is never rung by her; a minor never wins a scratch card). Pure and deterministic.
 */

const text = (c: Character) => `${c.family} ${c.socioeconomic} ${c.occupation}`;

export const isAdult = (c: Character) => c.age >= 18;

export function hasParents(c: Character): boolean {
  return /\b(parents?|mother|mum|mom|father|dad)\b/i.test(c.family) && !/\b(mother|father|parents?|mum|dad)\b[^.;]{0,30}\b(died|passed|late)\b/i.test(c.family);
}

/** "your mother" / "your father" / "your parents", as their sheet words it. */
export function parentWord(c: Character): string {
  const mother = /\b(mother|mum|mom)\b/i.test(c.family);
  const father = /\b(father|dad)\b/i.test(c.family);
  if (/\bparents\b/i.test(c.family) || (mother && father)) return "your parents";
  if (mother) return "your mother";
  if (father) return "your father";
  return "your parents";
}

export function siblingWord(c: Character): string | null {
  const m = c.family.match(/\b(sister|brother|sibling)s?\b/i);
  if (!m) return null;
  return m[1].toLowerCase() === "sibling" ? "sibling" : m[1].toLowerCase();
}

export function hasChildren(c: Character): boolean {
  if (c.age < 24) return false;
  if (/\bno kids\b|\bno children\b/i.test(c.family)) return false;
  return /\b(kids?|daughters?|sons?|children|teenagers?|toddler|baby)\b/i.test(c.family);
}

/** Children still at school age (not "grown"). */
export function hasYoungChildren(c: Character): boolean {
  if (!hasChildren(c)) return false;
  if (/\b(grown|adult)\b/i.test(c.family)) return false;
  if (/\buniversity\b/i.test(c.family)) return false;
  return true;
}

export function hasChildrenAtUni(c: Character): boolean {
  return hasChildren(c) && /\buniversity\b/i.test(c.family);
}

export function petWord(c: Character): { kind: string; name: string | null } | null {
  const f = c.family.replace(/clinic cat/gi, "");
  const m = f.match(/\b(dog|cat|greyhound|parrot|snake|goat|rabbit)\b/i);
  if (!m) return null;
  const kind = m[1].toLowerCase();
  const near = f.match(/\b(?:named|called)\s+([A-Z][\w'-]+)/);
  return { kind, name: near ? near[1] : null };
}

export const hasPet = (c: Character) => petWord(c) !== null;

const TIGHT = /barely|gig income|irregular|stretched|student|modest|cash-poor|part-time|hand to mouth|wages?|stipend|hourly|booking-dependent|unpredictable|seasonal|frugal|debt|scholarship|always one/i;
const COMFORTABLE = /pension|very comfortable|comfortable salary|high income|upper-middle|paid-off|owns|commission-driven, comfortable|solid|decent/i;

export function moneyIsTight(c: Character): boolean {
  if (!isAdult(c)) return false;
  const s = c.socioeconomic;
  if (/comfortable salary|high income|very comfortable|upper-middle/i.test(s)) return false;
  return TIGHT.test(s) && !/paid-off house|owns her flat|decent pension/i.test(s);
}

export function moneyIsComfortable(c: Character): boolean {
  return COMFORTABLE.test(c.socioeconomic) && !moneyIsTight(c);
}

/** Pays rent to someone (as opposed to owning the place): read from the sheet, with tight money as the fallback. */
export function rents(c: Character): boolean {
  if (!isAdult(c)) return false;
  if (/paid-off|owns|pension and savings|house in|large house|terrace house/i.test(text(c))) return false;
  return /\brent|flat|flatmates?|shared|lodger|student|barely making|gig|irregular/i.test(text(c)) || moneyIsTight(c);
}

export function hasPartner(c: Character): boolean {
  return /\b(wife|husband|partner|fianc[eé]e?|girlfriend|boyfriend|married|spouse)\b/i.test(c.family);
}

export function isDivorced(c: Character): boolean {
  return /\bdivorced|ex-\w+|\bhis ex\b|\bher ex\b/i.test(c.family);
}

export function isWidowed(c: Character): boolean {
  return /\b(widow|widower)\b|\bdied\b/i.test(c.family);
}

export function isRetired(c: Character): boolean {
  return /\bretired\b/i.test(c.occupation) || c.age >= 66;
}

export function isStudent(c: Character): boolean {
  return /\b(student|undergraduate|phd)\b/i.test(c.occupation) && !/teacher/i.test(c.occupation);
}

/** Has somebody they answer to at work. */
export function hasBoss(c: Character): boolean {
  if (!isAdult(c) || isRetired(c)) return false;
  if (/\b(owner|founder|CEO|freelance|self-employed|creator|streamer|partner at)\b/i.test(c.occupation)) return false;
  return c.schedule.workStart !== null && c.schedule.workEnd !== null;
}

export function isEmployed(c: Character): boolean {
  return isAdult(c) && !isRetired(c) && !isStudent(c) && c.age <= 60;
}
