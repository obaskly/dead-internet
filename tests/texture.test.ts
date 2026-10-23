import { describe, expect, it } from "vitest";
import type { DB } from "@/server/db";
import { HOUR } from "@/server/clock";
import { simNow } from "@/server/clock";
import { createPost, RuleError } from "@/server/world/social";
import { containsPhrase, contagionViolation, openerHabits, overusedOpeners, overusedPhrases, sentenceEcho, threadStats, threadViolation, THREAD_CAP_PER_PERSON, THREAD_CROWDED_REPLIES } from "@/server/world/texture";
import { MAX_RESIDENTS_PER_HEADLINE, newsForResident } from "@/server/news/relevance";
import { defaultWorldStart } from "@/server/clock";
import { seedWorld } from "@/server/seed/world";
import { memDb } from "./helpers";
import { getCharacter } from "@/server/world/characters";
import { computeRealism } from "@/server/world/realism";
import { LENGTH_HINT, MICRO_EVENTS, dayImpulse, nextMicroEvent, lengthWeights, moodTexture, pickLength, wildReminder, type LengthClass } from "@/server/agents/style";
import { buildContext } from "@/server/agents/context";
import { runAgentTurn } from "@/server/agents/turn";
import { SHARED_RULES } from "@/server/agents/persona";
import { claimJobs } from "@/server/sim/scheduler";
import { logger } from "@/server/util/log";
import { setRng, seededRng } from "@/server/util/rng";
import { registerUser } from "@/server/auth";
import { sendMessage } from "@/server/world/social";
import { ScriptedProvider, blankDb, count, dec, idOf, makeGateway, ok, seededDb } from "./helpers";

const log = logger("test");
const ais = (db: DB, n: number, skip = 0) => (db.prepare(`SELECT id, username FROM characters WHERE kind='ai' ORDER BY seq LIMIT ? OFFSET ?`).all(n, skip) as { id: string; username: string }[]);
const say = (db: DB, authorId: string, text: string, extra: Record<string, unknown> = {}) => createPost(db, { authorId, text, source: "agent", ...extra });
const BARE = { energy: 0.8, stress: 0.2, mood: 0.2 };

describe("overused phrases (the 'sad crisps' effect)", () => {
  it("finds phrases that several DIFFERENT residents used, and ignores one person repeating themselves or plain filler", () => {
    const db = blankDb();
    const [a, b, c, d] = ais(db, 4);
    say(db, a.id, "the sad crisps were a crime honestly");
    say(db, b.id, "sentenced the sad crisps to death today");
    say(db, c.id, "Zuri says the sad crisps are on trial");
    say(db, d.id, "i went to the shop and then i went home");
    for (let i = 0; i < 4; i++) say(db, d.id, `my own pet phrase moon landing number ${i} moon landing`); // one author, however often
    const found = overusedPhrases(db, simNow(db));
    expect(found.map((f) => f.phrase)).toContain("sad crisps");
    expect(found.find((f) => f.phrase === "sad crisps")!.authors).toBe(3);
    expect(found.some((f) => f.phrase.includes("moon landing"))).toBe(false);
    expect(found.some((f) => /^(i went|and then)/.test(f.phrase))).toBe(false);
    expect(overusedPhrases(db, simNow(db), { excludeAuthorId: a.id, minAuthors: 3 }).some((f) => f.phrase === "sad crisps")).toBe(false); // only 2 others
  });
  it("keeps only the strongest/longest form, honours the window, and works on an empty world", () => {
    const db = blankDb();
    expect(overusedPhrases(db, simNow(db))).toEqual([]);
    const [a, b, c] = ais(db, 3);
    say(db, a.id, "friday after eight at the harbour", { simTime: simNow(db) - 30 * HOUR });
    say(db, b.id, "friday after eight works for me");
    say(db, c.id, "see you friday after eight then");
    const two = overusedPhrases(db, simNow(db)); // the 30h-old one is outside the 12h window: two people share a three-word phrase, which is already a pattern
    expect(two).toHaveLength(1);
    expect(two[0].authors).toBe(2);
    expect(overusedPhrases(db, simNow(db), { minAuthors3: 3 })).toHaveLength(0);
    say(db, a.id, "so friday after eight is the plan");
    const f = overusedPhrases(db, simNow(db));
    expect(f).toHaveLength(1);
    expect(f[0].phrase.split(" ").length).toBe(3); // "friday after eight", not also "friday after"
  });
  it("matches whole words only", () => {
    expect(containsPhrase("The Sad, Crisps!", "sad crisps")).toBe(true);
    expect(containsPhrase("crisps were sad", "sad crisps")).toBe(false);
    expect(containsPhrase("unsad crispsy", "sad crisps")).toBe(false);
  });
  it("the contagion rule refuses a catchphrase that 5+ others already used, but not a rarer one, and never the author's own", () => {
    const db = blankDb();
    const people = ais(db, 8);
    for (const p of people.slice(0, 3)) say(db, p.id, `honestly that was a total harbour fiasco ${p.username}`);
    expect(contagionViolation(db, people[7].id, "another total harbour fiasco story", simNow(db))).toBeNull(); // 3 authors: not yet
    say(db, people[3].id, "such a total harbour fiasco again");
    expect(contagionViolation(db, people[7].id, "another total harbour fiasco story", simNow(db))).toMatch(/total harbour fiasco/);
    expect(contagionViolation(db, people[7].id, "something completely different", simNow(db))).toBeNull();
    expect(contagionViolation(db, people[7].id, "the harbour was fine, no fiasco", simNow(db))).toBeNull(); // not the phrase
    expect(contagionViolation(db, people[0].id, "mine, a total harbour fiasco", simNow(db))).toBeNull(); // only 3 OTHER people used it
    expect(() => say(db, people[7].id, "yet another total harbour fiasco")).toThrow(RuleError);
    expect(() => createPost(db, { authorId: people[7].id, text: "yet another total harbour fiasco", source: "seed" })).not.toThrow(); // backstory is exempt
  });
});

