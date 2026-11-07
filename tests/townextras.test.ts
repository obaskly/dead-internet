import { describe, expect, it } from "vitest";
import { buildLayout } from "@/server/town/layout";
import { PAVEMENT, type TownLayout } from "@/lib/town";
import { StreetIndex, crossingSpots } from "@/components/town/roads";
import { carriesUmbrella, umbrellaColour } from "@/components/town/people";
import { lampLevel, temperatureFor, weatherFor } from "@/lib/weather";
import { DAY, HOUR } from "@/server/clock";
import type { DB } from "@/server/db";
import { blankDb, count, setting } from "./helpers";
import { Batch } from "@/components/town/batch";
import { makeCtx } from "@/components/town/facade";
import { bus, car } from "@/components/town/open";
import { listAiCharacters } from "@/server/world/characters";
import { LOCALS, localAbout, localsAt, localsFor, localsLine } from "@/server/town/locals";
import { DIRECTORY, townContext } from "@/server/town/whereabouts";
import { rainExposure, weatherFacts } from "@/server/life/weather";
import { resolveHappeningMemories } from "@/server/life/happenings";
import { happeningsAt } from "@/server/town/happenings";
import { lifeLines } from "@/server/life/prompt";
import { resolveLife } from "@/server/life/resolve";
import { townBlock } from "@/server/town/knowledge";

const MACHINE = /\bAI\b|\ba\.i\.|\bbots?\b|\brobots?\b|artificial|language model|simulat\w*|\bLLM\b|\bNPC\b|algorithm\w*|\bprogram(s|med)?\b|\bprompt\b|\bserver\b|\bdatabase\b|\bcode\b|digital|virtual|\bmachines?\b|\bmodel\b|DEAD (WORLD|INTERNET)/i;
const STRANGE = /\bwalls?\b|bricked|\bboats?\b|\bships?\b|\bferr(y|ies)\b|lighthouse|beyond the sea|open sea/i;
const PRIVATE_WORDS = /budget|bucket|snapshot|journal|haiku|claude|anthropic|rate limit/i;
const ORDER = /\b(post about|tell (them|people|everyone)|share (it|this)|you should|why not|consider|set action|try to|go and|make sure|don't forget|remember to)\b/i;

const crowd = (n: number) => {
  const where = ["Old Town", "Harbour", "Orlin", "Civic", "Calder", "Marrow", "Brightwater", "Westfield"];
  return Array.from({ length: n }, (_, i) => ({ seq: i + 1, username: `person_${i}`, location: where[i % where.length] }));
};
const lay = (): TownLayout => buildLayout(crowd(52));

describe("lamp level", () => {
  it("is full at night and rises on a dark day, but a bright day stays dark", () => {
    expect(lampLevel(1, 0)).toBe(1);
    expect(lampLevel(0, 0.1)).toBe(0);
    expect(lampLevel(0, 0.95)).toBeGreaterThan(0.5);
    expect(lampLevel(0, 0.95)).toBeLessThan(0.7);
    expect(lampLevel(0.2, 0.7)).toBeGreaterThan(0.2);
    for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) { const v = lampLevel(i / 20, j / 20); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); }
  });
});

describe("umbrellas", () => {
  it("most people own one, the same people every time, in a fixed palette", () => {
    const names = Array.from({ length: 400 }, (_, i) => `user_${i}`);
    const have = names.filter((n) => carriesUmbrella(n)).length;
    expect(have / names.length).toBeGreaterThan(0.65);
    expect(have / names.length).toBeLessThan(0.9);
    expect(carriesUmbrella("user_5")).toBe(carriesUmbrella("user_5"));
    expect(new Set(names.map(umbrellaColour)).size).toBeGreaterThan(4);
  });
});

describe("temperature", () => {
  it("is cool all year, colder in winter, and the same for the same moment", () => {
    const jan = Date.UTC(2026, 0, 15, 12);
    const jul = Date.UTC(2026, 6, 15, 12);
    expect(temperatureFor(jan)).toBe(temperatureFor(jan));
    let wMean = 0, sMean = 0;
    for (let d = 0; d < 30; d++) { wMean += temperatureFor(jan + d * DAY); sMean += temperatureFor(jul + d * DAY); }
    expect(sMean / 30).toBeGreaterThan(wMean / 30 + 8);
    for (let d = 0; d < 365; d++) for (const h of [3, 9, 15, 21]) {
      const t = temperatureFor(Date.UTC(2026, 0, 1) + d * DAY + h * HOUR);
      expect(t).toBeGreaterThan(-15);
      expect(t).toBeLessThan(38);
    }
  });
  it("freezes on some winter mornings and never in midsummer", () => {
    let frosts = 0, summer = 0;
    for (let d = 0; d < 60; d++) {
      if (temperatureFor(Date.UTC(2026, 0, 1) + d * DAY + 6 * HOUR) <= 0) frosts++;
      if (temperatureFor(Date.UTC(2026, 6, 1) + d * DAY / 2 + 6 * HOUR) <= 0) summer++;
    }
    expect(frosts).toBeGreaterThan(3);
    expect(summer).toBe(0);
  });
});

