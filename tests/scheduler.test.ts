import { afterEach, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db";
import { registerUser, viewerFromToken } from "@/server/auth";
import { Engine } from "@/server/sim/engine";
import { reconcileOnStart } from "@/server/sim/reconcile";
import {
  activateCharacter, claimJobs, completeJob, enqueueJob, failJob, parkQuietest, planNextTurnSim, queueStats, rebalanceActiveSet, reactionDelaySimMs, releaseLeasedBy, renewLeases,
  scheduleMissingTurns, scheduleNextTurn, staggerOverdue,
} from "@/server/sim/scheduler";
import { readPaceFactor, resetPaceCacheForTests } from "@/server/sim/pace";
import { pruneSessions, runMaintenance, wakeFromHiatus } from "@/server/sim/maintenance";
import { setFlag } from "@/server/settings";
import { getCharacter } from "@/server/world/characters";
import { sendMessage } from "@/server/world/social";
import { HOUR, readClock, simNow } from "@/server/clock";
import { logger } from "@/server/util/log";
import { setRng } from "@/server/util/rng";
import { LlmError } from "@/server/llm/provider";
import { ScriptedProvider, count, dec, idOf, makeGateway, ok, seededDb, setting } from "./helpers";

const silent = { debug() {}, info() {}, warn() {}, error() {}, child() { return silent; } } as unknown as ReturnType<typeof logger>;
const status = (db: DB, id: string) => (db.prepare(`SELECT status FROM jobs WHERE id = ?`).get(id) as { status: string }).status;
const turnOf = (db: DB, username: string) => db.prepare(`SELECT * FROM jobs WHERE char_id = ? AND kind='agent_turn' AND status IN ('queued','leased')`).get(idOf(db, username)) as any;
const setHour = (db: DB, hour: number) => db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 24, running = 1`).run(Date.UTC(2026, 9, 27, hour), Date.now());
const fresh = () => { const db = seededDb(); setRng({ next: () => 0.5 }); return db; };

describe("job queue", () => {
  it("leases only due jobs, highest priority first, and never hands the same job to two workers", () => {
    const db = fresh();
    db.prepare(`DELETE FROM jobs`).run();
    const now = Date.now();
    const low = enqueueJob(db, { kind: "chronicle", runAt: now - 10, priority: 5, payload: { storylineId: "x" } })!;
    const high = enqueueJob(db, { kind: "chronicle", runAt: now - 5, priority: 80, payload: { storylineId: "y" } })!;
    const future = enqueueJob(db, { kind: "chronicle", runAt: now + 60_000, priority: 99, payload: { storylineId: "z" } })!;
    const a = claimJobs(db, 1, now, "w1", 60_000);
    expect(a.map((j) => j.id)).toEqual([high]);
    const b = claimJobs(db, 10, now, "w2", 60_000);
    expect(b.map((j) => j.id)).toEqual([low]); // high is already leased by w1; future is not due
    expect(status(db, future)).toBe("queued");
    expect(claimJobs(db, 10, now, "w3", 60_000)).toEqual([]);
    expect(claimJobs(db, 0, now, "w3", 60_000)).toEqual([]);
  });
  it("de-duplicates by idempotency key, and allows only one open turn per resident", () => {
    const db = fresh();
    db.prepare(`DELETE FROM jobs`).run();
    const roz = idOf(db, "roz_codes");
    expect(enqueueJob(db, { kind: "reflection", charId: roz, runAt: 0, idempotencyKey: "k1" })).toBeTruthy();
    expect(enqueueJob(db, { kind: "reflection", charId: roz, runAt: 0, idempotencyKey: "k1" })).toBeNull();
    expect(enqueueJob(db, { kind: "agent_turn", charId: roz, runAt: 0 })).toBeTruthy();
    expect(enqueueJob(db, { kind: "agent_turn", charId: roz, runAt: 5 })).toBeNull(); // already has an open turn
    const [j] = claimJobs(db, 5, Date.now(), "w", 60_000, ["agent_turn"]);
    expect(enqueueJob(db, { kind: "agent_turn", charId: roz, runAt: 5 })).toBeNull(); // still open while leased
    completeJob(db, j.id);
    expect(enqueueJob(db, { kind: "agent_turn", charId: roz, runAt: 5 })).toBeTruthy(); // free once done
  });
  it("reclaims work from a crashed worker once its lease has expired, and dead-letters it after too many crashes", () => {
    const db = fresh();
    db.prepare(`DELETE FROM jobs`).run();
    const id = enqueueJob(db, { kind: "chronicle", runAt: 0, maxAttempts: 2, payload: { storylineId: "x" } })!;
    const t = 1_000_000;
    expect(claimJobs(db, 1, t, "crashing", 1000)).toHaveLength(1);
    expect(claimJobs(db, 1, t + 500, "other", 1000)).toHaveLength(0); // lease still valid
    const again = claimJobs(db, 1, t + 2000, "other", 1000); // expired → reclaimed
    expect(again.map((j) => j.id)).toEqual([id]);
    expect(again[0].attempts).toBe(2);
    expect(claimJobs(db, 1, t + 4000, "third", 1000)).toHaveLength(0); // attempts exhausted
    expect(status(db, id)).toBe("dead");
  });
  it("renewing a lease keeps a slow job from being stolen", () => {
    const db = fresh();
    db.prepare(`DELETE FROM jobs`).run();
    const id = enqueueJob(db, { kind: "chronicle", runAt: 0, payload: { storylineId: "x" } })!;
    claimJobs(db, 1, 1000, "w", 1000);
    renewLeases(db, [id], 1900, 1000);
    expect(claimJobs(db, 1, 2500, "thief", 1000)).toHaveLength(0);
  });
  it("retries with backoff, dead-letters when out of attempts, and 'free' retries don't consume one", () => {
    const db = fresh();
    db.prepare(`DELETE FROM jobs`).run();
    const id = enqueueJob(db, { kind: "chronicle", runAt: 0, maxAttempts: 3, payload: { storylineId: "x" } })!;
    const waits: number[] = [];
    for (let i = 1; i <= 3; i++) {
      const [j] = claimJobs(db, 1, Date.now() + 10 ** 9 * i, "w", 1000);
      expect(j.attempts).toBe(i);
      const r = failJob(db, j, "boom", 1000);
      if (i < 3) { expect(r).toBe("retry"); waits.push((db.prepare(`SELECT run_at FROM jobs WHERE id = ?`).get(id) as any).run_at - 1000); } else expect(r).toBe("dead");
    }
    expect(waits[1]).toBeGreaterThan(waits[0]);
    expect(status(db, id)).toBe("dead");
    const id2 = enqueueJob(db, { kind: "chronicle", runAt: 0, maxAttempts: 1, payload: { storylineId: "y" } })!;
    const [j2] = claimJobs(db, 1, Date.now(), "w", 1000);
    expect(failJob(db, j2, "no AI right now", Date.now(), { free: true, retryDelayMs: 100 })).toBe("retry");
    expect((db.prepare(`SELECT attempts FROM jobs WHERE id = ?`).get(id2) as any).attempts).toBe(0);
  });
  it("a graceful shutdown returns unfinished work to the queue without costing an attempt", () => {
    const db = fresh();
    db.prepare(`DELETE FROM jobs`).run();
    const id = enqueueJob(db, { kind: "chronicle", runAt: 0, payload: { storylineId: "x" } })!;
    claimJobs(db, 1, Date.now(), "me", 60_000);
    expect(releaseLeasedBy(db, "someone-else")).toBe(0);
    expect(releaseLeasedBy(db, "me")).toBe(1);
    expect(status(db, id)).toBe("queued");
    expect((db.prepare(`SELECT attempts FROM jobs WHERE id = ?`).get(id) as any).attempts).toBe(0);
    expect(queueStats(db)).toMatchObject({ queued: 1, leased: 0 });
  });
});

describe("planning when people act", () => {
  it("every resident starts with exactly one pending turn, spread out so startup isn't a stampede", () => {
    const db = seededDb();
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE kind='agent_turn' AND status='queued'`)).toBe(50);
    expect(count(db, `SELECT COUNT(DISTINCT char_id) AS n FROM jobs WHERE kind='agent_turn'`)).toBe(50);
    const runAts = (db.prepare(`SELECT run_at FROM jobs WHERE kind='agent_turn'`).all() as { run_at: number }[]).map((r) => r.run_at);
    expect(Math.max(...runAts) - Math.min(...runAts)).toBeGreaterThan(30_000);
    db.prepare(`DELETE FROM jobs WHERE char_id = ?`).run(idOf(db, "roz_codes"));
    expect(scheduleMissingTurns(db)).toBe(1);
    expect(scheduleMissingTurns(db)).toBe(0); // idempotent
  });
  it("the next turn is always in the future and never lands while the resident is asleep", () => {
    const db = fresh();
    for (const r of db.prepare(`SELECT id FROM characters LIMIT 20`).all() as { id: string }[]) {
      const c = getCharacter(db, r.id)!;
      for (const hint of ["soon", "a_few_hours", "tomorrow", "several_days", null] as const) {
        const t = planNextTurnSim(db, c, hint);
        expect(t).toBeGreaterThan(simNow(db));
        if (hint !== "soon") expect(t - simNow(db)).toBeGreaterThanOrEqual(0.25 * HOUR);
      }
    }
  });
  it("unread notifications pull the next turn in and raise its priority", () => {
    const db = fresh();
    const id = idOf(db, "vik_d");
    db.prepare(`DELETE FROM jobs WHERE char_id = ?`).run(id);
    db.prepare(`INSERT INTO notifications (id, char_id, kind, text, sim_time, created_real) VALUES ('n1', ?, 'reply', 'hey', ?, ?)`).run(id, simNow(db), Date.now());
    const tuesday7pm = Date.UTC(2026, 9, 27, 19); // an evening, so they are free (the answer to "how soon" depends on whether they are asleep or at work)
    db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 1, running = 1`).run(tuesday7pm, Date.now());
    db.prepare(`UPDATE notifications SET sim_time = ?`).run(tuesday7pm);
    scheduleNextTurn(db, id, "several_days");
    const j = turnOf(db, "vik_d");
    expect(j.priority).toBe(55);
    expect(j.reason).toBe("unread notifications");
    // "several days" (40-90 h) became a few minutes: at the real-time clock a free person notices a reply within the hour
    expect(j.run_at - Date.now()).toBeLessThan(45 * 60_000);
    expect(j.run_at - Date.now()).toBeGreaterThan(30_000);
  });
  it("the pace setting speeds up everyday check-ins and replies, but not a resident's own long gaps", () => {
    const db = fresh();
    setHour(db, 10);
    const c = getCharacter(db, idOf(db, "vik_d"))!;
    const gap = (hint: "a_few_hours" | "tomorrow" | "several_days" | null) => planNextTurnSim(db, c, hint) - simNow(db);
    setting(db, "agents.rhythmScale", 1);
    const natural = { few: gap("a_few_hours"), tomorrow: gap("tomorrow"), days: gap("several_days"), dflt: gap(null) };
    setting(db, "agents.rhythmScale", 0.4);
    const lively = { few: gap("a_few_hours"), tomorrow: gap("tomorrow"), days: gap("several_days"), dflt: gap(null) };
    expect(lively.few).toBeLessThan(natural.few * 0.6);
    expect(lively.dflt).toBeLessThan(natural.dflt * 0.6);
    const same = (a: number, b: number) => Math.abs(a - b) < 60_000; // (the 24x test clock moves a few ms between readings)
    expect(same(lively.tomorrow, natural.tomorrow)).toBe(true); // "tomorrow" and "in a few days" mean what they say
    expect(same(lively.days, natural.days)).toBe(true);
    expect(lively.few).toBeGreaterThanOrEqual(0.25 * HOUR); // never a check-in storm: 15 minutes at the least
  });
  it("direct messages from a person are answered faster than ordinary reactions", () => {
    const db = fresh();
    const c = getCharacter(db, idOf(db, "vik_d"))!;
    setRng({ next: () => 0.5 });
    const ordinary = reactionDelaySimMs(c, "free", 0.4);
    const dm = reactionDelaySimMs(c, "free", 0.4 * 0.5);
    expect(dm).toBeLessThan(ordinary);
    expect(reactionDelaySimMs(c, "free", 1)).toBeGreaterThan(ordinary * 2); // and both are quicker than the natural delay
  });
  it("when the month's budget is running short the world slows its own check-ins (never replies), gradually, and recovers by itself", () => {
    // the middle of a month: in its last days the rest of the month can afford a lot more per day, so the same spending is a milder
    // overspend and the controller rightly pushes less (this test used to fail in the last few days of every month)
    vi.useFakeTimers({ now: new Date(Date.UTC(2026, 10, 12, 10)), toFake: ["Date"] });
    try {
    const db = fresh();
    setHour(db, 10);
    setRng({ next: () => 0.5 });
    setting(db, "agents.dayRhythm", false); // this is about the pace controller's raw gap: with the day rhythm on, the planned time also depends on the hour (windows), which is what tests/rhythm.test.ts covers
    const c = getCharacter(db, idOf(db, "vik_d"))!;
    setting(db, "budget.monthlyUsd", 30);
    resetPaceCacheForTests();
    const t0 = Date.now();
    const gap = (at: number) => planNextTurnSim(db, c, "a_few_hours", at) - simNow(db, at);
    const calm = gap(t0);
    expect(readPaceFactor(db)).toBe(1);
    // $10 in the last hour: far above what the rest of the month can afford per day
    db.prepare(`INSERT INTO api_usage (key_label, model, kind, status, cost_usd, created_real) VALUES ('key-1','m','agent_turn','ok',10,?)`).run(t0);
    resetPaceCacheForTests();
    const hourLater = gap(t0 + 3_600_000); // six 10-minute steps of the controller
    expect(hourLater).toBeGreaterThan(calm * 1.3);
    resetPaceCacheForTests();
    const manyHoursLater = gap(t0 + 3_600_000 + 6 * 3_600_000);
    expect(manyHoursLater).toBeGreaterThan(hourLater); // it keeps pushing while spending stays over the allowance
    expect(manyHoursLater).toBeLessThanOrEqual(calm * 6.01); // never more than the maximum
    // replies to people are not slowed by it
    db.prepare(`DELETE FROM jobs WHERE char_id = ?`).run(idOf(db, "vik_d"));
    expect(activateCharacter(db, idOf(db, "vik_d"), { reason: "x replied to your post", priority: 55 })).toBe("scheduled");
    expect(turnOf(db, "vik_d").run_at - Date.now()).toBeLessThan(30 * 60_000);
    // and as soon as spending is back inside the allowance it is fully back to normal
    db.prepare(`DELETE FROM api_usage`).run();
    resetPaceCacheForTests();
    expect(Math.abs(gap(t0 + 12 * 3_600_000) - calm)).toBeLessThan(60_000);
    expect(readPaceFactor(db)).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it("while the month's budget is short, low-priority nudges are thinned out in proportion; replies and messages from people never are", () => {
    const db = fresh();
    const id = idOf(db, "vik_d");
    const fresh1 = () => db.prepare(`DELETE FROM jobs WHERE char_id = ?`).run(id);
    const nudge = (priority: number) => { fresh1(); return activateCharacter(db, id, { reason: "x just posted", priority }); };
    setFlag(db, "pace.factor", "4"); // 75% of nudges dropped
    setRng({ next: () => 0.5 });
    expect(nudge(28)).toBe("skipped"); // a headline, someone posting
    expect(nudge(35)).toBe("skipped");
    expect(nudge(55)).toBe("scheduled"); // a reply to them
    expect(nudge(62)).toBe("scheduled"); // a message from a person
    setRng({ next: () => 0.9 }); // the other 25%
    expect(nudge(28)).toBe("scheduled");
    setFlag(db, "pace.factor", "1.2"); // barely over: leave the nudges alone
    setRng({ next: () => 0.01 });
    expect(nudge(28)).toBe("scheduled");
    setFlag(db, "pace.factor", "1");
    expect(nudge(28)).toBe("scheduled");
  });
  it("a second turn can't be planned while one is open", () => {
    const db = fresh();
    expect(scheduleNextTurn(db, idOf(db, "vik_d"))).toBeNull();
  });
  it("event-driven activation: schedules, pulls forward, and never double-books or interrupts a turn in progress", () => {
    const db = fresh();
    setHour(db, 11);
    const id = idOf(db, "vik_d");
    db.prepare(`DELETE FROM jobs WHERE char_id = ?`).run(id);
    expect(activateCharacter(db, id, { reason: "reply", priority: 50 })).toBe("scheduled");
    expect(activateCharacter(db, id, { reason: "reply", priority: 50 })).toBe("queued_already");
    db.prepare(`UPDATE jobs SET run_at = ? WHERE char_id = ?`).run(Date.now() + 3_600_000, id);
    expect(activateCharacter(db, id, { reason: "dm", priority: 60 })).toBe("pulled_forward");
    expect(turnOf(db, "vik_d").run_at).toBeLessThan(Date.now() + 3_600_000);
    expect(turnOf(db, "vik_d").priority).toBe(60);
    db.prepare(`UPDATE jobs SET run_at = 0 WHERE char_id = ?`).run(id);
    claimJobs(db, 100, Date.now(), "w", 60_000);
    expect(activateCharacter(db, id, { reason: "dm", priority: 60 })).toBe("busy");
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE char_id = ? AND kind='agent_turn' AND status IN ('queued','leased')`, id)).toBe(1);
  });
  it("respects the minimum gap between turns and a message that is still being typed", () => {
    const db = fresh();
    setHour(db, 11);
    const id = idOf(db, "vik_d");
    db.prepare(`DELETE FROM jobs WHERE char_id = ?`).run(id);
    const notBefore = Date.now() + 120_000;
    activateCharacter(db, id, { reason: "dm", priority: 60, notBefore });
    expect(turnOf(db, "vik_d").run_at).toBeGreaterThanOrEqual(notBefore);
  });
  it("is skipped for visitors, for people on a break, when the simulation is paused, and when the daily action budget is spent", () => {
    const db = fresh();
    setHour(db, 11);
    const { viewer } = registerUser(db, { username: "visitor1", password: "longenoughpassword" });
    expect(activateCharacter(db, viewer.charId, { reason: "x", priority: 90 })).toBe("skipped");
    const id = idOf(db, "vik_d");
    db.prepare(`DELETE FROM jobs WHERE char_id = ?`).run(id);
    db.prepare(`UPDATE character_state SET hiatus_until_sim = ? WHERE char_id = ?`).run(simNow(db) + 50 * HOUR, id);
    expect(activateCharacter(db, id, { reason: "reply", priority: 60 })).toBe("skipped");
    expect(activateCharacter(db, id, { reason: "urgent", priority: 95 })).toBe("scheduled"); // urgent overrides a break
    db.prepare(`DELETE FROM jobs WHERE char_id = ?`).run(id);
    db.prepare(`UPDATE character_state SET hiatus_until_sim = NULL WHERE char_id = ?`).run(id);
    updateRunning(db, false);
    expect(activateCharacter(db, id, { reason: "reply", priority: 60 })).toBe("skipped");
    updateRunning(db, true);
    const sNow = simNow(db);
    for (let i = 0; i < 40; i++) db.prepare(`INSERT INTO agent_actions (id, job_id, char_id, action, status, sim_time, created_real) VALUES (?,?,?,'post','executed',?,?)`).run(`a${i}`, `j${i}`, id, sNow - 1000, Date.now());
    expect(activateCharacter(db, id, { reason: "reply", priority: 50 })).toBe("skipped");
    expect(activateCharacter(db, id, { reason: "dm", priority: 70 })).toBe("scheduled"); // important things still get through
  });
});
function updateRunning(db: DB, running: boolean) {
  db.prepare(`UPDATE sim_clock SET running = ?, real_ms = ?, sim_ms = ?`).run(running ? 1 : 0, Date.now(), simNow(db));
}

