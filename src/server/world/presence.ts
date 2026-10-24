import { availabilityAt, nextWakeTime } from "./characters";
import type { Character } from "./types";
import { HOUR } from "../clock";

const hhmm = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
};

/**
 * Where a resident is right now, in the town's own terms, so a visitor who writes to someone asleep or at work knows why the answer
 * isn't instant (and when to come back). Worked out from their schedule only.
 */
export function presenceLine(c: Pick<Character, "schedule">, simMs: number): string {
  const a = availabilityAt(c, simMs);
  if (a === "asleep") return `Asleep right now. Usually up around ${hhmm(nextWakeTime(c, simMs))} UTC.`;
  if (a === "working" && c.schedule.workEnd !== null) {
    const dayStart = Math.floor(simMs / (24 * HOUR)) * 24 * HOUR;
    return `At work until about ${hhmm(dayStart + c.schedule.workEnd * HOUR)} UTC, so a reply can take a while.`;
  }
  return "Around right now.";
}
