import { describe, expect, it } from "vitest";
import { setRng } from "@/server/util/rng";
import type { DB } from "@/server/db";
import { logger } from "@/server/util/log";
import { runAgentTurn } from "@/server/agents/turn";
import { claimJobs, type Job } from "@/server/sim/scheduler";
import { getOrCreateConversation, sendMessage } from "@/server/world/social";
import { ensureWireAccount } from "@/server/news/ingest";
import { simNow } from "@/server/clock";
import { ScriptedProvider, count, dec, idOf, makeGateway, ok, seededDb, tick } from "./helpers";

const log = logger("test");
const ME = "kabir_marinebio";

function dueTurn(db: DB, username: string): Job {
  const id = idOf(db, username);
  db.prepare(`UPDATE jobs SET run_at = 9e15 WHERE kind='agent_turn' AND char_id <> ?`).run(id);
  db.prepare(`UPDATE jobs SET run_at = 0, priority = 60 WHERE kind='agent_turn' AND char_id = ?`).run(id);
  const job = claimJobs(db, 5, Date.now(), "test", 60_000).find((j) => j.charId === id);
  if (!job) throw new Error(`no due turn for ${username}`);
  return job;
}
function setHour(db: DB, hour: number) {
  const d = new Date(Date.UTC(2026, 9, 27, Math.floor(hour), Math.round((hour % 1) * 60)));
  db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 24, running = 1`).run(d.getTime(), Date.now());
}
const dm = (db: DB, from: string, to: string, text = "hey, are you around later?") => sendMessage(db, { fromId: idOf(db, from), toId: idOf(db, to), text, delayMs: 0 });
const convId = (db: DB, a: string, b: string) => getOrCreateConversation(db, idOf(db, a), idOf(db, b), simNow(db));

/** Run ONE turn of ME. `prep` shapes the world; `decide` gets the db afterwards and returns the model's answer. */
async function turn(prep: (db: DB) => void, decide: (db: DB) => Record<string, unknown>) {
  const db = seededDb();
  setRng({ next: () => 0.99 });
  setHour(db, 10);
  prep(db);
  const { gateway } = makeGateway(db, new ScriptedProvider(() => ok(dec(decide(db)))), 5);
  const posts = count(db, `SELECT COUNT(*) AS n FROM posts`);
  const job = dueTurn(db, ME);
  await runAgentTurn({ db, gateway, log }, job);
  const a = db.prepare(`SELECT * FROM agent_actions WHERE char_id = ? ORDER BY seq DESC LIMIT 1`).get(idOf(db, ME)) as any;
  const sent = (to: string) =>
    db.prepare(`SELECT m.text FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.sender_id = ? AND (c.a_id = ? OR c.b_id = ?) ORDER BY m.seq DESC`).all(idOf(db, ME), idOf(db, to), idOf(db, to)) as { text: string }[];
  return { db, a, sent, newPosts: count(db, `SELECT COUNT(*) AS n FROM posts`) - posts };
}
const TEXT = "yeah, around after six. bring the good tape";
const reply = (target: string, extra: Record<string, unknown> = {}) => ({ action: "reply", target, text: TEXT, ...extra });

function expectPrivate(r: Awaited<ReturnType<typeof turn>>, to: string) {
  expect(r.a.status).toBe("executed");
  expect(r.a.action).toBe("send_message"); // the stored row says what really happened
  expect(r.a.target).toBe(`@${to}`);
  expect(r.a.reason).toMatch(/sent privately: the model chose reply/);
  expect(r.sent(to).map((m) => m.text)).toEqual([TEXT]);
  expect(r.newPosts).toBe(0); // a private answer is never public
  expect(count(r.db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND content LIKE '%@${to}%'`, idOf(r.db, ME))).toBeGreaterThan(0);
}
function expectRefused(r: Awaited<ReturnType<typeof turn>>, to?: string) {
  expect(r.a.status).toBe("rejected");
  expect(r.a.action).toBe("reply");
  expect(r.a.reason).toMatch(/reply needs a post id as target|does not exist/);
  expect(r.newPosts).toBe(0);
  if (to) expect(r.sent(to)).toEqual([]);
}

