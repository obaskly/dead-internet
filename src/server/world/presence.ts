import { availabilityAt, nextWakeTime } from "./characters";
import type { Character } from "./types";
import { HOUR } from "../clock";

const hhmm = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
};

/**
 * Where a resident is right now, in the town's own terms, so a visitor who writes to someone asleep or at work knows why the answer
 * isn't instant (and when to come back). Worked out from their schedule only; with `town` (where the map has them) it names the place too.
 */
export function presenceLine(c: Pick<Character, "schedule">, simMs: number, town?: { doing: string; place: string }): string {
  const a = availabilityAt(c, simMs);
  if (a === "asleep") return `Asleep right now. Usually up around ${hhmm(nextWakeTime(c, simMs))} UTC.`;
  if (town?.doing === "away") return "Away for a while.";
  if (a === "working" && c.schedule.workEnd !== null) {
    const dayStart = Math.floor(simMs / (24 * HOUR)) * 24 * HOUR;
    return `At work${town?.doing === "working" ? ` at ${town.place}` : ""} until about ${hhmm(dayStart + c.schedule.workEnd * HOUR)} UTC, so a reply can take a while.`;
  }
  // the town's answer (the one the map draws), when the caller has it
  if (town?.doing === "out" || town?.doing === "working") return `At ${town.place} right now.`;
  if (town?.doing === "home") return "At home right now.";
  return "Around right now.";
}
