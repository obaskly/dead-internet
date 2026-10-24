import { beforeEach, describe, expect, it } from "vitest";
import type { DB } from "@/server/db";
import { DAY, HOUR, MIN } from "@/server/clock";
import { weatherFor } from "@/lib/weather";
import { getPublicStatus, getStatus } from "@/server/queries/world";
import { ensureHomes } from "@/server/town/homes";
import { HAPPENINGS, happeningAtPlace, happeningsAt, happeningsOnDay, happeningStats } from "@/server/town/happenings";
import { townBlock, whereYouAre } from "@/server/town/knowledge";
import { townPeople } from "@/server/town/state";
import { clearTownContext, townContext, whereIs } from "@/server/town/whereabouts";
import { setRng } from "@/server/util/rng";
import { blankDb, setting } from "./helpers";

/** the same lists the other town tests use: nothing a resident reads may name how the world is made, or the town's strange parts */
const MACHINE = /\bAI\b|\ba\.i\.|\bbots?\b|\brobots?\b|artificial|language model|simulat\w*|\bLLM\b|\bNPC\b|algorithm\w*|\bprogram(s|med)?\b|\bprompt\b|\bserver\b|\bdatabase\b|\bcode\b|digital|virtual|\bmachines?\b|\bmodel\b|DEAD (WORLD|INTERNET)/i;
const STRANGE = /\bwalls?\b|bricked|\bboats?\b|\bships?\b|\bferr(y|ies)\b|lighthouse|beyond the sea|open sea/i;
/** the town page is public, so the lines on it also keep to the public-code rules */
const PRIVATE_WORDS = /budget|bucket|snapshot|journal|haiku|claude|anthropic|rate limit/i;

const DAY0 = Math.floor(Date.UTC(2026, 9, 27) / DAY);

function world(): DB {
  const db = blankDb();
  ensureHomes(db);
  clearTownContext();
  return db;
}

/** a moment, a place and a resident who is standing there while it is on, if the first days have one */
function someoneThere(db: DB) {
  const ctx = townContext(db);
  for (let d = 0; d < 40; d++) {
    for (const h of happeningsOnDay((DAY0 + d) * DAY)) {
      for (let t = h.startSim; t < h.endSim; t += 20 * MIN) {
        for (const c of ctx.chars) {
          const w = whereIs(c, t, ctx);
          if (w.at === h.place && (w.doing === "out" || w.doing === "working")) return { c, t, h };
        }
      }
    }
  }
  return null;
}

beforeEach(() => {
  setRng({ next: () => 0.99 } as never);
});

