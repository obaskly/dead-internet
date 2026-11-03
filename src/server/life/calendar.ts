import { DAY } from "../clock";
import type { Character } from "../world/types";
import { seeded } from "../town/layout";
import { isAdult, isEmployed, moneyIsTight } from "./profile";

/**
 * The calendar: birthdays, the season, the few days everyone knows, and the end of the month for people whose money runs out before it does.
 * Plain facts about the day, all derived from the date.
 */
export interface CalFact {
  key: string;
  text: string;
  memory?: string;
  mood?: number;
  stress?: number;
}

const MONTH_LEN = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** A resident's birthday as month (0-11) and day (1-28), stable for good. */
export function birthdayOf(c: Character): { month: number; day: number } {
  const rnd = seeded(`birthday:${c.id}`);
  return { month: Math.floor(rnd() * 12), day: 1 + Math.floor(rnd() * 28) };
}

/** Days until this resident's next birthday (0 = today), looking across the year boundary. */
export function daysToBirthday(c: Character, nowSim: number): number {
  const b = birthdayOf(c);
  const now = new Date(nowSim);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  let next = Date.UTC(now.getUTCFullYear(), b.month, b.day);
  if (next < today) next = Date.UTC(now.getUTCFullYear() + 1, b.month, b.day);
  return Math.round((next - today) / DAY);
}

const HOLIDAYS: { month: number; day: number; id: string; text: string; memory: string }[] = [
  { month: 0, day: 1, id: "new_year", text: "It is New Year's Day and the town is slow and quiet.", memory: "It was New Year's Day, and the whole town moved slowly." },
  { month: 1, day: 14, id: "valentine", text: "It is Valentine's Day.", memory: "It was Valentine's Day." },
  { month: 9, day: 31, id: "halloween", text: "It is Halloween, and some of the houses have pumpkins out.", memory: "It was Halloween, with pumpkins on some of the doorsteps." },
  { month: 11, day: 24, id: "xmas_eve", text: "It is Christmas Eve and everyone seems to be rushing about.", memory: "It was Christmas Eve, and the town was rushing about." },
  { month: 11, day: 25, id: "xmas", text: "It is Christmas Day and almost everything is shut.", memory: "It was Christmas Day, and almost everything was shut." },
  { month: 11, day: 31, id: "new_year_eve", text: "It is New Year's Eve.", memory: "It was New Year's Eve." },
];

const SEASON: Record<number, string[]> = {
  0: ["It is the dead of winter: cold mornings, dark by late afternoon.", "A hard frost this week, and the pavements are slippery."],
  1: ["It is still winter and the days are only just starting to stretch.", "The cold has dragged on, and everybody is tired of it."],
  2: ["Spring is arriving in fits and starts, one warm day and then three cold ones.", "The light is coming back in the evenings."],
  3: ["The first properly warm days have people sitting outside.", "Blossom is out, and so is everybody's allergy."],
  4: ["It is mild and green, and the evenings are long.", "Windows are open all over town."],
  5: ["Early summer: bright until late, and the town smells of cut grass.", "It is warm enough to eat outside most evenings."],
  6: ["High summer, hot in the afternoons and slow everywhere.", "The days are long and the town is at its sleepiest."],
  7: ["Late summer, warm and heavy, with school about to come back.", "The evenings are beginning to draw in again."],
  8: ["Early autumn, with cool mornings and the first leaves coming down.", "The light has gone low and golden."],
  9: ["Autumn has settled in: wet leaves, cool evenings, and it is dark soon after tea.", "Jumpers are out and the heating has gone on."],
  10: ["Late autumn, grey and damp, and dark by half past four.", "The leaves are mostly down and the evenings are long and dark."],
  11: ["Midwinter is close: short days, early dark, lights going up.", "It is cold and dark early, and the town has put its lights up."],
};

function lastDayOfMonth(d: Date): number {
  const m = d.getUTCMonth();
  const y = d.getUTCFullYear();
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return m === 1 && leap ? 29 : MONTH_LEN[m];
}

/** Everything the calendar has to say about this resident today. */
export function calendarFacts(c: Character, nowSim: number): CalFact[] {
  const out: CalFact[] = [];
  const d = new Date(nowSim);
  const month = d.getUTCMonth();
  const date = d.getUTCDate();

  const toBirthday = daysToBirthday(c, nowSim);
  if (toBirthday === 0) {
    out.push({ key: `birthday:${d.getUTCFullYear()}`, text: "It is your birthday today.", memory: "It was your birthday, and you are another year older.", mood: 0.08 });
  } else if (toBirthday > 0 && toBirthday <= 3) {
    out.push({ key: `birthday-soon:${d.getUTCFullYear()}:${month}`, text: toBirthday === 1 ? "Your birthday is tomorrow." : `Your birthday is in ${toBirthday} days.` });
  }

  const holiday = HOLIDAYS.find((h) => h.month === month && h.day === date);
  if (holiday) out.push({ key: `holiday:${d.getUTCFullYear()}:${holiday.id}`, text: holiday.text, memory: holiday.memory });

  // the season, on about a third of days
  const roll = seeded(`season:${c.id}:${Math.floor(nowSim / DAY)}`);
  if (roll() < 0.34) {
    const lines = SEASON[month];
    out.push({ key: `season:${Math.floor(nowSim / DAY)}`, text: lines[Math.floor(roll() * lines.length) % lines.length] });
  }

  // money runs short at the end of the month, for people whose money is tight
  if (isAdult(c) && moneyIsTight(c)) {
    const last = lastDayOfMonth(d);
    if (date > last - 4) out.push({ key: `monthend:${d.getUTCFullYear()}-${month}`, text: "It is near the end of the month and your account is almost empty.", memory: "It was near the end of the month and you counted what was left before every purchase.", stress: 0.04 });
    else if (date <= 2 && isEmployed(c)) out.push({ key: `payday:${d.getUTCFullYear()}-${month}`, text: "Money came in at the start of the month, so there is a little breathing room for now.", mood: 0.03 });
  }
  return out;
}