describe("zebra crossings", () => {
  const l = lay();
  const idx = new StreetIndex(l);
  const spots = crossingSpots(l, idx);
  it("exist, are the same every time, and sit on a straight road in the open", () => {
    expect(spots.length).toBeGreaterThan(6);
    expect(crossingSpots(l, idx)).toEqual(spots);
    for (const k of spots) {
      expect(idx.clearance(k.x, k.z, k.street)).toBeGreaterThanOrEqual(4);
      expect(idx.inSquare(k.x, k.z, 4)).toBe(false);
      expect(k.half).toBeGreaterThan(2);
      expect(Math.hypot(k.dx, k.dz)).toBeCloseTo(1, 5);
    }
  });
  it("keep their distance from each other", () => {
    for (let i = 0; i < spots.length; i++) for (let j = i + 1; j < spots.length; j++) expect(Math.hypot(spots[i].x - spots[j].x, spots[i].z - spots[j].z)).toBeGreaterThanOrEqual(8);
    expect(PAVEMENT).toBeGreaterThan(0);
  });
});

describe("the locals", () => {
  it("are on real places, with sane hours and no machine, mystery or private words", () => {
    const db = blankDb();
    const ctx = townContext(db);
    const ids = new Set(LOCALS.map((x) => x.id));
    expect(ids.size).toBe(LOCALS.length);
    for (const l of LOCALS) {
      expect(ctx.places.has(l.place), l.place).toBe(true);
      expect(DIRECTORY).toContain(l.place);
      expect(l.to).toBeGreaterThan(l.from);
      for (const t of [l.name, l.role]) { expect(t).not.toMatch(MACHINE); expect(t).not.toMatch(STRANGE); expect(t).not.toMatch(PRIVATE_WORDS); }
    }
    for (const c of listAiCharacters(db)) for (const l of LOCALS) expect(c.name.toLowerCase()).not.toBe(l.name.toLowerCase());
  });
  it("are about in their hours only, and mostly present", () => {
    const l = LOCALS[0];
    expect(localAbout(l, Date.UTC(2026, 10, 3, 3, 0))).toBe(false);
    let on = 0;
    for (let d = 0; d < 100; d++) if (localAbout(l, Date.UTC(2026, 10, 3, 9, 0) + d * DAY)) on++;
    expect(on).toBeGreaterThan(75);
    expect(on).toBeLessThan(100);
  });
  it("show in the town block and in the place line, as plain facts", () => {
    const db = blankDb();
    const c = listAiCharacters(db).find((x) => !x.isDormant)!;
    const block = townBlock(db, c);
    expect(block).toContain("Faces you know around town");
    const ctx = townContext(db);
    const line = localsFor(DIRECTORY, (id) => ctx.places.get(id)?.name);
    expect(line).toContain("Nessa Holm");
    const here = localsLine("bakery", Date.UTC(2026, 10, 3, 8, 0) + 0);
    expect(localsAt("bakery").length).toBeGreaterThan(0);
    for (const t of [block, line, here]) { expect(t).not.toMatch(MACHINE); expect(t).not.toMatch(STRANGE); expect(t).not.toMatch(PRIVATE_WORDS); expect(t).not.toMatch(ORDER); }
  });
});

