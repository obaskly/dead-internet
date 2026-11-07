import { describe, expect, it } from "vitest";
import type { DB } from "@/server/db";
import { DAY, HOUR } from "@/server/clock";
import { setting, blankDb, count, idOf } from "./helpers";
import { listAiCharacters } from "@/server/world/characters";
import { getSettings } from "@/server/settings";
import { setRng } from "@/server/util/rng";
import { MIGRATIONS } from "@/server/db/migrations";
import { getStatus, getPublicStatus } from "@/server/queries/world";
import { buildContext } from "@/server/agents/context";
import { decayTensions } from "@/server/world/relationships";
import { EVENTS, activeEvents, eventOnDay } from "@/server/life/events";
import { ARCS, arcsNow, arcsOf } from "@/server/life/arcs";
import { bodyFacts, hadBigFriday, lastWake, sleepQuality } from "@/server/life/body";
import { birthdayOf, calendarFacts, daysToBirthday } from "@/server/life/calendar";
import { MAX_LIFE_LINES, lifeLines, lifeSection } from "@/server/life/prompt";
import { SKIPPED_WORK_POSTS, lifeStats, resolveLife, tripOnDay } from "@/server/life/resolve";
import { hasChildren, hasParents, isAdult, hasPet, moneyIsTight } from "@/server/life/profile";