describe("a `reply` that is really a private answer", () => {
  it("a cnv_ id of a conversation the resident is in", async () => {
    const r = await turn((db) => void dm(db, "rafa_moves", ME), (db) => reply(convId(db, ME, "rafa_moves")));
    expectPrivate(r, "rafa_moves");
  });
  it("a msg_ id of a message in such a conversation", async () => {
    const r = await turn(
      (db) => void dm(db, "rafa_moves", ME),
      (db) => reply((db.prepare(`SELECT id FROM messages ORDER BY seq DESC LIMIT 1`).get() as any).id)
    );
    expectPrivate(r, "rafa_moves");
  });
  it("an @handle with an unread message, with or without the @, in any case", async () => {
    for (const h of ["@rafa_moves", "rafa_moves", "@Rafa_Moves"]) expectPrivate(await turn((db) => void dm(db, "rafa_moves", ME), () => reply(h)), "rafa_moves");
  });
  it("an @handle the resident already has a conversation with, nothing public in the way", async () => {
    const r = await turn(
      (db) => {
        dm(db, "rafa_moves", ME);
        db.prepare(`UPDATE messages SET read_real = ? WHERE conversation_id = ?`).run(Date.now(), convId(db, ME, "rafa_moves"));
        db.prepare(`UPDATE notifications SET seen = 1`).run();
      },
      () => reply("@rafa_moves")
    );
    // nothing was unread, the turn was not about the message: it is still the only conversation with that person
    expectPrivate(r, "rafa_moves");
  });
  it("an empty target when the turn is about exactly one unread conversation", async () => {
    expectPrivate(await turn((db) => void dm(db, "rafa_moves", ME), () => reply("")), "rafa_moves");
  });
  it("an empty target, when the model names the message it is answering", async () => {
    const r = await turn(
      (db) => {
        dm(db, "rafa_moves", ME);
        dm(db, "leila_h", ME);
      },
      (db) => reply("", { reacting_to: convId(db, ME, "leila_h") })
    );
    expectPrivate(r, "leila_h");
    expect(r.sent("rafa_moves")).toEqual([]);
  });
  it("the same send_message rules apply: three unanswered messages stop it", async () => {
    const r = await turn(
      (db) => {
        dm(db, "rafa_moves", ME);
        for (let i = 0; i < 3; i++) sendMessage(db, { fromId: idOf(db, ME), toId: idOf(db, "rafa_moves"), text: `earlier ${i}`, delayMs: 0 });
      },
      () => reply("@rafa_moves")
    );
    // rafa's unread message is older than ours, so ours are trailing unanswered: capped exactly like send_message
    expect(r.a.status).toBe("rejected");
    expect(r.a.reason).toMatch(/too many unanswered/);
    expect(r.newPosts).toBe(0);
  });
  it("the same screens apply: a line that breaks character is refused, not sent", async () => {
    const r = await turn((db) => void dm(db, "rafa_moves", ME), () => ({ action: "reply", target: "@rafa_moves", text: "honestly I'm an AI language model, sorry" }));
    expect(r.a.status).toBe("rejected");
    expect(r.sent("rafa_moves")).toEqual([]);
    expect(r.newPosts).toBe(0);
  });
});

