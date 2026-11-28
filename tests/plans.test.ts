import { beforeEach, describe, expect, it } from "vitest";
import type { DB } from "@/server/db";
import { DAY, HOUR, MIN } from "@/server/clock";
import { registerUser } from "@/server/auth";
import { buildContext } from "@/server/agents/context";
import { runAgentTurn } from "@/server/agents/turn";
import { ACTIONS, DECISION_JSON_SCHEMA, parseDecision } from "@/server/agents/schema";
import { SHARED_RULES } from "@/server/agents/persona";
import { claimJobs, type Job } from "@/server/sim/scheduler";
import { logger } from "@/server/util/log";
import { getCharacter, listAiCharacters } from "@/server/world/characters";
import { getRel, applyDelta, touchInteraction } from "@/server/world/relationships";
import { getPublicStatus, getStatus } from "@/server/queries/world";
import type { Character } from "@/server/world/types";
import { ensureHomes } from "@/server/town/homes";
import { ERRANDS, runsErrand, slotFor } from "@/server/town/errands";
import { resolveErrands, errandStats } from "@/server/town/errandLife";
import { resolveEncounters } from "@/server/town/encounters";
import { whereYouAre } from "@/server/town/knowledge";
import {
  PLAN_PLACES, acceptPlan, checkSlot, declinePlan, findPlace, parseWhen, planImpulse, planStats, plansSection, proposePlan, resolvePlans, whenAbs, whenToken, whenWords,
} from "@/server/town/plans";
import { STAY_MS, attendance, loadStints } from "@/server/town/stints";
import { clearTownContext, freeBetween, townContext, whereIs, workPlaceOf } from "@/server/town/whereabouts";
import { getTownView } from "@/server/town/state";
import { setRng } from "@/server/util/rng";
import { RuleError } from "@/server/world/social";
import { ScriptedProvider, blankDb, count, dec, idOf, makeGateway, ok, setting } from "./helpers";

const log = logger("test");

/** every kind of word a resident must never be handed about how their world is made, or about the town's strange parts */
const MACHINE = /\bAI\b|\ba\.i\.|\bbots?\b|\brobots?\b|artificial|language model|simulat\w*|\bLLM\b|\bNPC\b|algorithm\w*|\bprogram(s|med)?\b|\bprompt\b|\bserver\b|\bdatabase\b|\bcode\b|digital|virtual|\bmachines?\b|\bmodel\b|DEAD (WORLD|INTERNET)/i;
const STRANGE = /\bwalls?\b|bricked|\bboats?\b|\bships?\b|\bferr(y|ies)\b|lighthouse|beyond the sea|open sea/i;

/** Tuesday 27 October 2026, 08:00 UTC */
const NOW = Date.UTC(2026, 9, 27, 8, 0);

