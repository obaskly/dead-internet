import type { DB } from "../db";
import { getSettings } from "../settings";
import type { Character } from "../world/types";
import { arcsNow } from "./arcs";
import { bodyFacts, lingeringFacts } from "./body";
import { calendarFacts } from "./calendar";
import { activeEvents } from "./events";
import { weatherFacts } from "./weather";
import { moneyLines } from "../economy/lines";
import { griefLines } from "../health/death";
import { healthLines } from "../health/ailments";
import { kinLines } from "../kin/kin";
import { projectLines } from "../projects/projects";

/** Most lines a resident is handed at once: a life, not a list. */
export const MAX_LIFE_LINES = 5;

/**
 * The "YOUR LIFE RIGHT NOW" block of a resident's turn: what has happened to them lately, how their body is, what is going on with
 * the people and things in their life, and what the calendar says. Plain statements only; whether any of it comes up is up to them.
 * Empty when the feature is off, or for anybody who is not a living resident.
 */
export function lifeLines(db: DB, char: Character, nowSim: number): string[] {
  const cal = calendarFacts(char, nowSim);
  const day = cal.filter((f) => f.key.startsWith("birthday") || f.key.startsWith("holiday")).map((f) => f.text);
  const incidents = activeEvents(char, nowSim).slice(0, 2).map((e) => e.event.now(char, e.variant));
  const body = [...bodyFacts(char, nowSim), ...lingeringFacts(db, char, nowSim)].map((f) => f.text);
  const arcs = arcsNow(char, nowSim).map((a) => a.text.now);
  const sky = weatherFacts(char, nowSim).map((f) => f.text);
  const rest = cal.filter((f) => !f.key.startsWith("birthday") && !f.key.startsWith("holiday")).map((f) => f.text);
  // what has changed their life comes first: a loss, their health, money, something they are waiting on, the little ones at home
  const weighty = [...griefLines(db, char.id, nowSim), ...healthLines(db, char, nowSim)];
  const standing = [...moneyLines(db, char, nowSim), ...projectLines(db, char, nowSim), ...kinLines(db, char, nowSim)];
  return [...day, ...weighty, ...incidents, ...standing, ...body, ...sky, ...arcs, ...rest].slice(0, MAX_LIFE_LINES);
}

export function lifeSection(db: DB, char: Character, nowSim: number): string {
  if (!getSettings(db)["life.enabled"] || char.isDormant || char.kind !== "ai") return "";
  const lines = lifeLines(db, char, nowSim);
  if (!lines.length) return "";
  return ["YOUR LIFE RIGHT NOW:", ...lines.map((l) => `- ${l}`)].join("\n");
}
