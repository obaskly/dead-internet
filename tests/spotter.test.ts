import { beforeEach, describe, expect, it } from "vitest";
import { buildContext } from "@/server/agents/context";
import { registerUser } from "@/server/auth";
import { createPost } from "@/server/world/social";
import { findSpotter, getSpotterList, nudgeSpotter, parseVerdict, verdictReason } from "@/server/world/spotter";
import { integrityViolation } from "@/server/agents/integrity";
import { setRng } from "@/server/util/rng";
import { blankDb, idOf } from "./helpers";

const prompt = (db: ReturnType<typeof blankDb>, who: string) => buildContext(db, idOf(db, who), { reason: "own rhythm", triggerEventId: null, priority: 20 })!.prompt;

describe("reading a verdict", () => {
  it("understands the stamp however he punctuates it", () => {
    expect(parseVerdict("VERDICT: BOT. Too many emoji.")).toBe("bot");
    expect(parseVerdict("verdict - human (grudgingly)")).toBe("human");
    expect(parseVerdict("Verdict: ROBOT, obviously")).toBe("bot");
    expect(parseVerdict("VERDICT HUMAN")).toBe("human");
  });
  it("does not mistake ordinary talk about bots for a ruling", () => {
    expect(parseVerdict("that's what a bot would say")).toBeNull();
    expect(parseVerdict("I deliver a verdict on Friday")).toBeNull();
    expect(parseVerdict("")).toBeNull();
  });
  it("shows the reason without the stamp", () => {
    expect(verdictReason("VERDICT: BOT. Nobody types that politely.")).toBe("Nobody types that politely.");
    expect(verdictReason("Honestly? VERDICT: HUMAN, he can't spell")).toBe("he can't spell");
    expect(verdictReason("Keeping an eye on this one. VERDICT: BOT")).toBe("Keeping an eye on this one.");
  });
});

describe("the stamp survives the character guard", () => {
  it("accusing someone of being a bot is not 'identifying as an AI', so the ruling is never silently rejected", () => {
    for (const t of ["VERDICT: BOT. Too many commas for a Tuesday.", "VERDICT: HUMAN. Grudgingly.", "that's what a bot would say. VERDICT: BOT", "You're a bot, and I can prove it. VERDICT: ROBOT"]) {
      expect(integrityViolation(t), t).toBeNull();
    }
    expect(integrityViolation("I am a bot. VERDICT: HUMAN")).not.toBeNull(); // the guard still catches a resident claiming it for himself
  });
});