describe("a `reply` that stays rejected", () => {
  it("two unread conversations and an empty target", async () => {
    const r = await turn(
      (db) => {
        dm(db, "rafa_moves", ME);
        dm(db, "leila_h", ME);
      },
      () => reply("")
    );
    expectRefused(r);
    expect(r.sent("rafa_moves")).toEqual([]);
    expect(r.sent("leila_h")).toEqual([]);
  });
  it("an empty target with nothing private in the turn", async () => {
    expectRefused(await turn(() => {}, () => reply("")));
  });
  it("an unknown handle", async () => expectRefused(await turn((db) => void dm(db, "rafa_moves", ME), () => reply("@nobody_here_at_all")), "rafa_moves"));
  it("a handle with no conversation and no message", async () => expectRefused(await turn(() => {}, () => reply("@rafa_moves")), "rafa_moves"));
  it("yourself", async () => expectRefused(await turn((db) => void dm(db, "rafa_moves", ME), () => reply(`@${ME}`))));
  it("a wire-account handle, even with a conversation row", async () => {
    const r = await turn(
      (db) => {
        const w = ensureWireAccount(db, "Harbour Wire", simNow(db));
        db.prepare(`INSERT INTO conversations (id, a_id, b_id, created_sim, last_message_real, last_message_sim) VALUES ('cnv_wiretest1', ?, ?, 0, 0, 0)`).run(...([idOf(db, ME), w].sort() as [string, string]));
      },
      () => reply("@wire_harbour_wire")
    );
    expectRefused(r);
    const r2 = await turn(
      (db) => {
        const w = ensureWireAccount(db, "Harbour Wire", simNow(db));
        db.prepare(`INSERT INTO conversations (id, a_id, b_id, created_sim, last_message_real, last_message_sim) VALUES ('cnv_wiretest1', ?, ?, 0, 0, 0)`).run(...([idOf(db, ME), w].sort() as [string, string]));
      },
      () => reply("cnv_wiretest1")
    );
    expectRefused(r2);
  });
  it("a cnv_ the resident is not in", async () => {
    const r = await turn(
      (db) => {
        dm(db, "rafa_moves", "leila_h");
        dm(db, "rafa_moves", ME);
      },
      (db) => reply(convId(db, "rafa_moves", "leila_h"))
    );
    expectRefused(r, "leila_h");
  });
  it("a cnv_ that does not exist", async () => expectRefused(await turn((db) => void dm(db, "rafa_moves", ME), () => reply("cnv_doesnotexist1")), "rafa_moves"));
  it("a nonexistent pst_ (public: never turned into a message)", async () => {
    const r = await turn((db) => void dm(db, "rafa_moves", ME), () => reply("pst_doesnotexist"));
    expect(r.a.status).toBe("rejected");
    expect(r.a.reason).toMatch(/does not exist/);
    expect(r.sent("rafa_moves")).toEqual([]);
    expect(r.newPosts).toBe(0);
  });
  it("a handle when the model says it is answering a post", async () => {
    const r = await turn(
      (db) => {
        dm(db, "rafa_moves", ME);
        db.prepare(`UPDATE messages SET read_real = ?`).run(Date.now());
      },
      (db) => reply("@rafa_moves", { reacting_to: (db.prepare(`SELECT id FROM posts WHERE kind <> 'repost' ORDER BY seq DESC LIMIT 1`).get() as any).id })
    );
    expectRefused(r, "rafa_moves");
  });
  it("a dormant or dead recipient", async () => {
    for (const set of [`is_dormant = 1`, `is_dormant = 1, died_sim = 1`]) {
      const r = await turn(
        (db) => {
          dm(db, "rafa_moves", ME);
          db.prepare(`UPDATE characters SET ${set} WHERE username = 'rafa_moves'`).run();
        },
        () => reply("@rafa_moves")
      );
      expectRefused(r, "rafa_moves");
    }
  });
});

describe("a `reply` to a real post stays public, exactly as before", () => {
  it("is a public reply, and the private message waits", async () => {
    const r = await turn(
      (db) => void dm(db, "rafa_moves", ME),
      (db) => reply((db.prepare(`SELECT id FROM posts WHERE kind <> 'repost' AND author_id <> ? ORDER BY seq DESC LIMIT 1`).get(idOf(db, ME)) as any).id)
    );
    expect(r.a.status).toBe("executed");
    expect(r.a.action).toBe("reply");
    expect(r.newPosts).toBe(1);
    expect(r.sent("rafa_moves")).toEqual([]);
  });
});

// ---- a visitor's private message ------------------------------------------------------------------------------------------------------------
import { registerUser } from "@/server/auth";
import { buildContext } from "@/server/agents/context";
import { waitingLine, MAX_SHOWINGS } from "@/server/agents/waiting";

const VISITOR = "dana_visits";
const MACHINE = /\bAI\b|\ba\.i\.|\bbots?\b|\brobots?\b|artificial|language model|simulat\w*|\bLLM\b|\bNPC\b|algorithm\w*|\bprogram(s|med)?\b|\bprompt\b|\bserver\b|\bdatabase\b|\bcode\b|digital|virtual|\bmachines?\b|\bmodel\b|\bvisitors?\b|\busers?\b|DEAD (WORLD|INTERNET)/i;