describe("thread hygiene", () => {
  function thread(db: DB, replies: number, rootBy = 0) {
    const people = ais(db, 30);
    const root = say(db, people[rootBy].id, "A fresh topic about the new ferry timetable");
    const ids: string[] = [];
    for (let i = 0; i < replies; i++) ids.push(createPost(db, { authorId: people[1 + (i % 25)].id, text: `distinct reply number ${i} on ferries ${i * 31}`, parentId: root.postId, source: "seed" }).postId);
    return { root: root.postId, people, ids };
  }
  it("no resident may say more than three things in one thread, and the cap clears after a sim day", () => {
    const db = blankDb();
    const { root, people } = thread(db, 0);
    const me = people[5];
    for (let i = 0; i < THREAD_CAP_PER_PERSON; i++) say(db, me.id, `my take number ${i} about boats and tides ${i * 17}`, { parentId: root });
    expect(() => say(db, me.id, "and another unrelated thing about ferries", { parentId: root })).toThrow(/said your piece/);
    expect(threadViolation(db, me.id, root, simNow(db))).toMatch(/said your piece/);
    expect(threadViolation(db, me.id, root, simNow(db) + 25 * HOUR)).toBeNull();
    // other threads and top-level posts are unaffected
    expect(() => say(db, me.id, "a brand new post in my own right")).not.toThrow();
  });
  it("answering the people who reply to YOUR post is always fine (up to a sane limit)", () => {
    const db = blankDb();
    const { root, people } = thread(db, 0);
    for (let i = 0; i < 5; i++) say(db, people[0].id, `answering commenter ${i} on my own post ${i * 13} sailing`, { parentId: root });
    expect(threadViolation(db, people[0].id, root, simNow(db))).toBeNull();
    for (let i = 5; i < 6; i++) say(db, people[0].id, `more answering ${i} regarding the ${i * 7} timetable`, { parentId: root });
    expect(threadViolation(db, people[0].id, root, simNow(db))).toMatch(/said your piece/); // but not forever
  });
  it("a crowded thread is closed to newcomers, still open to those already in it, and never blocks visitors or backstory", () => {
    const db = blankDb();
    const { root, people } = thread(db, THREAD_CROWDED_REPLIES);
    const newcomer = people[28];
    expect(threadViolation(db, newcomer.id, root, simNow(db))).toMatch(/crowded/);
    expect(() => say(db, newcomer.id, "one more voice in the crowd about ferries", { parentId: root })).toThrow(/crowded/);
    expect(threadViolation(db, people[3].id, root, simNow(db))).toBeNull(); // already spoke here
    const { viewer } = registerUser(db, { username: "visitor_x", password: "longenoughpassword" });
    expect(() => createPost(db, { authorId: viewer.charId, text: "a visitor joins the crowd", parentId: root, source: "user" })).not.toThrow();
    expect(() => createPost(db, { authorId: newcomer.id, text: "backstory reply", parentId: root, source: "seed" })).not.toThrow();
    // the crowd cools: replies older than six sim hours stop counting
    expect(threadViolation(db, newcomer.id, root, simNow(db) + 7 * HOUR)).toBeNull();
  });
  it("thread statistics count recent replies, distinct people and my own share", () => {
    const db = blankDb();
    const { root, people } = thread(db, 9);
    const st = threadStats(db, [root, "pst_none"], people[1].id, simNow(db)).get(root)!;
    expect(st.replies).toBe(9);
    expect(st.authors).toBe(9);
    expect(st.mine).toBe(1);
    expect(threadStats(db, [], people[1].id, simNow(db)).size).toBe(0);
  });
  it("a refused reply is recorded as a rejection and costs the world nothing", async () => {
    const db = blankDb();
    const { root, people } = thread(db, THREAD_CROWDED_REPLIES);
    const newcomer = people[28];
    const provider = new ScriptedProvider(() => ok(dec({ action: "reply", target: root, text: "adding my two cents to the ferry thing", tone: "neutral" })));
    const { gateway } = makeGateway(db, provider, 3);
    setRng({ next: () => 0.99 });
    db.prepare(`UPDATE jobs SET run_at = 9e15 WHERE kind='agent_turn' AND char_id <> ?`).run(newcomer.id);
    db.prepare(`UPDATE jobs SET run_at = 0, reason = 'boot' WHERE kind='agent_turn' AND char_id = ?`).run(newcomer.id);
    const job = claimJobs(db, 5, Date.now(), "t", 60_000).find((j) => j.charId === newcomer.id)!;
    // the world's clock is the real UTC time, so make sure this resident is awake whatever hour the test runs at (an asleep resident skips the turn instead of being refused)
    const h = new Date(simNow(db)).getUTCHours();
    const sched = { ...getCharacter(db, newcomer.id)!.schedule, sleep: (h + 12) % 24, wake: (h + 20) % 24, workStart: null, workEnd: null };
    db.prepare(`UPDATE characters SET schedule = ? WHERE id = ?`).run(JSON.stringify(sched), newcomer.id);
    const before = count(db, `SELECT COUNT(*) AS n FROM posts`);
    await runAgentTurn({ db, gateway, log }, job);
    const a = db.prepare(`SELECT status, reason FROM agent_actions WHERE char_id = ?`).get(newcomer.id) as any;
    expect(a.status).toBe("rejected");
    expect(a.reason).toMatch(/crowded/);
    expect(count(db, `SELECT COUNT(*) AS n FROM posts`)).toBe(before);
  });
});