function setClock(db: DB, ms: number) {
  db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 1, running = 1`).run(ms, Date.now());
}

function world(): DB {
  const db = blankDb();
  ensureHomes(db);
  clearTownContext();
  setClock(db, NOW);
  return db;
}

beforeEach(() => {
  setRng({ next: () => 0.99 } as never);
});

const all = (db: DB) => listAiCharacters(db).filter((c) => !c.isDormant);

/** make two residents acquaintances who like each other, so an invitation between them is allowed */
function befriend(db: DB, a: Character, b: Character, t = NOW) {
  touchInteraction(db, a.id, b.id, t, 3);
  applyDelta(db, a.id, b.id, { affection: 0.2, trust: 0.1 }, t, "test");
  applyDelta(db, b.id, a.id, { affection: 0.2, trust: 0.1 }, t, "test");
}

interface Meeting {
  a: Character;
  b: Character;
  place: string;
  start: number;
}

/** A pair of residents and a place and time both of them could really make it to (found by the same check an invitation goes through). */
function findMeeting(db: DB, skip = 0, after = NOW): Meeting {
  const people = all(db).slice(0, 14);
  const ctx = townContext(db);
  let seen = 0;
  for (let i = 0; i < people.length; i++) {
    for (let j = i + 1; j < people.length; j++) {
      const a = people[i];
      const b = people[j];
      for (let d = 1; d <= 5; d++) {
        for (const place of PLAN_PLACES) {
          if (place === "anchor") continue;
          for (let h = 9; h <= 20; h += 0.5) {
            const start = Math.floor(after / DAY) * DAY + d * DAY + h * HOUR;
            if (checkSlot(db, ctx, a, b, place, start, a.id) === null) {
              if (seen++ < skip) break;
              return { a, b, place, start };
            }
          }
        }
      }
    }
  }
  throw new Error("no pair of residents could meet anywhere");
}

/** put a plan straight into the table (the ids are chosen by the caller so the roll for turning up is known) */
function insertPlan(db: DB, o: { id: string; a: string; b: string; place: string; start: number; status: string; created?: number }) {
  db.prepare(`INSERT INTO plans (id, proposer_id, invitee_id, place, start_sim, status, created_sim, created_real) VALUES (?,?,?,?,?,?,?,?)`).run(o.id, o.a, o.b, o.place, o.start, o.status, o.created ?? NOW, Date.now());
}

/** a plan id whose seeded rolls give the two of them exactly these arrivals (null = does not go, number = minutes late) */
function idFor(a: string, b: string, flake: number, wantA: number | null, wantB: number | null): string {
  const read = (id: string, who: string) => {
    const t = attendance(id, who, flake);
    return t.goes ? Math.round(t.lateMs / MIN) > 0 : null;
  };
  for (let i = 0; i < 20_000; i++) {
    const id = `pln_t${i.toString(36)}`;
    const ra = read(id, a);
    const rb = read(id, b);
    const want = (w: number | null, r: boolean | null) => (w === null ? r === null : r !== null && (w > 0) === r);
    if (want(wantA, ra) && want(wantB, rb)) return id;
  }
  throw new Error("no plan id gives that mix");
}

const quiet = { every: 0 } as const;

// ---------------------------------------------------------------------------------------------------------------------------------

describe("migration 010", () => {
  it("creates plans and errands_done with their constraints", () => {
    const db = blankDb();
    expect(count(db, `SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('plans','errands_done')`)).toBe(2);
    const a = idOf(db, "wren_wonders");
    expect(() => insertPlan(db, { id: "pln_self", a, b: a, place: "park", start: NOW, status: "proposed" })).toThrow();
    const b = idOf(db, "junopark");
    expect(() => insertPlan(db, { id: "pln_odd", a, b, place: "park", start: NOW, status: "wishful" })).toThrow();
    insertPlan(db, { id: "pln_fine", a, b, place: "park", start: NOW, status: "proposed" });
    expect(() => insertPlan(db, { id: "pln_fine", a, b, place: "park", start: NOW, status: "proposed" })).toThrow();
  });
});

describe("reading a time", () => {
  const at = (s: string) => parseWhen(s, NOW);
  const ms = (s: string) => {
    const r = at(s);
    if (!r.ok) throw new Error(`${s}: ${r.why}`);
    return r.ms;
  };

  it("reads days and times the way a resident writes them (UTC)", () => {
    expect(ms("today 18:30")).toBe(Date.UTC(2026, 9, 27, 18, 30));
    expect(ms("tomorrow 10:00")).toBe(Date.UTC(2026, 9, 28, 10, 0));
    expect(ms("Tomorrow at 10:00 UTC")).toBe(Date.UTC(2026, 9, 28, 10, 0));
    expect(ms("tonight 8pm")).toBe(Date.UTC(2026, 9, 27, 20, 0));
    expect(ms("tomorrow 7pm")).toBe(Date.UTC(2026, 9, 28, 19, 0));
    expect(ms("tomorrow 7:30 pm")).toBe(Date.UTC(2026, 9, 28, 19, 30));
    expect(ms("saturday 11:00")).toBe(Date.UTC(2026, 9, 31, 11, 0));
    expect(ms("on Saturday at 11am")).toBe(Date.UTC(2026, 9, 31, 11, 0));
    expect(ms("friday evening")).toBe(Date.UTC(2026, 9, 30, 19, 0));
    expect(ms("tomorrow morning")).toBe(Date.UTC(2026, 9, 28, 10, 0));
    expect(ms("tomorrow noon")).toBe(Date.UTC(2026, 9, 28, 12, 0));
    expect(ms("2026-10-31 19:00")).toBe(Date.UTC(2026, 9, 31, 19, 0));
    expect(ms("tuesday 12:00")).toBe(Date.UTC(2026, 9, 27, 12, 0)); // today is a Tuesday and 12:00 is still ahead
  });

  it("rounds to a quarter of an hour", () => {
    expect(ms("tomorrow 10:07")).toBe(Date.UTC(2026, 9, 28, 10, 0));
    expect(ms("tomorrow 10:08")).toBe(Date.UTC(2026, 9, 28, 10, 15));
  });

  it("refuses what it cannot read, or what is too soon or too far off, with a sentence to act on", () => {
    for (const [s, why] of [
      ["", /day and a time/],
      ["banana", /day and a time/],
      ["tomorrow", /time as well/],
      ["tomorrow 25:00", /isn't a time/],
      ["tomorrow 9:75", /isn't a time/],
      ["today 08:10", /too soon/],
      ["today 05:00", /too soon/],
      ["2026-12-01 10:00", /too far/],
      ["2026-02-30 99:00", /isn't a time|too far|too soon|day and a time/],
    ] as const) {
      const r = at(s);
      expect(r.ok, s).toBe(false);
      if (!r.ok) expect(r.why, s).toMatch(why);
    }
  });

  it("never throws for anything a model might write", () => {
    for (const s of ["\u0000", "😀 tomorrow 😀", "tomorrow 10:00".repeat(40), "NaN", "Infinity", "1e999", "tomorrow -3:00", "{}", "null", "undefined"]) {
      expect(() => at(s), s).not.toThrow();
    }
    expect(parseWhen(undefined as never, NOW).ok).toBe(false);
  });

  it("what the prompt suggests reads back as the same moment", () => {
    for (let k = 0; k < 400; k++) {
      const start = NOW + 30 * MIN + k * 15 * MIN;
      if (start > NOW + 6 * DAY) break;
      const back = parseWhen(whenToken(start, NOW), NOW);
      expect(back.ok, whenToken(start, NOW)).toBe(true);
      if (back.ok) expect(back.ms).toBe(start);
    }
  });

  it("is spoken of in plain words, and written down with the full date", () => {
    expect(whenWords(Date.UTC(2026, 9, 27, 18, 30), NOW)).toBe("today at 18:30 UTC");
    expect(whenWords(Date.UTC(2026, 9, 28, 10, 0), NOW)).toBe("tomorrow at 10:00 UTC");
    expect(whenWords(Date.UTC(2026, 9, 31, 11, 0), NOW)).toBe("Saturday at 11:00 UTC");
    expect(whenAbs(Date.UTC(2026, 9, 31, 11, 0))).toBe("Saturday 31 October at 11:00 UTC");
  });
});

describe("naming a place", () => {
  const ctx = () => townContext(world());

  it("understands the name, a part of it, or a plain word for it", () => {
    const c = ctx();
    for (const id of PLAN_PLACES) {
      const name = c.places.get(id)!.name;
      expect(findPlace(c, name), name).toEqual({ ok: true, id });
      expect(findPlace(c, name.toUpperCase()), name).toEqual({ ok: true, id });
      expect(findPlace(c, `the ${name}`), name).toEqual({ ok: true, id });
    }
    expect(findPlace(c, "coffee")).toEqual({ ok: true, id: "grindhouse" });
    expect(findPlace(c, "the pub")).toEqual({ ok: true, id: "anchor" });
    expect(findPlace(c, "a cafe")).toEqual({ ok: true, id: "grindhouse" });
    expect(findPlace(c, "park")).toEqual({ ok: true, id: "park" });
  });

  it("refuses places that are not somewhere to meet, or not anywhere", () => {
    const c = ctx();
    const barber = findPlace(c, "the barber");
    expect(barber.ok).toBe(false);
    if (!barber.ok) expect(barber.why).toMatch(/isn't somewhere to meet up/);
    for (const s of ["", "   ", "narnia", "somewhere nice", "ab"]) {
      const r = findPlace(c, s);
      expect(r.ok, s).toBe(false);
      if (!r.ok) expect(r.why, s).toMatch(/say where|don't know a place/);
    }
  });

  it("every place a resident can be sent to is spelled with no mystery in it", () => {
    const c = ctx();
    for (const id of PLAN_PLACES) {
      expect(c.places.has(id), id).toBe(true);
      expect(c.places.get(id)!.name, id).not.toMatch(STRANGE);
    }
    expect(PLAN_PLACES).not.toContain("ferry");
    expect(PLAN_PLACES).not.toContain("lighthouse");
  });
});

describe("can this meeting really happen?", () => {
  it("accepts a slot that is open, awake and off shift for both, and says why not otherwise", () => {
    const db = world();
    const m = findMeeting(db);
    const ctx = townContext(db);
    expect(checkSlot(db, ctx, m.a, m.b, m.place, m.start, m.a.id)).toBeNull();

    // shut: the middle of the night is no time for anywhere
    const night = Math.floor(m.start / DAY) * DAY + 3 * HOUR;
    expect(checkSlot(db, ctx, m.a, m.b, m.place, night, m.a.id)).toMatch(/isn't a place to be at that hour/);

    // asleep or at work: find a quarter hour where one of them is
    let reason: string | null = null;
    for (let h = 0; h < 24 && !reason; h += 0.5) {
      const r = checkSlot(db, ctx, m.a, m.b, "park", Math.floor(m.start / DAY) * DAY + h * HOUR, m.a.id);
      if (r && /asleep|at work|away/.test(r)) reason = r;
    }
    expect(reason).toMatch(/(you|@\w+) (will be asleep|will be at work)/);
  });

  it("an adult-only place needs both of them to be adults", () => {
    const db = world();
    const kid = all(db).find((c) => c.age < 18);
    const adult = all(db).find((c) => c.age >= 18);
    if (!kid || !adult) return; // the cast has no minor: nothing to refuse
    const ctx = townContext(db);
    let found = false;
    for (let h = 18; h <= 22 && !found; h += 0.5) {
      const why = checkSlot(db, ctx, adult, kid, "anchor", NOW + DAY + (h - 8) * HOUR, adult.id);
      if (why && /old enough/.test(why)) found = true;
    }
    expect(found).toBe(true);
  });

  it("a person on a break away from town cannot be asked to anything while they are gone", () => {
    const db = world();
    const m = findMeeting(db);
    db.prepare(`UPDATE character_state SET hiatus_until_sim = ? WHERE char_id = ?`).run(m.start + HOUR, m.b.id);
    clearTownContext();
    expect(checkSlot(db, townContext(db), m.a, m.b, m.place, m.start, m.a.id)).toMatch(/will be away then/);
  });
});

describe("inviting", () => {
  const ask = (db: DB, m: Meeting, over: Partial<Parameters<typeof proposePlan>[1]> = {}) =>
    proposePlan(db, { proposer: m.a, invitee: m.b, place: townContext(db).places.get(m.place)!.name, when: whenToken(m.start, NOW), text: "fancy a coffee?", nowSim: NOW, ...over });
  const refuses = (db: DB, m: Meeting, over: Partial<Parameters<typeof proposePlan>[1]>, why: RegExp) => {
    const before = count(db, `SELECT COUNT(*) AS n FROM plans`);
    const msgs = count(db, `SELECT COUNT(*) AS n FROM messages`);
    let err: unknown;
    try {
      ask(db, m, over);
    } catch (e) {
      err = e;
    }
    expect(err, why.source).toBeInstanceOf(RuleError);
    expect((err as RuleError).message).toMatch(why);
    // a refused invitation leaves nothing behind: no plan, no message
    expect(count(db, `SELECT COUNT(*) AS n FROM plans`)).toBe(before);
    expect(count(db, `SELECT COUNT(*) AS n FROM messages`)).toBe(msgs);
  };

  it("an invitation is a plan, a private message and a memory, and nothing else", () => {
    const db = world();
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    const r = ask(db, m);
    expect(r.place).toBe(m.place);
    expect(r.start).toBe(m.start);
    expect(db.prepare(`SELECT status, proposer_id, invitee_id FROM plans WHERE id = ?`).get(r.planId)).toEqual({ status: "proposed", proposer_id: m.a.id, invitee_id: m.b.id });
    expect(count(db, `SELECT COUNT(*) AS n FROM messages WHERE sender_id = ?`, m.a.id)).toBe(1);
    const mem = db.prepare(`SELECT content FROM memories WHERE char_id = ? AND content LIKE 'You asked%'`).all(m.a.id) as { content: string }[];
    expect(mem).toHaveLength(1);
    expect(mem[0].content).toContain(`@${m.b.username}`);
    expect(mem[0].content).toContain(whenAbs(m.start));
    // the message is private
    expect(count(db, `SELECT COUNT(*) AS n FROM events WHERE kind = 'message_sent' AND is_public = 1`)).toBe(0);
  });

  it("is refused, with a reason, when it cannot be done", () => {
    const db = world();
    const m = findMeeting(db);
    db.prepare(`DELETE FROM relationships WHERE (char_id = ? AND other_id = ?) OR (char_id = ? AND other_id = ?)`).run(m.a.id, m.b.id, m.b.id, m.a.id);
    refuses(db, m, {}, /don't know them well enough/); // strangers
    befriend(db, m.a, m.b);
    refuses(db, m, { invitee: null }, /say who/);
    refuses(db, m, { invitee: m.a }, /yourself/);
    refuses(db, m, { text: "" }, /write what you'd say/);
    refuses(db, m, { text: "   \n " }, /write what you'd say/);
    refuses(db, m, { place: "narnia" }, /don't know a place/);
    refuses(db, m, { place: "the barber" }, /isn't somewhere to meet up/);
    refuses(db, m, { when: "whenever" }, /day and a time/);
    refuses(db, m, { when: "today 08:05" }, /too soon/);
    refuses(db, m, { when: "2027-01-01 10:00" }, /too far/);
    refuses(db, m, { when: `${whenToken(Math.floor(m.start / DAY) * DAY + 3 * HOUR, NOW)}` }, /isn't a place to be at that hour|will be asleep|too soon/);

    // tension and dislike close the door
    applyDelta(db, m.a.id, m.b.id, { tension: 0.9 }, NOW, "test");
    refuses(db, m, {}, /too tense/);
    applyDelta(db, m.a.id, m.b.id, { tension: -1 }, NOW, "test");
    applyDelta(db, m.a.id, m.b.id, { affection: -0.7 }, NOW, "test");
    refuses(db, m, {}, /rather not spend time/);
  });

  it("only residents can be asked: not a visitor, not a stranger's handle", () => {
    const db = world();
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    registerUser(db, { username: "plan_visitor", password: "longenoughpassword" });
    const v = getCharacter(db, idOf(db, "plan_visitor"))!;
    refuses(db, m, { invitee: v }, /not someone you can pin down/);
  });

  it("the setting turns the feature off, and a limit of 0 does too", () => {
    const db = world();
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    setting(db, "town.plans", false);
    refuses(db, m, {}, /can't arrange to meet/);
    setting(db, "town.plans", true);
    setting(db, "town.maxInvitesPerDay", 0);
    refuses(db, m, {}, /can't arrange to meet/);
  });

  it("is limited: two a day, three open at a time, one open per pair", () => {
    const db = world();
    const people = all(db).slice(0, 12);
    const a = people[0];
    const others = people.slice(1);
    for (const o of others) befriend(db, a, o);
    // use real, valid slots for each (different friends, spread over days)
    const slots: Meeting[] = [];
    const used = new Set<string>();
    for (const o of others) {
      for (let d = 1; d <= 5 && slots.length < 4; d++) {
        for (const place of ["park", "market", "grindhouse", "library", "pier"]) {
          for (let h = 9; h <= 20; h += 0.5) {
            const start = Math.floor(NOW / DAY) * DAY + d * DAY + h * HOUR;
            const key = `${o.id}${d}`;
            if (used.has(key) || slots.some((s) => Math.abs(s.start - start) < 3 * HOUR)) continue;
            if (checkSlot(db, townContext(db), a, o, place, start, a.id) === null) {
              slots.push({ a, b: o, place, start });
              used.add(key);
              h = 99;
              d = 99;
              break;
            }
          }
          if (d === 99) break;
        }
      }
      if (slots.length >= 4) break;
    }
    expect(slots.length).toBe(4);
    const name = (p: string) => townContext(db).places.get(p)!.name;
    const go = (s: Meeting) => proposePlan(db, { proposer: a, invitee: s.b, place: name(s.place), when: whenToken(s.start, NOW), text: "come along?", nowSim: NOW });

    go(slots[0]);
    go(slots[1]);
    expect(() => go(slots[2])).toThrow(/asked enough people to things today/);
    // a day on, the allowance is back; but three open plans at once is the most
    setClock(db, NOW + DAY + MIN);
    const later = (s: Meeting) => proposePlan(db, { proposer: a, invitee: s.b, place: name(s.place), when: whenToken(s.start, NOW + DAY + MIN), text: "come along?", nowSim: NOW + DAY + MIN });
    const s2 = slots[2].start > NOW + DAY + 2 * HOUR ? slots[2] : slots[3];
    later(s2);
    expect(() => later(slots[3].start > NOW + DAY + 2 * HOUR && slots[3] !== s2 ? slots[3] : slots[2])).toThrow(/enough arranged already|asked enough/);
  });

  it("one plan at a time between the same two people", () => {
    const db = world();
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    ask(db, m);
    const second = findMeeting(db, 400, NOW + 2 * DAY);
    if (second.a.id === m.a.id && second.b.id === m.b.id) {
      expect(() => ask(db, second, { place: townContext(db).places.get(second.place)!.name, when: whenToken(second.start, NOW) })).toThrow(/already have something arranged with them|something arranged around then/);
    }
    // the same pair the other way round is the same pair
    expect(() => proposePlan(db, { proposer: m.b, invitee: m.a, place: townContext(db).places.get(m.place)!.name, when: whenToken(m.start, NOW), text: "hey", nowSim: NOW })).toThrow(/already have something arranged|something arranged around then/);
  });

  it("nothing else can be arranged for either of them around the same time", () => {
    const db = world();
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    ask(db, m);
    const other = all(db).find((c) => c.id !== m.a.id && c.id !== m.b.id)!;
    const ctx = townContext(db);
    // the busy one is checked first, so the answer is about them whatever the other's day is like
    expect(checkSlot(db, ctx, m.a, other, m.place, m.start + HOUR, m.a.id)).toMatch(/you already have something arranged around then/);
    expect(checkSlot(db, ctx, m.b, other, m.place, m.start - HOUR, m.a.id)).toMatch(/already has something arranged around then/);
    // a day later it is open again
    expect(checkSlot(db, ctx, m.a, m.b, m.place, m.start + 3 * HOUR, m.a.id) ?? "").not.toMatch(/arranged around then/);
  });
});

describe("answering", () => {
  function invited() {
    const db = world();
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    const r = proposePlan(db, { proposer: m.a, invitee: m.b, place: townContext(db).places.get(m.place)!.name, when: whenToken(m.start, NOW), text: "fancy it?", nowSim: NOW });
    return { db, m, r };
  }

  it("a yes confirms the plan and both write it down", () => {
    const { db, m, r } = invited();
    const a = acceptPlan(db, { invitee: m.b, ref: r.planId, text: "yes, see you there", nowSim: NOW + 10 * MIN });
    expect(a.planId).toBe(r.planId);
    expect(db.prepare(`SELECT status FROM plans WHERE id = ?`).pluck().get(r.planId)).toBe("confirmed");
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND content LIKE 'You said yes to meeting%'`, m.b.id)).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND content LIKE '%said yes: you''re meeting%'`, m.a.id)).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM messages WHERE sender_id = ?`, m.b.id)).toBe(1); // the reply
    // saying it twice, or having it taken away from under you, is refused
    expect(() => acceptPlan(db, { invitee: m.b, ref: r.planId, nowSim: NOW + 11 * MIN })).toThrow(/already said yes/);
  });

  it("the ref can be the plan's id, the other person's @username, or empty when it is the only one", () => {
    for (const how of ["id", "handle", "empty"] as const) {
      const { db, m, r } = invited();
      const ref = how === "id" ? r.planId : how === "handle" ? `@${m.a.username}` : "";
      expect(acceptPlan(db, { invitee: m.b, ref, nowSim: NOW + 5 * MIN }).planId, how).toBe(r.planId);
    }
  });

  it("only the invitee can accept; a stranger to the plan can touch nothing", () => {
    const { db, m, r } = invited();
    expect(() => acceptPlan(db, { invitee: m.a, ref: r.planId, nowSim: NOW + MIN })).toThrow(/isn't yours to answer/);
    const other = all(db).find((c) => c.id !== m.a.id && c.id !== m.b.id)!;
    expect(() => acceptPlan(db, { invitee: other, ref: r.planId, nowSim: NOW + MIN })).toThrow(/don't have a plan with that ref/);
    expect(() => declinePlan(db, { actor: other, ref: r.planId, nowSim: NOW + MIN })).toThrow(/don't have a plan with that ref/);
    expect(() => acceptPlan(db, { invitee: m.b, ref: "pln_doesnotexist", nowSim: NOW + MIN })).toThrow(/don't have a plan with that ref/);
    expect(() => acceptPlan(db, { invitee: m.b, ref: "@nobody", nowSim: NOW + MIN })).toThrow(/nothing like that waiting/);
    expect(db.prepare(`SELECT status FROM plans WHERE id = ?`).pluck().get(r.planId)).toBe("proposed");
  });

  it("too late to say yes once the time is nearly on them", () => {
    const { db, m, r } = invited();
    expect(() => acceptPlan(db, { invitee: m.b, ref: r.planId, nowSim: r.start - 5 * MIN })).toThrow(/too late/);
  });

  it("a no is final, and the asker is told in a memory (and woken if no words came with it)", () => {
    const { db, m, r } = invited();
    const d = declinePlan(db, { actor: m.b, ref: r.planId, nowSim: NOW + 20 * MIN });
    expect(d.kind).toBe("declined");
    expect(db.prepare(`SELECT status FROM plans WHERE id = ?`).pluck().get(r.planId)).toBe("declined");
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND content LIKE '%turned down your invitation%'`, m.a.id)).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE kind = 'agent_turn' AND char_id = ?`, m.a.id)).toBeGreaterThan(0);
    expect(() => acceptPlan(db, { invitee: m.b, ref: r.planId, nowSim: NOW + 30 * MIN })).toThrow(/nothing like that waiting|no longer open|don't have/);
    // and nothing of it is in the plan list any more
    expect(plansSection(db, m.b, NOW + 40 * MIN)).toBe("");
  });

  it("the asker can take an invitation back, and either can call off an agreed plan before its time", () => {
    const { db, m, r } = invited();
    expect(declinePlan(db, { actor: m.a, ref: r.planId, nowSim: NOW + 15 * MIN }).kind).toBe("cancelled");
    expect(db.prepare(`SELECT status, cancelled_by FROM plans WHERE id = ?`).get(r.planId)).toEqual({ status: "cancelled", cancelled_by: m.a.id });

    const w = invited();
    acceptPlan(w.db, { invitee: w.m.b, ref: w.r.planId, nowSim: NOW + 15 * MIN });
    expect(() => declinePlan(w.db, { actor: w.m.a, ref: w.r.planId, nowSim: w.r.start + 10 * MIN })).toThrow(/too late to call it off/);
    expect(declinePlan(w.db, { actor: w.m.b, ref: w.r.planId, nowSim: NOW + HOUR }).kind).toBe("cancelled");
    expect(count(w.db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND content LIKE '%called off meeting%'`, w.m.a.id)).toBe(1);
    // a cancelled plan puts nobody anywhere
    const t = w.r.start + 10 * MIN;
    expect(loadStints(w.db, t, 0).size).toBe(0);
  });
});

describe("the day itself", () => {
  /** a confirmed plan with a known mix of arrivals, resolved at its check time */
  function confirmed(wantA: number | null, wantB: number | null, flake = 0.5) {
    const db = world();
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    setting(db, "town.flakeChance", flake);
    clearTownContext();
    const id = idFor(m.a.id, m.b.id, flake, wantA, wantB);
    insertPlan(db, { id, a: m.a.id, b: m.b.id, place: m.place, start: m.start, status: "confirmed" });
    return { db, m, id };
  }
  const status = (db: DB, id: string) => db.prepare(`SELECT status, outcome FROM plans WHERE id = ?`).get(id) as { status: string; outcome: string };
  const mems = (db: DB, id: string, like: string) => count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND content LIKE ?`, id, like);

  it("both turn up on time: kept, a memory each, a private ledger row, and they grow closer", () => {
    const { db, m, id } = confirmed(0, 0, 0.5);
    const before = getRel(db, m.a.id, m.b.id)!;
    const out = resolvePlans(db, m.start + 40 * MIN, Date.now(), quiet);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ planId: id, status: "kept", place: m.place, waiterId: null });
    expect(status(db, id)).toEqual({ status: "kept", outcome: "met" });
    expect(mems(db, m.a.id, `%${m.b.username}%as you'd arranged%`) + mems(db, m.a.id, `%${m.b.username}%the way you'd planned%`) + mems(db, m.a.id, `%${m.b.username}%like you'd said%`)).toBe(1);
    expect(mems(db, m.b.id, `%${m.a.username}%`)).toBeGreaterThan(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM interactions WHERE kind = 'meeting' AND ref_id = ? AND is_private = 1`, id)).toBe(1);
    const after = getRel(db, m.a.id, m.b.id)!;
    expect(after.affection).toBeGreaterThan(before.affection);
    expect(after.interactionCount).toBe(before.interactionCount + 1);
  });

  it("settling a plan twice changes nothing the second time", () => {
    const { db, m, id } = confirmed(0, 0, 0.5);
    resolvePlans(db, m.start + 40 * MIN, Date.now(), quiet);
    const memories = count(db, `SELECT COUNT(*) AS n FROM memories`);
    expect(resolvePlans(db, m.start + 50 * MIN, Date.now(), quiet)).toHaveLength(0);
    expect(resolvePlans(db, m.start + 5 * HOUR, Date.now(), quiet)).toHaveLength(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM memories`)).toBe(memories);
    expect(status(db, id).status).toBe("kept");
  });

  it("nothing is settled before the check time, so a plan can't be judged while they are still on their way", () => {
    const { db, m, id } = confirmed(0, 0, 0.5);
    expect(resolvePlans(db, m.start + 20 * MIN, Date.now(), quiet)).toHaveLength(0);
    expect(status(db, id).status).toBe("confirmed");
  });

  it("one of them runs late: still a meeting, remembered as a late one", () => {
    const { db, m, id } = confirmed(15, 0, 0.5);
    const out = resolvePlans(db, m.start + 40 * MIN, Date.now(), quiet);
    expect(out[0].status).toBe("late");
    expect(status(db, id).status).toBe("late");
    expect(status(db, id).outcome).toMatch(/min late/);
    expect(mems(db, m.a.id, `%minutes late to meet%`)).toBe(1);
    expect(mems(db, m.b.id, `%turned up about%minutes late%`)).toBe(1);
  });

  it("one of them forgets: the other waited and was stood up; it costs them something, and the waiter is woken", () => {
    const { db, m, id } = confirmed(0, null, 0.5);
    const before = getRel(db, m.a.id, m.b.id)!;
    const moodBefore = db.prepare(`SELECT mood, stress FROM character_state WHERE char_id = ?`).get(m.a.id) as { mood: number; stress: number };
    const out = resolvePlans(db, m.start + 40 * MIN, Date.now(), quiet);
    expect(out[0]).toMatchObject({ status: "stood_up", waiterId: m.a.id });
    const moodAfter = db.prepare(`SELECT mood, stress FROM character_state WHERE char_id = ?`).get(m.a.id) as { mood: number; stress: number };
    expect(moodAfter.mood).toBeLessThan(moodBefore.mood); // being stood up shows in how they feel, not only in the friendship
    expect(moodAfter.stress).toBeGreaterThan(moodBefore.stress);
    expect(status(db, id)).toEqual({ status: "stood_up", outcome: `${m.a.username} waited` });
    expect(mems(db, m.a.id, `You waited at%never showed%`)).toBe(1);
    expect(mems(db, m.b.id, `You forgot about meeting%`)).toBe(1);
    const after = getRel(db, m.a.id, m.b.id)!;
    expect(after.tension).toBeGreaterThan(before.tension);
    expect(after.affection).toBeLessThan(before.affection);
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE kind = 'agent_turn' AND char_id = ? AND priority >= 35`, m.a.id)).toBeGreaterThan(0);
    // and the person who forgot is the one who is left looking bad: nothing goes the other way
    expect(getRel(db, m.b.id, m.a.id)!.tension).toBeLessThanOrEqual(before.tension + 0.0001);
  });

  it("the other way round: the proposer forgets, the invitee waited", () => {
    const { db, m } = confirmed(null, 0, 0.5);
    const out = resolvePlans(db, m.start + 40 * MIN, Date.now(), quiet);
    expect(out[0]).toMatchObject({ status: "stood_up", waiterId: m.b.id });
  });

  it("neither turns up: the plan simply fell through", () => {
    const { db, m, id } = confirmed(null, null, 0.5);
    const memories = count(db, `SELECT COUNT(*) AS n FROM memories`);
    const out = resolvePlans(db, m.start + 40 * MIN, Date.now(), quiet);
    expect(out[0].status).toBe("expired");
    expect(status(db, id)).toEqual({ status: "expired", outcome: "nobody came" });
    expect(count(db, `SELECT COUNT(*) AS n FROM memories`)).toBe(memories); // nobody is left holding a grudge or a story
  });

  it("an invitation nobody answered lapses, and the asker is left with a memory of it", () => {
    const db = world();
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    const r = proposePlan(db, { proposer: m.a, invitee: m.b, place: townContext(db).places.get(m.place)!.name, when: whenToken(m.start, NOW), text: "fancy it?", nowSim: NOW });
    expect(resolvePlans(db, NOW + HOUR, Date.now(), quiet)).toHaveLength(0); // still open, with time to spare
    const out = resolvePlans(db, r.start - 10 * MIN, Date.now(), quiet);
    expect(out).toHaveLength(1);
    expect(db.prepare(`SELECT status, outcome FROM plans WHERE id = ?`).get(r.planId)).toEqual({ status: "expired", outcome: "unanswered" });
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND content LIKE '%never got back to you%'`, m.a.id)).toBe(1);
  });

  it("a plan that nobody ever got round to settling lapses quietly after a day and a half", () => {
    const { db, m, id } = confirmed(0, 0, 0.5);
    const out = resolvePlans(db, m.start + 31 * HOUR, Date.now(), quiet);
    expect(out[0].status).toBe("expired");
    expect(status(db, id).outcome).toBe("lapsed");
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE content LIKE '%as you''d arranged%'`)).toBe(0);
  });

  it("the setting off settles nothing; the throttle stops it running more than once a spell", () => {
    const { db, m, id } = confirmed(0, 0, 0.5);
    setting(db, "town.plans", false);
    expect(resolvePlans(db, m.start + 40 * MIN, Date.now(), quiet)).toHaveLength(0);
    setting(db, "town.plans", true);
    const now = Date.now();
    expect(resolvePlans(db, m.start + 40 * MIN, now).length).toBe(1);
    insertPlan(db, { id: "pln_second", a: m.a.id, b: m.b.id, place: m.place, start: m.start - 3 * HOUR, status: "confirmed" });
    expect(resolvePlans(db, m.start + 40 * MIN, now + 1000)).toHaveLength(0); // too soon since the last run
    expect(status(db, id).status).toBe("kept");
  });

  it("the stats count them", () => {
    const { db, m } = confirmed(0, 0, 0.5);
    resolvePlans(db, m.start + 40 * MIN, Date.now(), quiet);
    const s = planStats(db, m.start + 40 * MIN);
    expect(s.total).toBe(1);
    expect(s.open).toBe(0);
    expect(s.last24h.confirmed ?? 0).toBe(0); // counted by when it was asked, not by how it ended
  });
});

describe("the map and the resident's own account agree", () => {
  function agreed() {
    const db = world();
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    setting(db, "town.flakeChance", 0);
    clearTownContext();
    const id = idFor(m.a.id, m.b.id, 0, 0, 0);
    insertPlan(db, { id, a: m.a.id, b: m.b.id, place: m.place, start: m.start, status: "confirmed" });
    return { db, m, id };
  }

  it("during the stay both are out at the place, with each other; before and after they are not tied to it", () => {
    const { db, m, id } = agreed();
    const ctx = townContext(db, m.start + 10 * MIN);
    for (const [me, them] of [[m.a, m.b], [m.b, m.a]] as const) {
      const w = whereIs(me, m.start + 10 * MIN, ctx);
      expect(w, me.username).toMatchObject({ doing: "out", at: m.place });
      expect(w.plan).toMatchObject({ id, withId: them.id });
    }
    const after = townContext(db, m.start + STAY_MS + 5 * MIN);
    expect(whereIs(m.a, m.start + STAY_MS + 5 * MIN, after).plan ?? null).toBeNull();
    const before = townContext(db, m.start - 20 * MIN);
    expect(whereIs(m.a, m.start - 20 * MIN, before).plan ?? null).toBeNull();
  });

  it("the resident's own prompt says where they are and who they are with, in plain words", () => {
    const { db, m } = agreed();
    const t = m.start + 10 * MIN;
    const text = whereYouAre(db, m.a, t);
    const place = townContext(db, t).places.get(m.place)!.name;
    expect(text).toContain(`You are out at ${place} to meet`);
    expect(text).toContain(`@${m.b.username}`);
    expect(text).toMatch(/as you arranged/);
    expect(text).not.toMatch(MACHINE);
    expect(text).not.toMatch(STRANGE);
  });

  it("two people at a plan are never also written down as having bumped into each other there", () => {
    const { db, m } = agreed();
    for (let t = m.start; t < m.start + STAY_MS; t += 5 * MIN) resolveEncounters(db, t, t, quiet);
    expect(count(db, `SELECT COUNT(*) AS n FROM encounters WHERE (a_id = ? AND b_id = ?) OR (a_id = ? AND b_id = ?)`, m.a.id, m.b.id, m.b.id, m.a.id)).toBe(0);
  });

  it("the public town view does not change because of a plan: it only shows who is where", () => {
    const { db, m } = agreed();
    const view = JSON.stringify(getTownView(db, { fresh: true }));
    expect(view).not.toMatch(/pln_|arranged|plan/i);
    void m;
  });
});

describe("what a resident is told", () => {
  it("lists what is waiting for them, with the ref to answer by", () => {
    const db = world();
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    const r = proposePlan(db, { proposer: m.a, invitee: m.b, place: townContext(db).places.get(m.place)!.name, when: whenToken(m.start, NOW), text: "fancy it?", nowSim: NOW });
    const toB = plansSection(db, m.b, NOW + MIN);
    expect(toB).toContain("PLANS:");
    expect(toB).toContain(`(@${m.a.username}) invited you`);
    expect(toB).toContain(`ref ${r.planId}`);
    expect(toB).toMatch(/accept_plan for yes, decline_plan for no/);
    const toA = plansSection(db, m.a, NOW + MIN);
    expect(toA).toContain(`You asked`);
    expect(toA).toContain("No answer yet");
    expect(toA).not.toContain("accept_plan"); // nothing for them to answer

    acceptPlan(db, { invitee: m.b, ref: r.planId, nowSim: NOW + 5 * MIN });
    const agreed = plansSection(db, m.a, NOW + 6 * MIN);
    expect(agreed).toContain("You are meeting");
    expect(agreed).toMatch(/decline_plan with that ref calls it off/);
    expect(plansSection(db, all(db).find((c) => c.id !== m.a.id && c.id !== m.b.id)!, NOW + 6 * MIN)).toBe("");
  });

  it("the prompt a resident gets carries the block, and nothing about plans when there are none", () => {
    const db = world();
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    const job = { reason: "own rhythm", triggerEventId: null, priority: 20 };
    expect(buildContext(db, m.b.id, job)!.prompt).not.toContain("PLANS:");
    proposePlan(db, { proposer: m.a, invitee: m.b, place: townContext(db).places.get(m.place)!.name, when: whenToken(m.start, NOW), text: "fancy it?", nowSim: NOW });
    expect(buildContext(db, m.b.id, job)!.prompt).toContain("PLANS:");
  });

  it("the idea of a plan is offered rarely, to people who get on, and only with a slot that already works", () => {
    const db = world();
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    applyDelta(db, m.a.id, m.b.id, { affection: 0.3 }, NOW, "test");
    setting(db, "town.inviteNudge", 0);
    expect(planImpulse(db, m.a, NOW)).toBe("");
    setting(db, "town.inviteNudge", 1);
    setRng({ next: () => 0.3 } as never);
    let line = "";
    for (let i = 0; i < 30 && !line; i++) {
      setRng({ next: () => (i * 0.037 + 0.011) % 1 } as never);
      line = planImpulse(db, m.a, NOW);
    }
    expect(line).toMatch(/^YOU.VE BEEN MEANING TO SEE /);
    expect(line).toMatch(/target = @\w+/);
    expect(line).toMatch(/set action invite/);
    expect(line).toMatch(/MEANING TO SEE/);
    expect(line).not.toMatch(MACHINE);
    expect(line).not.toMatch(STRANGE);

    // what it suggests is something an invitation would really be allowed
    const place = /place = "([^"]+)"/.exec(line)![1];
    const when = /when = "([^"]+)"/.exec(line)![1];
    const who = all(db).find((c) => c.username === /target = @(\w+)/.exec(line)![1])!;
    expect(() => proposePlan(db, { proposer: m.a, invitee: who, place, when, text: "shall we?", nowSim: NOW })).not.toThrow();
  });

  it("is not offered once they have asked enough people today", () => {
    const db = world();
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    applyDelta(db, m.a.id, m.b.id, { affection: 0.3 }, NOW, "test");
    setting(db, "town.inviteNudge", 1);
    setting(db, "town.maxInvitesPerDay", 1);
    insertPlan(db, { id: "pln_used", a: m.a.id, b: all(db).find((c) => c.id !== m.a.id && c.id !== m.b.id)!.id, place: "park", start: NOW + 3 * DAY, status: "declined", created: NOW - HOUR });
    for (let i = 0; i < 20; i++) {
      setRng({ next: () => (i * 0.05 + 0.01) % 1 } as never);
      expect(planImpulse(db, m.a, NOW)).toBe("");
    }
  });

  it("the model is told the actions exist, in the schema and in the rules", () => {
    for (const a of ["invite", "accept_plan", "decline_plan"]) {
      expect(ACTIONS).toContain(a);
      expect((DECISION_JSON_SCHEMA.properties.action as unknown as { enum: string[] }).enum).toContain(a);
      expect(SHARED_RULES).toContain(a);
    }
    const props = DECISION_JSON_SCHEMA.properties as Record<string, unknown>;
    expect(props.place).toBeDefined();
    expect(props.when).toBeDefined();
    expect((DECISION_JSON_SCHEMA as unknown as { required: string[] }).required).toEqual(expect.arrayContaining(["place", "when"]));
    expect(parseDecision(dec({ action: "invite", target: "@x", place: "park", when: "tomorrow 10:00", text: "hi" })).ok).toBe(true);
    const long = parseDecision(dec({ action: "invite", place: "p".repeat(500), when: "w".repeat(500) }));
    expect(long.ok).toBe(true);
    if (long.ok) {
      expect(long.decision.place.length).toBeLessThanOrEqual(60);
      expect(long.decision.when.length).toBeLessThanOrEqual(40);
    }
  });
});

describe("through a real turn", () => {
  function turnWorld(handler: (name: string) => string) {
    const db = world();
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    const provider = new ScriptedProvider((_, ctx) => ok(handler(String((ctx as { label?: string }).label ?? ""))));
    const { gateway } = makeGateway(db, provider, 3);
    return { db, m, provider, deps: { db, gateway, log } };
  }
  function dueTurn(db: DB, charId: string, priority = 70): Job {
    db.prepare(`UPDATE jobs SET run_at = 9e15 WHERE kind='agent_turn' AND char_id <> ?`).run(charId);
    db.prepare(`UPDATE jobs SET run_at = 0, priority = ? WHERE kind='agent_turn' AND char_id = ?`).run(priority, charId);
    const job = claimJobs(db, 5, Date.now(), "test", 60_000).find((j) => j.charId === charId);
    if (!job) throw new Error("no due turn");
    return job;
  }
  const last = (db: DB, charId: string) => db.prepare(`SELECT * FROM agent_actions WHERE char_id = ? ORDER BY seq DESC LIMIT 1`).get(charId) as { status: string; reason: string; action: string; result_ref: string };

  it("invite, then accept: two turns make a plan that both of them are told about", async () => {
    let step = 0;
    const { db, m, deps } = turnWorld(() => "");
    const name = townContext(db).places.get(m.place)!.name;
    const provider = new ScriptedProvider(() => ok(step === 0 ? dec({ action: "invite", target: `@${m.b.username}`, place: name, when: whenToken(m.start, NOW), text: "fancy it?" }) : dec({ action: "accept_plan", target: `@${m.a.username}`, text: "go on then" })));
    const gw = makeGateway(db, provider, 3).gateway;
    const d2 = { db, gateway: gw, log };
    void deps;

    await runAgentTurn(d2, dueTurn(db, m.a.id));
    const a1 = last(db, m.a.id);
    expect(a1).toMatchObject({ action: "invite", status: "executed" });
    expect(provider.calls).toHaveLength(1); // no extra model call: inviting costs the turn it happens in
    const plan = db.prepare(`SELECT * FROM plans WHERE id = ?`).get(a1.result_ref) as { status: string; place: string };
    expect(plan).toMatchObject({ status: "proposed", place: m.place });

    step = 1;
    await runAgentTurn(d2, dueTurn(db, m.b.id));
    expect(last(db, m.b.id)).toMatchObject({ action: "accept_plan", status: "executed", result_ref: a1.result_ref });
    expect(db.prepare(`SELECT status FROM plans WHERE id = ?`).pluck().get(a1.result_ref)).toBe("confirmed");
  });

  it("a plan that can't happen is a rejected turn with the reason, and nothing is left behind", async () => {
    const { db, m } = turnWorld(() => "");
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ target: `@${m.b.username}`, place: "narnia", when: whenToken(m.start, NOW), text: "hi" }, /don't know a place/],
      [{ target: `@${m.b.username}`, place: "park", when: "someday", text: "hi" }, /day and a time/],
      [{ target: "@nobody_at_all", place: "park", when: whenToken(m.start, NOW), text: "hi" }, /say who/],
      [{ target: `@${m.b.username}`, place: "park", when: whenToken(m.start, NOW), text: "" }, /write what you'd say/],
    ];
    for (const [over, why] of cases) {
      const provider = new ScriptedProvider(() => ok(dec({ action: "invite", ...over })));
      const gw = makeGateway(db, provider, 3).gateway;
      await runAgentTurn({ db, gateway: gw, log }, dueTurn(db, m.a.id));
      const a = last(db, m.a.id);
      db.prepare(`UPDATE character_state SET last_turn_sim = NULL`).run(); // so the next turn isn't skipped as "nothing new, just acted"
      expect(a.status, `${JSON.stringify(over)} -> ${a.reason}`).toBe("rejected");
      expect(a.reason, JSON.stringify(over)).toMatch(why);
      expect(count(db, `SELECT COUNT(*) AS n FROM plans`)).toBe(0);
      expect(count(db, `SELECT COUNT(*) AS n FROM messages`)).toBe(0);
    }
  });

  it("answering an invitation that isn't there is a rejected turn, not an error", async () => {
    const { db, m } = turnWorld(() => "");
    const provider = new ScriptedProvider(() => ok(dec({ action: "accept_plan", target: "pln_nope" })));
    const gw = makeGateway(db, provider, 3).gateway;
    await runAgentTurn({ db, gateway: gw, log }, dueTurn(db, m.b.id));
    expect(last(db, m.b.id)).toMatchObject({ status: "rejected" });
    expect(last(db, m.b.id).reason).toMatch(/don't have a plan with that ref/);
  });
});

describe("errands", () => {
  const FRI = Date.UTC(2026, 9, 23, 6, 0);

  /** a resident, an errand they run, and the slot of it on one of the next days (found with the same schedule the map uses) */
  function anErrand(db: DB, id?: string) {
    const ctx = townContext(db);
    for (const c of ctx.chars) {
      if (c.isDormant || !ctx.homes.has(c.username)) continue;
      const work = workPlaceOf(c, ctx)?.id ?? null;
      for (const def of ERRANDS) {
        if (id && def.id !== id) continue;
        if (!runsErrand(c, def, work)) continue;
        for (let d = 0; d < 40; d++) {
          const slot = slotFor(c, def, Math.floor(FRI / DAY) + d, (a, b) => freeBetween(c, a, b));
          if (slot) return { c, def, slot, ctx };
        }
      }
    }
    throw new Error("nobody runs an errand");
  }

  it("is decided by the schedule alone: asking twice gives the same slot", () => {
    const db = world();
    const x = anErrand(db);
    const again = slotFor(x.c, x.def, Math.floor(x.slot.start / DAY), (a, b) => freeBetween(x.c, a, b));
    expect(again).toEqual(x.slot);
  });

  it("while it lasts the map has them out at that place, and their own account says what for", () => {
    const db = world();
    const { c, def, slot } = anErrand(db);
    const t = slot.start + 5 * MIN;
    setClock(db, t);
    clearTownContext();
    const w = whereIs(c, t, townContext(db, t));
    expect(w).toMatchObject({ doing: "out", at: def.place });
    expect(w.errand?.id).toBe(def.id);
    const text = whereYouAre(db, c, t);
    expect(text).toContain(`You are out at`);
    expect(text).toContain(def.label);
    expect(text).not.toMatch(MACHINE);
    expect(text).not.toMatch(STRANGE);
  });

  it("when it is over it is remembered once, in one plain line, and doing the sweep twice adds nothing", () => {
    const db = world();
    const { c, def, slot } = anErrand(db);
    const after = slot.end + 10 * MIN;
    setClock(db, after);
    clearTownContext();
    const done = resolveErrands(db, after, Date.now(), quiet);
    expect(done.some((d) => d.charId === c.id && d.errand === def.id)).toBe(true);
    expect(count(db, `SELECT COUNT(*) AS n FROM errands_done WHERE char_id = ? AND errand = ?`, c.id, def.id)).toBe(1);
    const place = townContext(db).places.get(def.place)!.name;
    const lines = (db.prepare(`SELECT content FROM memories WHERE char_id = ? AND content LIKE ?`).all(c.id, `%${place}%`) as { content: string }[]).map((r) => r.content);
    // the usual line, or (because of the others) the bread had sold out or the place was shut that day
    expect(lines.some((l) => def.done.map((d) => d.replace("{place}", place)).includes(l) || /sold out by the time|but it was shut/.test(l))).toBe(true);
    const memories = count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ?`, c.id);
    expect(resolveErrands(db, after + 5 * MIN, Date.now(), quiet).filter((d) => d.charId === c.id && d.errand === def.id)).toHaveLength(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ?`, c.id)).toBe(memories);
    expect(errandStats(db, after).total).toBeGreaterThan(0);
  });

  it("an errand that never happened (a plan took them elsewhere) is not remembered", () => {
    const db = world();
    const { c, def, slot, ctx } = anErrand(db);
    const other = ctx.chars.find((o) => o.id !== c.id && !o.isDormant && ctx.homes.has(o.username))!;
    // a confirmed plan elsewhere that covers the whole slot, for a person who would go
    setting(db, "town.flakeChance", 0);
    const id = idFor(c.id, other.id, 0, 0, 0);
    const place = def.place === "park" ? "pier" : "park";
    insertPlan(db, { id, a: c.id, b: other.id, place, start: slot.start - 10 * MIN, status: "confirmed" });
    const after = slot.end + 10 * MIN;
    setClock(db, after);
    clearTownContext();
    resolveErrands(db, after, Date.now(), quiet);
    expect(count(db, `SELECT COUNT(*) AS n FROM errands_done WHERE char_id = ? AND errand = ? AND day = ?`, c.id, def.id, Math.floor(slot.start / DAY))).toBe(0);
  });

  it("the setting off means no errands: nobody is out on one and nothing is written", () => {
    const db = world();
    const { c, def, slot } = anErrand(db);
    setting(db, "town.errands", false);
    clearTownContext();
    const t = slot.start + 5 * MIN;
    expect(whereIs(c, t, townContext(db, t)).errand ?? null).toBeNull();
    expect(resolveErrands(db, slot.end + MIN, Date.now(), quiet)).toHaveLength(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM errands_done`)).toBe(0);
    void def;
  });

  it("everything about errands that a resident reads is ordinary", () => {
    for (const e of ERRANDS) {
      for (const s of [e.label, ...e.done]) {
        expect(s, e.id).not.toMatch(MACHINE);
        expect(s, e.id).not.toMatch(STRANGE);
      }
      expect(e.done.length).toBeGreaterThanOrEqual(3);
    }
  });

  it("each kind is run by someone and none by everyone (a town where some have a haircut and others don't)", () => {
    const db = world();
    const ctx = townContext(db);
    for (const def of ERRANDS) {
      const n = ctx.chars.filter((c) => runsErrand(c, def, workPlaceOf(c, ctx)?.id ?? null)).length;
      expect(n, def.id).toBeGreaterThan(0);
      expect(n, def.id).toBeLessThan(ctx.chars.length);
    }
  });
});