describe("what happens in town on a given day", () => {
  it("is a pure function of the date: asking again, in any order, gives the same day", () => {
    const t = Date.UTC(2026, 9, 27, 11, 0);
    const first = JSON.stringify(happeningsOnDay(t));
    happeningsOnDay(Date.UTC(2026, 11, 1, 3, 0));
    happeningsOnDay(Date.UTC(2026, 6, 9, 3, 0));
    expect(JSON.stringify(happeningsOnDay(t))).toBe(first);
    expect(JSON.stringify(happeningsOnDay(t + 5 * HOUR))).toBe(first); // same UTC day
    expect(JSON.stringify(happeningsOnDay(t + DAY))).not.toBe(first);
  });

  it("gives every day one to three things at different places, all inside that day and inside their own window", () => {
    const byId = new Map(HAPPENINGS.map((h) => [h.id, h]));
    for (let d = 0; d < 365; d++) {
      const day = (DAY0 + d) * DAY;
      const list = happeningsOnDay(day);
      expect(list.length).toBeLessThanOrEqual(3);
      expect(new Set(list.map((h) => h.place)).size).toBe(list.length);
      for (const h of list) {
        const def = byId.get(h.id)!;
        expect(h.startSim).toBeGreaterThanOrEqual(day + def.from * HOUR - 1);
        expect(h.startSim).toBeLessThanOrEqual(day + def.to * HOUR + 1);
        expect(h.endSim).toBeGreaterThan(h.startSim);
        expect(h.endSim - h.startSim).toBeLessThanOrEqual(def.lasts[1] * HOUR + 1);
        expect(h.endSim).toBeLessThanOrEqual(day + DAY); // nothing runs past midnight (one may end exactly on it), so a day's list is complete on its own
      }
    }
    // most days have something (a day can lose its one event to rain)
    const empty = Array.from({ length: 365 }, (_, d) => happeningsOnDay((DAY0 + d) * DAY).length).filter((n) => n === 0).length;
    expect(empty).toBeLessThan(20);
  });

  it("holds for twenty-five years: every day well formed, one to three things, nothing in the rain that needs dry weather, no odd date throws", () => {
    const byId = new Map(HAPPENINGS.map((h) => [h.id, h]));
    const first = Date.UTC(2024, 0, 1) / DAY;
    let empty = 0;
    const days = 365 * 25 + 7;
    for (let d = 0; d < days; d++) {
      const day = (first + d) * DAY;
      const list = happeningsOnDay(day);
      if (!list.length) empty++;
      expect(list.length).toBeLessThanOrEqual(3);
      const places = new Set<string>();
      for (const h of list) {
        const def = byId.get(h.id)!;
        expect(def, h.id).toBeDefined();
        expect(Number.isFinite(h.startSim) && h.startSim >= day && h.endSim > h.startSim && h.endSim <= day + DAY, `${h.id} ${new Date(day).toISOString()}`).toBe(true);
        expect(places.has(h.place), `${h.place} twice on ${new Date(day).toISOString()}`).toBe(false);
        places.add(h.place);
        if (def.dry) expect(weatherFor(h.startSim).label).not.toMatch(/rain/);
      }
    }
    expect(empty / days).toBeLessThan(0.05);
    for (const odd of [Number.NaN, Infinity, -Infinity, -1, 0, 8.64e15]) expect(() => happeningsAt(odd)).not.toThrow();
  });

  it("keeps outdoor things to dry weather", () => {
    const dry = new Set(HAPPENINGS.filter((h) => h.dry).map((h) => h.id));
    let seen = 0;
    for (let d = 0; d < 365; d++) {
      for (const h of happeningsOnDay((DAY0 + d) * DAY)) {
        if (!dry.has(h.id)) continue;
        seen++;
        expect(weatherFor(h.startSim).label).not.toMatch(/rain/);
      }
    }
    expect(seen).toBeGreaterThan(30);
  });

  it("is varied: over a year most of the list turns up, and no place is on every day", () => {
    const ids = new Set<string>();
    const places = new Map<string, number>();
    for (let d = 0; d < 365; d++) for (const h of happeningsOnDay((DAY0 + d) * DAY)) { ids.add(h.id); places.set(h.place, (places.get(h.place) ?? 0) + 1); }
    expect(ids.size).toBeGreaterThanOrEqual(HAPPENINGS.length - 2);
    expect(Math.max(...places.values())).toBeLessThan(250);
  });

  it("only happens at places that are in the town", () => {
    const db = world();
    const ctx = townContext(db);
    for (const h of HAPPENINGS) expect(ctx.places.has(h.place), h.id).toBe(true);
  });

  it("is only 'on' between its start and its end", () => {
    const h = happeningsOnDay(Date.UTC(2026, 9, 27, 9, 0))[0];
    expect(h).toBeDefined();
    expect(happeningsAt(h.startSim - 1).some((x) => x.id === h.id)).toBe(false);
    expect(happeningsAt(h.startSim).some((x) => x.id === h.id)).toBe(true);
    expect(happeningsAt(h.endSim - 1).some((x) => x.id === h.id)).toBe(true);
    expect(happeningsAt(h.endSim).some((x) => x.id === h.id)).toBe(false);
    expect(happeningAtPlace(h.startSim, h.place)?.id).toBe(h.id);
    expect(happeningAtPlace(h.startSim, "nowhere")).toBeNull();
  });
});

