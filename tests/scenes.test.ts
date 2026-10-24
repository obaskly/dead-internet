import { beforeEach, describe, expect, it } from "vitest";
import type { DB } from "@/server/db";
import { DAY, HOUR, MIN } from "@/server/clock";
import { registerUser } from "@/server/auth";
import { SCENE_RULES, checkScene, runScene, sceneBrief, sheet } from "@/server/agents/scene";
import { SceneSchema, type SceneOutput } from "@/server/agents/schema";
import { setFlag } from "@/server/settings";
import { claimJobs, type Job } from "@/server/sim/scheduler";
import { logger } from "@/server/util/log";
import { listAiCharacters } from "@/server/world/characters";
import { getRel, applyDelta, touchInteraction } from "@/server/world/relationships";
import { getPublicStatus, getStatus } from "@/server/queries/world";
import type { Character } from "@/server/world/types";
import { ensureHomes } from "@/server/town/homes";
import { resolvePlans, PLAN_PLACES, checkSlot } from "@/server/town/plans";
import { SCENE_BUBBLE_MS, enqueueScenes, loadScene, mysteryProne, sceneBubbles, sceneProblem, sceneStats } from "@/server/town/scenes";
import { seeded } from "@/server/town/layout";
import { attendance } from "@/server/town/stints";
import { clearTownContext, townContext } from "@/server/town/whereabouts";
import { getTownView } from "@/server/town/state";
import { setRng } from "@/server/util/rng";
import { createPost } from "@/server/world/social";
import { ScriptedProvider, blankDb, count, makeGateway, ok, setting } from "./helpers";

const log = logger("test");

/** the words a resident must never be handed about how their world is made, or about the town's strange parts */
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

function befriend(db: DB, a: Character, b: Character, t = NOW) {
  touchInteraction(db, a.id, b.id, t, 3);
  applyDelta(db, a.id, b.id, { affection: 0.2, trust: 0.1 }, t, "test");
  applyDelta(db, b.id, a.id, { affection: 0.2, trust: 0.1 }, t, "test");
}

/** warm enough for a run-in to earn a scene */
function warm(db: DB, a: Character, b: Character) {
  befriend(db, a, b);
  db.prepare(`UPDATE relationships SET familiarity = 0.6, affection = 0.4, tension = 0 WHERE (char_id = ? AND other_id = ?) OR (char_id = ? AND other_id = ?)`).run(a.id, b.id, b.id, a.id);
}

interface Meeting {
  a: Character;
  b: Character;
  place: string;
  start: number;
}

