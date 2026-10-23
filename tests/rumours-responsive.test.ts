import { beforeEach, describe, expect, it } from "vitest";
import { registerUser } from "@/server/auth";
import { simNow } from "@/server/clock";
import { activateCharacter } from "@/server/sim/scheduler";
import { createPost, DAILY_POSTS, postingCeiling } from "@/server/world/social";
import { plantRumour, EAR_PRIORITY } from "@/server/world/rumours";
import { challengeSpotter, SPOTTER_CHALLENGE_PRIORITY } from "@/server/world/spotter";
import { setRng } from "@/server/util/rng";
import type { DB } from "@/server/db";
import { blankDb, idOf, setting } from "./helpers";

const PW = "correct horse battery";
const TEXT = "The harbour cafe is quietly closing at the end of the month";
let n = 0;
/** Put a resident AT (or over) the posting cap: `count` posts in the last 24 hours. */
function capOut(db: DB, who: string, count: number) {
  const id = idOf(db, who);
  const have = db.prepare(`SELECT COUNT(*) FROM posts WHERE author_id = ? AND sim_time >= ?`).pluck().get(id, simNow(db) - 24 * 3_600_000) as number;
  for (let i = have; i < count; i++) createPost(db, { authorId: id, text: `idle thought ${++n} about the weather by the pier`, source: "seed", quiet: true });
}
/** Use up a resident's daily turn budget (the cap is 1.5x the budget; with 1 base turn a day it is tiny). */
function exhaust(db: DB, who: string) {
  setting(db, "agents.turnsPerSimDay", 1);
  const id = idOf(db, who);
  for (let i = 0; i < 12; i++) db.prepare(`INSERT INTO agent_actions (id, char_id, action, status, sim_time, created_real) VALUES (?,?,?,?,?,?)`).run(`act_x${++n}`, id, "post", "executed", simNow(db), Date.now());
  db.prepare(`DELETE FROM jobs WHERE char_id = ?`).run(id);
}
const queued = (db: DB, who: string) => db.prepare(`SELECT priority, reason FROM jobs WHERE char_id = ? AND kind = 'agent_turn' AND status = 'queued'`).get(idOf(db, who)) as { priority: number; reason: string } | undefined;

