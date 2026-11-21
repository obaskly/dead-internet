import { describe, expect, it } from "vitest";
import type { DB } from "@/server/db";
import { HOLLIS, HOLLIS_TIES, NEWCOMERS_VERSION, NOTICER_USERNAME, applyNewcomers } from "@/server/seed/newcomers";
import { FOUNDERS } from "@/server/seed/world";
import { NOTICER_KIND, getNoticer, noticerDmsToday, noticerFollowers, noticerLinesForOthers, recruitLine, seamLine } from "@/server/agents/noticer";
import { buildContext } from "@/server/agents/context";
import { buildPersona } from "@/server/agents/persona";
import { contentViolation, integrityViolation } from "@/server/agents/integrity";
import { runAgentTurn } from "@/server/agents/turn";
import { claimJobs, rebalanceActiveSet, scheduleMissingTurns } from "@/server/sim/scheduler";
import { availabilityAt, getCharacter } from "@/server/world/characters";
import { getProfile, listPeople } from "@/server/queries/social";
import { createPost, sendMessage } from "@/server/world/social";
import { getFlag } from "@/server/settings";
import { simNow } from "@/server/clock";
import { logger } from "@/server/util/log";
import { setRng } from "@/server/util/rng";
import { ScriptedProvider, blankDb, count, dec, idOf, makeGateway, ok } from "./helpers";

const log = logger("test");
const world = () => { const db = blankDb(); applyNewcomers(db); return db; };
const hollisId = (db: DB) => idOf(db, NOTICER_USERNAME);
const follows = (db: DB, who: string, whom: string) => !!db.prepare(`SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?`).get(idOf(db, who), idOf(db, whom));
/** the machine words he must never reach for: his town is a stage, and he himself is flesh and bone */
/** What seamLine must never do: tell him to number it, which question to close with, how a real town behaves, or what to look at from the side. */
const SEAM_ORDERS = /\bnumber\b|from the side|rhyme|different mouths|kindly|lying|real and checkable|quote it|point at|ask (them|her|him)|a real town|\bset action\b/i;
const MYSTERY = /\bwall|bricked|\bdoor\b|\bboat|\bferry|lighthouse|\bsea\b|timetable/i;
const NOTHING_NEW_RE = /come round twice|repeated anybody|turns up twice/;
const MACHINE = /\bAI\b|\ba\.i\.|\bbots?\b|\brobots?\b|\bchatbots?\b|artificial|language model|simulat\w*|\bLLM\b|\bNPC\b|algorithm\w*|\bprogram(s|med)?\b|\bprompt\b|\bserver\b|\bdatabase\b|\bcode\b|digital|virtual|\bmachines?\b|\bmodel\b/i;