describe("what a resident reads about plans and errands is ordinary", () => {
  it("the rules, every line of the PLANS block, and every memory a plan writes: no machine words, no mystery", () => {
    const db = world();
    const rules = SHARED_RULES.split("\n").filter((l) => /invite|accept_plan|decline_plan/.test(l)).join("\n");
    expect(rules.length).toBeGreaterThan(100);
    expect(rules).not.toMatch(MACHINE);
    expect(rules).not.toMatch(STRANGE);

    // run a plan through every ending and read every line it wrote
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    setting(db, "town.flakeChance", 0.5);
    clearTownContext();
    const place = townContext(db).places.get(m.place)!.name;
    const r = proposePlan(db, { proposer: m.a, invitee: m.b, place, when: whenToken(m.start, NOW), text: "fancy it?", nowSim: NOW });
    const section = plansSection(db, m.b, NOW + MIN) + plansSection(db, m.a, NOW + MIN);
    acceptPlan(db, { invitee: m.b, ref: r.planId, nowSim: NOW + 5 * MIN });
    const section2 = plansSection(db, m.a, NOW + 6 * MIN);
    for (const [wantA, wantB] of [[0, 0], [15, 0], [0, null], [null, 0]] as const) {
      const id = idFor(m.a.id, m.b.id, 0.5, wantA, wantB);
      db.prepare(`UPDATE plans SET status = 'confirmed' WHERE id = ?`).run(r.planId);
      db.prepare(`UPDATE plans SET id = ? WHERE seq = (SELECT seq FROM plans WHERE id = ?)`).run(id, r.planId);
      resolvePlans(db, m.start + 40 * MIN, Date.now(), quiet);
      db.prepare(`UPDATE plans SET id = ?, status = 'confirmed', resolved_sim = NULL WHERE id = ?`).run(r.planId, id);
    }
    declinePlan(db, { actor: m.b, ref: r.planId, nowSim: NOW + 10 * MIN });
    const texts = (db.prepare(`SELECT content FROM memories`).all() as { content: string }[]).map((x) => x.content).filter((t) => /\(@/.test(t));
    expect(texts.length).toBeGreaterThan(5);
    for (const t of [section, section2, ...texts]) {
      expect(t).not.toMatch(MACHINE);
      expect(t).not.toMatch(STRANGE);
    }
  });
});

describe("plans are nobody's business but the two of them", () => {
  it("the public status and the town view carry none of it; the operator's overview does", () => {
    const db = world();
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    const place = townContext(db).places.get(m.place)!.name;
    const r = proposePlan(db, { proposer: m.a, invitee: m.b, place, when: whenToken(m.start, NOW), text: "fancy it?", nowSim: NOW });
    acceptPlan(db, { invitee: m.b, ref: r.planId, nowSim: NOW + 5 * MIN });

    const pub = JSON.stringify(getPublicStatus(db));
    expect(pub).not.toMatch(/plan|errand|"town"|pln_/i);
    const view = JSON.stringify(getTownView(db, { fresh: true }));
    expect(view).not.toMatch(/pln_|plan|errand/i);

    const full = getStatus(db, { admin: true });
    expect(full.town.plans.total).toBe(1);
    expect(full.town.plans.open).toBe(1);
    expect(full.town.errands).toBeDefined();
    // the invitation is a private message: no public event names it
    expect(count(db, `SELECT COUNT(*) AS n FROM events WHERE is_public = 1 AND (summary LIKE '%meet%' OR summary LIKE '%invit%' OR summary LIKE '%pln_%')`)).toBe(0);
  });

  it("no plan involves a visitor or an anonymous place: both ends are residents", () => {
    const db = world();
    const m = findMeeting(db);
    befriend(db, m.a, m.b);
    proposePlan(db, { proposer: m.a, invitee: m.b, place: townContext(db).places.get(m.place)!.name, when: whenToken(m.start, NOW), text: "fancy it?", nowSim: NOW });
    expect(count(db, `SELECT COUNT(*) AS n FROM plans p JOIN characters c ON c.id IN (p.proposer_id, p.invitee_id) WHERE c.kind <> 'ai'`)).toBe(0);
  });
});