describe("an answer somebody is waiting for gets room above the daily posting cap", () => {
  let db: ReturnType<typeof blankDb>;
  let rhea: string;
  beforeEach(() => {
    setRng({ next: () => 0.99 } as any);
    db = blankDb();
    rhea = registerUser(db, { username: "rhea_v", password: PW, name: "Rhea Vale" }).viewer.charId;
  });

  it("the cap is still 14 for everything ordinary", () => {
    capOut(db, "leila_h", DAILY_POSTS);
    expect(() => createPost(db, { authorId: idOf(db, "leila_h"), text: "just another thing I wanted to say today", source: "agent" })).toThrow(/daily posting cap/);
    expect(postingCeiling(db, idOf(db, "leila_h"), "hello", null)).toBe(DAILY_POSTS);
  });

  it("the gossip, already at her cap, can still pass on the rumour she was whispered: once", () => {
    const leila = idOf(db, "leila_h");
    const { claimId } = plantRumour(db, { planterId: rhea, text: TEXT });
    capOut(db, "leila_h", DAILY_POSTS);
    expect(() => createPost(db, { authorId: leila, text: "news about something else entirely, darling", source: "agent" })).toThrow(/daily posting cap/);
    const p = createPost(db, { authorId: leila, text: "no names, but a certain cafe may be closing", claimId, claimRole: "rumor", source: "agent" });
    expect(p.claimId).toBe(claimId);
    // having done it, the room is gone: a second post about the same rumour is an ordinary post again
    expect(() => createPost(db, { authorId: leila, text: "and another thing about that cafe, I tell you", claimId, claimRole: "rumor", source: "agent" })).toThrow(/daily posting cap/);
  });

  it("works for an anonymous rumour too, and for a rumour a resident planted", () => {
    const anon = plantRumour(db, { planterId: rhea, text: TEXT, anonymous: true });
    capOut(db, "leila_h", DAILY_POSTS);
    expect(() => createPost(db, { authorId: idOf(db, "leila_h"), text: "no names, but something is going on at the cafe", claimId: anon.claimId, claimRole: "rumor", source: "agent" })).not.toThrow();
    const res = plantRumour(db, { planterId: idOf(db, "junopark"), text: "The ferry captain feeds the gulls cheese on toast" });
    const ear = idOf(db, res.whisperedTo);
    capOut(db, res.whisperedTo, DAILY_POSTS);
    expect(() => createPost(db, { authorId: ear, text: "word is the ferry captain has a thing for gulls", claimId: res.claimId, claimRole: "rumor", source: "agent" })).not.toThrow();
  });

  it("only the one who was whispered it: nobody else gets the room, whatever claim they name", () => {
    const { claimId } = plantRumour(db, { planterId: rhea, text: TEXT });
    capOut(db, "welder_gus", DAILY_POSTS);
    expect(() => createPost(db, { authorId: idOf(db, "welder_gus"), text: "heard the cafe is already boarded up, pá", claimId, claimRole: "rumor", source: "agent" })).toThrow(/daily posting cap/);
    capOut(db, "wren_wonders", DAILY_POSTS);
    expect(() => createPost(db, { authorId: idOf(db, "wren_wonders"), text: "case file 31: the cafe, the lease, the council", claimId, claimRole: "rumor", source: "agent" })).toThrow(/daily posting cap/);
  });

  it("and it is bounded: a few over the cap, never without end", () => {
    const leila = idOf(db, "leila_h");
    const { claimId } = plantRumour(db, { planterId: rhea, text: TEXT });
    capOut(db, "leila_h", DAILY_POSTS + 4);
    expect(postingCeiling(db, leila, "x", claimId)).toBe(DAILY_POSTS + 4);
    expect(() => createPost(db, { authorId: leila, text: "no names, but a certain cafe may be closing", claimId, claimRole: "rumor", source: "agent" })).toThrow(/daily posting cap/);
  });

  it("the bot spotter's verdicts get room too, up to a ceiling; his small talk does not", () => {
    const gus = idOf(db, "welder_gus");
    const ask = createPost(db, { authorId: rhea, text: "@welder_gus I am a real person, test me", source: "seed", quiet: true }).postId;
    capOut(db, "welder_gus", DAILY_POSTS);
    expect(() => createPost(db, { authorId: gus, text: "Bills get paid by somebody with a clipboard, pá.", source: "agent" })).toThrow(/daily posting cap/);
    expect(() => createPost(db, { authorId: gus, text: "VERDICT: HUMAN. Grudgingly. Cold pasta checks out.", parentId: ask, source: "agent" })).not.toThrow();
    capOut(db, "welder_gus", DAILY_POSTS + 6);
    expect(() => createPost(db, { authorId: gus, text: "VERDICT: BOT. Far too polite for a Friday.", parentId: ask, source: "agent" })).toThrow(/daily posting cap/);
  });

  it("nobody else's 'VERDICT' gets any room", () => {
    const ask = createPost(db, { authorId: rhea, text: "hello town", source: "seed", quiet: true }).postId;
    capOut(db, "minacho", DAILY_POSTS);
    expect(() => createPost(db, { authorId: idOf(db, "minacho"), text: "VERDICT: BOT. lol", parentId: ask, source: "agent" })).toThrow(/daily posting cap/);
  });

  it("ordinary people (visitors) are unaffected: the cap is for residents", () => {
    for (let i = 0; i < 20; i++) createPost(db, { authorId: rhea, text: `visitor thought number ${i} about the harbour`, source: "user" });
  });
});