describe("Hollis Greaves, the Noticer: the character sheet", () => {
  const sheet = JSON.stringify(HOLLIS);

  it("is a believable person with a real life, a daughter, a trade and a reason to notice", () => {
    expect(HOLLIS).toMatchObject({ username: "hollis_notices", name: "Hollis Greaves", occupation: "stage carpenter at the Vesper Playhouse", age: 47 });
    expect(HOLLIS.lifeHistory).toMatch(/Playhouse/);
    expect(HOLLIS.family).toMatch(/Wynn/);
    expect(HOLLIS.identity.wild).toMatchObject({ kind: NOTICER_KIND, tag: "THE NOTICER" });
    expect(HOLLIS.identity.wild!.tag.length).toBeLessThanOrEqual(24);
    expect(HOLLIS.identity.wild!.behaviours.length).toBeGreaterThanOrEqual(4);
  });

  it("never reaches for a machine's vocabulary, anywhere in his sheet: he doubts the TOWN, in the theatre's words", () => {
    expect(sheet).not.toMatch(MACHINE);
    expect(sheet).not.toMatch(/\bfictional\b|\bexperiment\b|dead (world|internet)/i); // nor the site's own name or framing
    const persona = HOLLIS.identity.wild!.persona;
    for (const w of ["the set", "the stage", "a seam", "the dark seats", "the audience"]) expect(persona, w).toContain(w);
  });

  it("is certain of his own reality: it's the harbour he doubts, not himself", () => {
    expect(HOLLIS.identity.wild!.persona).toMatch(/flesh and bone/);
    expect(HOLLIS.identity.wild!.persona).toMatch(/sure of YOURSELF/);
    expect(HOLLIS.identity.wild!.persona).toMatch(/It is the TOWN you doubt/);
  });

  it("keeps it gentle: nothing hateful, sexual or harmful, nothing about the real world, and his lines pass the same filters as everybody's", () => {
    const texts = [HOLLIS.identity.wild!.persona, HOLLIS.bio, HOLLIS.lifeHistory, ...HOLLIS.identity.wild!.behaviours, ...HOLLIS.voice.examples!, ...HOLLIS.identity.catchphrases, ...HOLLIS.beliefs];
    for (const t of texts) {
      expect(contentViolation(t), t.slice(0, 40)).toBeNull();
      expect(integrityViolation(t), t.slice(0, 40)).toBeNull();
    }
    expect(HOLLIS.identity.wild!.persona).toMatch(/never hateful|nothing sexual/);
    expect(HOLLIS.identity.wild!.persona).toMatch(/nothing about real-world events/);
  });

  it("the sort of thing he says is allowed to be said, while a resident owning up to being a machine still is not", () => {
    for (const fine of ["SEAM 31. Three people this week were 'running on fumes'. A real town doesn't rhyme this much.", "I'm not saying anyone is lying. I'm saying somebody is watching from the dark seats.", "Port Vesper is a set and I can see the tape.", "I'm flesh and bone, it's the harbour that's painted."]) expect(integrityViolation(fine), fine).toBeNull();
    for (const bad of ["I'm an AI, and this town is a simulation", "as a language model I can't say", "I was programmed to notice seams"]) expect(integrityViolation(bad), bad).toBeTruthy();
  });

  it("only knows people who exist in the founding cast, and each tie makes sense from both sides", () => {
    const names = FOUNDERS.map((f) => f.username);
    expect(names).not.toContain(NOTICER_USERNAME);
    expect(names).toContain(HOLLIS.identity.wild!.nemesis);
    for (const t of HOLLIS_TIES) {
      expect(names, t.with).toContain(t.with);
      for (const side of [t.his, t.theirs]) { expect(side.sum.length).toBeGreaterThan(40); expect(contentViolation(side.sum)).toBeNull(); expect(side.sum).not.toMatch(MACHINE); }
    }
    expect(HOLLIS_TIES.some((t) => t.theyFollowHim)).toBe(true); // he arrives with one believer
    expect(HOLLIS_TIES.some((t) => !t.theyFollowHim)).toBe(true); // and people who aren't
  });

  it("lives at night: asleep through the morning, up for the evening and the small hours", () => {
    const c = { schedule: { ...HOLLIS.schedule } } as Parameters<typeof availabilityAt>[0];
    c.schedule = { wake: 13, sleep: 5, workStart: null, workEnd: null, workDays: [], ...HOLLIS.schedule } as typeof c.schedule;
    const at = (h: number) => availabilityAt(c, Date.UTC(2026, 9, 27, h));
    expect([at(7), at(10), at(12)]).toEqual(["asleep", "asleep", "asleep"]);
    expect([at(14), at(19), at(22), at(2)]).toEqual(["free", "free", "free", "free"]);
  });
});

