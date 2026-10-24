import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db";
import { registerGuest, registerUser } from "@/server/auth";
import { AiUnavailableError } from "@/server/llm/gateway";
import { PERSON_PRIORITY, budgetCaps } from "@/server/llm/budget";
import { Engine } from "@/server/sim/engine";
import { activateCharacter, claimJobs, personLoadStretch } from "@/server/sim/scheduler";
import { allowedPerDayFor, monthlyPace, resetPaceCacheForTests } from "@/server/sim/pace";
import { simNow } from "@/server/clock";
import { setFlag } from "@/server/settings";
import { availabilityAt, getCharacter } from "@/server/world/characters";
import { presenceLine } from "@/server/world/presence";
import { createPost, sendMessage } from "@/server/world/social";
import { getConversation } from "@/server/queries/messages";
import { SETTING_DEFS } from "@/server/config";
import { logger } from "@/server/util/log";
import { setRng } from "@/server/util/rng";
import { ScriptedProvider, count, dec, idOf, makeGateway, memDb, ok, seededDb, setting } from "./helpers";

const silent = { debug() {}, info() {}, warn() {}, error() {}, child() { return silent; } } as unknown as ReturnType<typeof logger>;
const req = (priority: number, user = "u") => ({ input: { system: [{ text: "s" }], user }, priority, meta: { kind: "agent_turn" } });
const spend = (db: DB, usd: number) => db.prepare(`INSERT INTO api_usage (key_label, model, kind, status, cost_usd, created_real) VALUES ('key-1','m','agent_turn','ok',?,?)`).run(usd, Date.now());
const forget = (g: unknown) => { (g as { budgetCache: unknown }).budgetCache = null; }; // the gateway caches usage for a few seconds