describe("a whispered rumour wakes its ear past the daily turn budget", () => {
  let db: ReturnType<typeof blankDb>;
  let rhea: string;
  beforeEach(() => {
    setRng({ next: () => 0.99 } as any);
    db = blankDb();
    rhea = registerUser(db, { username: "rhea_v", password: PW, name: "Rhea Vale" }).viewer.charId;
  });

  it("the premise: a resident over their turn budget ignores an ordinary nudge", () => {
    exhaust(db, "leila_h");
    expect(activateCharacter(db, idOf(db, "leila_h"), { reason: "someone replied", priority: 54 })).toBe("skipped");
    expect(queued(db, "leila_h")).toBeUndefined();
  });

  it("but a planted rumour gets her turn anyway (named)", () => {
    exhaust(db, "leila_h");
    plantRumour(db, { planterId: rhea, text: TEXT });
    expect(queued(db, "leila_h")?.priority).toBeGreaterThanOrEqual(EAR_PRIORITY);
  });

  it("...and anonymous, with a reason that names nobody", () => {
    exhaust(db, "leila_h");
    plantRumour(db, { planterId: rhea, text: TEXT, anonymous: true });
    const job = queued(db, "leila_h")!;
    expect(job.priority).toBeGreaterThanOrEqual(EAR_PRIORITY);
    expect(job.reason).toBe("someone passed you some gossip");
    expect(job.reason).not.toMatch(/rhea|Vale/i);
  });

  it("a resident's rumour wakes its ear the same way", () => {
    const res = plantRumour(db, { planterId: idOf(db, "junopark"), text: "The ferry captain feeds the gulls cheese on toast" });
    expect(res.whisperedTo).toBeTruthy();
    expect(queued(db, res.whisperedTo)?.priority).toBeGreaterThanOrEqual(EAR_PRIORITY);
  });

  it("when the ear already has a turn lined up, it is brought forward and raised, not duplicated", () => {
    const leila = idOf(db, "leila_h");
    const before = db.prepare(`SELECT COUNT(*) FROM jobs WHERE char_id = ? AND kind = 'agent_turn' AND status IN ('queued','leased')`).pluck().get(leila) as number;
    plantRumour(db, { planterId: rhea, text: TEXT });
    const after = db.prepare(`SELECT COUNT(*) FROM jobs WHERE char_id = ? AND kind = 'agent_turn' AND status IN ('queued','leased')`).pluck().get(leila) as number;
    expect(after).toBe(Math.max(before, 1));
    expect(queued(db, "leila_h")!.priority).toBeGreaterThanOrEqual(EAR_PRIORITY);
  });

  it("a refused rumour wakes nobody", () => {
    exhaust(db, "leila_h");
    expect(() => plantRumour(db, { planterId: rhea, text: "Everyone in town is a robot, I have seen the wires" })).toThrow();
    expect(queued(db, "leila_h")).toBeUndefined();
  });
});

describe("putting your case to the bot spotter", () => {
  let db: ReturnType<typeof blankDb>;
  let rhea: string;
  beforeEach(() => {
    setRng({ next: () => 0.99 } as any);
    db = blankDb();
    rhea = registerUser(db, { username: `rhea_${++n}`, password: PW, name: "Rhea Vale" }).viewer.charId;
  });
  const tag = (text: string, by = rhea) => {
    const post = createPost(db, { authorId: by, text, source: "user" });
    return challengeSpotter(db, by, post.postId, text);
  };

  it("wakes him past his daily budget when a visitor tags him", () => {
    exhaust(db, "welder_gus");
    expect(activateCharacter(db, idOf(db, "welder_gus"), { reason: "mentioned", priority: 42 })).toBe("skipped"); // what a plain mention would get
    expect(tag("@welder_gus I am a real person, I had cold pasta for breakfast")).toBe(true);
    const job = queued(db, "welder_gus")!;
    expect(job.priority).toBeGreaterThanOrEqual(SPOTTER_CHALLENGE_PRIORITY);
    expect(job.reason).toBe("a visitor has put their case to you");
  });

  it("only when he is actually tagged, in any spelling of his handle", () => {
    expect(tag("I am a real person and nobody else here is")).toBe(false);
    expect(tag("@minacho tell welder_gus I am real, would you")).toBe(false);
    expect(tag("hey @WELDER_GUS, test me")).toBe(true);
  });

  it("not more than twice in two hours per visitor: tagging him over and over can't make him work", () => {
    expect(tag("@welder_gus first try, I am a real person")).toBe(true);
    expect(tag("@welder_gus second try, still a real person")).toBe(true);
    expect(tag("@welder_gus third try, really a real person")).toBe(false);
    const other = registerUser(db, { username: `rhea_${++n}`, password: PW, name: "Other Visitor" }).viewer.charId;
    expect(tag("@welder_gus my turn, I am a real person too", other)).toBe(true); // each visitor has their own allowance
  });

  it("never when there is no spotter, or he is tagging himself", () => {
    db.prepare(`UPDATE characters SET identity = json_remove(identity, '$.wild') WHERE username = 'welder_gus'`).run();
    expect(tag("@welder_gus are you there at all")).toBe(false);
  });
});
