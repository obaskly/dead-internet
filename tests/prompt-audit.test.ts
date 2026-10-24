import { beforeEach, describe, expect, it } from "vitest";
import type { DB } from "@/server/db";
import { DAY, MIN } from "@/server/clock";
import { listAiCharacters } from "@/server/world/characters";
import { ensureHomes } from "@/server/town/homes";
import { townBlock, whereYouAre } from "@/server/town/knowledge";
import { planImpulse, plansSection } from "@/server/town/plans";
import { clearTownContext, townContext, whereIs } from "@/server/town/whereabouts";
import { setRng } from "@/server/util/rng";
import { blankDb } from "./helpers";

/**
 * A sweep, not a spot check: every resident, every half hour, on several days across the year, and every piece of town text a resident is
 * handed. The rules are the same as everywhere else (no machine vocabulary, nothing of the town's strange parts, nothing private), plus the
 * kinds of slips a template can make when a value is missing.
 */
const MACHINE = /\bAI\b|\ba\.i\.|\bbots?\b|\brobots?\b|artificial|language model|simulat\w*|\bLLM\b|\bNPC\b|algorithm\w*|\bprogram(s|med)?\b|\bprompt\b|\bserver\b|\bdatabase\b|\bcode\b|digital|virtual|\bmachines?\b|\bmodel\b|DEAD (WORLD|INTERNET)/i;
const STRANGE = /\bwalls?\b|bricked|\bboats?\b|\bships?\b|\bferr(y|ies)\b|lighthouse|beyond the sea|open sea/i;
const PRIVATE_WORDS = /budget|bucket|snapshot|journal|haiku|claude|anthropic|rate limit/i;
/** what an unfilled template leaves behind */
const SLIPS = /undefined|\bnull\b|NaN|\[object|\$\{|\{\{|\bTODO\b|  +\S|[ \t]+\n|\bnull,|, ,|\(\)|\bthe the\b|\ba a\b|\.\.(?!\.)/;

const DATES = [Date.UTC(2026, 9, 27), Date.UTC(2026, 11, 24), Date.UTC(2027, 1, 28), Date.UTC(2027, 5, 21), Date.UTC(2028, 1, 29)];

function world(): DB {
  const db = blankDb();
  ensureHomes(db);
  clearTownContext();
  return db;
}

beforeEach(() => {
  setRng({ next: () => 0.99 } as never);
});

function problems(label: string, text: string): string[] {
  const out: string[] = [];
  for (const [name, re] of [["machine", MACHINE], ["strange", STRANGE], ["private", PRIVATE_WORDS], ["slip", SLIPS]] as const) {
    const m = text.match(re);
    if (m) out.push(`${label} [${name}] "${m[0]}" in: ${text.slice(Math.max(0, (m.index ?? 0) - 60), (m.index ?? 0) + 80).replace(/\n/g, "⏎")}`);
  }
  return out;
}

describe("everything a resident is told about the town, swept", () => {
  it("the stable town block of every resident is clean", () => {
    const db = world();
    const bad: string[] = [];
    for (const c of listAiCharacters(db)) {
      const text = townBlock(db, c);
      expect(text.length, c.username).toBeGreaterThan(80);
      bad.push(...problems(`townBlock ${c.username}`, text));
    }
    expect(bad).toEqual([]);
  });

  it("the per-turn 'where you are' paragraph is clean for every resident, every 30 minutes, on five days", () => {
    const db = world();
    const people = listAiCharacters(db).filter((c) => !c.isDormant);
    const bad: string[] = [];
    let seen = 0;
    let withHappening = 0;
    for (const day of DATES) {
      clearTownContext();
      for (let t = day; t < day + DAY; t += 30 * MIN) {
        for (const c of people) {
          const text = whereYouAre(db, c, t);
          seen++;
          if (/Going on here/.test(text)) withHappening++;
          if (text.split("Going on here").length > 2) bad.push(`twice ${c.username} @${new Date(t).toISOString()}`);
          if (text.split("\n\n").length > 3) bad.push(`too many paragraphs ${c.username} @${new Date(t).toISOString()}`);
          if (text.length > 900) bad.push(`long (${text.length}) ${c.username} @${new Date(t).toISOString()}`);
          bad.push(...problems(`whereYouAre ${c.username} @${new Date(t).toISOString()}`, text));
          if (bad.length > 20) break;
        }
        if (bad.length > 20) break;
      }
    }
    expect(bad.slice(0, 20)).toEqual([]);
    expect(seen).toBeGreaterThanOrEqual(12_000);
    expect(withHappening).toBeGreaterThan(0);
  });

  it("the plans section and the plan nudge are clean and never throw, for everybody, whatever the hour", () => {
    const db = world();
    const people = listAiCharacters(db).filter((c) => !c.isDormant);
    const bad: string[] = [];
    for (const day of DATES.slice(0, 3)) {
      for (let t = day; t < day + DAY; t += 2 * 60 * MIN) {
        for (const c of people) {
          bad.push(...problems(`plansSection ${c.username}`, plansSection(db, c, t)));
          bad.push(...problems(`planImpulse ${c.username}`, planImpulse(db, c, t)));
        }
      }
    }
    expect(bad.slice(0, 20)).toEqual([]);
  });

  it("where a resident is, as the map says it, is always a place the town has (or nowhere), and always a known state", () => {
    const db = world();
    const ctx = townContext(db);
    const states = new Set(["home", "away", "asleep", "working", "out"]);
    for (const day of DATES) {
      for (let t = day; t < day + DAY; t += 15 * MIN) {
        for (const c of ctx.chars) {
          const w = whereIs(c, t, ctx);
          expect(states.has(w.doing), `${c.username} ${w.doing}`).toBe(true);
          expect(w.at === "home" || ctx.places.has(w.at), `${c.username} at ${w.at}`).toBe(true);
          if (w.doing === "asleep" || w.doing === "away") expect(w.at, `${c.username} ${w.doing}`).toBe("home");
        }
      }
    }
  });
});
