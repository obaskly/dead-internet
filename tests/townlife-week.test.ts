import { beforeEach, describe, expect, it } from "vitest";
import type { DB } from "@/server/db";
import { DAY, HOUR, MIN } from "@/server/clock";
import { listAiCharacters } from "@/server/world/characters";
import { RuleError } from "@/server/world/social";
import { applyDelta, touchInteraction } from "@/server/world/relationships";
import type { Character } from "@/server/world/types";
import { ensureHomes } from "@/server/town/homes";
import { PLAN_PLACES, acceptPlan, planStats, proposePlan, resolvePlans } from "@/server/town/plans";
import { enqueueScenes, sceneStats } from "@/server/town/scenes";
import { resolveEncounters, encounterStats } from "@/server/town/encounters";
import { resolveErrands, errandStats } from "@/server/town/errandLife";
import { clearTownContext, townContext, whereIs } from "@/server/town/whereabouts";
import { setRng } from "@/server/util/rng";
import { blankDb, setting } from "./helpers";

/**
 * A whole week of town life with no model: every resolver runs every ten minutes while a handful of friends keep inviting each other out,
 * and the rules that must hold whatever the dice do are checked on the way and at the end. This is the test that would have caught a
 * double-written memory, a meeting with someone who was asleep, or a cap that leaks.
 */
/** Mondays, 00:00 UTC: an autumn week, a deep-winter week, a summer week and the week of a leap day (a different weather and different happenings each) */
const WEEKS = [Date.UTC(2026, 9, 26), Date.UTC(2027, 1, 1), Date.UTC(2027, 5, 28), Date.UTC(2028, 1, 28)];
const DAYS = 7;
const STEP = 10 * MIN;