function findMeeting(db: DB, skip = 0): Meeting {
  const people = all(db).slice(0, 16);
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
            const start = Math.floor(NOW / DAY) * DAY + d * DAY + h * HOUR;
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

function insertPlan(db: DB, o: { id: string; a: string; b: string; place: string; start: number; status: string }) {
  db.prepare(`INSERT INTO plans (id, proposer_id, invitee_id, place, start_sim, status, created_sim, created_real) VALUES (?,?,?,?,?,?,?,?)`).run(o.id, o.a, o.b, o.place, o.start, o.status, NOW, Date.now());
}

/** a plan id whose seeded rolls have both of them turn up on time */
function onTimeId(a: string, b: string, flake: number): string {
  for (let i = 0; i < 20_000; i++) {
    const id = `pln_s${i.toString(36)}`;
    const ta = attendance(id, a, flake);
    const tb = attendance(id, b, flake);
    if (ta.goes && tb.goes && Math.round(ta.lateMs / MIN) === 0 && Math.round(tb.lateMs / MIN) === 0) return id;
  }
  throw new Error("no plan id gives that mix");
}

/** a kept plan, resolved on the map: returns the meeting and the plan id, with the clock at start + 40 min */
function keptPlan(skip = 0): { db: DB; m: Meeting; id: string; now: number } {
  const db = world();
  const m = findMeeting(db, skip);
  befriend(db, m.a, m.b);
  setting(db, "town.flakeChance", 0.5);
  clearTownContext();
  const id = onTimeId(m.a.id, m.b.id, 0.5);
  insertPlan(db, { id, a: m.a.id, b: m.b.id, place: m.place, start: m.start, status: "confirmed" });
  const now = m.start + 40 * MIN;
  setClock(db, now);
  clearTownContext();
  resolvePlans(db, now, Date.now(), { every: 0 });
  return { db, m, id, now };
}

/** an encounter row whose seeded roll lets it through (the share of run-ins that get a scene is a roll on the id) */
function insertEncounter(db: DB, a: Character, b: Character, place: string, simTime: number, kind = "regular", pass = true): string {
  for (let i = 0; i < 5000; i++) {
    const id = `enc_s${i.toString(36)}`;
    if ((seeded(`scene-roll:${id}`)() < 0.35) !== pass) continue;
    if (count(db, `SELECT COUNT(*) AS n FROM encounters WHERE id = ?`, id)) continue;
    const [x, y] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
    db.prepare(`INSERT INTO encounters (id, a_id, b_id, place, kind, sim_time, bucket, beat, created_real) VALUES (?,?,?,?,?,?,?,?,?)`).run(id, x, y, place, kind, simTime, Math.floor(simTime / HOUR), "they ended up at the same table", Date.now());
    return id;
  }
  throw new Error("no encounter id");
}

const good = (over: Partial<SceneOutput> = {}): string =>
  JSON.stringify({
    lines: [
      { who: "a", text: "you're early, the kettle's barely on" },
      { who: "b", text: "I walked, didn't trust the bus" },
      { who: "a", text: "still raining on your side of town?" },
      { who: "b", text: "just drizzle. how's the new shift treating you" },
      { who: "a", text: "slow. I keep eating the same sandwich" },
    ],
    a_takeaway: "You laughed about the sandwich and she said she'd walked in the drizzle.",
    b_takeaway: "You told them you walked over, and they teased you about the bus.",
    closeness: 1,
    a_learned: "Takes the long way round on foot",
    b_learned: "",
    small_talk: [0, 2],
    ...over,
  });

async function run(db: DB, text: string): Promise<{ provider: ScriptedProvider; id: string }> {
  const provider = new ScriptedProvider(() => ok(text));
  const { gateway } = makeGateway(db, provider, 3);
  const job = nextSceneJob(db);
  await runScene({ db, gateway, log }, job);
  return { provider, id: String(job.payload.sceneId) };
}

function nextSceneJob(db: DB): Job {
  const job = claimJobs(db, 200, Date.now() + 120_000, "t", 60_000).find((j) => j.kind === "scene");
  if (!job) throw new Error("no scene job");
  return job;
}

describe("which meetings earn a scene", () => {
  it("a kept plan is queued once, with one job", () => {
    const { db, m, id, now } = keptPlan();
    expect(count(db, `SELECT COUNT(*) AS n FROM plans WHERE id = ? AND status IN ('kept','late')`, id)).toBe(1);
    expect(enqueueScenes(db, now, Date.now())).toBe(1);
    const row = db.prepare(`SELECT * FROM scenes`).get() as any;
    expect(row).toMatchObject({ kind: "plan", ref_id: id, place: m.place, status: "queued" });
    expect(row.a_id < row.b_id).toBe(true);
    expect(row.sim_time).toBe(m.start + 35 * MIN);
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE kind = 'scene' AND status = 'queued'`)).toBe(1);
    // running the tick again changes nothing
    expect(enqueueScenes(db, now, Date.now())).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM scenes`)).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE kind = 'scene'`)).toBe(1);
  });

  it("a plan nobody kept (declined, missed, still open) gets none", () => {
    const db = world();
    const m = findMeeting(db);
    insertPlan(db, { id: "pln_d1", a: m.a.id, b: m.b.id, place: m.place, start: m.start, status: "declined" });
    insertPlan(db, { id: "pln_d2", a: m.a.id, b: m.b.id, place: m.place, start: m.start + HOUR, status: "stood_up" });
    insertPlan(db, { id: "pln_d3", a: m.a.id, b: m.b.id, place: m.place, start: m.start + 2 * HOUR, status: "confirmed" });
    expect(enqueueScenes(db, m.start + 6 * HOUR, Date.now())).toBe(0);
  });

  it("a warm run-in can; a cold or shaky one cannot; the daily work shuffle never does", () => {
    const db = world();
    const [a, b, c, d, e, f] = all(db);
    warm(db, a, b);
    // c and d know each other but there is tension
    warm(db, c, d);
    db.prepare(`UPDATE relationships SET tension = 0.7 WHERE char_id = ? AND other_id = ?`).run(c.id, d.id);
    warm(db, e, f);
    const ok1 = insertEncounter(db, a, b, "park", NOW - 30 * MIN);
    insertEncounter(db, c, d, "park", NOW - 30 * MIN);
    insertEncounter(db, e, f, "park", NOW - 30 * MIN, "work");
    expect(enqueueScenes(db, NOW, Date.now())).toBe(1);
    expect(db.prepare(`SELECT ref_id FROM scenes`).get()).toMatchObject({ ref_id: ok1 });
  });

  it("an encounter that loses the roll, or is older than two hours, gets none", () => {
    const db = world();
    const [a, b, c, d] = all(db);
    warm(db, a, b);
    warm(db, c, d);
    insertEncounter(db, a, b, "park", NOW - 30 * MIN, "regular", false);
    insertEncounter(db, c, d, "market", NOW - 3 * HOUR);
    expect(enqueueScenes(db, NOW, Date.now())).toBe(0);
  });

  it("run-ins wait while the world is stretching to afford itself (plans do not)", () => {
    const db = world();
    const [a, b] = all(db);
    warm(db, a, b);
    insertEncounter(db, a, b, "park", NOW - 30 * MIN);
    setFlag(db, "pace.factor", "3.5");
    expect(enqueueScenes(db, NOW, Date.now())).toBe(0);
    setFlag(db, "pace.factor", "1");
    expect(enqueueScenes(db, NOW, Date.now())).toBe(1);
    const { db: db2, now } = keptPlan();
    setFlag(db2, "pace.factor", "5");
    expect(enqueueScenes(db2, now, Date.now())).toBe(1);
  });

  it("the town cap, the per-resident cap and the off switches hold", () => {
    const db = world();
    const people = all(db);
    for (let i = 0; i < 6; i++) {
      warm(db, people[2 * i], people[2 * i + 1]);
      insertEncounter(db, people[2 * i], people[2 * i + 1], "park", NOW - 30 * MIN + i);
    }
    setting(db, "town.maxScenesPerDay", 2);
    expect(enqueueScenes(db, NOW, Date.now())).toBeLessThanOrEqual(2);
    expect(count(db, `SELECT COUNT(*) AS n FROM scenes`)).toBeLessThanOrEqual(2);
    // the cap is for the day: nothing more now
    const had = count(db, `SELECT COUNT(*) AS n FROM scenes`);
    expect(enqueueScenes(db, NOW, Date.now())).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM scenes`)).toBe(had);

    const off = world();
    const [a, b] = all(off);
    warm(off, a, b);
    insertEncounter(off, a, b, "park", NOW - 30 * MIN);
    setting(off, "town.scenes", false);
    expect(enqueueScenes(off, NOW, Date.now())).toBe(0);
    setting(off, "town.scenes", true);
    setting(off, "town.maxScenesPerDay", 0);
    expect(enqueueScenes(off, NOW, Date.now())).toBe(0);
  });

  it("nobody has more than two scenes in a day", () => {
    const db = world();
    const [a, ...rest] = all(db);
    for (let i = 0; i < 4; i++) {
      warm(db, a, rest[i]);
      insertEncounter(db, a, rest[i], i % 2 ? "market" : "park", NOW - 30 * MIN - i * 2 * MIN);
    }
    expect(enqueueScenes(db, NOW, Date.now())).toBeLessThanOrEqual(2);
    expect(count(db, `SELECT COUNT(*) AS n FROM scenes WHERE a_id = ? OR b_id = ?`, a.id, a.id)).toBeLessThanOrEqual(2);
  });

  it("dormant residents and visitors are left out", () => {
    const db = world();
    const [a, b] = all(db);
    warm(db, a, b);
    insertEncounter(db, a, b, "park", NOW - 30 * MIN);
    db.prepare(`UPDATE characters SET is_dormant = 1 WHERE id = ?`).run(b.id);
    expect(enqueueScenes(db, NOW, Date.now())).toBe(0);
    db.prepare(`UPDATE characters SET is_dormant = 0 WHERE id = ?`).run(b.id);

    const v = registerUser(db, { username: "scene_visitor", password: "longenoughpassword" });
    const m = findMeeting(db);
    const vid = (db.prepare(`SELECT id FROM characters WHERE username = 'scene_visitor'`).get() as { id: string }).id;
    void v;
    insertPlan(db, { id: "pln_v1", a: m.a.id, b: vid, place: m.place, start: m.start, status: "kept" });
    db.prepare(`UPDATE plans SET resolved_sim = ? WHERE id = 'pln_v1'`).run(NOW);
    enqueueScenes(db, NOW, Date.now());
    expect(count(db, `SELECT COUNT(*) AS n FROM scenes WHERE kind = 'plan'`)).toBe(0);
  });

  it("residents whose own profile names one of the town's mysteries are left out: the writer would talk about it and the check would drop the scene", () => {
    const db = world();
    const prone = mysteryProne(db);
    const names = all(db).filter((c) => prone.has(c.id)).map((c) => c.username);
    expect(names).toEqual(expect.arrayContaining(["cap_isaksen", "cormac_deckhand"]));
    // no hand-kept list: whoever the writer's own profile text would trip the check for is in the set, and nobody else
    for (const c of all(db)) expect(prone.has(c.id), c.username).toBe(/\b(walls?|bricked|ferr(y|ies)|lighthouse|boats?)\b/i.test(sheet(db, c)));

    const [cap] = all(db).filter((c) => c.username === "cap_isaksen");
    const [friend] = all(db).filter((c) => !prone.has(c.id));
    warm(db, cap, friend);
    insertEncounter(db, cap, friend, "park", NOW - 30 * MIN);
    expect(enqueueScenes(db, NOW, Date.now())).toBe(0);
    insertPlan(db, { id: "pln_cap", a: cap.id, b: friend.id, place: "park", start: NOW - HOUR, status: "kept" });
    db.prepare(`UPDATE plans SET resolved_sim = ? WHERE id = 'pln_cap'`).run(NOW - 10 * MIN);
    expect(enqueueScenes(db, NOW, Date.now())).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM scenes`)).toBe(0);
  });

  it("a scene whose job never ran does not hold a slot for ever", () => {
    const { db, now } = keptPlan();
    enqueueScenes(db, now, 1_000);
    expect(count(db, `SELECT COUNT(*) AS n FROM scenes WHERE status = 'queued'`)).toBe(1);
    enqueueScenes(db, now, 1_000 + 3 * HOUR);
    expect(count(db, `SELECT COUNT(*) AS n FROM scenes WHERE status = 'failed'`)).toBe(1);
  });
});

describe("writing a scene", () => {
  it("memories, a nudge between them and a small fact, from one model call", async () => {
    const { db, m, now } = keptPlan();
    enqueueScenes(db, now, Date.now());
    const before = getRel(db, m.a.id, m.b.id)!;
    const { provider, id } = await run(db, good());
    expect(provider.calls).toHaveLength(1);
    const scene = loadScene(db, id)!;
    expect(scene.status).toBe("done");
    expect(scene.transcript).toHaveLength(5);
    expect(scene.overheard.map((l) => l.text)).toEqual(["you're early, the kettle's barely on", "still raining on your side of town?"]);
    // one memory each, in second person, naming the other
    const ma = db.prepare(`SELECT content, importance FROM memories WHERE char_id = ? AND content LIKE 'Your talk with%'`).all(scene.aId) as any[];
    const mb = db.prepare(`SELECT content, importance FROM memories WHERE char_id = ? AND content LIKE 'Your talk with%'`).all(scene.bId) as any[];
    expect(ma).toHaveLength(1);
    expect(mb).toHaveLength(1);
    expect(ma[0].importance).toBe(5);
    expect(ma[0].content).toMatch(/sandwich/);
    expect(count(db, `SELECT COUNT(*) AS n FROM memory_people WHERE person_id = ?`, scene.bId)).toBeGreaterThan(0);
    // closeness 1: warmer and more trusting
    const after = getRel(db, m.a.id, m.b.id)!;
    const sceneA = scene.aId === m.a.id ? after : getRel(db, m.b.id, m.a.id)!;
    const sceneABefore = scene.aId === m.a.id ? before : getRel(db, m.b.id, m.a.id)!;
    expect(after.affection).toBeGreaterThanOrEqual(before.affection);
    expect(sceneA.affection).toBeGreaterThan(sceneABefore.affection - 1e-9);
    expect(count(db, `SELECT COUNT(*) AS n FROM person_facts WHERE char_id = ? AND about_id = ? AND fact LIKE '%long way round%'`, scene.aId, scene.bId)).toBe(1);
    // the job is finished, and the scene is not written twice
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE kind = 'scene' AND status = 'done'`)).toBe(1);
  });

  it("closeness shifts the relationship by a small, bounded amount; a bad talk adds tension", async () => {
    const bad = keptPlan();
    enqueueScenes(bad.db, bad.now, Date.now());
    const t0 = getRel(bad.db, bad.m.a.id, bad.m.b.id)!.tension;
    await run(bad.db, good({ closeness: -1 }));
    const t1 = getRel(bad.db, bad.m.a.id, bad.m.b.id)!.tension;
    expect(t1).toBeGreaterThan(t0);
    expect(t1 - t0).toBeLessThan(0.06);
  });

  it("an encounter scene is a little less weighty than an arranged one", async () => {
    const db = world();
    const [a, b] = all(db);
    warm(db, a, b);
    insertEncounter(db, a, b, "park", NOW - 30 * MIN);
    enqueueScenes(db, NOW, Date.now());
    const { id } = await run(db, good());
    const sc = loadScene(db, id)!;
    expect(sc.status).toBe("done");
    expect(db.prepare(`SELECT importance FROM memories WHERE char_id = ? AND content LIKE 'Your talk with%'`).get(sc.aId)).toMatchObject({ importance: 4 });
  });

  it("one bad word anywhere sinks the whole scene: nothing is written", async () => {
    const attempts: [string, Partial<SceneOutput>][] = [
      ["a machine word in a line", { lines: [{ who: "a", text: "honestly we're all just a bot here" }, { who: "b", text: "ha, fair" }, { who: "a", text: "see you tomorrow" }] }],
      ["the town's mystery in a line", { lines: [{ who: "a", text: "have you seen the wall behind the library" }, { who: "b", text: "never go there" }, { who: "a", text: "same" }] }],
      ["a mystery word in a takeaway", { a_takeaway: "You talked about the old ferry." }],
      ["a machine word in a learned fact", { b_learned: "Is secretly an AI" }],
      ["a slur or something worse", { b_takeaway: "You told them to kill yourself." }],
    ];
    for (const [why, over] of attempts) {
      const { db, now } = keptPlan();
      enqueueScenes(db, now, Date.now());
      const before = count(db, `SELECT COUNT(*) AS n FROM memories`);
      const { id } = await run(db, good(over));
      const sc = loadScene(db, id)!;
      expect(sc.status, why).toBe("filtered");
      expect(sc.transcript, why).toEqual([]);
      expect(count(db, `SELECT COUNT(*) AS n FROM memories`), why).toBe(before);
      expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE kind = 'scene' AND status = 'done'`), why).toBe(1);
    }
  });

  it("a scene that is too short, or unreadable, is dropped and never retried", async () => {
    const short = keptPlan();
    enqueueScenes(short.db, short.now, Date.now());
    const r1 = await run(short.db, good({ lines: [{ who: "a", text: "hi" }, { who: "b", text: "hello" }] }));
    expect(loadScene(short.db, r1.id)!.status).toBe("filtered");

    const junk = keptPlan();
    enqueueScenes(junk.db, junk.now, Date.now());
    const r2 = await run(junk.db, "not json at all");
    expect(loadScene(junk.db, r2.id)!.status).toBe("failed");
    expect(count(junk.db, `SELECT COUNT(*) AS n FROM memories WHERE content LIKE 'Your talk with%'`)).toBe(0);
  });

  it("small talk that names someone, or runs long, is never kept as an overheard line", () => {
    const out = SceneSchema.parse(JSON.parse(good({
      lines: [
        { who: "a", text: "did you hear @someone_else got the job" },
        { who: "b", text: "x".repeat(150) },
        { who: "a", text: "lovely morning" },
        { who: "b", text: "isn't it" },
      ],
      small_talk: [0, 1, 2, 3, 9],
    })));
    const c = checkScene(out);
    expect(c.ok).toBe(true);
    expect(c.overheard.map((l) => l.text)).toEqual(["lovely morning", "isn't it"]);
  });

  it("a scene is not written twice if the job runs again", async () => {
    const { db, now } = keptPlan();
    enqueueScenes(db, now, Date.now());
    const { id } = await run(db, good());
    const mems = count(db, `SELECT COUNT(*) AS n FROM memories WHERE content LIKE 'Your talk with%'`);
    const provider = new ScriptedProvider(() => ok(good()));
    const { gateway } = makeGateway(db, provider, 3);
    await runScene({ db, gateway, log }, { id: "job_again", kind: "scene", charId: null, priority: 22, runAt: 0, payload: { sceneId: id }, attempts: 1, maxAttempts: 3, status: "running" } as unknown as Job);
    expect(provider.calls).toHaveLength(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE content LIKE 'Your talk with%'`)).toBe(mems);
  });
});