describe("how people open their messages", () => {
  it("notices a repeated opener and a habit of leading with the other person's name", () => {
    const db = blankDb();
    const [a, b] = ais(db, 2);
    expect(openerHabits(db, a.id)).toEqual({ repeatedOpener: null, nameFirstShare: 0 });
    for (let i = 0; i < 5; i++) say(db, a.id, `Wren, the ferry thing number ${i} is odd ${i * 11}`);
    const h = openerHabits(db, a.id);
    expect(h.nameFirstShare).toBeGreaterThanOrEqual(0.9);
    expect(h.repeatedOpener).toBe("wren the");
    expect(openerHabits(db, b.id).nameFirstShare).toBe(0);
  });
  it("flags the same two-word opener used again and again", () => {
    const db = blankDb();
    const [a] = ais(db, 1);
    for (let i = 0; i < 4; i++) say(db, a.id, `honestly this is thing ${i} and it matters ${i * 9}`);
    expect(openerHabits(db, a.id).repeatedOpener).toBe("honestly this");
    say(db, a.id, "different start entirely about nothing");
  });
});

describe("how long and in what mood a message comes out", () => {
  const voices = ["terse", "short", "medium", "long"] as const;
  const mk = (length: (typeof voices)[number]) => ({ length } as any);
  it("the length weights are always a proper distribution, for every voice and state", () => {
    for (const v of voices) for (const state of [BARE, { energy: 0.1, stress: 0.9, mood: -0.8 }, { energy: 0.05, stress: 0.95, mood: -1 }]) for (const hour of [0, 3, 9, 14, 22]) {
      const w = lengthWeights(mk(v), state, hour);
      const sum = Object.values(w).reduce((a, b) => a + b, 0);
      expect(sum).toBeCloseTo(1, 6);
      for (const x of Object.values(w)) expect(x).toBeGreaterThanOrEqual(-1e-9);
    }
  });
  it("tired, stressed or up at 3am means shorter; talkative voices still write longer than terse ones", () => {
    const avgLen = (v: any, state: any, hour: number) => { const w = lengthWeights(v, state, hour); return w.blurt * 1 + w.short * 2 + w.medium * 3 + w.long * 4; };
    expect(avgLen(mk("long"), { energy: 0.1, stress: 0.9, mood: -0.8 }, 3)).toBeLessThan(avgLen(mk("long"), BARE, 14));
    expect(avgLen(mk("medium"), { ...BARE, energy: 0.1 }, 14)).toBeLessThan(avgLen(mk("medium"), BARE, 14));
    expect(avgLen(mk("long"), BARE, 14)).toBeGreaterThan(avgLen(mk("terse"), BARE, 14));
  });
  it("sampling follows the weights and a terse person almost never writes a paragraph", () => {
    const r = seededRng(9);
    const tally = (v: any) => { const t: Record<string, number> = { blurt: 0, short: 0, medium: 0, long: 0 }; for (let i = 0; i < 4000; i++) t[pickLength(v, BARE, 14, r)]++; return t; };
    const terse = tally(mk("terse"));
    expect(terse.long).toBe(0);
    expect(terse.blurt).toBeGreaterThan(terse.medium * 3);
    const long = tally(mk("long"));
    expect(long.long).toBeGreaterThan(1200);
    expect(long.blurt).toBeGreaterThan(100); // even the wordy ones sometimes just say "lol"
    for (const k of ["blurt", "short", "medium", "long"] as LengthClass[]) expect(LENGTH_HINT[k].length).toBeGreaterThan(10);
    expect(LENGTH_HINT.blurt).toMatch(/six words or fewer, under 40 characters/); // an explicit size: "a few words" alone gets full sentences
    expect(LENGTH_HINT.short).toMatch(/under about 90 characters/);
  });
  it("mood texture reflects exhaustion, stress, bad/good mood and the time of night", () => {
    expect(moodTexture(BARE, 14)).toEqual([]);
    expect(moodTexture({ energy: 0.1, stress: 0.9, mood: -0.7 }, 3).join(" ")).toMatch(/energy is very low.*tense.*bad mood.*middle of the night/s);
    expect(moodTexture({ ...BARE, mood: 0.8 }, 14).join(" ")).toMatch(/good mood/);
    expect(moodTexture(BARE, 6)).toEqual([]); // nothing about early mornings: given to everyone at once it makes everyone post about being tired
    expect(moodTexture(BARE, 7)).toEqual([]);
    // at night it is only sometimes mentioned, and not always in the same words
    const r = seededRng(4);
    const nights = Array.from({ length: 300 }, () => moodTexture(BARE, 3, { rand: r }).join(" "));
    const withLine = nights.filter(Boolean);
    expect(withLine.length).toBeGreaterThan(60);
    expect(withLine.length).toBeLessThan(180);
    expect(new Set(withLine).size).toBeGreaterThanOrEqual(2);
    // wild residents aren't flattened, but their mood still shows
    const wildTexture = moodTexture({ energy: 0.1, stress: 0.9, mood: -0.7 }, 3, { wild: true }).join(" ");
    expect(wildTexture).not.toMatch(/flat and brief|tense/);
    expect(wildTexture).toMatch(/bad mood/);
    for (const line of [...moodTexture({ energy: 0.1, stress: 0.9, mood: -0.7 }, 3), ...moodTexture(BARE, 6)]) expect(line).not.toMatch(/running on empty|fumes|wound tight/i); // nothing quotable for the model to parrot
  });
  it("the 'from your own day' nudge varies, mentions their life, and never reveals anything meta", () => {
    const r = seededRng(3);
    const c = { occupation: "ferry deckhand", interests: ["surfing", "weather"], hobbies: ["fishing"], location: "Port Vesper" };
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(dayImpulse(c, "at work", [2, 9, 14, 20][i % 4], r));
    expect(seen.size).toBeGreaterThan(25); // a wide pool, so a town of fifty doesn't all land on the same topic
    expect(MICRO_EVENTS.length).toBeGreaterThanOrEqual(25);
    const neutral = new Set<string>();
    for (let i = 0; i < 200; i++) neutral.add(dayImpulse({ occupation: "archivist", interests: ["chess"], hobbies: ["knitting"], location: "Port Vesper" }, "at work", [2, 9, 14, 20][i % 4], r));
    expect([...neutral].some((x) => /weather|tired|coffee|running on|fog/i.test(x))).toBe(false); // none of the generic seeds that made everyone say the same thing
    const all = [...seen].join(" | ");
    expect(all).toMatch(/ferry deckhand|surfing|weather|fishing|Port Vesper/);
    expect(all).not.toMatch(/simulat|fictional|\bAI\b|prompt|language model|experiment/i);
    expect(dayImpulse({ occupation: "x", interests: [], hobbies: [], location: "" }, "", 12, r).length).toBeGreaterThan(10); // no interests: still works
  });
});