describe("what residents and visitors are told", () => {
  it("every line is ordinary daily life: nothing about how the world is made, nothing about the town's strange parts", () => {
    for (const h of HAPPENINGS) {
      expect(h.text, h.id).not.toMatch(MACHINE);
      expect(h.text, h.id).not.toMatch(STRANGE);
      expect(h.text, h.id).not.toMatch(PRIVATE_WORDS);
      expect(h.text.length, h.id).toBeLessThan(140);
      expect(h.text, h.id).not.toMatch(/[.!?]$/); // it is a clause: the caller adds the full stop
    }
  });

  it("a resident standing at the place is told what is going on, once, and nobody elsewhere is", () => {
    const db = world();
    const hit = someoneThere(db);
    expect(hit, "no resident was ever at a place while something was on there").not.toBeNull();
    const { c, t, h } = hit!;
    const line = whereYouAre(db, c, t);
    expect(line).toContain(`Going on here: ${h.text}.`);
    expect(line.split("Going on here").length - 1).toBe(1);
    expect(line).not.toMatch(MACHINE);
    expect(line).not.toMatch(STRANGE);

    const ctx = townContext(db);
    let elsewhere = 0;
    for (const o of ctx.chars) {
      const w = whereIs(o, t, ctx);
      if (w.at === h.place || w.doing === "asleep" || w.doing === "away") continue;
      elsewhere++;
      expect(whereYouAre(db, o, t)).not.toContain(h.text);
    }
    expect(elsewhere).toBeGreaterThan(5);
  });

  it("is part of a resident's prompt only while it is on", () => {
    const db = world();
    const ctx = townContext(db);
    let checked = 0;
    // who stands where depends on the residents of this run, so look across days until enough of them were checked
    for (let d = 0; d < 40 && checked < 12; d++) {
      for (const h of happeningsOnDay((DAY0 + d) * DAY)) {
        for (let t = h.endSim; t < h.endSim + 2 * HOUR; t += 20 * MIN) {
          if (happeningAtPlace(t, h.place)) continue;
          for (const c of ctx.chars) {
            const w = whereIs(c, t, ctx);
            if (w.at !== h.place || (w.doing !== "out" && w.doing !== "working")) continue;
            checked++;
            expect(whereYouAre(db, c, t)).not.toContain(h.text);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("can be turned off: no resident is told and the town page lists nothing", () => {
    const db = world();
    const { c, t, h } = someoneThere(db)!;
    expect(townPeople(db, t).happenings.length).toBeGreaterThan(0);
    setting(db, "town.happenings", false);
    clearTownContext();
    expect(whereYouAre(db, c, t)).not.toContain(h.text);
    expect(townPeople(db, t).happenings).toEqual([]);
  });

  it("the town page lists what is on, with only a place, its name and the line", () => {
    const db = world();
    const { t, h } = someoneThere(db)!;
    const list = townPeople(db, t).happenings;
    const mine = list.find((x) => x.place === h.place)!;
    expect(mine).toBeDefined();
    expect(Object.keys(mine).sort()).toEqual(["place", "placeName", "text"]);
    expect(mine.text).toBe(h.text);
    expect(mine.placeName).toBe(townContext(db).places.get(h.place)!.name);
    // and it never names anybody
    for (const p of townPeople(db, t).people) expect(JSON.stringify(list)).not.toContain(p.username);
  });

  it("adds nothing to the stable part of a resident's profile", () => {
    const db = world();
    const ctx = townContext(db);
    for (const c of ctx.chars.slice(0, 10)) expect(townBlock(db, c)).not.toMatch(/going on here/i);
  });
});

describe("what the operator sees", () => {
  it("counts what is on now and what is on today; strangers see no counts", () => {
    const db = world();
    const { t } = someoneThere(db)!;
    const stats = happeningStats(t);
    expect(stats.now).toBeGreaterThan(0);
    expect(stats.today).toBeGreaterThanOrEqual(stats.now);
    const admin = getStatus(db, { admin: true } as never) as { town?: { happenings?: { now: number; today: number } } };
    expect(admin.town?.happenings).toBeDefined();
    expect(JSON.stringify(getPublicStatus(db))).not.toMatch(/happening/i);
  });
});