describe("the reserve: the month's budget has two edges", () => {
  it("is 10% by default, in the operator's settings, and never more than half", () => {
    const def = SETTING_DEFS.find((d) => d.key === "budget.reservePct")!;
    expect(def).toMatchObject({ default: 10, min: 0, max: 50, group: "budget" });
    expect(budgetCaps({ "budget.monthlyUsd": 30, "budget.reservePct": 10 })).toEqual({ monthly: 30, autonomous: 27 });
    expect(budgetCaps({ "budget.monthlyUsd": 30, "budget.reservePct": 0 })).toEqual({ monthly: 30, autonomous: 30 });
    expect(budgetCaps({ "budget.monthlyUsd": 30, "budget.reservePct": 90 }).autonomous).toBe(15); // clamped to half
    expect(budgetCaps({ "budget.monthlyUsd": 30, "budget.reservePct": -5 }).autonomous).toBe(30);
  });

  it("the residents' own activity stops at the budget minus the reserve; work a person is waiting on only at the whole budget", () => {
    const db = memDb();
    const { gateway } = makeGateway(db, new ScriptedProvider(() => ok("x")), 2);
    setting(db, "budget.monthlyUsd", 10);
    setting(db, "budget.reservePct", 10);
    spend(db, 8.9);
    expect(gateway.availability()).toEqual({ ok: true });
    spend(db, 0.2); // 9.1 of 10: past the residents' share
    forget(gateway);
    expect(gateway.availability()).toMatchObject({ ok: false, reason: "budget_monthly", message: expect.stringMatching(/own activity is paused/) });
    expect(gateway.availability(PERSON_PRIORITY - 1)).toMatchObject({ ok: false });
    expect(gateway.availability(PERSON_PRIORITY)).toEqual({ ok: true });
    expect(gateway.availability(95)).toEqual({ ok: true });
    spend(db, 0.95); // 10.05 of 10: the whole budget is gone, for everybody
    forget(gateway);
    expect(gateway.availability(PERSON_PRIORITY)).toMatchObject({ ok: false, reason: "budget_monthly", message: expect.stringMatching(/Monthly budget reached/) });
    expect(gateway.availability()).toMatchObject({ ok: false, reason: "budget_monthly" });
  });

  it("with no reserve (0) there is a single edge, as before", () => {
    const db = memDb();
    const { gateway } = makeGateway(db, new ScriptedProvider(() => ok("x")), 2);
    setting(db, "budget.monthlyUsd", 10);
    setting(db, "budget.reservePct", 0);
    spend(db, 9.5);
    expect(gateway.availability()).toEqual({ ok: true });
    expect(gateway.availability(PERSON_PRIORITY)).toEqual({ ok: true });
    spend(db, 0.6);
    forget(gateway);
    expect(gateway.availability()).toMatchObject({ ok: false });
    expect(gateway.availability(PERSON_PRIORITY)).toMatchObject({ ok: false });
  });

  it("a request is judged by its own priority: the residents' is refused in the reserve, a person's is answered", async () => {
    const db = memDb();
    const provider = new ScriptedProvider((i) => ok(i.user));
    const { gateway } = makeGateway(db, provider, 2);
    setting(db, "budget.monthlyUsd", 10);
    setting(db, "budget.reservePct", 10);
    spend(db, 9.4);
    await expect(gateway.request(req(20))).rejects.toBeInstanceOf(AiUnavailableError);
    await expect(gateway.request(req(55))).rejects.toBeInstanceOf(AiUnavailableError);
    expect(provider.calls).toHaveLength(0);
    expect((await gateway.request(req(62, "a visitor wrote to me"))).text).toBe("a visitor wrote to me");
    expect(provider.calls).toHaveLength(1);
    spend(db, 1);
    forget(gateway);
    await expect(gateway.request(req(62))).rejects.toBeInstanceOf(AiUnavailableError); // the hard stop is for everyone
  });

  it("when the residents' share runs out while work is queued, theirs is refused and a person's still runs", async () => {
    const db = memDb();
    let release: () => void = () => {};
    const held = new Promise<void>((r) => { release = r; });
    const provider = new ScriptedProvider(async (i) => { if (i.user === "first") await held; return ok(i.user); });
    const { gateway } = makeGateway(db, provider, 1, { perKey: 1 });
    setting(db, "llm.maxConcurrency", 1);
    setting(db, "budget.monthlyUsd", 10);
    setting(db, "budget.reservePct", 10);
    const first = gateway.request(req(20, "first"));
    const autonomous = gateway.request(req(20, "own-life"));
    const person = gateway.request(req(70, "person"));
    const refused = expect(autonomous).rejects.toBeInstanceOf(AiUnavailableError);
    spend(db, 9.5); // crosses the residents' edge while they wait
    forget(gateway);
    release();
    await first;
    await refused;
    expect((await person).text).toBe("person");
    expect(provider.calls.map((c) => c.input.user)).toEqual(["first", "person"]);
  });
});