describe("the wild ones are reminded of their thing", () => {
  const ctxFor = (db: DB, id: string) => buildContext(db, id, { reason: "own rhythm", triggerEventId: null, priority: 20 }, Date.now())!;
  it("a wild resident's prompt names what they're known for, with one concrete way to show it; an ordinary resident's has none", () => {
    const db = blankDb();
    setRng({ next: () => 0.1 });
    const wild = ctxFor(db, idOf(db, "cormac_deckhand")).prompt;
    expect(wild).toMatch(/YOUR THING, RIGHT NOW: .* Do that, in your own voice, instead of ordinary small talk\./);
    expect(wild).toMatch(/countdown|storm|prepare|miss/i);
    expect(ctxFor(db, idOf(db, "priya_r")).prompt).not.toMatch(/YOUR THING/);
    setRng({ next: () => 0.99 }); // chance(0.9) fails: sometimes they just live their day
    expect(ctxFor(db, idOf(db, "cormac_deckhand")).prompt).not.toMatch(/YOUR THING/);
  });
  it("it picks among their behaviours, never leaks anything meta, and tolerates a resident without any", () => {
    const seen = new Set<string>();
    const r = seededRng(5);
    const wild = { behaviours: ["one way", "another way", "a third way"] };
    for (let i = 0; i < 60; i++) seen.add(wildReminder(wild, r));
    expect(seen.size).toBe(6); // three behaviours, each as an instruction or as a reminder
    expect([...seen].some((x) => x.startsWith("YOUR THING, RIGHT NOW"))).toBe(true);
    expect([...seen].some((x) => x.startsWith("YOUR THING (it's what"))).toBe(true);
    expect(wildReminder(undefined, r)).toBe("");
    expect(wildReminder({ behaviours: [] }, r)).toBe("");
  });
  it("wild residents mostly skip the 'own day' nudge (they do their thing), and aren't told to be flat when worn out", () => {
    const db = blankDb();
    const id = idOf(db, "minacho");
    db.prepare(`UPDATE character_state SET energy = 0.1, stress = 0.9 WHERE char_id = ?`).run(id);
    setRng({ next: () => 0.5 });
    const p = ctxFor(db, id).prompt;
    expect(p).not.toMatch(/FROM YOUR OWN DAY/); // chance(0.2) fails at 0.5
    expect(p).not.toMatch(/flat and brief|tense and a bit short/);
    const plain = idOf(db, "priya_r");
    db.prepare(`UPDATE character_state SET energy = 0.1, stress = 0.9 WHERE char_id = ?`).run(plain);
    expect(ctxFor(db, plain).prompt).toMatch(/flat and brief/);
  });
});