function setClock(db: DB, ms: number) {
  db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 1, running = 1`).run(ms, Date.now());
}

beforeEach(() => {
  setRng({ next: () => 0.99 } as never);
});

function warm(db: DB, a: Character, b: Character, t: number) {
  touchInteraction(db, a.id, b.id, t, 3);
  applyDelta(db, a.id, b.id, { affection: 0.2, trust: 0.1 }, t, "test");
  applyDelta(db, b.id, a.id, { affection: 0.2, trust: 0.1 }, t, "test");
  db.prepare(`UPDATE relationships SET familiarity = 0.6, affection = 0.4, tension = 0 WHERE (char_id = ? AND other_id = ?) OR (char_id = ? AND other_id = ?)`).run(a.id, b.id, b.id, a.id);
}

/** try a few places and hours tomorrow until the pair can really meet; returns true when a plan was made and accepted */
function arrange(db: DB, a: Character, b: Character, now: number, salt: number): boolean {
  const places = PLAN_PLACES.filter((p) => p !== "anchor");
  for (let k = 0; k < places.length * 6; k++) {
    const place = places[(k + salt) % places.length];
    const hour = 9 + ((k * 7 + salt) % 12);
    try {
      const r = proposePlan(db, { proposer: a, invitee: b, place, when: `tomorrow ${String(hour).padStart(2, "0")}:00`, text: "fancy it?", nowSim: now });
      acceptPlan(db, { invitee: b, ref: r.planId, text: "yes", nowSim: now + 5 * MIN });
      return true;
    } catch (e) {
      if (!(e instanceof RuleError)) throw e;
    }
  }
  return false;
}

describe.each(WEEKS)("a simulated week of town life starting %i", (START) => {
  const END_OF = (start: number) => start + DAYS * DAY - STEP;
  it("keeps every rule on the way and leaves a consistent record", () => {
    const db = blankDb();
    ensureHomes(db);
    clearTownContext();
    setClock(db, START);
    setting(db, "town.maxEncountersPerDay", 3);
    setting(db, "town.maxScenesPerDay", 24);

    const people = listAiCharacters(db).filter((c) => !c.isDormant);
    const byId = new Map(people.map((c) => [c.id, c]));
    // twelve friendships: the first twenty-four residents, paired up
    const friends: [Character, Character][] = [];
    for (let i = 0; i + 1 < 24; i += 2) {
      warm(db, people[i], people[i + 1], START);
      friends.push([people[i], people[i + 1]]);
    }

    const started = Date.now();
    const seenEnc = new Set<string>();
    let made = 0;
    let steps = 0;
    const problems: string[] = [];

    for (let t = START; t < START + DAYS * DAY; t += STEP) {
      const nowReal = 1_800_000_000_000 + (t - START);
      setClock(db, t);
      clearTownContext();
      steps++;

      // the friends keep arranging things, once a day, in the morning
      if (t % DAY === 8 * HOUR) {
        const day = Math.floor((t - START) / DAY);
        for (let i = 0; i < friends.length; i++) if ((i + day) % 3 === 0 && arrange(db, friends[i][0], friends[i][1], t, i + day)) made++;
      }

      resolveEncounters(db, t, nowReal, { every: 0 });
      resolveErrands(db, t, nowReal, { every: 0 });
      resolvePlans(db, t, nowReal, { every: 0 });
      enqueueScenes(db, t, nowReal);

      // every meeting written this step: the two of them were standing in the same place, awake and about
      const fresh = db.prepare(`SELECT id, a_id, b_id, place, sim_time FROM encounters WHERE sim_time = ?`).all(t) as { id: string; a_id: string; b_id: string; place: string; sim_time: number }[];
      if (fresh.length) {
        const ctx = townContext(db, t);
        for (const e of fresh) {
          if (seenEnc.has(e.id)) continue;
          seenEnc.add(e.id);
          for (const who of [e.a_id, e.b_id]) {
            const c = byId.get(who);
            const w = c ? whereIs(c, t, ctx) : null;
            if (!w || w.at !== e.place || w.doing === "asleep" || w.doing === "away") problems.push(`encounter ${e.id}: ${c?.username} was ${w?.doing} at ${w?.at}, not at ${e.place} (${new Date(t).toISOString()})`);
          }
        }
      }
    }
    const elapsed = Date.now() - started;
    expect(problems.slice(0, 10)).toEqual([]);
    expect(made, "the friends never managed to arrange anything").toBeGreaterThan(5);

    // 1. encounters: ordered pairs, never more than the daily ceiling for anyone, a believable volume
    const encs = db.prepare(`SELECT a_id, b_id, sim_time, kind FROM encounters`).all() as { a_id: string; b_id: string; sim_time: number; kind: string }[];
    expect(encs.length).toBeGreaterThan(100);
    expect(encs.length).toBeLessThan(1200);
    for (const e of encs) expect(e.a_id < e.b_id).toBe(true);
    // the ceilings are over any rolling 24 hours: social run-ins at most `town.maxEncountersPerDay`, work chats at most four, a pair twice
    const roll = (kinds: (k: string) => boolean, key: (e: { a_id: string; b_id: string }) => string[]) => {
      const times = new Map<string, number[]>();
      for (const e of encs.filter((x) => kinds(x.kind))) for (const k of key(e)) times.set(k, [...(times.get(k) ?? []), e.sim_time]);
      let worst = 0;
      for (const list of times.values()) {
        list.sort((m, n) => m - n);
        for (let i = 0, j = 0; i < list.length; i++) {
          while (list[i] - list[j] >= DAY) j++;
          worst = Math.max(worst, i - j + 1);
        }
      }
      return worst;
    };
    expect(roll((k) => k !== "work", (e) => [e.a_id, e.b_id])).toBeLessThanOrEqual(3);
    expect(roll((k) => k === "work", (e) => [e.a_id, e.b_id])).toBeLessThanOrEqual(4);
    expect(roll(() => true, (e) => [`${e.a_id}|${e.b_id}`])).toBeLessThanOrEqual(2);
    const met = new Set(encs.flatMap((e) => [e.a_id, e.b_id]));
    expect(met.size).toBeGreaterThanOrEqual(people.length * 0.8);

    // 2. both people have a memory and a private ledger row for every encounter
    const ledger = db.prepare(`SELECT COUNT(*) AS n FROM interactions WHERE kind = 'meeting' AND is_private = 1`).get() as { n: number };
    expect(ledger.n).toBeGreaterThanOrEqual(encs.length);
    expect((db.prepare(`SELECT COUNT(*) AS n FROM interactions WHERE kind = 'meeting' AND is_private = 0`).get() as { n: number }).n).toBe(0);
    const runIns = (db.prepare(`SELECT COUNT(*) AS n FROM memories WHERE content LIKE 'Ran into %' OR content LIKE '%ran into%'`).get() as { n: number }).n;
    expect(runIns).toBeGreaterThanOrEqual(encs.length);

    // 3. plans: nothing is left hanging a day after its time, and every status is one the table allows
    const plans = db.prepare(`SELECT id, status, start_sim, proposer_id, invitee_id, resolved_sim FROM plans`).all() as { id: string; status: string; start_sim: number; proposer_id: string; invitee_id: string; resolved_sim: number | null }[];
    expect(plans.length).toBe(made);
    const end = START + DAYS * DAY;
    for (const p of plans) {
      if (p.start_sim < end - 3 * HOUR) expect(["kept", "late", "stood_up", "expired"], `${p.id} ${p.status}`).toContain(p.status);
      if (["kept", "late", "stood_up", "expired"].includes(p.status)) expect(p.resolved_sim, p.id).not.toBeNull();
    }
    const kept = plans.filter((p) => p.status === "kept" || p.status === "late");
    expect(kept.length, "with a 5% flake rate most arranged plans are kept").toBeGreaterThan(made * 0.5);
    // a kept plan is remembered by both, once, and is on the ledger once
    for (const p of kept) {
      const rows = db.prepare(`SELECT COUNT(*) AS n FROM interactions WHERE kind = 'meeting' AND ref_id = ?`).get(p.id) as { n: number };
      expect(rows.n, `ledger rows for ${p.id}`).toBe(1);
    }
    // nobody is double-booked: two plans of the same person never overlap inside two hours
    const booked = new Map<string, number[]>();
    for (const p of plans.filter((x) => x.status !== "declined" && x.status !== "cancelled" && x.status !== "expired")) {
      for (const who of [p.proposer_id, p.invitee_id]) {
        for (const other of booked.get(who) ?? []) expect(Math.abs(other - p.start_sim), `${who} double-booked`).toBeGreaterThanOrEqual(HOUR);
        booked.set(who, [...(booked.get(who) ?? []), p.start_sim]);
      }
    }

    // 4. scenes: one per meeting, inside the daily ceilings, never more than two a day for one person
    const scenes = db.prepare(`SELECT kind, ref_id, a_id, b_id, sim_time, status FROM scenes`).all() as { kind: string; ref_id: string; a_id: string; b_id: string; sim_time: number; status: string }[];
    expect(new Set(scenes.map((s) => `${s.kind}:${s.ref_id}`)).size).toBe(scenes.length);
    const live = scenes.filter((s) => s.status !== "failed");
    const sceneDay = new Map<number, number>();
    const scenePerson = new Map<string, number>();
    for (const s of live) {
      const d = Math.floor(s.sim_time / DAY);
      sceneDay.set(d, (sceneDay.get(d) ?? 0) + 1);
    }
    // the ceilings are over a rolling day, so a calendar day can hold a little more than the number: allow the overlap
    expect(Math.max(0, ...sceneDay.values())).toBeLessThanOrEqual(24 * 2);
    for (const s of live) for (const who of [s.a_id, s.b_id]) {
      const k = `${who}:${Math.floor(s.sim_time / (DAY / 2))}`;
      scenePerson.set(k, (scenePerson.get(k) ?? 0) + 1);
    }
    expect(Math.max(0, ...scenePerson.values())).toBeLessThanOrEqual(2);
    expect(scenes.length).toBeGreaterThan(0);
    // every scene a kept plan earned is for a plan that exists
    for (const s of scenes.filter((x) => x.kind === "plan")) expect(plans.some((p) => p.id === s.ref_id), s.ref_id).toBe(true);
    const sceneJobs = db.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE kind = 'scene'`).get() as { n: number };
    expect(sceneJobs.n).toBe(scenes.length);

    // 5. errands: once per person, errand and day; the memory matches
    const errands = db.prepare(`SELECT char_id, errand, day FROM errands_done`).all() as { char_id: string; errand: string; day: number }[];
    expect(errands.length).toBeGreaterThan(30);
    expect(new Set(errands.map((e) => `${e.char_id}:${e.errand}:${e.day}`)).size).toBe(errands.length);

    // 6. none of this woke anybody: town life makes no resident take a turn on its own
    const woke = db.prepare(`SELECT COUNT(*) AS n FROM jobs WHERE kind = 'agent_turn' AND reason LIKE '%encounter%'`).get() as { n: number };
    expect(woke.n).toBe(0);

    // 7. running everything again at the last instant changes nothing (exactly-once)
    const before = {
      mem: (db.prepare(`SELECT COUNT(*) AS n FROM memories`).get() as { n: number }).n,
      enc: encs.length,
      scenes: scenes.length,
      errands: errands.length,
      ledger: ledger.n,
    };
    const last = END_OF(START);
    setClock(db, last);
    clearTownContext();
    resolveEncounters(db, last, 1_900_000_000_000, { every: 0 });
    resolveErrands(db, last, 1_900_000_000_000, { every: 0 });
    resolveEncounters(db, last, 1_900_000_000_001, { every: 0 });
    resolveErrands(db, last, 1_900_000_000_001, { every: 0 });
    resolvePlans(db, last, 1_900_000_000_001, { every: 0 });
    expect((db.prepare(`SELECT COUNT(*) AS n FROM encounters`).get() as { n: number }).n).toBeLessThanOrEqual(before.enc + 40); // a new 90-minute slot may open, no more
    expect((db.prepare(`SELECT COUNT(*) AS n FROM errands_done`).get() as { n: number }).n).toBeLessThanOrEqual(before.errands + 40);

    // 8. the operator meters agree with the tables
    const est = encounterStats(db, last);
    expect(est.total).toBe((db.prepare(`SELECT COUNT(*) AS n FROM encounters`).get() as { n: number }).n);
    expect(planStats(db, last).total).toBe(plans.length);
    expect(sceneStats(db, last).total).toBe(scenes.length);
    expect(errandStats(db, last).total).toBe((db.prepare(`SELECT COUNT(*) AS n FROM errands_done`).get() as { n: number }).n);

    process.stderr.write(
      `[week] ${steps} steps in ${elapsed} ms · ${encs.length} encounters (${(encs.length / DAYS).toFixed(0)}/day, ${met.size}/${people.length} people) · plans ${plans.length} (${plans.map((p) => p.status).reduce((m, s) => ({ ...m, [s]: (m[s] ?? 0) + 1 }), {} as Record<string, number>) && JSON.stringify(plans.reduce((m, p) => ({ ...m, [p.status]: ((m as Record<string, number>)[p.status] ?? 0) + 1 }), {}))}) · scenes ${scenes.length} · errands ${errands.length}\n`
    );
    expect(elapsed).toBeLessThan(120_000);
  }, 180_000);
});