describe("what the writer is given", () => {
  it("the fixed rules carry none of the machine words and none of the town's strange parts", () => {
    expect(SCENE_RULES).not.toMatch(MACHINE);
    expect(SCENE_RULES).not.toMatch(STRANGE);
  });

  it("the framing (place, reason, instruction) is free of both; a pier scene is steered away from the view", () => {
    const { db, m, now } = keptPlan();
    enqueueScenes(db, now, Date.now());
    const scene = loadScene(db, (db.prepare(`SELECT id FROM scenes`).get() as { id: string }).id)!;
    const brief = sceneBrief(db, scene, m.a.id === scene.aId ? m.a : m.b, m.a.id === scene.aId ? m.b : m.a);
    const framing = brief.split("\n").filter((l) => /^(PLACE|WHY|Write the conversation)/.test(l)).join("\n");
    expect(framing).not.toMatch(MACHINE);
    expect(framing).not.toMatch(STRANGE);
    const pier = sceneBrief(db, { ...scene, place: "pier" }, m.a, m.b);
    expect(pier).toMatch(/Keep the talk on each other and the day/);
    expect(pier.split("\n").filter((l) => /^(PLACE|WHY)/.test(l)).join("\n")).not.toMatch(STRANGE);
  });

  it("secrets, fears and worries are never in it", () => {
    const { db, m, now } = keptPlan();
    enqueueScenes(db, now, Date.now());
    const scene = loadScene(db, (db.prepare(`SELECT id FROM scenes`).get() as { id: string }).id)!;
    const brief = sceneBrief(db, scene, m.a, m.b);
    for (const c of [m.a, m.b]) {
      for (const s of [...(c.secrets ?? []), ...(c.fears ?? [])]) {
        const text = typeof s === "string" ? s : (s as { text?: string }).text;
        if (text && text.length > 12) expect(brief).not.toContain(text);
      }
    }
  });

  it("the written talk goes through the same word check as everything else", () => {
    for (const bad of ["I'm an AI", "just a bot", "the lighthouse is dark", "that wall again", "the ferries stopped", "nobody has a boat", "the simulation"]) {
      expect(sceneProblem(bad), bad).not.toBeNull();
    }
    for (const fine of ["the espresso machine broke again", "my model train club meets Thursday", "what's your postcode", "lovely morning, isn't it", ""]) {
      expect(sceneProblem(fine), fine).toBeNull();
    }
  });
});