describe("the worker keeps answering people once only the reserve is left", () => {
  beforeEach(() => resetPaceCacheForTests());
  afterEach(() => vi.restoreAllMocks());

  const fresh = () => { const db = seededDb(); setRng({ next: () => 0.5 }); db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 1, running = 1`).run(Date.UTC(2026, 9, 27, 11), Date.now()); return db; };
  async function drain(engine: Engine, max = 400) {
    for (let i = 0; i < max; i++) {
      await new Promise((r) => setTimeout(r, 5));
      if ((engine as any).inflight.size === 0 && (engine as any).gateway.active === 0) return;
    }
    throw new Error("engine did not drain");
  }
  const dueOnly = (db: DB, mine: Record<string, number>) => {
    db.prepare(`UPDATE jobs SET run_at = 9e15 WHERE kind='agent_turn'`).run();
    for (const [u, priority] of Object.entries(mine)) db.prepare(`UPDATE jobs SET run_at = 0, priority = ? WHERE kind='agent_turn' AND char_id = ?`).run(priority, idOf(db, u));
  };

  it("claimJobs can be told to take only person-driven work", () => {
    const db = fresh();
    dueOnly(db, { kabir_marinebio: 20, leila_h: 62, rafa_moves: 90 });
    const got = claimJobs(db, 10, Date.now(), "w", 60_000, undefined, PERSON_PRIORITY);
    expect(got.map((j) => j.charId).sort()).toEqual([idOf(db, "leila_h"), idOf(db, "rafa_moves")].sort());
    expect(claimJobs(db, 10, Date.now(), "w2", 60_000, undefined, PERSON_PRIORITY)).toEqual([]);
    expect(claimJobs(db, 10, Date.now(), "w3", 60_000).map((j) => j.charId)).toEqual([idOf(db, "kabir_marinebio")]); // the ordinary claim still sees the rest
  });

  it("past the residents' share only a message-sized job runs; past the whole budget nothing does", async () => {
    const db = fresh();
    setting(db, "budget.monthlyUsd", 10);
    setting(db, "budget.reservePct", 10);
    spend(db, 9.5);
    const provider = new ScriptedProvider(() => ok(dec()));
    const { gateway } = makeGateway(db, provider, 3);
    const engine = new Engine({ db, gateway, log: silent, workerId: "w-reserve" });
    await engine.acquireLock(0);
    dueOnly(db, { kabir_marinebio: 20, leila_h: 62 });
    forget(gateway);
    await engine.tick();
    await drain(engine);
    expect(provider.calls).toHaveLength(1); // leila's, and only hers
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE char_id = ? AND kind='agent_turn' AND status='done'`, idOf(db, "leila_h"))).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE char_id = ? AND kind='agent_turn' AND status='queued' AND run_at = 0`, idOf(db, "kabir_marinebio"))).toBe(1); // still waiting, not failed
    expect((engine as any).aiState).toBe("budget_monthly");

    spend(db, 1); // the whole month is spent
    forget(gateway);
    dueOnly(db, { kabir_marinebio: 20, rafa_moves: 90 });
    await engine.tick();
    await drain(engine);
    expect(provider.calls).toHaveLength(1);
    await engine.stop(10);
  });

  it("the residents pace themselves against the budget minus the reserve", () => {
    const db = seededDb();
    setting(db, "budget.monthlyUsd", 30);
    setting(db, "budget.reservePct", 10);
    const now = Date.UTC(2026, 9, 10, 12);
    const withReserve = monthlyPace(db, now, { step: false }).allowedPerDayUsd;
    expect(withReserve).toBeCloseTo(allowedPerDayFor(27, 0, now), 6);
    resetPaceCacheForTests();
    setting(db, "budget.reservePct", 0);
    expect(monthlyPace(db, now, { step: false }).allowedPerDayUsd).toBeCloseTo(allowedPerDayFor(30, 0, now), 6);
    expect(withReserve).toBeLessThan(allowedPerDayFor(30, 0, now));
  });
});

describe("a person is answered as a person, even by a stranger", () => {
  const fresh = () => { const db = seededDb(); setRng({ next: () => 0.5 }); db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 1, running = 1`).run(Date.UTC(2026, 9, 27, 11), Date.now()); return db; };
  const openTurn = (db: DB, u: string) => db.prepare(`SELECT priority, reason FROM jobs WHERE char_id = ? AND kind='agent_turn' AND status IN ('queued','leased')`).get(idOf(db, u)) as { priority: number; reason: string };
  const postOf = (db: DB, u: string) => (db.prepare(`SELECT id FROM posts WHERE author_id = ? AND kind = 'post' ORDER BY seq LIMIT 1`).get(idOf(db, u)) as { id: string }).id;

  it("a visitor's reply, mention and message all land at person priority, a guest's included, though they have never met", () => {
    const db = fresh();
    const visitors = [registerUser(db, { username: "stranger_visitor", password: "longenoughpassword" }).viewer, registerGuest(db).viewer];
    for (const [i, v] of visitors.entries()) {
      const [reply, mention, dm] = [["daxattack", "mhale_ledger", "kabir_marinebio"], ["priya_r", "roz_codes", "rafa_moves"]][i];
      db.prepare(`UPDATE jobs SET priority = 20 WHERE kind = 'agent_turn'`).run();
      createPost(db, { authorId: v.charId, text: "replying to you, nice to meet you", parentId: postOf(db, reply), source: "user" });
      expect(openTurn(db, reply).priority, `reply to ${reply}`).toBeGreaterThanOrEqual(PERSON_PRIORITY);
      createPost(db, { authorId: v.charId, text: `hey @${mention} have a look at this`, source: "user" });
      expect(openTurn(db, mention).priority, `mention of ${mention}`).toBeGreaterThanOrEqual(PERSON_PRIORITY);
      sendMessage(db, { fromId: v.charId, toId: idOf(db, dm), text: "hello there", delayMs: 0 });
      expect(openTurn(db, dm).priority, `message to ${dm}`).toBeGreaterThanOrEqual(PERSON_PRIORITY);
    }
  });

  it("a resident replying to a resident they barely know is NOT lifted: only people are", () => {
    const db = fresh();
    db.prepare(`UPDATE jobs SET priority = 20 WHERE kind = 'agent_turn'`).run();
    const pair = db.prepare(
      `SELECT a.id AS a, b.id AS b, b.username AS bu FROM characters a, characters b
        WHERE a.kind='ai' AND b.kind='ai' AND a.id <> b.id
          AND NOT EXISTS (SELECT 1 FROM relationships r WHERE r.char_id = b.id AND r.other_id = a.id)
          AND EXISTS (SELECT 1 FROM posts p WHERE p.author_id = b.id AND p.kind = 'post') LIMIT 1`
    ).get() as { a: string; b: string; bu: string };
    expect(pair, "the seeded world has two residents who don't know each other, one of whom has posted").toBeTruthy();
    createPost(db, { authorId: pair.a, text: "a reply from someone who barely knows you", parentId: postOf(db, pair.bu), source: "agent" });
    expect(openTurn(db, pair.bu).priority).toBeLessThan(PERSON_PRIORITY);
  });
});