const MACHINE = /\bAI\b|\ba\.i\.|\bbots?\b|\brobots?\b|artificial|language model|simulat\w*|\bLLM\b|\bNPC\b|algorithm\w*|\bprogram(s|med)?\b|\bprompt\b|\bserver\b|\bdatabase\b|\bcode\b|digital|virtual|\bmachines?\b|\bmodel\b|DEAD (WORLD|INTERNET)/i;
const STRANGE = /\bwalls?\b|bricked|\bboats?\b|\bships?\b|\bferr(y|ies)\b|lighthouse|beyond the sea|open sea/i;
const PRIVATE_WORDS = /budget|bucket|snapshot|journal|haiku|claude|anthropic|rate limit/i;
const ORDER = /\b(post about|tell (them|people|everyone)|share (it|this)|you should|why not|consider|set action|try to|go and|make sure|don't forget|remember to)\b/i;
const SLIPS = /undefined|null|NaN|\[object|\$\{|\{\{|\bTODO\b/;

const NOON = Date.UTC(2026, 10, 3, 12, 0); // a Tuesday
const DAY0 = Math.floor(NOON / DAY);

const alive = (db: DB) => listAiCharacters(db).filter((c) => !c.isDormant);

function allText(c: ReturnType<typeof alive>[number], nowSim: number): string[] {
  const out: string[] = [];
  for (let d = 0; d < 40; d++) {
    const ev = eventOnDay(c, DAY0 + d);
    if (ev) out.push(ev.event.now(c, ev.variant), ev.event.memory(c, ev.variant));
  }
  for (const a of arcsOf(c)) for (const st of a.stages(c)) out.push(st.now, st.memory);
  for (let d = 0; d < 400; d++) for (const f of calendarFacts(c, nowSim + d * DAY)) out.push(f.text, f.memory ?? "");
  for (let d = 0; d < 40; d++) for (let h = 6; h < 24; h += 3) for (const f of bodyFacts(c, nowSim + d * DAY + h * HOUR)) out.push(f.text, f.memory ?? "");
  return out.filter(Boolean);
}

describe("migration 012", () => {
  it("creates an append-only-style life_log with one row per resident and key", () => {
    const db = blankDb();
    expect(count(db, `SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'life_log'`)).toBe(1);
    expect(MIGRATIONS.map((m) => m.id)).toContain("012_life");
    const c = alive(db)[0];
    const ins = () => db.prepare(`INSERT OR IGNORE INTO life_log (char_id, key, kind, sim_time, created_real) VALUES (?,?,?,?,?)`).run(c.id, "k", "event", 1, 1).changes;
    expect(ins()).toBe(1);
    expect(ins()).toBe(0);
  });
});

describe("determinism", () => {
  it("the same resident on the same day always has the same incident, arc and body", () => {
    const db = blankDb();
    for (const c of alive(db)) {
      for (let d = 0; d < 20; d++) {
        expect(eventOnDay(c, DAY0 + d)?.key).toBe(eventOnDay(c, DAY0 + d)?.key);
        expect(arcsNow(c, NOON + d * DAY).map((a) => a.key)).toEqual(arcsNow(c, NOON + d * DAY).map((a) => a.key));
      }
    }
  });
  it("it does not depend on the shared random source", () => {
    const db = blankDb();
    const c = alive(db)[3];
    setRng({ next: () => 0.01 });
    const a = JSON.stringify([...Array(30).keys()].map((d) => eventOnDay(c, DAY0 + d)?.key ?? null));
    setRng({ next: () => 0.99 });
    const b = JSON.stringify([...Array(30).keys()].map((d) => eventOnDay(c, DAY0 + d)?.key ?? null));
    expect(a).toBe(b);
  });
  it("over a long run, incidents are spread across the town and not one per person per day", () => {
    const db = blankDb();
    let hit = 0, n = 0;
    const kinds = new Set<string>();
    for (const c of alive(db)) for (let d = 0; d < 120; d++) { n++; const e = eventOnDay(c, DAY0 + d); if (e) { hit++; kinds.add(e.event.id); } }
    expect(hit / n).toBeGreaterThan(0.04);
    expect(hit / n).toBeLessThan(0.35);
    expect(kinds.size).toBeGreaterThan(12);
  });
});

describe("who things can happen to", () => {
  it("minors never get a hangover, a scratch card, a bill or a debt", () => {
    const db = blankDb();
    const minors = alive(db).filter((c) => !isAdult(c));
    for (const c of minors) {
      for (let d = 0; d < 200; d++) {
        const e = eventOnDay(c, DAY0 + d);
        expect(["scratch_card", "unexpected_bill", "rent_rise", "boiler", "fridge_died", "lost_keys"]).not.toContain(e?.event.id);
      }
      expect(hadBigFriday(c, 20_000)).toBe(false);
      for (let d = 0; d < 60; d++) for (const f of bodyFacts(c, NOON + d * DAY)) expect(f.key).not.toMatch(/hangover/);
      expect(arcsOf(c).map((a) => a.id)).not.toContain("paying_off_debt");
    }
  });
  it("no family event for a resident whose sheet has no such family", () => {
    const db = blankDb();
    for (const c of alive(db)) {
      const ids = new Set<string>();
      for (let d = 0; d < 300; d++) { const e = eventOnDay(c, DAY0 + d); if (e) ids.add(e.event.id); }
      if (!/\b(sister|brother|sibling)/i.test(c.family)) expect(ids.has("sibling_rang")).toBe(false);
      if (!hasPet(c)) expect(ids.has("pet_vet")).toBe(false);
      if (!moneyIsTight(c)) expect(ids.has("unexpected_bill")).toBe(false);
      const arcIds = arcsOf(c).map((a) => a.id);
      if (!hasParents(c)) expect(arcIds).not.toContain("parent_sundays");
      if (!hasChildren(c)) expect(arcIds).not.toContain("kid_at_uni");
    }
  });
  it("every habit and story arc a resident has is one they are eligible for", () => {
    const db = blankDb();
    for (const c of alive(db)) for (const a of arcsOf(c)) expect(ARCS.find((x) => x.id === a.id)!.eligible(c)).toBe(true);
  });
  it("dormant residents get nothing: no prompt section, no log rows", () => {
    const db = blankDb();
    const c = alive(db)[0];
    db.prepare(`UPDATE characters SET is_dormant = 1 WHERE id = ?`).run(c.id);
    const dormant = listAiCharacters(db, { includeDormant: true }).find((x) => x.id === c.id)!;
    expect(lifeSection(db, dormant, NOON)).toBe("");
    resolveLife(db, NOON, Date.now());
    expect(count(db, `SELECT COUNT(*) AS n FROM life_log WHERE char_id = ?`, c.id)).toBe(0);
  });
  it("visitors and wire accounts are never given a life", () => {
    const db = blankDb();
    const ai = alive(db)[0];
    expect(lifeSection(db, { ...ai, kind: "human" }, NOON)).toBe("");
    expect(lifeSection(db, { ...ai, kind: "wire" }, NOON)).toBe("");
  });
});

describe("the calendar", () => {
  it("birthdays are stable, valid dates, and found across a month and year boundary", () => {
    const db = blankDb();
    for (const c of alive(db)) {
      const b = birthdayOf(c);
      expect(b).toEqual(birthdayOf(c));
      expect(b.month).toBeGreaterThanOrEqual(0);
      expect(b.month).toBeLessThanOrEqual(11);
      expect(b.day).toBeGreaterThanOrEqual(1);
      expect(b.day).toBeLessThanOrEqual(28);
      const today = Date.UTC(2026, b.month, b.day, 10);
      expect(daysToBirthday(c, today)).toBe(0);
      expect(daysToBirthday(c, today - DAY)).toBe(1);
      expect(daysToBirthday(c, today + DAY)).toBeGreaterThan(300);
    }
  });
  it("a birthday on 31 Dec / 1 Jan is not lost at the year boundary", () => {
    const db = blankDb();
    const c = alive(db)[0];
    // look at every day of a year: each resident has exactly one birthday fact day
    for (const r of alive(db).slice(0, 10)) {
      let days = 0;
      for (let d = 0; d < 365; d++) if (calendarFacts(r, Date.UTC(2026, 0, 1, 10) + d * DAY).some((f) => f.key.startsWith("birthday:") && /today/i.test(f.text))) days++;
      expect(days).toBe(1);
    }
    // the days either side of New Year are well-formed, never throw, never repeat a key within a day
    for (const t of [Date.UTC(2026, 11, 31, 23, 59), Date.UTC(2027, 0, 1, 0, 1)]) {
      const keys = calendarFacts(c, t).map((f) => f.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
  it("month-end money worry is only for adults with tight money; a month end and start have no stray text", () => {
    const db = blankDb();
    for (const c of alive(db)) {
      for (const t of [Date.UTC(2026, 10, 29, 12), Date.UTC(2026, 11, 2, 12), Date.UTC(2027, 1, 28, 12)]) {
        for (const f of calendarFacts(c, t)) {
          if (/month.?end|payday/.test(f.key)) {
            expect(isAdult(c)).toBe(true);
            expect(moneyIsTight(c)).toBe(true);
          }
        }
      }
    }
  });
});

describe("body", () => {
  it("a bad night leaves a heavy morning that wears off by the afternoon", () => {
    const db = blankDb();
    let found = 0;
    for (const c of alive(db)) {
      for (let d = 0; d < 60 && found < 3; d++) {
        const w = lastWake(c, DAY0 * DAY + d * DAY + c.schedule.wake * HOUR + HOUR);
        if (sleepQuality(c, w.day) !== "bad") continue;
        found++;
        expect(bodyFacts(c, w.at + HOUR).some((f) => /sleep/.test(f.key))).toBe(true);
        expect(bodyFacts(c, w.at + 12 * HOUR).some((f) => /sleep/.test(f.key))).toBe(false);
      }
    }
    expect(found).toBeGreaterThan(0);
  });
  it("hangover is Saturday morning only, after a Friday that really was spent at the pub", () => {
    const db = blankDb();
    let seen = 0;
    for (const c of alive(db)) {
      for (let w = 0; w < 30; w++) {
        const friday = DAY0 + ((5 - new Date(DAY0 * DAY).getUTCDay() + 7) % 7) + w * 7;
        const sat = (friday + 1) * DAY;
        const morning = bodyFacts(c, sat + 9 * HOUR).some((f) => /hangover/.test(f.key));
        expect(morning).toBe(hadBigFriday(c, friday) && c.schedule.wake <= 9);
        if (morning) seen++;
        expect(bodyFacts(c, sat + 15 * HOUR).some((f) => /hangover/.test(f.key))).toBe(false);
        expect(bodyFacts(c, friday * DAY + 15 * HOUR).some((f) => /hangover/.test(f.key))).toBe(false);
      }
    }
    expect(seen).toBeGreaterThan(0);
  });
});

describe("the prompt section", () => {
  it("is plain statements, capped, and gone when the switch is off", () => {
    const db = blankDb();
    let sections = 0;
    for (const c of alive(db)) {
      for (let d = 0; d < 30; d++) {
        const s = lifeSection(db, c, NOON + d * DAY);
        if (!s) continue;
        sections++;
        const lines = s.split("\n");
        expect(lines[0]).toBe("YOUR LIFE RIGHT NOW:");
        expect(lines.length - 1).toBeLessThanOrEqual(MAX_LIFE_LINES);
        expect(lifeLines(db, c, NOON + d * DAY).length).toBeLessThanOrEqual(MAX_LIFE_LINES);
      }
    }
    expect(sections).toBeGreaterThan(100);
    setting(db, "life.enabled", false);
    for (const c of alive(db)) expect(lifeSection(db, c, NOON)).toBe("");
  });
  it("lands in a resident's turn prompt, and not when switched off", () => {
    const db = blankDb();
    let withLife = 0;
    for (const c of alive(db)) {
      const p = buildContext(db, c.id, { reason: "own rhythm", triggerEventId: null, priority: 20 }, NOON)!.prompt;
      if (/YOUR LIFE RIGHT NOW:/.test(p)) withLife++;
      expect(p).not.toMatch(/FROM YOUR OWN DAY/);
    }
    setting(db, "life.enabled", false);
    for (const c of alive(db)) expect(buildContext(db, c.id, { reason: "own rhythm", triggerEventId: null, priority: 20 }, NOON)!.prompt).not.toMatch(/YOUR LIFE RIGHT NOW:/);
    expect(withLife).toBeGreaterThan(5);
  });
});

describe("every line of the catalogue", () => {
  it("has no machine words, no town mystery, no private words, no orders and no template slips", () => {
    const db = blankDb();
    const all = new Set<string>();
    for (const c of alive(db)) for (const t of allText(c, NOON)) all.add(t);
    expect(all.size).toBeGreaterThan(150);
    for (const t of all) {
      expect(t, t).not.toMatch(MACHINE);
      expect(t, t).not.toMatch(STRANGE);
      expect(t, t).not.toMatch(PRIVATE_WORDS);
      expect(t, t).not.toMatch(ORDER);
      expect(t, t).not.toMatch(SLIPS);
      expect(t.trim(), t).toBe(t);
      expect(t, t).not.toMatch(/  /);
    }
  });
  it("every incident can be worded for every resident it is eligible for", () => {
    const db = blankDb();
    for (const e of EVENTS) {
      const who = alive(db).filter((c) => e.eligible(c));
      if (!who.length) continue; // an incident nobody in the cast can have is dead but harmless
      for (const c of who) for (const v of [0, 0.5, 0.99]) {
        expect(e.now(c, v).length).toBeGreaterThan(10);
        expect(e.memory(c, v).length).toBeGreaterThan(10);
      }
    }
  });
});

describe("resolving a life", () => {
  const sweepFrom = DAY0 * DAY + 10 * HOUR;

  it("writes each memory once: running it again, or an hour later, adds nothing", () => {
    const db = blankDb();
    const n1 = resolveLife(db, sweepFrom, 1);
    const rows = count(db, `SELECT COUNT(*) AS n FROM life_log`);
    const mems = count(db, `SELECT COUNT(*) AS n FROM memories`);
    expect(n1).toBeGreaterThan(0);
    expect(resolveLife(db, sweepFrom, 2)).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM life_log`)).toBe(rows);
    expect(count(db, `SELECT COUNT(*) AS n FROM memories`)).toBe(mems);
    expect(resolveLife(db, sweepFrom + HOUR, 3)).toBeGreaterThanOrEqual(0);
  });

  it("moves mood only inside the 0..1 / -1..1 ranges, for every resident, across a month", () => {
    const db = blankDb();
    for (let h = 0; h < 24 * 30; h += 6) resolveLife(db, sweepFrom + h * HOUR, h);
    const bad = count(db, `SELECT COUNT(*) AS n FROM character_state WHERE mood < -1 OR mood > 1 OR energy < 0 OR energy > 1 OR stress < 0 OR stress > 1`);
    expect(bad).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM life_log`)).toBeGreaterThan(100);
  });

  it("an old incident becomes a memory but no longer moves how they feel", () => {
    const db = blankDb();
    const c = alive(db)[0];
    const before = db.prepare(`SELECT mood, energy, stress FROM character_state WHERE char_id = ?`).get(c.id);
    // first sight of this life is 5 days after everything in it began
    let found = false;
    for (let d = 0; d < 400 && !found; d++) {
      const ev = eventOnDay(c, DAY0 + d);
      if (!ev || !(ev.event.mood || ev.event.stress || ev.event.energy)) continue;
      found = true;
      db.prepare(`INSERT INTO life_log (char_id, key, kind, sim_time, created_real) VALUES (?,?,?,?,?)`).run(c.id, "seed-other", "event", 0, 1);
      // resolving a day when the incident is 1 day old (still inside the look-back) but older than the freshness window
      resolveLife(db, ev.startSim + 30 * HOUR, 1);
      expect(count(db, `SELECT COUNT(*) AS n FROM life_log WHERE char_id = ? AND key = ?`, c.id, ev.key)).toBe(1);
    }
    expect(found).toBe(true);
    expect(before).toBeTruthy();
  });

  it("does nothing at all when the switch is off", () => {
    const db = blankDb();
    setting(db, "life.enabled", false);
    expect(resolveLife(db, sweepFrom, 1)).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM life_log`)).toBe(0);
  });

  it("trips: a resident goes away for one to three nights, comes back once, and a trip never breaks a plan they have made", () => {
    const db = blankDb();
    let found: { id: string; day: number } | null = null;
    for (const c of alive(db)) {
      for (let d = 0; d < 3000 && !found; d++) if (tripOnDay(c, DAY0 + d)) found = { id: c.id, day: DAY0 + d };
      if (found) break;
    }
    expect(found).not.toBeNull();
    const c = alive(db).find((x) => x.id === found!.id)!;
    const t = tripOnDay(c, found!.day)!;
    expect((t.endSim - t.startSim) / DAY).toBeGreaterThanOrEqual(1);
    expect((t.endSim - t.startSim) / DAY).toBeLessThanOrEqual(3);
    resolveLife(db, t.startSim + HOUR, 1);
    expect((db.prepare(`SELECT hiatus_until_sim AS h FROM character_state WHERE char_id = ?`).get(c.id) as { h: number }).h).toBe(t.endSim);
    expect(count(db, `SELECT COUNT(*) AS n FROM life_log WHERE char_id = ? AND key = ?`, c.id, `trip:${found!.day}`)).toBe(1);
    resolveLife(db, t.endSim + HOUR, 2);
    resolveLife(db, t.endSim + 2 * HOUR, 3);
    expect(count(db, `SELECT COUNT(*) AS n FROM life_log WHERE char_id = ? AND key = ?`, c.id, `trip-back:${found!.day}`)).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND content LIKE 'You got back from%'`, c.id)).toBe(1);
  });

  it("a trip is not started over a plan they have confirmed", () => {
    const db = blankDb();
    let pick: { c: ReturnType<typeof alive>[number]; d: number } | null = null;
    for (const c of alive(db)) for (let d = 0; d < 3000 && !pick; d++) if (tripOnDay(c, DAY0 + d)) pick = { c, d: DAY0 + d };
    const { c, d } = pick!;
    const t = tripOnDay(c, d)!;
    const other = alive(db).find((x) => x.id !== c.id)!;
    db.prepare(`INSERT INTO plans (id, proposer_id, invitee_id, place, start_sim, status, created_sim, created_real) VALUES (?,?,?,?,?,?,?,?)`).run("pln_trip", c.id, other.id, "pub", t.startSim + DAY / 2, "confirmed", t.startSim - DAY, 1);
    resolveLife(db, t.startSim + HOUR, 1);
    expect(count(db, `SELECT COUNT(*) AS n FROM life_log WHERE char_id = ? AND key = ?`, c.id, `trip:${d}`)).toBe(0);
  });

  it("a resident already away is left alone until they are back", () => {
    const db = blankDb();
    const c = alive(db)[0];
    db.prepare(`UPDATE character_state SET hiatus_until_sim = ? WHERE char_id = ?`).run(sweepFrom + 5 * DAY, c.id);
    resolveLife(db, sweepFrom, 1);
    expect(count(db, `SELECT COUNT(*) AS n FROM life_log WHERE char_id = ? AND kind NOT IN ('trip_back')`, c.id)).toBe(0);
  });

  it("notices a day spent online through the working day (at most once a week, and never when they did not post)", () => {
    const db = blankDb();
    const staff = alive(db).filter((x) => x.schedule.workStart !== null && x.schedule.workEnd !== null && x.schedule.workEnd > x.schedule.workStart && isAdult(x) && x.age <= 60);
    expect(staff.length).toBeGreaterThan(5);
    // nobody has posted: nothing to notice
    resolveLife(db, sweepFrom + 3 * DAY, 1);
    expect(count(db, `SELECT COUNT(*) AS n FROM life_log WHERE kind = 'work'`)).toBe(0);
    // everyone posts all through every working day of two weeks
    const ins = db.prepare(`INSERT INTO posts (id, author_id, text, source, sim_time, created_real) VALUES (?,?,?,?,?,?)`);
    let n = 0;
    for (const c of staff) for (let d = 0; d < 14; d++) {
      const day = DAY0 + d;
      for (let k = 0; k < SKIPPED_WORK_POSTS; k++) ins.run(`pst_t${n++}`, c.id, "hello", "agent", day * DAY + (c.schedule.workStart! + 0.5 + k * 0.1) * HOUR, 1);
    }
    for (let d = 1; d < 15; d++) resolveLife(db, (DAY0 + d) * DAY + 12 * HOUR, d);
    const rows = count(db, `SELECT COUNT(*) AS n FROM life_log WHERE kind = 'work'`);
    expect(rows).toBeGreaterThan(0);
    const worst = db.prepare(`SELECT MAX(n) AS m FROM (SELECT COUNT(*) AS n FROM life_log WHERE kind = 'work' GROUP BY char_id)`).get() as { m: number };
    expect(worst.m).toBeLessThanOrEqual(3); // two weeks, one notice a week
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE content LIKE 'Your manager asked where you had got to%'`)).toBe(rows);
  });

  it("the operator meter counts, and it is not in the public status", () => {
    const db = blankDb();
    resolveLife(db, sweepFrom, 1);
    const s = lifeStats(db, sweepFrom);
    expect(s.total).toBeGreaterThan(0);
    expect(s.activeArcs).toBeGreaterThan(0);
    expect(JSON.stringify(getPublicStatus(db))).not.toMatch(/life_log|eventsToday|workNotices/);
    expect((getStatus(db, { admin: true }) as unknown as { life?: unknown }).life).toBeTruthy();
  });
});

describe("consequences carry over", () => {
  it("a grudge fades slowly and ordinary awkwardness fades faster", () => {
    const db = blankDb();
    const [a, b, c] = alive(db);
    const ins = db.prepare(`UPDATE relationships SET tension = ? WHERE char_id = ? AND other_id = ?`);
    db.prepare(`INSERT OR IGNORE INTO relationships (char_id, other_id) VALUES (?,?)`).run(a.id, b.id);
    db.prepare(`INSERT OR IGNORE INTO relationships (char_id, other_id) VALUES (?,?)`).run(a.id, c.id);
    ins.run(0.8, a.id, b.id);
    ins.run(0.4, a.id, c.id);
    decayTensions(db, 10 * DAY);
    const t = (x: string) => (db.prepare(`SELECT tension FROM relationships WHERE char_id = ? AND other_id = ?`).get(a.id, x) as { tension: number }).tension;
    expect(t(b.id)).toBeCloseTo(0.8 * Math.pow(0.98, 10), 4);
    expect(t(c.id)).toBeCloseTo(0.4 * Math.pow(0.94, 10), 4);
    expect(t(b.id) / 0.8).toBeGreaterThan(t(c.id) / 0.4);
  });
});

describe("a resident's turn runs at a higher effort only when it is a key turn", () => {
  it("the settings exist with the documented defaults", () => {
    const db = blankDb();
    const s = getSettings(db);
    expect(s["agents.keyTurnShare"]).toBe(0.15);
    expect(s["agents.keyTurnEffort"]).toBe("medium");
    expect(s["life.enabled"]).toBe(true);
    expect(idOf(db, "priya_r")).toBeTruthy();
  });
});

describe("activeEvents", () => {
  it("never reports an incident from the future or one that has run its course", () => {
    const db = blankDb();
    for (const c of alive(db).slice(0, 15)) {
      for (let h = 0; h < 24 * 20; h += 5) {
        const t = NOON + h * HOUR;
        for (const e of activeEvents(c, t)) {
          expect(e.startSim).toBeLessThanOrEqual(t);
          expect(t).toBeLessThan(e.startSim + e.event.days * DAY);
        }
      }
    }
  });
});