function world() {
  const db = seededDb();
  setRng({ next: () => 0.99 });
  setHour(db, 10);
  registerUser(db, { username: VISITOR, password: "longenoughpassword", name: "Dana" });
  return db;
}
async function run(db: DB, decide: (db: DB) => Record<string, unknown>) {
  const { gateway } = makeGateway(db, new ScriptedProvider(() => ok(dec(decide(db)))), 5);
  await runAgentTurn({ db, gateway, log }, dueTurn(db, ME));
  return db.prepare(`SELECT * FROM agent_actions WHERE char_id = ? ORDER BY seq DESC LIMIT 1`).get(idOf(db, ME)) as any;
}
const unread = (db: DB, from: string) => count(db, `SELECT COUNT(*) AS n FROM messages WHERE sender_id = ? AND read_real IS NULL`, idOf(db, from));
const sentTo = (db: DB, to: string) =>
  (db.prepare(`SELECT m.text FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.sender_id = ? AND (c.a_id = ? OR c.b_id = ?) ORDER BY m.seq`).all(idOf(db, ME), idOf(db, to), idOf(db, to)) as { text: string }[]).map((m) => m.text);
const queued = (db: DB) => db.prepare(`SELECT priority, reason FROM jobs WHERE kind='agent_turn' AND status='queued' AND char_id = ?`).get(idOf(db, ME)) as { priority: number; reason: string } | undefined;
const memoriesOf = (db: DB, who: string) => count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND content LIKE ?`, idOf(db, ME), `@${who} messaged me privately%`);
const promptFor = (db: DB) => buildContext(db, idOf(db, ME), { reason: "own rhythm", triggerEventId: null, priority: 62 })!.prompt;
const publicPost = { action: "post", target: "", text: "the tide tables are wrong again and nobody at the harbour office will admit it" };

describe("a `reply` that is really a private answer to a visitor", () => {
  it("reaches the visitor, whichever way the model points at them", async () => {
    for (const target of [`@${VISITOR}`, VISITOR, "", "cnv"]) {
      const db = world();
      dm(db, VISITOR, ME, "hi! what do you do for work?");
      const a = await run(db, (d) => reply(target === "cnv" ? convId(d, ME, VISITOR) : target));
      expect(a.status, target).toBe("executed");
      expect(a.action).toBe("send_message");
      expect(a.target).toBe(`@${VISITOR}`);
      expect(sentTo(db, VISITOR)).toEqual([TEXT]);
      expect(unread(db, VISITOR)).toBe(0);
    }
  });
});

describe("a visitor's message waits for an answer", () => {
  it("is still unread after a turn that did something else, and the resident comes back to it soon", async () => {
    const db = world();
    dm(db, VISITOR, ME, "hi! what do you do for work?");
    const a = await run(db, () => publicPost);
    expect(a.status).toBe("executed");
    expect(unread(db, VISITOR)).toBe(1);
    expect(queued(db)).toMatchObject({ priority: 62, reason: "a private message still unanswered" });
    // the second time round they are told they have left it, and answering settles it
    expect(promptFor(db)).toContain(waitingLine(VISITOR, true));
    const b = await run(db, () => ({ action: "send_message", target: `@${VISITOR}`, text: TEXT }));
    expect(b.status).toBe("executed");
    expect(unread(db, VISITOR)).toBe(0);
    expect(sentTo(db, VISITOR)).toEqual([TEXT]);
    expect(memoriesOf(db, VISITOR)).toBe(1); // shown twice, remembered once
    expect(queued(db)?.reason).not.toBe("a private message still unanswered");
    expect(promptFor(db)).not.toMatch(/WAITING|STILL HAVEN'T WRITTEN BACK/);
  });
  it("a refused answer does not lose the message either", async () => {
    const db = world();
    dm(db, VISITOR, ME, "hi! what do you do for work?");
    const a = await run(db, () => ({ action: "reply", target: "pst_doesnotexist", text: TEXT }));
    expect(a.status).toBe("rejected");
    expect(unread(db, VISITOR)).toBe(1);
    expect(queued(db)?.priority).toBe(62);
  });
  it(`gives up after ${MAX_SHOWINGS} turns: nobody is nagged for ever`, async () => {
    const db = world();
    dm(db, VISITOR, ME, "hi! what do you do for work?");
    for (let i = 1; i <= MAX_SHOWINGS; i++) {
      await run(db, () => ({ action: "do_nothing", target: "", text: "" }));
      expect(unread(db, VISITOR), `after turn ${i}`).toBe(i < MAX_SHOWINGS ? 1 : 0);
    }
    expect(memoriesOf(db, VISITOR)).toBe(1);
    expect(queued(db)?.reason).not.toBe("a private message still unanswered");
    expect(promptFor(db)).not.toContain(`@${VISITOR} WROTE`);
  });
  it("a fresh message after an ignored one gets its own turns", async () => {
    const db = world();
    dm(db, VISITOR, ME, "hi! what do you do for work?");
    for (let i = 0; i < MAX_SHOWINGS; i++) await run(db, () => ({ action: "do_nothing", target: "", text: "" }));
    await tick(3);
    dm(db, VISITOR, ME, "sorry to bother you again, is the pier open?");
    await run(db, () => publicPost);
    expect(unread(db, VISITOR)).toBe(1);
  });
  it("answering one person leaves the other one waiting, not forgotten", async () => {
    const db = world();
    registerUser(db, { username: "omar_visits", password: "longenoughpassword", name: "Omar" });
    dm(db, VISITOR, ME, "hi! what do you do for work?");
    dm(db, "omar_visits", ME, "do you know a good place for coffee?");
    await run(db, () => ({ action: "send_message", target: `@${VISITOR}`, text: TEXT }));
    expect(unread(db, VISITOR)).toBe(0);
    expect(unread(db, "omar_visits")).toBe(1);
    expect(promptFor(db)).toContain(waitingLine("omar_visits", true));
  });
  it("a resident's message is read at once, as before, and nobody is told to answer it", async () => {
    const db = world();
    dm(db, "rafa_moves", ME);
    expect(promptFor(db)).not.toMatch(/WAITING TO HEAR BACK/);
    await run(db, () => publicPost);
    expect(unread(db, "rafa_moves")).toBe(0);
    expect(queued(db)?.reason).not.toBe("a private message still unanswered");
  });
  it("going on a break is respected: no turn is forced", async () => {
    const db = world();
    dm(db, VISITOR, ME, "hi! what do you do for work?");
    await run(db, () => ({ action: "take_break", target: "", text: "need a quiet day", next_check_in: "tomorrow" }));
    expect(queued(db)?.reason).not.toBe("a private message still unanswered");
  });
});

describe("what the resident is told about a waiting message", () => {
  it("names the person and spells out how to answer, right under the messages", () => {
    const db = world();
    dm(db, VISITOR, ME, "hi! what do you do for work?");
    const p = promptFor(db);
    expect(p).toContain(waitingLine(VISITOR, false));
    expect(p.indexOf("PRIVATE MESSAGES:")).toBeLessThan(p.indexOf(waitingLine(VISITOR, false)));
    expect(p).toContain(`(to answer: action send_message, target @${VISITOR})`);
  });
  it("never uses a word a resident must not hear", () => {
    for (const again of [true, false]) {
      const line = waitingLine("some_one", again);
      expect(line).not.toMatch(MACHINE);
      expect(line).toMatch(/set action send_message, target @some_one/);
    }
  });
});

// ---- found on the live site: a resident who has used up the day's turns still answers a person who writes to them ------------------------
import { WAITING_EXTRA_TURNS } from "@/server/agents/waiting";
import { activateCharacter } from "@/server/sim/scheduler";
import { getSettings } from "@/server/settings";
import { dailyTurnBudget, getCharacter } from "@/server/world/characters";

function ceilingOf(db: DB) {
  const s = getSettings(db);
  return Math.ceil(dailyTurnBudget(getCharacter(db, idOf(db, ME))!, s["agents.turnsPerSimDay"], s["agents.dayRhythm"]) * 1.5);
}
/** Pretend the resident already took `n` turns today (long before any message arrived). */
function spendTurns(db: DB, n: number) {
  const ins = db.prepare(`INSERT INTO agent_actions (id, job_id, char_id, action, status, reason, sim_time, created_real) VALUES (?,?,?,'do_nothing','executed','',?,1)`);
  for (let i = 0; i < n; i++) ins.run(`act_spent_${n}_${i}`, `job_spent_${n}_${i}`, idOf(db, ME), simNow(db));
}
const wake = (db: DB) => activateCharacter(db, idOf(db, ME), { reason: "test", priority: 60 });

describe("a resident who has used up the day's turns", () => {
  it("still answers a visitor who is waiting", async () => {
    const db = world();
    spendTurns(db, ceilingOf(db));
    expect(wake(db)).toBe("skipped"); // nobody is waiting: the ceiling holds
    dm(db, VISITOR, ME, "hi! are you still up?");
    expect(wake(db)).not.toBe("skipped");
    const a = await run(db, () => ({ action: "send_message", target: `@${VISITOR}`, text: TEXT }));
    expect(a.status).toBe("executed");
    expect(sentTo(db, VISITOR)).toEqual([TEXT]);
    // answered: the room above the ceiling is gone again
    expect(wake(db)).toBe("skipped");
  });
  it("a resident's message does not lift the ceiling", async () => {
    const db = world();
    spendTurns(db, ceilingOf(db));
    dm(db, "rafa_moves", ME);
    expect(wake(db)).toBe("skipped");
    const a = await run(db, () => publicPost);
    expect(a).toMatchObject({ status: "skipped", reason: "action budget for today used" });
  });
  it(`the room above the ceiling is bounded (${WAITING_EXTRA_TURNS} turns a day)`, async () => {
    const db = world();
    spendTurns(db, ceilingOf(db) + WAITING_EXTRA_TURNS);
    dm(db, VISITOR, ME, "hi! are you still up?");
    expect(wake(db)).toBe("skipped");
    const a = await run(db, () => ({ action: "send_message", target: `@${VISITOR}`, text: TEXT }));
    expect(a).toMatchObject({ status: "skipped", reason: "action budget for today used" });
    expect(unread(db, VISITOR)).toBe(1); // still there for the morning
  });
});

import { ABSORBED_FOR_MS, absorbedWith, chatStats, extraToday } from "@/server/agents/waiting";
import { setSetting } from "@/server/settings";
import { DECISION_JSON_SCHEMA } from "@/server/agents/schema";
import { SHARED_RULES } from "@/server/agents/persona";

const rating = (db: DB, other: string) => db.prepare(`SELECT level FROM chat_interest WHERE char_id = ? AND other_id = ?`).get(idOf(db, ME), idOf(db, other)) as { level: number } | undefined;
const answer = (interest: number) => ({ action: "send_message", target: `@${VISITOR}`, text: TEXT, interest });
/** Real milliseconds until the resident's queued turn. */
const dueIn = (db: DB) => (db.prepare(`SELECT run_at FROM jobs WHERE kind='agent_turn' AND status='queued' AND char_id = ?`).get(idOf(db, ME)) as { run_at: number }).run_at - Date.now();
const resetTurn = (db: DB) => db.prepare(`UPDATE jobs SET run_at = 9e15, priority = 10 WHERE kind='agent_turn' AND status='queued' AND char_id = ?`).run(idOf(db, ME));

describe("a resident who is taken with a visitor's conversation", () => {
  it("rates each private message they write to a visitor, and only to a visitor", async () => {
    const db = world();
    dm(db, VISITOR, ME, "what's the strangest thing you ever pulled out of a tide pool?");
    await run(db, () => answer(3));
    expect(rating(db, VISITOR)).toEqual({ level: 3 });
    expect(absorbedWith(db, idOf(db, ME), idOf(db, VISITOR), simNow(db))).toBe(true);
    await run(db, () => ({ action: "send_message", target: "@rafa_moves", text: "you about saturday?", interest: 3 }));
    expect(rating(db, "rafa_moves")).toBeUndefined();
    expect(chatStats(db, simNow(db))).toMatchObject({ absorbedNow: 1, ratings: 1 });
  });

  it("keeps talking far past the day's turns, and stops when their interest does", async () => {
    const db = world();
    dm(db, VISITOR, ME, "tell me about the seals");
    await run(db, () => answer(3));
    spendTurns(db, ceilingOf(db) + WAITING_EXTRA_TURNS + 5);
    dm(db, VISITOR, ME, "and the cold doesn't bother them?");
    expect(wake(db)).not.toBe("skipped");
    const a = await run(db, () => answer(3));
    expect(a.status).toBe("executed");
    expect(sentTo(db, VISITOR)).toHaveLength(2);
    expect(extraToday(db, simNow(db))).toBe(1);
    // the same evening, the resident has had enough: an honest low rating ends the long allowance
    dm(db, VISITOR, ME, "ok");
    await run(db, () => answer(0));
    expect(rating(db, VISITOR)).toEqual({ level: 0 });
    dm(db, VISITOR, ME, "k");
    expect(wake(db)).toBe("skipped");
    const b = await run(db, () => answer(3));
    expect(b).toMatchObject({ status: "skipped", reason: "action budget for today used" });
    expect(unread(db, VISITOR)).toBe(1);
  });

  it("a rating wears off, the town-wide allowance holds, and the switch turns it off", async () => {
    for (const how of ["stale", "town", "off"] as const) {
      const db = world();
      dm(db, VISITOR, ME, "tell me about the seals");
      await run(db, () => answer(3));
      spendTurns(db, ceilingOf(db) + WAITING_EXTRA_TURNS + 5);
      if (how === "stale") db.prepare(`UPDATE chat_interest SET set_sim = set_sim - ?`).run(ABSORBED_FOR_MS + 60_000);
      if (how === "town") setSetting(db, "chat.absorbedTurnsPerDayAll", 0);
      if (how === "off") setSetting(db, "chat.absorbed", false);
      dm(db, VISITOR, ME, "still there?");
      expect(wake(db), how).toBe("skipped");
    }
  });

  it("has a limit of its own per resident per day", async () => {
    const db = world();
    dm(db, VISITOR, ME, "tell me about the seals");
    await run(db, () => answer(3));
    spendTurns(db, ceilingOf(db) + getSettings(db)["chat.absorbedTurnsPerDay"]);
    dm(db, VISITOR, ME, "still there?");
    expect(wake(db)).toBe("skipped");
  });

  it("picks up the next message within seconds; a first message waits the usual while", async () => {
    const db = world();
    db.prepare(`UPDATE sim_clock SET speed = 1`).run(); // real pace, as on the live site
    resetTurn(db);
    dm(db, VISITOR, ME, "tell me about the seals");
    const first = dueIn(db);
    await run(db, () => answer(1));
    resetTurn(db);
    db.prepare(`UPDATE character_state SET last_turn_real = 0 WHERE char_id = ?`).run(idOf(db, ME));
    dm(db, VISITOR, ME, "go on");
    const talking = dueIn(db); // they wrote to each other a moment ago
    await run(db, () => answer(3));
    resetTurn(db);
    db.prepare(`UPDATE character_state SET last_turn_real = 0 WHERE char_id = ?`).run(idOf(db, ME));
    dm(db, VISITOR, ME, "no way. then what?");
    const absorbed = dueIn(db);
    expect(absorbed).toBeLessThan(60_000);
    expect(talking).toBeLessThan(180_000);
    expect(absorbed).toBeLessThan(talking);
    expect(first).toBeGreaterThan(absorbed);
  });

  it("shows more of the thread to someone deep in a conversation with a visitor", async () => {
    const db = world();
    for (let i = 0; i < 9; i++) {
      dm(db, VISITOR, ME, `question number ${i} about the harbour`);
      db.prepare(`UPDATE messages SET read_real = 1 WHERE read_real IS NULL AND sender_id = ?`).run(idOf(db, VISITOR));
      dm(db, ME, VISITOR, `answer number ${i}`);
    }
    dm(db, VISITOR, ME, "and the last one");
    const p = promptFor(db);
    expect(p).toContain("question number 0 about the harbour");
  });

  it("is asked for the rating in plain words that say nothing about how the town is run", () => {
    const field = (DECISION_JSON_SCHEMA.properties as any).interest.description as string;
    const line = SHARED_RULES.split("\n").find((l) => l.includes("interest:"))!;
    const said = line.slice(line.indexOf("interest:"));
    for (const t of [field, said]) {
      expect(t).not.toMatch(MACHINE);
      expect(t).not.toMatch(/budget|cost|limit|allowance|ceiling|turns?\b|faster|quick|cap\b|credit|token/i);
    }
    expect((DECISION_JSON_SCHEMA.required as readonly string[]).includes("interest")).toBe(true);
  });
});