describe("the bot spotter's public list", () => {
  let db: ReturnType<typeof blankDb>;
  let gus: string;
  let visitor: string;
  let visitorPost: string;
  beforeEach(() => {
    setRng({ next: () => 0.99 } as any);
    db = blankDb();
    gus = idOf(db, "welder_gus");
    visitor = registerUser(db, { username: "real_rhea", password: "correct horse battery", name: "Rhea Vale" }).viewer.charId;
    visitorPost = createPost(db, { authorId: visitor, text: "hi gus, I would like to be tested", source: "user" }).postId;
  });

  it("finds the spotter by who he is, not by a hard-coded name", () => {
    expect(findSpotter(db)?.username).toBe("welder_gus");
    db.prepare(`UPDATE characters SET identity = json_remove(identity, '$.wild') WHERE username = 'welder_gus'`).run();
    expect(findSpotter(db)).toBeNull();
    expect(getSpotterList(db).spotter).toBeNull();
  });

  it("starts empty", () => {
    const l = getSpotterList(db);
    expect(l.suspects).toEqual([]);
    expect(l.cleared).toEqual([]);
    expect(l.stats.rulings).toBe(0);
  });

  it("writes down a stamp that answers someone, and counts a real person he got wrong", () => {
    createPost(db, { authorId: gus, text: "VERDICT: BOT. Far too many commas for a Tuesday.", parentId: visitorPost, source: "agent" });
    const l = getSpotterList(db);
    expect(l.suspects).toHaveLength(1);
    expect(l.suspects[0]).toMatchObject({ verdict: "bot", reason: "Far too many commas for a Tuesday.", rulings: 1, reversed: false });
    expect(l.suspects[0].subject).toMatchObject({ username: "real_rhea", isHuman: true });
    expect(l.suspects[0].postId).toMatch(/^pst_/);
    expect(l.stats).toMatchObject({ suspects: 1, cleared: 0, realPeopleAccused: 1 });
  });

  it("lets someone get off the list: the newest ruling wins, and the flip is remembered", () => {
    createPost(db, { authorId: gus, text: "VERDICT: BOT. Nobody types like that.", parentId: visitorPost, source: "agent" });
    const appeal = createPost(db, { authorId: visitor, text: "I had cold pasta for breakfast and my knee hurts", parentId: visitorPost, source: "user" }).postId;
    createPost(db, { authorId: gus, text: "VERDICT: HUMAN. Cold pasta. Grudgingly.", parentId: appeal, source: "agent" });
    const l = getSpotterList(db);
    expect(l.suspects).toEqual([]);
    expect(l.cleared).toHaveLength(1);
    expect(l.cleared[0]).toMatchObject({ verdict: "human", rulings: 2, reversed: true });
    expect(l.stats).toMatchObject({ suspects: 0, cleared: 1, rulings: 2, realPeopleAccused: 0, realPeopleCleared: 1 });
  });

  it("takes the subject from an @mention when the stamp is not a reply", () => {
    createPost(db, { authorId: gus, text: "Keeping my eye on @real_rhea. VERDICT: BOT", source: "agent" });
    expect(getSpotterList(db).suspects.map((e) => e.subject.username)).toEqual(["real_rhea"]);
  });

  it("ignores a stamp aimed at nobody, at himself, or at a news wire", () => {
    createPost(db, { authorId: gus, text: "VERDICT: BOT. Everyone. All of you.", source: "agent" });
    createPost(db, { authorId: gus, text: "VERDICT: HUMAN. Obviously me.", parentId: createPost(db, { authorId: gus, text: "my own post, hello", source: "agent" }).postId, source: "agent" });
    expect(getSpotterList(db).stats.rulings).toBe(0);
  });

  it("only the spotter's stamps count", () => {
    const other = idOf(db, "minacho");
    createPost(db, { authorId: other, text: "VERDICT: BOT. lol", parentId: visitorPost, source: "agent" });
    expect(getSpotterList(db).stats.rulings).toBe(0);
  });

  it("never records anything said in an anonymous community", () => {
    const conf = (db.prepare(`SELECT id FROM communities WHERE is_anonymous = 1 LIMIT 1`).get() as { id: string }).id;
    const anonPost = createPost(db, { authorId: visitor, text: "I confess something small", communityId: conf, source: "user" }).postId;
    createPost(db, { authorId: gus, text: "VERDICT: BOT. Confessing like a script.", parentId: anonPost, source: "agent" });
    expect(getSpotterList(db).stats.rulings).toBe(0);
  });

  it("never leaks private messages into the list", () => {
    createPost(db, { authorId: gus, text: "VERDICT: BOT. Nobody types like that.", parentId: visitorPost, source: "agent" });
    const json = JSON.stringify(getSpotterList(db));
    expect(json).not.toMatch(/inner|secret|password|conversation|source/i);
  });

  it("is told how to stamp a verdict every turn, and nobody else is", () => {
    expect(prompt(db, "welder_gus")).toMatch(/VERDICT: BOT/);
    expect(prompt(db, "leila_h")).not.toMatch(/VERDICT: BOT/);
  });

  it("sometimes notices a brand-new account's first post, but not its tenth", () => {
    setRng({ next: () => 0.1 } as any);
    expect(nudgeSpotter(db, visitor, visitorPost)).toBe(true);
    for (let i = 0; i < 4; i++) createPost(db, { authorId: visitor, text: `another thought number ${i} about the harbour`, source: "user" });
    expect(nudgeSpotter(db, visitor, visitorPost)).toBe(false);
  });
});