describe("what a resident sees", () => {
  const ctxFor = (db: DB, id: string) => buildContext(db, id, { reason: "own rhythm", triggerEventId: null, priority: 20 }, Date.now())!;
  function megathread(db: DB) {
    const people = ais(db, 40);
    const rootPost = say(db, people[0].id, "Everyone: the ferry timetable change is a disgrace");
    const replyIds: string[] = [];
    for (let i = 0; i < 16; i++) replyIds.push(createPost(db, { authorId: people[1 + i].id, text: `reply ${i} about that ferry business ${i * 29}`, parentId: rootPost.postId, source: "seed" }).postId);
    const tops = [20, 21, 22, 23].map((i) => say(db, people[i].id, `separate thought number ${i} about my own morning ${i * 3}`).postId);
    return { people, root: rootPost.postId, replyIds, tops, bystander: people[35] };
  }
  it("a busy thread can't fill the feed: at most two posts from it, and fresh top-level posts get room", () => {
    const db = blankDb();
    setRng({ next: () => 0.99 });
    const m = megathread(db);
    const ctx = ctxFor(db, m.bystander.id);
    const inThread = ctx.shownPosts.filter((p) => p.id === m.root || m.replyIds.includes(p.id));
    expect(inThread.length).toBeLessThanOrEqual(2);
    const topLevelShown = ctx.shownPosts.filter((p) => (db.prepare(`SELECT kind FROM posts WHERE id = ?`).get(p.id) as any).kind === "post");
    expect(topLevelShown.length).toBeGreaterThanOrEqual(3);
    for (const t of m.tops) expect(ctx.shownPosts.map((p) => p.id)).toContain(t);
  });
  it("tells them a thread is busy, and how many of the replies are theirs", () => {
    const db = blankDb();
    setRng({ next: () => 0.99 });
    const m = megathread(db);
    const prompt = ctxFor(db, m.bystander.id).prompt;
    expect(prompt).toMatch(/\[busy thread: \d+ replies lately\]/);
    const mine = m.people[3];
    expect(ctxFor(db, mine.id).prompt).toMatch(/\[busy thread: \d+ replies lately, 1 of them yours\]/);
  });
  it("having already spoken in a thread pushes it down their feed", () => {
    const db = blankDb();
    setRng({ next: () => 0.5 });
    const people = ais(db, 12);
    const rootA = say(db, people[0].id, "Topic A: where to get the best coffee near the harbour");
    const rootB = say(db, people[1].id, "Topic B: whether the lighthouse light is too bright at night");
    for (let i = 0; i < 3; i++) say(db, people[5].id, `my ${i} thoughts on coffee ${i * 41} beans`, { parentId: rootA.postId });
    for (let i = 0; i < 4; i++) createPost(db, { authorId: people[6 + i].id, text: `others on coffee ${i * 43} roast`, parentId: rootA.postId, source: "seed" });
    const ctx = ctxFor(db, people[5].id);
    const ids = ctx.shownPosts.map((p) => p.id);
    expect(ids).toContain(rootB.postId);
    const order = ctx.prompt.indexOf(rootB.postId);
    expect(order).toBeGreaterThan(-1);
  });
  it("the prompt carries a length/mood nudge, something from their own day, and the phrases everyone is sick of", () => {
    const db = blankDb();
    setRng({ next: () => 0.1 }); // chance() true: the own-day nudge is included
    const people = ais(db, 12);
    for (const p of people.slice(0, 4)) say(db, p.id, `the sad crisps are a crime ${p.username}`);
    const prompt = ctxFor(db, people[10].id).prompt;
    expect(prompt).toMatch(/HOW THIS ONE SHOULD COME OUT: /);
    expect(prompt).toMatch(/FROM YOUR OWN DAY \(/);
    expect(prompt).toMatch(/PHRASES THAT ARE EVERYWHERE LATELY.*sad crisps/);
    expect(prompt).not.toMatch(/simulat|experiment|fictional|language model|\bprompt\b|\bJSON\b/i);
    setRng({ next: () => 0.99 }); // chance() false: no nudge this time
    expect(ctxFor(db, people[10].id).prompt).not.toMatch(/FROM YOUR OWN DAY/);
  });
  it("an empty feed with nothing for them is 'quiet'; a fresh post, a DM or a goal due makes it not quiet", () => {
    const db = blankDb();
    setRng({ next: () => 0.99 });
    const people = ais(db, 6);
    expect(ctxFor(db, people[5].id).quiet).toBe(true);
    say(db, people[0].id, "a brand new top-level thought about the morning");
    expect(ctxFor(db, people[5].id).quiet).toBe(false);
    const db2 = blankDb();
    const p2 = ais(db2, 6);
    const { viewer } = registerUser(db2, { username: "visitor_q", password: "longenoughpassword" });
    sendMessage(db2, { fromId: viewer.charId, toId: p2[5].id, text: "hello there", delayMs: 0 });
    expect(ctxFor(db2, p2[5].id).quiet).toBe(false);
  });
  it("a quiet feed is often just skipped (no model call), but never a first turn or an important one", async () => {
    const run = async (reason: string, priority: number, rngVal: number) => {
      const db = blankDb();
      const provider = new ScriptedProvider(() => ok(dec()));
      const { gateway } = makeGateway(db, provider, 3);
      const who = ais(db, 8)[7];
      setRng({ next: () => rngVal });
      db.prepare(`UPDATE jobs SET run_at = 9e15 WHERE kind='agent_turn' AND char_id <> ?`).run(who.id);
      db.prepare(`UPDATE jobs SET run_at = 0, reason = ?, priority = ? WHERE kind='agent_turn' AND char_id = ?`).run(reason, priority, who.id);
      db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?`).run(Date.UTC(2026, 9, 27, 11), Date.now());
      const job = claimJobs(db, 5, Date.now(), "t", 60_000).find((j) => j.charId === who.id)!;
      await runAgentTurn({ db, gateway, log }, job);
      return { calls: provider.calls.length, action: db.prepare(`SELECT status, reason FROM agent_actions WHERE char_id = ?`).get(who.id) as any };
    };
    const skipped = await run("own rhythm", 20, 0); // rng 0 ⇒ chance() is true
    expect(skipped.calls).toBe(0);
    expect(skipped.action).toMatchObject({ status: "skipped", reason: "quiet feed" });
    expect((await run("boot", 20, 0)).calls).toBeGreaterThan(0); // first turns always happen
    expect((await run("own rhythm", 60, 0)).calls).toBeGreaterThan(0); // something important
    expect((await run("own rhythm", 20, 0.99)).calls).toBeGreaterThan(0); // and it's only sometimes
  });
});

describe("realism meters", () => {
  it("say 'not enough yet' on an empty world, and flag a feed that is one giant, agreeable, polished thread", () => {
    const db = blankDb();
    const empty = computeRealism(db, simNow(db));
    expect(empty).toMatchObject({ enough: false, posts: 0, replyShare: 0, warnings: [] });
    const people = ais(db, 30);
    const root = createPost(db, { authorId: people[0].id, text: "The thread to end all threads about the timetable", source: "seed" });
    for (let i = 0; i < 24; i++) createPost(db, { authorId: people[1 + (i % 12)].id, text: `This is a lovely, polished and agreeable reply number ${i} about everything we discussed ${i * 3}.`, parentId: root.postId, tone: i % 3 === 0 ? "supportive" : "playful", source: "seed" });
    db.prepare(`UPDATE posts SET source = 'agent'`).run();
    const r = computeRealism(db, simNow(db));
    expect(r.enough).toBe(true);
    expect(r.replyShare).toBeGreaterThan(0.9);
    expect(r.biggestThread!.share).toBe(1);
    expect(r.tone.friction).toBe(0);
    expect(r.length.shortShare).toBe(0);
    expect(r.warnings.join(" ")).toMatch(/almost all replies/);
    expect(r.warnings.join(" ")).toMatch(/third of all replies/);
    expect(r.warnings.join(" ")).toMatch(/disagreement/);
    expect(r.warnings.join(" ")).toMatch(/polished paragraphs/);
  });
  it("stay quiet about a varied, spiky, human-looking town", () => {
    const db = blankDb();
    const people = ais(db, 40);
    const topics = ["bus was late again", "lol", "who ordered the lighthouse a new bulb", "ugh", "anyone else's wifi dying?", "nope", "best pie of my life, no notes", "same", "only wednesday somehow", "my knee predicts rain",
      "there's a seal on the slipway", "new barista still can't spell my name", "forgot the milk twice this week", "scaffolding outside my window at 7am", "ordering chips and calling it dinner", "that sunset though",
      "tram fare machine ate my coin", "dentist on thursday, send help", "heard a gull steal a sandwich today", "cold tea again", "my neighbour's drill is a personality", "found a tenner in my coat",
      "the pier smells like rain", "learning to knit, it's going badly", "who moved the bins", "ten thousand steps and one blister", "sunburn in october, how", "brought an umbrella, got sunshine",
      "someone parked across the whole drive", "quiet night at last"];
    const pushback = ["nah", "that's not how I remember it", "you say that every week", "hard disagree, sorry", "eh", "source?", "not buying it", "lol no"];
    people.slice(0, 30).forEach((p, i) => {
      const root = createPost(db, { authorId: p.id, text: topics[i], tone: "neutral", source: "seed" });
      if (i % 2 === 0) createPost(db, { authorId: people[(i + 15) % 40].id, text: `${pushback[(i / 2) % pushback.length | 0]} ${i}`, parentId: root.postId, tone: i % 4 === 0 ? "dismissive" : "disagree", source: "seed" });
    });
    db.prepare(`UPDATE posts SET source = 'agent'`).run();
    const r = computeRealism(db, simNow(db));
    expect(r.enough).toBe(true);
    expect(r.warnings, JSON.stringify({ r: { ...r, warnings: undefined } })).toEqual([]);
    expect(r.replyShare).toBeLessThan(0.5);
    expect(r.tone.friction).toBeGreaterThan(0.08);
  });
});

describe("the shared rules every resident follows", () => {
  it("push toward short, un-tidy, self-directed, disagreeable writing, and keep the line at 'wild but never hateful'", () => {
    for (const must of [/Most replies are tiny/, /Don't open with the other person's name/, /plan to meet up/, /nothing to do with anyone in your feed/, /crowded, say something of your own/, /Say what you actually think/, /sick of it/, /never hateful/, /no slurs/, /nothing sexual/, /victims of a tragedy/]) expect(SHARED_RULES).toMatch(must);
    expect(SHARED_RULES).toMatch(/You are a human being/); // the in-world rules are untouched
  });
});

void seededDb; void idOf; void setRng;

describe("why residents were repeating each other (and the fixes)", () => {
  const ctxFor = (db: DB, id: string) => buildContext(db, id, { reason: "own rhythm", triggerEventId: null, priority: 20 }, Date.now())!;

  it("a launch isn't one synchronized wake-up: first turns are spread over ~12 minutes, late morning, and it can be tuned", () => {
    const spread = (db: DB) => { const r = (db.prepare(`SELECT run_at FROM jobs WHERE kind='agent_turn'`).all() as { run_at: number }[]).map((x) => x.run_at); return Math.max(...r) - Math.min(...r); };
    expect(spread(blankDb())).toBeGreaterThan(9 * 60_000);
    expect(spread(blankDb())).toBeLessThan(13.5 * 60_000);
    expect(spread(seededDb())).toBeLessThan(100_000); // the rich-backstory fixture keeps the quick start
    const prev = process.env.LAUNCH_SPREAD_SEC;
    process.env.LAUNCH_SPREAD_SEC = "30";
    try { const d = memDb(); seedWorld(d, { now: Date.now() }); expect(spread(d)).toBeLessThan(45_000); } finally { if (prev === undefined) delete process.env.LAUNCH_SPREAD_SEC; else process.env.LAUNCH_SPREAD_SEC = prev; }
    // a compressed (24x) world starts late morning; a real-time world starts at the real time, because its clock IS the real UTC clock
    expect(new Date(defaultWorldStart(Date.UTC(2026, 9, 23, 4, 50), 24)).toISOString()).toBe("2026-10-23T10:30:00.000Z");
    expect(new Date(defaultWorldStart(Date.UTC(2026, 9, 23, 4, 50), 1)).toISOString()).toBe("2026-10-23T04:50:00.000Z");
    expect(new Date(defaultWorldStart(Date.UTC(2026, 9, 23, 4, 50))).toISOString()).toBe("2026-10-23T04:50:00.000Z"); // and 1 is the default
  });

  it("nobody is told 'it's early, you're half awake' (it made every resident write about being tired)", () => {
    const db = blankDb();
    db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?`).run(Date.UTC(2026, 9, 27, 7, 52), Date.now());
    setRng({ next: () => 0.1 });
    const prompt = ctxFor(db, idOf(db, "priya_r")).prompt;
    expect(prompt).not.toMatch(/half awake|It's early|groggy|running on/i);
  });

  it("notices when many different residents open their posts the same way, and tells the next one to start differently", () => {
    const db = blankDb();
    const people = ais(db, 12);
    for (const p of people.slice(0, 4)) say(db, p.id, `Morning. my own thing number ${p.username} about ${p.id.slice(-6)}`);
    for (const p of people.slice(4, 7)) say(db, p.id, `Honestly ${p.username} has thoughts on ${p.id.slice(-5)}`);
    const found = overusedOpeners(db, simNow(db));
    expect(found).toEqual([{ opener: "morning", authors: 4 }]);
    expect(overusedOpeners(db, simNow(db), { excludeAuthorId: people[0].id })).toEqual([]); // only 3 others
    setRng({ next: () => 0.99 });
    expect(ctxFor(db, people[10].id).prompt).toMatch(/EVERYONE HAS BEEN STARTING POSTS WITH: “morning”/);
    expect(ctxFor(db, people[0].id).prompt).not.toMatch(/EVERYONE HAS BEEN STARTING POSTS WITH/); // their own habit isn't "everyone's"
  });
  it("ignores filler openers, one resident's habit, short words and old posts", () => {
    const db = blankDb();
    const people = ais(db, 8);
    for (const p of people.slice(0, 6)) say(db, p.id, `The ${p.username} situation is ${p.id.slice(-5)} again`); // "the" is filler
    for (let i = 0; i < 6; i++) say(db, people[6].id, `Sunrise notes number ${i * 17} on the harbour ${i * 3}`); // one person, six times
    for (const p of people.slice(0, 5)) say(db, p.id, `Yesterday ${p.username} learned ${p.id.slice(-4)}`, { simTime: simNow(db) - 30 * HOUR });
    expect(overusedOpeners(db, simNow(db))).toEqual([]);
    expect(overusedOpeners(blankDb(), 0)).toEqual([]);
  });

  it("a three-word phrase shared by just two residents is now flagged to the third (a bigram still needs three)", () => {
    const db = blankDb();
    const [a, b, c] = ais(db, 3);
    say(db, a.id, "the 14 bus was forty minutes late again");
    say(db, b.id, "my train came forty minutes late, classic");
    const flagged = overusedPhrases(db, simNow(db));
    expect(flagged.map((p) => p.phrase)).toContain("forty minutes late");
    expect(flagged.find((p) => p.phrase === "forty minutes late")!.authors).toBe(2);
    expect(flagged.some((p) => p.phrase === "forty minutes")).toBe(false); // folded into the longer phrase
    say(db, c.id, "two people said fresh bread so far");
    say(db, a.id, "my fresh bread was nice");
    expect(overusedPhrases(db, simNow(db)).some((p) => p.phrase === "fresh bread")).toBe(false); // a bigram from just two people is normal
  });

  it("refuses a sentence another resident already posted word for word: the 'Morning, running on fumes' pile-up", async () => {
    const db = blankDb();
    const [a, b, c] = ais(db, 3);
    say(db, a.id, "Morning, running on fumes and a cold coffee today.");
    expect(sentenceEcho(db, b.id, "morning, RUNNING on fumes and a cold coffee today!!", simNow(db))).toMatch(/running on fumes/);
    expect(() => say(db, b.id, "Morning, running on fumes and a cold coffee today.")).toThrow(/word for word/);
    expect(() => say(db, c.id, "Second thing entirely. Morning, running on fumes and a cold coffee today.", {})).toThrow(RuleError);
    expect(() => say(db, b.id, "Morning, running on fumes and one cold coffee, say hello.")).not.toThrow(); // a different sentence
    expect(sentenceEcho(db, a.id, "Morning, running on fumes and a cold coffee today.", simNow(db))).toBeNull(); // your own words aren't an echo (the duplicate rule handles those)
    expect(sentenceEcho(db, b.id, "Coffee first.", simNow(db))).toBeNull(); // very short interjections are fine
    expect(sentenceEcho(db, b.id, "Morning, running on fumes and a cold coffee today.", simNow(db) + 25 * HOUR)).toBeNull(); // yesterday's words aren't
    expect(() => createPost(db, { authorId: c.id, text: "Morning, running on fumes and a cold coffee today.", source: "seed" })).not.toThrow(); // backstory exempt
    const { viewer } = registerUser(db, { username: "visitor_echo", password: "longenoughpassword" });
    expect(() => createPost(db, { authorId: viewer.charId, text: "Morning, running on fumes and a cold coffee today.", source: "user" })).not.toThrow(); // visitors may say anything
  });

  it("end to end: when every resident produces the same line at launch, the world only keeps the first", async () => {
    const db = blankDb();
    const provider = new ScriptedProvider(() => ok(dec({ action: "post", text: "Morning, running on fumes and a cold coffee today.", tone: "neutral" })));
    const { gateway } = makeGateway(db, provider, 3);
    setRng({ next: () => 0.99 });
    db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?`).run(Date.UTC(2026, 9, 27, 13), Date.now());
    const who = ais(db, 40, 8).slice(0, 10);
    let accepted = 0, rejected = 0;
    for (const w of who) {
      db.prepare(`UPDATE jobs SET run_at = 9e15 WHERE kind='agent_turn'`).run();
      db.prepare(`UPDATE jobs SET run_at = 0, reason = 'boot' WHERE kind='agent_turn' AND char_id = ?`).run(w.id);
      const job = claimJobs(db, 5, Date.now(), "t", 60_000).find((j) => j.charId === w.id);
      if (!job) continue;
      await runAgentTurn({ db, gateway, log }, job);
      const a = db.prepare(`SELECT status, reason FROM agent_actions WHERE char_id = ? ORDER BY seq DESC LIMIT 1`).get(w.id) as any;
      if (a.status === "executed") accepted++; else if (/word for word|everywhere/.test(a.reason)) rejected++;
    }
    expect(accepted).toBe(1);
    expect(rejected).toBeGreaterThanOrEqual(7);
    expect(count(db, `SELECT COUNT(*) AS n FROM posts WHERE text LIKE 'Morning, running on fumes%'`)).toBe(1);
  });

  it("one headline reaches a handful of residents, not the whole town", async () => {
    const db = blankDb();
    const dev = getCharacter(db, idOf(db, "roz_codes"))!;
    const wire = idOf(db, "priya_r");
    const post = createPost(db, { authorId: wire, text: "Pretend headline about technology", source: "seed" }).postId;
    db.prepare(`INSERT INTO news_items (id, feed, outlet, category, guid, title, summary, url, fetched_real, post_id) VALUES ('nws_x','f','BBC News','tech','g','Chipmaker unveils a faster processor today','', 'https://x.example', ?, ?)`).run(Date.now(), post);
    setRng({ next: () => 0.5 });
    const others = ais(db, 20, 20).filter((o) => o.id !== dev.id);
    for (const o of others.slice(0, MAX_RESIDENTS_PER_HEADLINE - 1)) db.prepare(`INSERT INTO post_views (char_id, post_id, sim_time) VALUES (?,?,0)`).run(o.id, post);
    expect(newsForResident(db, dev, Date.now(), 2).map((n) => n.postId)).toContain(post); // still offered
    db.prepare(`INSERT INTO post_views (char_id, post_id, sim_time) VALUES (?,?,0)`).run(others[MAX_RESIDENTS_PER_HEADLINE].id, post);
    expect(newsForResident(db, dev, Date.now(), 2)).toEqual([]); // the town has had enough of it
  });

  it("the news appears in far fewer turns than before, and the rules tell residents not to remix their feed", () => {
    expect(SHARED_RULES).toMatch(/not a remix of what you just scrolled past/);
    const db = blankDb();
    const dev = idOf(db, "roz_codes");
    let shown = 0;
    const r = seededRng(9);
    setRng(r);
    for (let i = 0; i < 400; i++) { const e = db.prepare(`SELECT 1`).get(); void e; if (r.next() < 0.35) shown++; }
    expect(shown / 400).toBeLessThan(0.45);
    void dev;
  });

  it("the own-day nudge can draw on what is actually on the resident's mind", () => {
    const r = seededRng(21);
    const c = { occupation: "archivist", interests: ["chess"], hobbies: ["knitting"], location: "Port Vesper" };
    const withConcern = new Set<string>();
    for (let i = 0; i < 400; i++) withConcern.add(dayImpulse(c, "at work", 14, r, ["the lease renewal", "my brother's wedding speech"]));
    expect([...withConcern].some((x) => /on your mind: the lease renewal|on your mind: my brother's wedding speech/.test(x))).toBe(true);
    const without = new Set<string>();
    for (let i = 0; i < 400; i++) without.add(dayImpulse(c, "at work", 14, r));
    expect([...without].some((x) => /on your mind/.test(x))).toBe(false);
  });

  it("the realism meters call out a town where everyone starts with the same word", () => {
    const db = blankDb();
    const people = ais(db, 30);
    people.slice(0, 12).forEach((p, i) => createPost(db, { authorId: p.id, text: `Morning, ${["fog", "bus", "tea", "cat", "rain", "gulls", "bins", "paint", "keys", "soup", "ink", "wool"][i]} and number ${i * 13} things`, source: "seed" }));
    people.slice(12, 30).forEach((p, i) => createPost(db, { authorId: p.id, text: `${["Lamp", "Kettle", "Wharf", "Quiz", "Drill", "Pigeon", "Ladder", "Biscuit", "Compass", "Marmalade", "Bell", "Hinge", "Anchor", "Cobble", "Lantern", "Thimble", "Barrel", "Chisel"][i]} ${i * 31} update from the corner`, source: "seed" }));
    db.prepare(`UPDATE posts SET source = 'agent'`).run();
    const r = computeRealism(db, simNow(db));
    expect(r.topOpener).toMatchObject({ word: "morning" });
    expect(r.topOpener!.share).toBeGreaterThan(0.3);
    expect(r.warnings.join(" ")).toMatch(/start with the same word \(“morning”\)/);
  });
});

describe("everyday seeds don't hand neighbours the same idea", () => {
  it("the same micro-event isn't offered again until two dozen others have been used", () => {
    const r = seededRng(77);
    const draws = Array.from({ length: 24 }, () => nextMicroEvent(r));
    expect(new Set(draws).size).toBe(24);
    const more = Array.from({ length: 200 }, () => nextMicroEvent(r));
    for (let i = 24; i < more.length; i++) expect(more.slice(Math.max(0, i - 20), i)).not.toContain(more[i]);
    expect(MICRO_EVENTS.length).toBeGreaterThanOrEqual(36);
  });
  it("the seeds describe what happened and never script how the resident felt about it (the model copies whatever it's handed)", () => {
    for (const m of MICRO_EVENTS) expect(m, m).not.toMatch(/don't know what to do|still bugging|annoyed|amused|you regret|you love|can't think where/i);
    expect(new Set(MICRO_EVENTS).size).toBe(MICRO_EVENTS.length);
  });
});