describe("what the map shows", () => {
  it("while they are still at the table, one of the small-talk lines floats over the speaker; it is not a post", async () => {
    const { db, m, now } = keptPlan();
    enqueueScenes(db, now, Date.now());
    const { id } = await run(db, good());
    const sc = loadScene(db, id)!;
    const view = getTownView(db, { fresh: true });
    const speaker = view.people.find((p) => p.bubble && p.bubble.postId === null);
    expect(speaker, "somebody has a bubble").toBeTruthy();
    expect([m.a.username, m.b.username]).toContain(speaker!.username);
    expect(speaker!.at).toBe(m.place);
    expect(sc.overheard.map((l) => l.text)).toContain(speaker!.bubble!.text);
    expect(speaker!.bubble).toEqual({ postId: null, text: speaker!.bubble!.text, ago: expect.any(Number), replyTo: null });
    // it does not turn up on anyone else, and it is only ever one of the two
    expect(view.people.filter((p) => p.bubble && p.bubble.postId === null).length).toBeLessThanOrEqual(2);
  });

  it("it goes when they leave, when the window closes, and when the owner switches it off", async () => {
    const { db, m, now } = keptPlan();
    enqueueScenes(db, now, Date.now());
    await run(db, good());
    const heard = (t: number) => [...sceneBubbles(db, t).values()];
    expect(heard(now).length).toBeGreaterThan(0);
    // long after: nothing
    expect(heard(now + SCENE_BUBBLE_MS + 5 * MIN)).toHaveLength(0);
    // before the talk began: nothing
    expect(heard(m.start)).toHaveLength(0);
    // elsewhere: the map only shows it at the place
    setClock(db, now + 3 * HOUR);
    clearTownContext();
    expect(getTownView(db, { fresh: true }).people.some((p) => p.bubble && p.bubble.postId === null)).toBe(false);
    setClock(db, now);
    clearTownContext();
    setting(db, "town.sceneBubbles", false);
    expect(heard(now)).toHaveLength(0);
    expect(getTownView(db, { fresh: true }).people.some((p) => p.bubble && p.bubble.postId === null)).toBe(false);
  });

  it("the line changes while they stay, and a real post beats it", async () => {
    const { db, now } = keptPlan();
    enqueueScenes(db, now, Date.now());
    await run(db, good());
    const first = [...sceneBubbles(db, now).values()].map((b) => b.text).sort();
    const later = [...sceneBubbles(db, now + 3 * MIN).values()].map((b) => b.text).sort();
    expect(first.length).toBeGreaterThan(0);
    expect(later).not.toEqual(first);

    // somebody who posts while they sit there shows the post (which can be opened), not the overheard line
    const speaker = [...sceneBubbles(db, now).keys()][0];
    createPost(db, { authorId: speaker, text: "Typing this under the table, don't tell anyone", source: "seed", quiet: true });
    const mine = getTownView(db, { fresh: true }).people.find((p) => p.bubble && p.bubble.text.includes("under the table"));
    expect(mine?.bubble?.postId).not.toBeNull();
  });
});

describe("nothing about scenes is public", () => {
  it("the operator sees counts; a stranger sees nothing about them", async () => {
    const { db, now } = keptPlan();
    enqueueScenes(db, now, Date.now());
    await run(db, good());
    const admin = getStatus(db, { admin: true } as never) as { town?: { scenes?: { total: number } } };
    expect(admin.town?.scenes?.total).toBe(1);
    expect(sceneStats(db, now).last24h.done).toBe(1);
    const pub = JSON.stringify(getPublicStatus(db));
    expect(pub).not.toMatch(/scene|transcript|overheard/i);
  });

  it("the town view carries a few words and nothing else: no transcript, no partner, no scene id", async () => {
    const { db, now } = keptPlan();
    enqueueScenes(db, now, Date.now());
    const { id } = await run(db, good());
    const body = JSON.stringify(getTownView(db, { fresh: true }));
    expect(body).not.toMatch(/transcript|overheard|takeaway|scn_/i);
    expect(body).not.toContain(id);
  });
});