describe("a busy town takes a little longer to answer, and nobody is ever refused", () => {
  const clockAt = (db: DB, hour: number) => db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 1, running = 1`).run(Date.UTC(2026, 9, 27, hour), Date.now());
  const fresh = () => { const db = seededDb(); setRng({ next: () => 0.5 }); clockAt(db, 15); return db; };
  const loadUp = (db: DB, n: number) => db.prepare(`UPDATE jobs SET priority = 20 WHERE kind='agent_turn'`).run() && db.prepare(`UPDATE jobs SET priority = 70 WHERE id IN (SELECT id FROM jobs WHERE kind='agent_turn' ORDER BY id LIMIT ?)`).run(n);

  it("is 1 (no slowing) until about a dozen residents are answering people at once, then grows, and never passes 5", () => {
    const db = fresh();
    expect(personLoadStretch(db)).toBe(1);
    loadUp(db, 12);
    expect(personLoadStretch(db)).toBe(1);
    loadUp(db, 24);
    expect(personLoadStretch(db)).toBeCloseTo(2, 5);
    loadUp(db, 50);
    expect(personLoadStretch(db)).toBeGreaterThan(3.5);
    expect(personLoadStretch(db)).toBeLessThanOrEqual(5);
  });

  it("also grows when the month's budget is running short (the pace controller), by at most double", () => {
    const db = fresh();
    setFlag(db, "pace.factor", "1");
    expect(personLoadStretch(db)).toBe(1);
    setFlag(db, "pace.factor", "4");
    expect(personLoadStretch(db)).toBeCloseTo(2, 5);
    setFlag(db, "pace.factor", "6");
    expect(personLoadStretch(db)).toBeLessThanOrEqual(2);
    loadUp(db, 50);
    expect(personLoadStretch(db)).toBe(5); // both together are still capped
  });

  it("a person waiting on a free resident is answered later when the town is busy than when it is quiet, and in both cases is answered", () => {
    const delay = (busy: boolean) => {
      const db = fresh();
      const free = (db.prepare(`SELECT id, username FROM characters WHERE kind='ai'`).all() as { id: string; username: string }[]).find((c) => availabilityAt(getCharacter(db, c.id)!, simNow(db)) === "free")!;
      db.prepare(`DELETE FROM jobs WHERE char_id = ?`).run(free.id);
      if (busy) loadUp(db, 50);
      const t0 = Date.now();
      expect(activateCharacter(db, free.id, { reason: "a visitor wrote to you", priority: 62, now: t0 })).toBe("scheduled");
      return (db.prepare(`SELECT run_at FROM jobs WHERE char_id = ? AND kind='agent_turn'`).get(free.id) as { run_at: number }).run_at - t0;
    };
    const quiet = delay(false);
    const busy = delay(true);
    expect(quiet).toBeGreaterThan(0);
    expect(busy).toBeGreaterThan(quiet * 2.5);
    expect(busy).toBeLessThan(quiet * 5.5);
    expect(busy).toBeLessThan(2 * 3_600_000); // a busy town, not a closed one
  });

  it("the residents' own turns are not slowed by it (only the answers to people are)", () => {
    const delay = (busy: boolean) => {
      const db = fresh();
      const free = (db.prepare(`SELECT id FROM characters WHERE kind='ai'`).all() as { id: string }[]).find((c) => availabilityAt(getCharacter(db, c.id)!, simNow(db)) === "free")!;
      db.prepare(`DELETE FROM jobs WHERE char_id = ?`).run(free.id);
      if (busy) loadUp(db, 50);
      const t0 = Date.now();
      activateCharacter(db, free.id, { reason: "own", priority: 46, now: t0 });
      return (db.prepare(`SELECT run_at FROM jobs WHERE char_id = ? AND kind='agent_turn'`).get(free.id) as { run_at: number } | undefined)?.run_at ?? 0;
    };
    const a = delay(false);
    const b = delay(true);
    expect(Math.abs(a - b)).toBeLessThan(60_000);
  });
});

describe("where a resident is right now", () => {
  const dax = () => getCharacter(seededDb(), idOf(seededDb(), "daxattack"))!;
  const at = (h: number, m = 0) => Date.UTC(2026, 9, 27, h, m); // a Tuesday

  it("says asleep, and when they usually get up", () => {
    expect(presenceLine(dax(), at(3))).toBe("Asleep right now. Usually up around 06:30 UTC.");
  });
  it("says at work, until when, and that a reply can take a while", () => {
    expect(presenceLine(dax(), at(10))).toBe("At work until about 20:00 UTC, so a reply can take a while.");
  });
  it("otherwise just says they're around", () => {
    expect(presenceLine(dax(), at(21))).toBe("Around right now.");
    expect(presenceLine(dax(), at(12, 30))).toBe("Around right now."); // lunch
  });
  it("a conversation with a resident carries it; one with a visitor does not", () => {
    const db = seededDb();
    const a = registerUser(db, { username: "presence_a", password: "longenoughpassword" }).viewer;
    const b = registerUser(db, { username: "presence_b", password: "longenoughpassword" }).viewer;
    const toResident = sendMessage(db, { fromId: a.charId, toId: idOf(db, "daxattack"), text: "hi", delayMs: 0 });
    const toVisitor = sendMessage(db, { fromId: a.charId, toId: b.charId, text: "hi", delayMs: 0 });
    expect(getConversation(db, toResident.conversationId, a.charId, { markAsRead: false })!.presence).toMatch(/^(Asleep|At |Away|Around)/); // the town adds "At <place> right now." and "At home right now."
    expect(getConversation(db, toVisitor.conversationId, a.charId, { markAsRead: false })!.presence).toBe("");
  });
});