describe("weather facts", () => {
  const db = blankDb();
  const people = listAiCharacters(db).filter((c) => !c.isDormant);
  it("never carry machine, mystery or private words, or an order", () => {
    const seen = new Set<string>();
    for (let d = 0; d < 400; d += 1) for (const h of [6, 8, 12, 15]) {
      const t = Date.UTC(2026, 0, 1) + d * DAY + h * HOUR;
      for (const c of people.slice(0, 4)) for (const f of weatherFacts(c, t)) { seen.add(f.text); if (f.memory) seen.add(f.memory); }
    }
    expect(seen.size).toBeGreaterThan(4);
    for (const t of seen) { expect(t).not.toMatch(MACHINE); expect(t).not.toMatch(STRANGE); expect(t).not.toMatch(PRIVATE_WORDS); expect(t).not.toMatch(ORDER); }
  });
  it("are not noticed by everybody: the same sky, different residents", () => {
    let someone = 0, everyone = 0;
    for (let d = 0; d < 300; d++) {
      const t = Date.UTC(2026, 0, 1) + d * DAY + 7 * HOUR;
      if (temperatureFor(t) > 0) continue;
      const n = people.filter((c) => weatherFacts(c, t).some((f) => f.key.startsWith("frost"))).length;
      if (n > 0) someone++;
      if (n === people.length) everyone++;
    }
    expect(someone).toBeGreaterThan(3);
    expect(everyone).toBe(0);
  });
  it("write a memory once for rain, and only for somebody out in the open", () => {
    let hit: { c: (typeof people)[number]; t: number } | null = null;
    for (let d = 0; d < 200 && !hit; d++) for (const h of [10, 14, 17, 19]) {
      const t = Date.UTC(2026, 9, 1) + d * DAY + h * HOUR;
      if (weatherFor(t).rain < 0.3) continue;
      for (const c of people) if (rainExposure(db, c, t)) { hit = { c, t }; break; }
      if (hit) break;
    }
    expect(hit).not.toBeNull();
    const f = rainExposure(db, hit!.c, hit!.t)!;
    expect(f.memory).toMatch(/rain/i);
    resolveLife(db, hit!.t, 1);
    const n1 = count(db, `SELECT COUNT(*) AS n FROM life_log WHERE key LIKE 'rain:%'`);
    resolveLife(db, hit!.t, 2);
    expect(count(db, `SELECT COUNT(*) AS n FROM life_log WHERE key LIKE 'rain:%'`)).toBe(n1);
    expect(n1).toBeGreaterThan(0);
  });
  it("show in the life block when they apply", () => {
    let found = false;
    for (let d = 0; d < 300 && !found; d++) {
      const t = Date.UTC(2026, 0, 1) + d * DAY + 7 * HOUR;
      for (const c of people) if (weatherFacts(c, t).length && lifeLines(db, c, t).some((l) => /frost|mist|sun is out|hot/.test(l))) { found = true; break; }
    }
    expect(found).toBe(true);
  });
});

describe("memories of a happening", () => {
  function whenSomethingIsOn(db: DB): number {
    for (let d = 0; d < 60; d++) for (let h = 8; h < 22; h++) {
      const t = Date.UTC(2026, 10, 3) + d * DAY + h * HOUR;
      if (happeningsAt(t).length) {
        // somebody has to be standing there: look for a time with someone about
        const before = count(db, `SELECT COUNT(*) AS n FROM life_log WHERE key LIKE 'happening:%'`);
        resolveHappeningMemories(db, t, 1);
        if (count(db, `SELECT COUNT(*) AS n FROM life_log WHERE key LIKE 'happening:%'`) > before) return t;
      }
    }
    return -1;
  }
  it("are written once for each resident standing there, and not again", () => {
    const db = blankDb();
    const t = whenSomethingIsOn(db);
    expect(t).toBeGreaterThan(0);
    const n = count(db, `SELECT COUNT(*) AS n FROM life_log WHERE key LIKE 'happening:%'`);
    expect(resolveHappeningMemories(db, t, 2)).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM life_log WHERE key LIKE 'happening:%'`)).toBe(n);
    const mems = db.prepare(`SELECT content FROM memories WHERE content LIKE 'Something was going on at%'`).all() as { content: string }[];
    expect(mems.length).toBe(n);
    for (const m of mems) { expect(m.content).not.toMatch(MACHINE); expect(m.content).not.toMatch(STRANGE); expect(m.content).not.toMatch(PRIVATE_WORDS); expect(m.content).not.toMatch(/undefined|null|NaN/); }
  });
  it("do nothing when happenings are switched off", () => {
    const db = blankDb();
    setting(db, "town.happenings", false);
    for (let d = 0; d < 20; d++) expect(resolveHappeningMemories(db, Date.UTC(2026, 10, 3, 12) + d * DAY, 1)).toBe(0);
  });
});

describe("vehicle lamps", () => {
  const glows = (draw: (c: ReturnType<typeof makeCtx>) => void) => { const c = makeCtx(new Batch(), "t", "place", "#808080"); draw(c); return c.glows.length; };
  it("a driven car shows its lamps, a parked one does not", () => {
    expect(glows((c) => car(c, 0, 0, 0, "#ccc"))).toBe(4);
    expect(glows((c) => car(c, 0, 0, 0, "#ccc", false))).toBe(0);
  });
  it("a bus in the depot is dark, a bus on the road is lit", () => {
    expect(glows((c) => bus(c, 0, 0, 0))).toBeGreaterThan(0);
    expect(glows((c) => bus(c, 0, 0, 0, undefined, false))).toBe(0);
  });
});