describe("moving him into a world", () => {
  it("adds him once, to a world that is already running: one more resident, awake, wild, with his own mind and goals", () => {
    const db = blankDb();
    expect(count(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='ai'`)).toBe(50);
    expect(getNoticer(db)).toBeNull();
    expect(applyNewcomers(db)).toEqual({ added: ["hollis_notices"], skipped: [] });
    expect(count(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='ai'`)).toBe(51);
    expect(getFlag(db, NEWCOMERS_VERSION)).toBe("1");
    const c = getCharacter(db, hollisId(db))!;
    expect(c).toMatchObject({ kind: "ai", isDormant: false, occupation: "stage carpenter at the Vesper Playhouse", origin: "newcomer" });
    expect(c.identity.wild?.kind).toBe(NOTICER_KIND);
    expect(c.traits.openness).toBeCloseTo(0.95);
    expect(getNoticer(db)).toMatchObject({ id: c.id, username: "hollis_notices" });
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND content LIKE 'My thing:%'`, c.id)).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND content LIKE 'A moment that shaped me:%'`, c.id)).toBe(2);
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND content LIKE 'A private truth%Wynn%'`, c.id)).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM goals WHERE char_id = ? AND is_public = 1`, c.id)).toBe(2);
    expect(count(db, `SELECT COUNT(*) AS n FROM community_members WHERE char_id = ?`, c.id)).toBe(3);
  });

  it("running it again changes nothing, even when forced", () => {
    const db = world();
    expect(applyNewcomers(db)).toEqual({ added: [], skipped: [] });
    expect(applyNewcomers(db, { force: true })).toEqual({ added: [], skipped: ["hollis_notices"] });
    expect(count(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='ai'`)).toBe(51);
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND content LIKE 'My thing:%'`, hollisId(db))).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM follows WHERE followee_id = ?`, hollisId(db))).toBe(1);
  });

  it("arrives with the people he already knows: a believer who follows him, a neighbour, a sceptic, each seen differently from each side", () => {
    const db = world();
    expect(follows(db, "wren_wonders", NOTICER_USERNAME)).toBe(true);
    expect(follows(db, NOTICER_USERNAME, "wren_wonders")).toBe(true);
    expect(follows(db, NOTICER_USERNAME, "cormac_deckhand")).toBe(true);
    expect(follows(db, "cormac_deckhand", NOTICER_USERNAME)).toBe(false);
    expect(follows(db, "pernille_books", NOTICER_USERNAME)).toBe(false);
    expect(noticerFollowers(db, hollisId(db))).toBe(1);
    const rel = (a: string, b: string) => db.prepare(`SELECT trust, tension, status FROM relationships WHERE char_id = ? AND other_id = ?`).get(idOf(db, a), idOf(db, b)) as any;
    expect(rel("wren_wonders", NOTICER_USERNAME).trust).toBeGreaterThan(0.6);
    expect(rel("pernille_books", NOTICER_USERNAME).tension).toBeGreaterThan(0.3);
    expect(rel("pernille_books", NOTICER_USERNAME).trust).toBeLessThan(rel(NOTICER_USERNAME, "pernille_books").trust);
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND kind = 'relationship' AND content LIKE '%Hollis%'`, idOf(db, "wren_wonders"))).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM interactions WHERE kind = 'backstory' AND (a_id = ? OR b_id = ?)`, hollisId(db), hollisId(db))).toBe(3);
    // the town can tell who he is
    expect(count(db, `SELECT COUNT(*) AS n FROM person_facts WHERE about_id = ? AND char_id = ?`, hollisId(db), idOf(db, "wren_wonders"))).toBeGreaterThan(0);
  });

  it("a world where one of those residents is missing still gets him, and the other ties", () => {
    const db = blankDb();
    db.prepare(`UPDATE characters SET username = 'someone_else_entirely' WHERE username = 'wren_wonders'`).run();
    expect(() => applyNewcomers(db)).not.toThrow();
    expect(getNoticer(db)).toBeTruthy();
    expect(noticerFollowers(db, hollisId(db))).toBe(0);
    expect(follows(db, NOTICER_USERNAME, "cormac_deckhand")).toBe(true);
  });

  it("a visitor who happened to take his handle first can't be overwritten or turned into him", () => {
    const db = blankDb();
    db.prepare(`UPDATE characters SET username = 'hollis_notices' WHERE username = 'priya_r'`).run(); // anything already using the name
    expect(applyNewcomers(db)).toEqual({ added: [], skipped: ["hollis_notices"] });
    expect(count(db, `SELECT COUNT(*) AS n FROM characters WHERE username = 'hollis_notices'`)).toBe(1);
    expect(getNoticer(db)).toBeNull();
  });

  it("gets his first turn on its own, like anyone without one (maintenance does this), and doesn't push anybody else out of the active set", () => {
    const db = world();
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE char_id = ? AND kind='agent_turn'`, hollisId(db))).toBe(0);
    expect(scheduleMissingTurns(db, Date.now(), 1000)).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE char_id = ? AND kind='agent_turn' AND status='queued'`, hollisId(db))).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='ai' AND is_dormant = 0`)).toBe(51);
    // the active-set limit used to be 50: with a 51st resident the town would have quietly put its quietest person to sleep
    expect(rebalanceActiveSet(db)).toEqual({ parked: 0, woken: 0 });
    expect(count(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='ai' AND is_dormant = 1`)).toBe(0);
  });

  it("shows up as a wild resident, with a public label and headline but never his private brief", () => {
    const db = world();
    expect(listPeople(db, { wild: true })).toHaveLength(19);
    const p = getProfile(db, "hollis_notices")!;
    expect(p.wild).toEqual({ tag: "THE NOTICER", headline: HOLLIS.identity.wild!.headline });
    expect(p.followerCount).toBe(1);
    const blob = JSON.stringify([p, listPeople(db, { wild: true })]);
    expect(blob).not.toMatch(/flesh and bone|"behaviours"|"nemesis"|"persona"\s*:|Wynn's Sunday call|never hateful|sure of YOURSELF/i);
  });

  it("his persona names what he is known for, and the one he wants to convince", () => {
    const db = world();
    const persona = buildPersona(getCharacter(db, hollisId(db))!);
    expect(persona).toMatch(/YOU ARE Hollis Greaves \(he\/him\), @hollis_notices/);
    expect(persona).toMatch(/YOUR THING[\s\S]*Port Vesper is built, like a stage set/);
    expect(persona).toMatch(/THE ONE YOU CAN'T LEAVE ALONE: @pernille_books/);
    expect(persona).toMatch(/SEAM 31\./); // his voice examples
  });
});

describe("his evidence is real: a seam is something that actually repeated", () => {
  /** several different residents saying the same thing lately (the "sad crisps" effect the town fights in everyone else) */
  function repeat(db: DB, phrase: string, by: string[]) {
    // only the phrase is shared: each author frames it differently, so nothing else repeats
    const frames = [(p: string) => `ugh, ${p}`, (p: string) => `${p} is back, sorry`, (p: string) => `who else has ${p} today`, (p: string) => `my neighbour mentioned ${p} twice`];
    by.forEach((u, i) => createPost(db, { authorId: idOf(db, u), text: frames[i % frames.length](phrase), source: "seed", quiet: true }));
  }
  const now = (db: DB) => simNow(db);

  it("points at a phrase that came out of several different mouths, and says how many", () => {
    const db = world();
    repeat(db, "the sad crisps", ["priya_r", "daxattack", "kabir_marinebio"]);
    const line = seamLine(db, { id: hollisId(db) }, now(db), { next: () => 0 });
    expect(line).toMatch(/“sad crisps”/);
    expect(line).toMatch(/\b3\b/);
    expect(line).toMatch(/different|separate/);
    expect(line).not.toMatch(MACHINE);
    expect(line).not.toMatch(SEAM_ORDERS);
  });

  it("points at an opening a lot of people used (they all started with the same word)", () => {
    const db = world();
    for (const u of ["priya_r", "daxattack", "kabir_marinebio", "rafa_moves"]) createPost(db, { authorId: idOf(db, u), text: `Whatever ${u} thinks of it, the ${u.length} harbour lights are on`, source: "seed", quiet: true });
    expect(seamLine(db, { id: hollisId(db) }, now(db), { next: () => 0.99 })).toMatch(/“whatever”/);
  });

  it("never counts his own posts as a seam in other people (he's excluded), and says so honestly when nothing has repeated", () => {
    const db = world();
    repeat(db, "the lamp outside the library", ["hollis_notices"]);
    const line = seamLine(db, { id: hollisId(db) }, now(db), { next: () => 0 });
    expect(NOTHING_NEW_RE.test(line), line).toBe(true);
    expect(line).not.toMatch(MACHINE);
    expect(line).not.toMatch(SEAM_ORDERS);
    expect(line).not.toMatch(MYSTERY);
  });

  it("only looks at the last day", () => {
    const db = world();
    repeat(db, "the sad crisps", ["priya_r", "daxattack", "kabir_marinebio"]);
    expect(seamLine(db, { id: hollisId(db) }, now(db) + 3 * 24 * 3_600_000, { next: () => 0 })).toMatch(NOTHING_NEW_RE);
  });

  it("is said in several sentence shapes, never as an order, and none of them is a machine word or a town mystery", () => {
    const shapes = new Set<string>();
    for (let i = 0; i < 40; i++) {
      const db = world();
      repeat(db, "the sad crisps", ["priya_r", "daxattack", "kabir_marinebio"]);
      for (const u of ["priya_r", "daxattack", "kabir_marinebio", "rafa_moves"]) createPost(db, { authorId: idOf(db, u), text: `Whatever ${u} thinks of it, the ${u.length} harbour lights are on`, source: "seed", quiet: true });
      let x = (i + 1) * 0.37;
      const line = seamLine(db, { id: hollisId(db) }, now(db), { next: () => (x = (x * 7.31 + 0.113) % 1) });
      shapes.add(line.replace(/“[^”]+”/g, "“X”").replace(/\b\d+\b/g, "N"));
      expect(line).not.toMatch(MACHINE);
      expect(line).not.toMatch(MYSTERY);
      expect(line).not.toMatch(SEAM_ORDERS);
      expect(line).not.toMatch(/[?]/); // it never hands him a closing question
      expect(line.length).toBeLessThan(140);
      expect(JSON.parse(JSON.stringify(line))).toBe(line);
    }
    expect(shapes.size).toBeGreaterThanOrEqual(5);
  });

  it("does not hand him the same piece of evidence twice within four days, and does again after that", () => {
    const db = world();
    repeat(db, "the sad crisps", ["priya_r", "daxattack", "kabir_marinebio"]);
    const t = now(db);
    const first = seamLine(db, { id: hollisId(db) }, t, { next: () => 0 });
    expect(first).toMatch(/sad crisps/);
    const again = seamLine(db, { id: hollisId(db) }, t + 3_600_000, { next: () => 0 });
    expect(again).not.toMatch(/sad crisps/);
    expect(NOTHING_NEW_RE.test(again), again).toBe(true);
    // a second, different phrase is still on offer while the first one rests
    repeat(db, "the lost umbrella", ["priya_r", "rafa_moves", "daxattack"]);
    expect(seamLine(db, { id: hollisId(db) }, t + 2 * 3_600_000, { next: () => 0 })).toMatch(/lost umbrella/);
    // the rest is four days: still resting on day three, due again after day four (posts must be fresh to count)
    const later = t + 4.5 * 24 * 3_600_000;
    repeat(db, "the sad crisps", ["priya_r", "daxattack", "kabir_marinebio"]); // (same sim time as the rest: use the clock below)
    db.prepare(`UPDATE posts SET sim_time = ?`).run(later);
    expect(seamLine(db, { id: hollisId(db) }, later, { next: () => 0 })).toMatch(/sad crisps|lost umbrella/);
  });

  it("a bad flag value does not break it", () => {
    const db = world();
    db.prepare(`INSERT INTO settings (key, value, updated_real) VALUES ('flag.noticer.seams', ?, 0)`).run(JSON.stringify("{not json"));
    repeat(db, "the sad crisps", ["priya_r", "daxattack", "kabir_marinebio"]);
    expect(seamLine(db, { id: hollisId(db) }, now(db), { next: () => 0 })).toMatch(/sad crisps/);
  });
});

describe("his recruiting is aimed", () => {
  it("offers one resident who might listen: never himself, never someone already with him, never anyone he wrote to in the last days", () => {
    const db = world();
    const me = hollisId(db);
    const dmd = ["rafa_moves", "cormac_deckhand"];
    for (const u of dmd) sendMessage(db, { fromId: me, toId: idOf(db, u), text: "have you ever looked at the ferry from the side?", delayMs: 0 });
    const seen = new Set<string>();
    let seed = 1;
    const r = { next: () => ((seed = (seed * 16807) % 2147483647) / 2147483647) };
    for (let i = 0; i < 300; i++) {
      const line = recruitLine(db, { id: me }, simNow(db), r);
      const who = /@([a-z0-9_]+) \(/.exec(line)![1];
      seen.add(who);
      expect(line).toMatch(/SOMEONE WHO MIGHT STAND WITH YOU/);
      expect(line).toMatch(/send_message/);
      expect(line).toMatch(/never a lecture/);
      expect(line).not.toMatch(MACHINE);
    }
    expect(seen.has("hollis_notices")).toBe(false);
    expect(seen.has("wren_wonders")).toBe(false); // already follows him
    for (const u of dmd) expect(seen.has(u), u).toBe(false);
    expect(seen.size).toBeGreaterThan(3); // and not always the same person
  });

  it("leans toward the open-minded and the odd-ideas crowd", () => {
    const db = world();
    const tally = new Map<string, number>();
    let seed = 7;
    const r = { next: () => ((seed = (seed * 16807) % 2147483647) / 2147483647) };
    for (let i = 0; i < 400; i++) {
      const who = /@([a-z0-9_]+) \(/.exec(recruitLine(db, { id: hollisId(db) }, simNow(db), r))![1];
      tally.set(who, (tally.get(who) ?? 0) + 1);
    }
    const openness = (u: string) => getCharacter(db, idOf(db, u))!.traits.openness;
    const picked = [...tally.keys()];
    const avg = picked.reduce((s, u) => s + openness(u), 0) / picked.length;
    const everyone = (db.prepare(`SELECT username FROM characters WHERE kind='ai'`).all() as { username: string }[]).map((x) => openness(x.username));
    expect(avg).toBeGreaterThan(everyone.reduce((a, b) => a + b, 0) / everyone.length);
  });

  it("counts what he has written lately (the cap on how many people he can approach in a day is built on it)", () => {
    const db = world();
    expect(noticerDmsToday(db, hollisId(db), simNow(db))).toBe(0);
    for (const u of ["rafa_moves", "teo_no_signal", "junopark"]) sendMessage(db, { fromId: hollisId(db), toId: idOf(db, u), text: "a small thing I noticed about your Tuesday", delayMs: 0 });
    expect(noticerDmsToday(db, hollisId(db), simNow(db))).toBe(3);
    expect(noticerDmsToday(db, hollisId(db), simNow(db) + 2 * 24 * 3_600_000)).toBe(0);
  });
});

describe("what everybody else is told is theirs to decide", () => {
  const noticer = { id: "chr_h", username: "hollis_notices", name: "Hollis Greaves" };
  const person = (openness: number) => ({ id: "chr_x", traits: { openness } as never });
  const lines = (o: { follows?: boolean; contact?: boolean; inFeed?: boolean; roll?: number; openness?: number }) =>
    noticerLinesForOthers(blankDb(), person(o.openness ?? 0.5), { noticer, follows: new Set(o.follows ? [noticer.id] : []), contact: !!o.contact, inFeed: !!o.inFeed, rand: { next: () => o.roll ?? 0.5 } });

  it("somebody who has never met him hears nothing about him", () => {
    expect(lines({})).toEqual([]);
    expect(lines({ inFeed: false, contact: false, roll: 0 })).toEqual([]);
  });

  it("somebody he has written to is handed the option to follow him, in a lean that matches their temperament, and told it's their call", () => {
    const [open] = lines({ contact: true, openness: 0.9 });
    const [mid] = lines({ contact: true, openness: 0.5 });
    const [closed] = lines({ contact: true, openness: 0.1 });
    expect(open).toMatch(/stuck with you/);
    expect(mid).toMatch(/not sure what to make of it/);
    expect(closed).toMatch(/sounds like nonsense to you, and you can say so/);
    for (const l of [open, mid, closed]) {
      expect(l).toMatch(/You decide from who YOU are/);
      expect(l).toMatch(/follow him \(action follow, target @hollis_notices\)/);
      expect(l).toMatch(/if it's silly, say so/);
      expect(l).toMatch(/never yourself: you are certain you're a real person/);
      expect(l).not.toMatch(MACHINE);
    }
  });

  it("somebody who only saw him in their feed is sometimes (about one time in five) offered the same", () => {
    expect(lines({ inFeed: true, roll: 0.5 })).toEqual([]);
    expect(lines({ inFeed: true, roll: 0.1 })).toHaveLength(1);
  });

  it("someone already following him is never pitched again, and now and then notices a seam of their own", () => {
    expect(lines({ follows: true, contact: true, roll: 0.99 })).toEqual([]);
    const [echo] = lines({ follows: true, roll: 0.05 });
    expect(echo).toMatch(/YOU'VE BEEN FOLLOWING @hollis_notices/);
    expect(echo).toMatch(/in your own words/);
    expect(echo).toMatch(/theatre's words/);
    expect(echo).not.toMatch(/follow him \(action follow/);
    expect(echo).not.toMatch(MACHINE);
  });
});

describe("in a real turn", () => {
  const setup = (handler: ConstructorParameters<typeof ScriptedProvider>[0]) => {
    const db = world();
    const provider = new ScriptedProvider(handler);
    const { gateway } = makeGateway(db, provider, 3);
    setRng({ next: () => 0.99 }); // no random shortcuts: fully deterministic
    db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 1, running = 1`).run(Date.UTC(2026, 9, 27, 20), Date.now());
    return { db, provider, gateway };
  };
  const dueTurn = (db: DB, username: string, priority = 20) => {
    const id = idOf(db, username);
    scheduleMissingTurns(db, Date.now(), 1000);
    db.prepare(`UPDATE jobs SET run_at = 9e15 WHERE kind='agent_turn' AND char_id <> ?`).run(id);
    db.prepare(`UPDATE jobs SET run_at = 0, priority = ? WHERE kind='agent_turn' AND char_id = ?`).run(priority, id);
    return claimJobs(db, 5, Date.now(), "t", 60_000).find((j) => j.charId === id)!;
  };

  it("he posts a numbered seam in the theatre's words (his own habit; the prompt no longer tells him to), and the model is told who he is and what he has actually noticed", async () => {
    const { db, provider, gateway } = setup(() => ok(dec({ action: "post", text: "SEAM 32. The gull is on the same rail again. Have you looked at it from the side?", tone: "curious" })));
    for (const u of ["priya_r", "daxattack", "kabir_marinebio"]) createPost(db, { authorId: idOf(db, u), text: "all good, running on fumes today folks", source: "seed", quiet: true });
    setRng({ next: () => 0 }); // every chance fires: the seam and the recruiting line are both on the page
    await runAgentTurn({ db, gateway, log }, dueTurn(db, NOTICER_USERNAME));
    const sent = provider.calls[0].input;
    expect(sent.system[1].text).toMatch(/YOU ARE Hollis Greaves/);
    expect(sent.system[1].text).toMatch(/flesh and bone/);
    expect(sent.user).toMatch(/“running on fumes”|“[a-z ]+” (has|have|has begun|shows)/);
    const seam = sent.user.split("\n\n").find((x: string) => /running on fumes|fumes today/.test(x) && !/^(PHRASES|WHAT YOU|YOUR RECENT|YOUR FEED|PRIVATE)/.test(x) && x.length < 200)!;
    expect(seam).toBeTruthy();
    expect(seam).not.toMatch(SEAM_ORDERS);
    expect(sent.user).not.toMatch(/A SEAM YOU HAVE JUST SPOTTED|different mouths/);
    expect(sent.user).toMatch(/SOMEONE WHO MIGHT STAND WITH YOU: @/);
    expect(db.prepare(`SELECT text FROM posts WHERE author_id = ?`).get(hollisId(db))).toMatchObject({ text: expect.stringContaining("SEAM 32.") });
  });

  it("a resident he has written to can follow him of their own accord, and that is how his following grows", async () => {
    const { db, provider, gateway } = setup(() => ok(dec({ action: "follow", target: "@hollis_notices", tone: "curious", memory_note: "Hollis says the ferry looks painted. I can't stop looking now." })));
    sendMessage(db, { fromId: hollisId(db), toId: idOf(db, "rafa_moves"), text: "Rafa. You said 'you'll see' to three people on Tuesday. Same words. Have you ever looked at it from the side?", delayMs: 0 });
    expect(noticerFollowers(db, hollisId(db))).toBe(1);
    await runAgentTurn({ db, gateway, log }, dueTurn(db, "rafa_moves", 62));
    expect(provider.calls[0].input.user).toMatch(/has been going on about the town having “seams”/);
    expect(provider.calls[0].input.user).toMatch(/follow him \(action follow, target @hollis_notices\)/);
    expect(follows(db, "rafa_moves", NOTICER_USERNAME)).toBe(true);
    expect(noticerFollowers(db, hollisId(db))).toBe(2);
    expect(db.prepare(`SELECT status FROM agent_actions WHERE char_id = ?`).get(idOf(db, "rafa_moves"))).toMatchObject({ status: "executed" });
  });

  it("a resident can equally say no, and nothing makes them follow", async () => {
    const { db, gateway } = setup(() => ok(dec({ action: "send_message", target: "@hollis_notices", text: "Hollis, it's a ferry. It runs on time because people drive it.", tone: "dismissive" })));
    sendMessage(db, { fromId: hollisId(db), toId: idOf(db, "pernille_books"), text: "Pernille. I've brought you the notebook. Every seam is dated.", delayMs: 0 });
    await runAgentTurn({ db, gateway, log }, dueTurn(db, "pernille_books", 62));
    expect(follows(db, "pernille_books", NOTICER_USERNAME)).toBe(false);
    expect(noticerFollowers(db, hollisId(db))).toBe(1);
  });

  it("a follower is nudged to notice something of their own, and one who doesn't follow him is not", async () => {
    const follower = setup(() => ok(dec()));
    setRng({ next: () => 0 });
    const ctxF = buildContext(follower.db, idOf(follower.db, "wren_wonders"), { reason: "own rhythm", triggerEventId: null, priority: 20 })!;
    expect(ctxF.prompt).toMatch(/YOU'VE BEEN FOLLOWING @hollis_notices/);
    const stranger = setup(() => ok(dec()));
    setRng({ next: () => 0 });
    const ctxS = buildContext(stranger.db, idOf(stranger.db, "kabir_marinebio"), { reason: "own rhythm", triggerEventId: null, priority: 20 })!;
    expect(ctxS.prompt).not.toMatch(/hollis_notices|seams/i);
    expect(ctxS.prompt).not.toMatch(/FOLLOWING @hollis/);
  });

  it("the whole thing is invisible in a world where he hasn't moved in: nobody is told anything and nothing breaks", () => {
    const db = blankDb();
    setRng({ next: () => 0 });
    for (const u of ["wren_wonders", "kabir_marinebio", "pernille_books"]) {
      const ctx = buildContext(db, idOf(db, u), { reason: "own rhythm", triggerEventId: null, priority: 20 })!;
      expect(ctx.prompt, u).not.toMatch(/hollis|SEAM|seams/i);
    }
  });

  it("his own prompt gets the seam and the recruiting line only sometimes, and the recruiting line stops after he has written to four people in a day", () => {
    const db = world();
    const prompt = (r: number) => { setRng({ next: () => r }); return buildContext(db, hollisId(db), { reason: "own rhythm", triggerEventId: null, priority: 20 })!.prompt; };
    expect(prompt(0)).toMatch(/SOMEONE WHO MIGHT STAND WITH YOU/);
    expect(prompt(0.99)).not.toMatch(/SOMEONE WHO MIGHT STAND WITH YOU/);
    expect(prompt(0.99)).not.toMatch(NOTHING_NEW_RE); // evidence only on some turns
    expect(prompt(0)).toMatch(NOTHING_NEW_RE); // (nothing has repeated in this world: he is told so, plainly)
    for (const u of ["rafa_moves", "teo_no_signal", "junopark", "amir_frames"]) sendMessage(db, { fromId: hollisId(db), toId: idOf(db, u), text: "one small thing about your week", delayMs: 0 });
    expect(prompt(0)).not.toMatch(/SOMEONE WHO MIGHT STAND WITH YOU/);
  });
});