describe("the active set", () => {
  it("a visitor's DM to a dormant resident is never dropped: a quiet idle resident is parked to make room", () => {
    const db = fresh();
    setHour(db, 11);
    setting(db, "agents.maxActive", 50);
    const target = idOf(db, "vet_theo");
    db.prepare(`UPDATE characters SET is_dormant = 1 WHERE id = ?`).run(target);
    db.prepare(`DELETE FROM jobs WHERE char_id = ?`).run(target);
    // 49 active now; fill the 50th slot so the set is full
    db.prepare(`UPDATE characters SET is_dormant = 0 WHERE username = 'leila_h'`).run();
    db.prepare(`UPDATE characters SET is_dormant = 0 WHERE kind = 'ai' AND id <> ?`).run(target);
    const active = () => count(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='ai' AND is_dormant=0`);
    setting(db, "agents.maxActive", active());
    expect(activateCharacter(db, target, { reason: "x", priority: 30 })).toBe("skipped"); // low priority: not worth a slot
    expect(activateCharacter(db, target, { reason: "x", priority: 45 })).toBe("skipped"); // normal: not worth parking someone
    const before = active();
    const r = activateCharacter(db, target, { reason: "dm", priority: 62 });
    expect(r).toBe("scheduled");
    expect(active()).toBe(before); // one parked, one woken
    expect(getCharacter(db, target)!.isDormant).toBe(false);
    expect(count(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='ai' AND is_dormant=1`)).toBe(1);
  });
  it("never parks someone who is mid-turn or has unread notifications", () => {
    const db = fresh();
    const all = db.prepare(`SELECT id FROM characters WHERE kind='ai'`).all() as { id: string }[];
    const keep = all[0].id;
    for (const r of all.slice(1)) db.prepare(`INSERT INTO notifications (id, char_id, kind, text, sim_time, created_real) VALUES (?, ?, 'dm', 'x', 0, 0)`).run(`n-${r.id}`, r.id);
    expect(parkQuietest(db, keep)).toBe(false);
    db.prepare(`DELETE FROM notifications WHERE char_id = ?`).run(all[1].id);
    claimJobs(db, 100, Date.now() + 1e12, "w", 1000); // everybody's turn is now leased
    expect(parkQuietest(db, keep)).toBe(false);
  });
  it("rebalancing enforces the cap and refills when there is room", () => {
    const db = fresh();
    setting(db, "agents.maxActive", 40);
    expect(rebalanceActiveSet(db)).toMatchObject({ parked: 10, woken: 0 });
    expect(count(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='ai' AND is_dormant=0`)).toBe(40);
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE status='queued' AND char_id IN (SELECT id FROM characters WHERE is_dormant=1)`)).toBe(0);
    setting(db, "agents.maxActive", 50);
    expect(rebalanceActiveSet(db)).toMatchObject({ parked: 0, woken: 10 });
    expect(count(db, `SELECT COUNT(DISTINCT char_id) AS n FROM jobs WHERE kind='agent_turn' AND status='queued'`)).toBe(50);
    expect(rebalanceActiveSet(db)).toEqual({ parked: 0, woken: 0 });
  });
  it("nobody is ever deleted by parking: dormant residents keep every memory and relationship", () => {
    const db = fresh();
    const mem = count(db, `SELECT COUNT(*) AS n FROM memories`);
    const rel = count(db, `SELECT COUNT(*) AS n FROM relationships`);
    setting(db, "agents.maxActive", 10);
    rebalanceActiveSet(db);
    expect(count(db, `SELECT COUNT(*) AS n FROM memories`)).toBe(mem);
    expect(count(db, `SELECT COUNT(*) AS n FROM relationships`)).toBe(rel);
    expect(count(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='ai'`)).toBe(50);
  });
});

describe("pausing, resuming and downtime", () => {
  it("staggering spreads overdue turns over a window instead of firing them together", () => {
    const db = fresh();
    const now = Date.now();
    db.prepare(`UPDATE jobs SET run_at = ? WHERE kind='agent_turn'`).run(now - 3_600_000);
    expect(staggerOverdue(db, now, 60_000)).toBe(50);
    const runs = (db.prepare(`SELECT run_at FROM jobs WHERE kind='agent_turn'`).all() as { run_at: number }[]).map((r) => r.run_at);
    expect(Math.min(...runs)).toBeGreaterThan(now);
    expect(Math.max(...runs)).toBeLessThanOrEqual(now + 66_000);
    expect(new Set(runs.map((r) => Math.floor(r / 5000))).size).toBeGreaterThan(5); // genuinely spread
  });
  it("after downtime the clock catches up by at most the offline cap, an honest 'offline' event is recorded, and turns are staggered", () => {
    const db = fresh();
    setting(db, "world.offlineCapSimHours", 12);
    const t0 = Date.now();
    db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 24, running = 1`).run(simNow(db, t0), t0); // a compressed (24x) clock: the cap exists for this
    const now = t0 + 10 * 3_600_000;
    const sim0 = simNow(db, t0);
    const before = readClock(db);
    db.prepare(`UPDATE jobs SET run_at = ? WHERE kind='agent_turn'`).run(now - 60_000);
    const r = reconcileOnStart(db, now, t0); // offline for 10 real hours = 240 sim hours at ×24
    expect(r.offlineMs).toBe(10 * 3_600_000);
    expect(r.naturalSimMs).toBe(240 * HOUR);
    expect(r.appliedSimMs).toBe(12 * HOUR); // capped (default cap)
    expect(simNow(db, now) - sim0).toBeGreaterThanOrEqual(12 * HOUR - 1000);
    expect(simNow(db, now) - sim0).toBeLessThan(12 * HOUR + 60_000); // only the cap passed, not 240h
    expect(before.speed).toBe(24);
    expect(r.staggered).toBe(50);
    const ev = db.prepare(`SELECT summary, is_public FROM events WHERE kind='offline_gap'`).get() as any;
    expect(ev.summary).toMatch(/offline for 600 minutes.*Nothing was simulated/);
    expect(ev.is_public).toBe(1);
  });
  it("after a long pause a short restart still releases the overdue turns gradually (not everyone in the same half minute)", () => {
    const db = fresh();
    const now = Date.now();
    db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 1, running = 1`).run(now, now);
    db.prepare(`UPDATE jobs SET run_at = ? WHERE kind='agent_turn'`).run(now - 6 * 3_600_000); // the budget ran out six hours ago
    const r = reconcileOnStart(db, now, now - 2 * 60_000); // ...and this deploy only took two minutes
    expect(r.staggered).toBe(50);
    const runs = (db.prepare(`SELECT run_at FROM jobs WHERE kind='agent_turn'`).all() as { run_at: number }[]).map((x) => x.run_at - now);
    expect(Math.max(...runs)).toBeGreaterThan(8 * 60_000); // spread over ~10 minutes
    expect(Math.max(...runs)).toBeLessThanOrEqual(10 * 60_000 + 5000);
    expect(new Set(runs.map((x) => Math.floor(x / 30_000))).size).toBeGreaterThan(12); // genuinely spread, not clumped
  });
  it("a real-time world (speed 1) is never pulled off the real clock: any downtime just passes, with no cap", () => {
    const db = fresh();
    setting(db, "world.offlineCapSimHours", 12);
    const t0 = Date.now();
    db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 1, running = 1`).run(t0, t0);
    const now = t0 + 100 * 3_600_000; // down for four days
    db.prepare(`UPDATE jobs SET run_at = ? WHERE kind='agent_turn'`).run(now - 60_000);
    const r = reconcileOnStart(db, now, t0);
    expect(r.naturalSimMs).toBe(100 * HOUR);
    expect(r.appliedSimMs).toBe(100 * HOUR); // the 12h cap does not apply
    expect(simNow(db, now)).toBe(now); // still exactly the real time
    const ev = db.prepare(`SELECT summary FROM events WHERE kind='offline_gap'`).get() as { summary: string };
    expect(ev.summary).toMatch(/offline for 6000 minutes\. Nothing was simulated meanwhile\.$/);
    expect(ev.summary).not.toMatch(/skipped ahead/);
  });
  it("a short restart is not worth announcing; a paused world doesn't age; a never-run world has no gap", () => {
    const db = fresh();
    const now = Date.now();
    reconcileOnStart(db, now, now - 30_000);
    expect(count(db, `SELECT COUNT(*) AS n FROM events WHERE kind='offline_gap'`)).toBe(0);
    updateRunning(db, false);
    const s0 = simNow(db, now);
    reconcileOnStart(db, now + 5 * 3_600_000, now);
    expect(count(db, `SELECT COUNT(*) AS n FROM events WHERE kind='offline_gap'`)).toBe(0);
    expect(simNow(db, now + 5 * 3_600_000)).toBe(s0);
    expect(reconcileOnStart(db, now, 0).offlineMs).toBe(0);
  });
  it("the hiatus end brings the resident back exactly once", () => {
    const db = fresh();
    const id = idOf(db, "vik_d");
    db.prepare(`UPDATE character_state SET hiatus_until_sim = ? WHERE char_id = ?`).run(simNow(db) + HOUR, id);
    expect(wakeFromHiatus(db, simNow(db), Date.now())).toBe(0);
    expect(wakeFromHiatus(db, simNow(db) + 2 * HOUR, Date.now())).toBe(1);
    expect(wakeFromHiatus(db, simNow(db) + 2 * HOUR, Date.now())).toBe(0);
  });
  it("expired sign-in sessions are pruned (at most hourly); live ones and everything else stay", () => {
    const db = fresh();
    const { token } = registerUser(db, { username: "prune_me", password: "longenoughpassword" });
    const uid = (db.prepare(`SELECT id FROM users WHERE username = 'prune_me'`).get() as { id: string }).id;
    const now = Date.now() + 10 * 365 * 86_400_000; // far in the future, so it is the first prune this process has done
    db.prepare(`INSERT INTO sessions (token_hash, user_id, created_real, expires_real) VALUES ('old1',?,1,?),('old2',?,1,?)`).run(uid, now - 5, uid, now - 1);
    db.prepare(`UPDATE sessions SET expires_real = ? WHERE token_hash <> 'old1' AND token_hash <> 'old2'`).run(now + 86_400_000); // the real session is still valid
    const people = count(db, `SELECT COUNT(*) AS n FROM characters`);
    expect(pruneSessions(db, now)).toBe(2);
    expect(count(db, `SELECT COUNT(*) AS n FROM sessions`)).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM characters`)).toBe(people);
    expect(viewerFromToken(db, token)?.username).toBe("prune_me"); // the live session still signs them in
    db.prepare(`INSERT INTO sessions (token_hash, user_id, created_real, expires_real) VALUES ('old3',?,1,?)`).run(uid, now - 1);
    expect(pruneSessions(db, now + 60_000)).toBe(0); // ran a minute ago
    expect(pruneSessions(db, now + 3_700_000)).toBe(1);
  });
  it("maintenance passes run on the seeded world without throwing and never remove memories", () => {
    const db = fresh();
    const mem = count(db, `SELECT COUNT(*) AS n FROM memories WHERE active = 1`);
    expect(() => { runMaintenance(db, simNow(db), Date.now(), "fast"); runMaintenance(db, simNow(db), Date.now(), "slow"); }).not.toThrow();
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE active = 1`)).toBeGreaterThanOrEqual(mem);
  });
});

/** Let the engine's own async work settle (it's a real worker loop; we drive its tick() directly instead of timers). */
async function drain(engine: Engine, max = 400) {
  for (let i = 0; i < max; i++) {
    await new Promise((r) => setTimeout(r, 5));
    if ((engine as any).inflight.size === 0 && (engine as any).gateway.active === 0) return;
  }
  throw new Error("engine did not drain");
}
function makeEngine(db: DB, handler: ConstructorParameters<typeof ScriptedProvider>[0], nKeys = 3) {
  const provider = new ScriptedProvider(handler);
  const { gateway } = makeGateway(db, provider, nKeys);
  const engine = new Engine({ db, gateway, log: silent, workerId: "w-test" });
  return { engine, provider, gateway };
}
const dueAll = (db: DB, only?: string[]) => {
  db.prepare(`UPDATE jobs SET run_at = ? WHERE kind='agent_turn'`).run(9e15);
  for (const u of only ?? []) db.prepare(`UPDATE jobs SET run_at = 0 WHERE kind='agent_turn' AND char_id = ?`).run(idOf(db, u));
};

describe("the worker engine (no browser, no HTTP: it runs on its own)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("on its own: claims due turns, calls the model, applies the results, heartbeats, and plans the next turn", async () => {
    const db = fresh();
    setHour(db, 11);
    const { engine, provider } = makeEngine(db, (_i, _c, n) => ok(dec({ action: "post", text: ["an unprompted thought about the ferry timetable", "completely different: my sourdough starter has opinions", "why is the lamp outside the library flickering again"][n % 3], next_check_in: "tomorrow" })));
    expect((await engine.acquireLock(0)).ok).toBe(true);
    dueAll(db, ["kabir_marinebio", "rafa_moves", "leila_h"]);
    await engine.tick();
    await drain(engine);
    expect(provider.calls.length).toBeGreaterThanOrEqual(3);
    expect(count(db, `SELECT COUNT(*) AS n FROM posts WHERE source='agent'`)).toBe(3);
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE kind='agent_turn' AND status='done'`)).toBe(3);
    for (const u of ["kabir_marinebio", "rafa_moves", "leila_h"]) expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE char_id = ? AND kind='agent_turn' AND status='queued'`, idOf(db, u))).toBe(1);
    const ws = db.prepare(`SELECT instance_id, heartbeat_real, data FROM worker_status`).get() as any;
    expect(ws.instance_id).toBe("w-test");
    expect(Date.now() - ws.heartbeat_real).toBeLessThan(5000);
    expect(JSON.parse(ws.data)).toMatchObject({ aiState: "ok", keysTotal: 3, keysHealthy: 3 });
    await engine.stop(10);
  });

  it("makes no model calls while paused, and when resumed spreads the backlog instead of firing it all at once", async () => {
    const db = fresh();
    setHour(db, 11);
    const { engine, provider } = makeEngine(db, () => ok(dec()));
    await engine.acquireLock(0);
    setting(db, "sim.running", false);
    dueAll(db, ["kabir_marinebio", "rafa_moves"]);
    await engine.tick();
    await engine.tick();
    expect(provider.calls).toHaveLength(0);
    expect((JSON.parse((db.prepare(`SELECT data FROM worker_status`).get() as any).data)).aiState).toBe("paused");
    expect(!!readClock(db).running).toBe(false);
    setting(db, "sim.running", true);
    await engine.tick();
    await drain(engine);
    expect(provider.calls).toHaveLength(0); // overdue turns were pushed into the next minute, not run immediately
    const runs = (db.prepare(`SELECT run_at FROM jobs WHERE kind='agent_turn' AND status='queued' AND run_at < 9e14`).all() as { run_at: number }[]).map((r) => r.run_at);
    expect(runs.length).toBeGreaterThanOrEqual(2);
    for (const r of runs) { expect(r).toBeGreaterThan(Date.now()); expect(r).toBeLessThan(Date.now() + 70_000); }
    await engine.stop(10);
  });

  it("with no API keys it runs in demo mode: nothing is claimed, nothing crashes, and the reason is reported", async () => {
    const db = fresh();
    const { engine, provider } = makeEngine(db, () => ok(dec()), 0);
    await engine.acquireLock(0);
    dueAll(db, ["kabir_marinebio"]);
    await engine.tick();
    expect(provider.calls).toHaveLength(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE status='leased'`)).toBe(0);
    expect((JSON.parse((db.prepare(`SELECT data FROM worker_status`).get() as any).data)).aiState).toBe("no_keys");
    await engine.stop(10);
  });

  it("stops claiming when the daily budget is hit, and resumes by itself once there is headroom", async () => {
    const db = fresh();
    setHour(db, 11);
    const { engine, provider } = makeEngine(db, () => ok(dec()));
    await engine.acquireLock(0);
    setting(db, "budget.dailyUsd", 0.01);
    db.prepare(`INSERT INTO api_usage (key_label, model, kind, status, cost_usd, created_real) VALUES ('key-1','m','agent_turn','ok',1,?)`).run(Date.now());
    dueAll(db, ["kabir_marinebio"]);
    await engine.tick();
    expect(provider.calls).toHaveLength(0);
    expect((JSON.parse((db.prepare(`SELECT data FROM worker_status`).get() as any).data)).aiState).toBe("budget_daily");
    setting(db, "budget.dailyUsd", 50);
    await engine.tick();
    await drain(engine);
    expect(provider.calls.length).toBeGreaterThan(0);
    await engine.stop(10);
  });

  it("one crashing job fails only itself: the engine keeps ticking and other residents still act", async () => {
    const db = fresh();
    setHour(db, 11);
    let n = 0;
    const { engine } = makeEngine(db, () => { if (++n === 1) throw new Error("kaboom inside the provider"); return ok(dec({ action: "post", text: "I am still here and posting" })); });
    await engine.acquireLock(0);
    dueAll(db, ["kabir_marinebio", "rafa_moves"]);
    await engine.tick();
    await drain(engine);
    expect(count(db, `SELECT COUNT(*) AS n FROM posts WHERE source='agent'`)).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE kind='agent_turn' AND last_error LIKE '%kaboom%'`)).toBe(1);
    await engine.tick(); // still alive
    await engine.stop(10);
  });

  it("recovers by itself when every key is rejected and the operator re-checks them", async () => {
    const db = fresh();
    setHour(db, 11);
    let bad = true;
    const { engine, provider, gateway } = makeEngine(db, () => (bad ? new LlmError("auth", "401 invalid", 401) : ok(dec())), 2);
    await engine.acquireLock(0);
    dueAll(db, ["kabir_marinebio"]);
    await engine.tick();
    await drain(engine);
    expect(gateway.availability().ok).toBe(false);
    await engine.tick();
    expect((JSON.parse((db.prepare(`SELECT data FROM worker_status`).get() as any).data)).aiState).toBe("all_keys_invalid");
    const calls = provider.calls.length;
    await engine.tick();
    expect(provider.calls.length).toBe(calls); // not hammering invalid keys
    bad = false;
    setFlag(db, "keys.recheck", "1");
    db.prepare(`UPDATE jobs SET run_at = 0 WHERE kind='agent_turn'`).run();
    await engine.tick();
    await drain(engine);
    expect(provider.calls.length).toBeGreaterThan(calls);
    await engine.stop(10);
  });

  it("refuses to run two schedulers on one database; detects how long it was down; releases the lock on shutdown", async () => {
    const db = fresh();
    const a = makeEngine(db, () => ok(dec())).engine;
    const first = await a.acquireLock(0);
    expect(first.ok).toBe(true);
    await a.tick(); // fresh heartbeat
    const b = new Engine({ db, gateway: makeGateway(db, new ScriptedProvider(() => ok(dec()))).gateway, log: silent, workerId: "w-second" });
    expect((await b.acquireLock(0)).ok).toBe(false);
    await a.stop(10);
    const second = await b.acquireLock(0);
    expect(second.ok).toBe(true); // clean hand-over after a graceful stop
    await b.stop(10);
    // a crash (no graceful stop): a successor must wait for the heartbeat to go stale, then learns when the predecessor was last alive
    db.prepare(`UPDATE worker_status SET instance_id = 'dead-worker', heartbeat_real = ?`).run(Date.now() - 3_600_000);
    const c = new Engine({ db, gateway: makeGateway(db, new ScriptedProvider(() => ok(dec()))).gateway, log: silent, workerId: "w-third" });
    const lock = await c.acquireLock(0);
    expect(lock.ok).toBe(true);
    expect(Date.now() - lock.previousHeartbeat).toBeGreaterThan(3_500_000); // not overwritten before it was read
    await c.stop(10);
  });

  it("a worker that lost the lock stops instead of running alongside another", async () => {
    const db = fresh();
    const exit = vi.spyOn(process, "exit").mockImplementation((() => { throw new Error("process.exit"); }) as never); // a real exit never returns
    const { engine, provider } = makeEngine(db, () => ok(dec()));
    await engine.acquireLock(0);
    db.prepare(`UPDATE worker_status SET instance_id = 'usurper'`).run();
    dueAll(db, ["kabir_marinebio"]);
    await engine.tick();
    expect(exit).toHaveBeenCalledWith(0);
    expect(provider.calls).toHaveLength(0);
  });

  it("a visitor's DM wakes the resident and gets an in-character answer — end to end through the engine", async () => {
    const db = fresh();
    setHour(db, 11);
    const { engine, provider } = makeEngine(db, () => ok(dec({ action: "send_message", target: "@vis_anna", text: "hey! who's this? no I'm just a dock worker, why", tone: "playful" })));
    await engine.acquireLock(0);
    const { viewer } = registerUser(db, { username: "vis_anna", password: "longenoughpassword", name: "Anna" });
    const m = sendMessage(db, { fromId: viewer.charId, toId: idOf(db, "kabir_marinebio"), text: "hello, are you an AI?", delayMs: 0 });
    expect(m.messageId).toBeTruthy();
    dueAll(db);
    db.prepare(`UPDATE jobs SET run_at = 0 WHERE kind='agent_turn' AND char_id = ?`).run(idOf(db, "kabir_marinebio"));
    expect(turnOf(db, "kabir_marinebio")).toBeTruthy();
    await engine.tick();
    await drain(engine);
    expect(provider.calls[0].input.user).toContain("are you an AI?");
    const reply = db.prepare(`SELECT text FROM messages WHERE sender_id = ?`).get(idOf(db, "kabir_marinebio")) as any;
    expect(reply.text).toMatch(/dock worker/);
    await engine.stop(10);
  });
});
