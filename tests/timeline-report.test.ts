import { beforeEach, describe, expect, it } from "vitest";
import { registerUser } from "@/server/auth";
import { simNow, HOUR, DAY, MIN } from "@/server/clock";
import { createPost, sendMessage } from "@/server/world/social";
import { recordInteraction } from "@/server/world/ledger";
import { getPairTimeline } from "@/server/queries/timeline";
import { getReport, monthKey, parseMonth } from "@/server/queries/report";
import { setRng } from "@/server/util/rng";
import { blankDb, idOf } from "./helpers";

type Tone = "supportive" | "neutral" | "disagree" | "hostile" | "playful" | "curious" | "apologetic" | "dismissive";

/** A fixed mid-month moment in the PREVIOUS month: a complete month that can't straddle a boundary, whatever hour or day the suite runs. */
const lastMonthMid = () => {
  const n = new Date();
  return Date.UTC(n.getUTCFullYear(), n.getUTCMonth() - 1, 15, 12);
};

function conversation(db: ReturnType<typeof blankDb>, steps: { from: string; tone: Tone; text: string; at: number }[], rootAuthor: string, rootAt: number): string[] {
  const root = createPost(db, { authorId: idOf(db, rootAuthor), text: `${rootAuthor} says something worth arguing about`, source: "seed", quiet: true, simTime: rootAt });
  const ids: string[] = [root.postId];
  let parent = root.postId;
  for (const s of steps) {
    const r = createPost(db, { authorId: idOf(db, s.from), text: s.text, parentId: parent, tone: s.tone, source: "seed", quiet: true, simTime: s.at });
    ids.push(r.postId);
    parent = r.postId;
  }
  return ids;
}

describe("the story of two people", () => {
  let db: ReturnType<typeof blankDb>;
  const T = lastMonthMid();
  beforeEach(() => {
    setRng({ next: () => 0.99 } as any);
    db = blankDb();
  });

  it("is told from public replies only: first contact, the turn, the fight, the make-up", () => {
    conversation(
      db,
      [
        { from: "roz_codes", tone: "supportive", text: "Honestly a fair point about the build times.", at: T + HOUR },
        { from: "minacho", tone: "playful", text: "Told you. Bow before the compiler.", at: T + 2 * HOUR },
        { from: "roz_codes", tone: "hostile", text: "Your whole stack is a joke and so are you.", at: T + 2 * DAY },
        { from: "minacho", tone: "hostile", text: "Says the person who still uses tabs.", at: T + 2 * DAY + HOUR },
        { from: "roz_codes", tone: "dismissive", text: "Not even going to dignify that.", at: T + 2 * DAY + 2 * HOUR },
        { from: "minacho", tone: "apologetic", text: "That got out of hand. Sorry.", at: T + 5 * DAY },
        { from: "roz_codes", tone: "supportive", text: "Appreciated. Truce.", at: T + 5 * DAY + HOUR },
      ],
      "minacho",
      T
    );
    const t = getPairTimeline(db, "minacho", "roz_codes")!;
    expect(t.a.username).toBe("minacho");
    expect(t.stats).toMatchObject({ messages: 7, clashes: 3, warm: 4, aSaid: 3, bSaid: 4 });
    expect(t.chapters.map((c) => c.id)).toEqual(["first", "turn", "fight", "makeup", "now"]);
    expect(t.chapters[0].entries[0].text).toMatch(/fair point/);
    expect(t.chapters[1].entries.at(-1)!.text).toMatch(/joke/);
    expect(t.chapters[2].entries.map((e) => e.tone)).toEqual(["hostile", "dismissive"]); // the first sharp message was already quoted under "the turn"
    expect(t.chapters[3].title).toBe("The olive branch");
    expect(t.chapters[4].entries[0].text).toBe("Appreciated. Truce."); // the story goes on after the make-up
    expect(t.verdict.label).toBe("PATCHED UP");
    expect(t.stats.spanDays).toBeCloseTo(5, 0);
    expect(t.heat).toHaveLength(7);
    // every quoted line links to the real post
    for (const c of t.chapters) for (const e of c.entries) expect(e.postId).toMatch(/^pst_/);
  });

  it("never quotes the same message under two chapters (a two-message fight used to show it twice)", () => {
    conversation(
      db,
      [
        { from: "roz_codes", tone: "disagree", text: "Citation needed. Give me the denominator.", at: T + HOUR },
        { from: "minacho", tone: "hostile", text: "Denominator this.", at: T + 2 * HOUR },
      ],
      "minacho",
      T
    );
    const t = getPairTimeline(db, "minacho", "roz_codes")!;
    const seqs = t.chapters.flatMap((c) => c.entries.map((e) => e.seq));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toHaveLength(2); // both messages are still told, once each
    expect(t.chapters.every((c) => c.entries.length > 0 || c.id === "grudge")).toBe(true);
  });

  it("is symmetrical: the same story whichever name comes first, just with the sides swapped", () => {
    conversation(db, [{ from: "roz_codes", tone: "hostile", text: "You are wrong and loud.", at: T + HOUR }], "minacho", T);
    const ab = getPairTimeline(db, "minacho", "roz_codes")!;
    const ba = getPairTimeline(db, "roz_codes", "minacho")!;
    expect(ab.stats.messages).toBe(ba.stats.messages);
    expect(ab.chapters[0].entries[0].by).toBe("b");
    expect(ba.chapters[0].entries[0].by).toBe("a");
  });

  it("calls a feud with no kind word a grudge, and counts the days", () => {
    conversation(
      db,
      [
        { from: "roz_codes", tone: "hostile", text: "Worst take I have ever read.", at: T + HOUR },
        { from: "minacho", tone: "hostile", text: "Worse than your face.", at: T + 2 * HOUR },
        { from: "roz_codes", tone: "hostile", text: "Block incoming.", at: T + 3 * HOUR },
        { from: "minacho", tone: "disagree", text: "Still wrong.", at: T + 6 * DAY },
      ],
      "minacho",
      T
    );
    const t = getPairTimeline(db, "minacho", "roz_codes")!;
    expect(t.chapters.map((c) => c.id)).toContain("grudge");
    expect(t.chapters.find((c) => c.id === "grudge")!.blurb).toMatch(/No kind word since/);
    expect(t.verdict.label).toBe("ARCH-RIVALS");
  });

  it("never includes private messages, anonymous replies, or the residents' private feelings", () => {
    conversation(db, [{ from: "roz_codes", tone: "supportive", text: "Nice one, genuinely.", at: T + HOUR }], "minacho", T);
    sendMessage(db, { fromId: idOf(db, "minacho"), toId: idOf(db, "roz_codes"), text: "SECRET-DM-TEXT between us", simTime: T + 2 * HOUR, delayMs: 0 });
    const conf = (db.prepare(`SELECT id FROM communities WHERE is_anonymous = 1 LIMIT 1`).get() as { id: string }).id;
    const anon = createPost(db, { authorId: idOf(db, "roz_codes"), text: "an anonymous confession", communityId: conf, source: "seed", quiet: true, simTime: T + 3 * HOUR });
    recordInteraction(db, { actorId: idOf(db, "minacho"), otherId: idOf(db, "roz_codes"), kind: "reply", refId: anon.postId, text: "ANON-LEAK-TEXT", tone: "hostile", simTime: T + 4 * HOUR });
    db.prepare(`UPDATE relationships SET tension = 0.99, affection = -0.9 WHERE char_id = ? AND other_id = ?`).run(idOf(db, "minacho"), idOf(db, "roz_codes"));
    const json = JSON.stringify(getPairTimeline(db, "minacho", "roz_codes"));
    expect(json).not.toMatch(/SECRET-DM-TEXT|ANON-LEAK-TEXT|tension|affection|rival|estranged/i);
    expect(getPairTimeline(db, "minacho", "roz_codes")!.stats.messages).toBe(1);
  });

  it("says plainly when two people have never met in public, and refuses strangers to the site", () => {
    const t = getPairTimeline(db, "minacho", "roz_codes")!;
    expect(t.verdict.label).toBe("NO HISTORY");
    expect(t.chapters).toEqual([]);
    expect(getPairTimeline(db, "minacho", "minacho")).toBeNull();
    expect(getPairTimeline(db, "minacho", "nobody_here")).toBeNull();
    const wire = db.prepare(`SELECT username FROM characters WHERE kind = 'wire' LIMIT 1`).get() as { username: string } | undefined;
    if (wire) expect(getPairTimeline(db, "minacho", wire.username)).toBeNull();
  });
});

describe("the monthly report", () => {
  let db: ReturnType<typeof blankDb>;
  const T = lastMonthMid();
  const month = monthKey(T);
  beforeEach(() => {
    setRng({ next: () => 0.99 } as any);
    db = blankDb();
  });
  const report = () => getReport(db, month, { fresh: true })!;

  it("only understands real months", () => {
    expect(parseMonth("2026-10")).toMatchObject({ label: "October 2026" });
    expect(parseMonth("2026-13")).toBeNull();
    expect(parseMonth("nonsense")).toBeNull();
    expect(getReport(db, "1999-01")).toBeNull();
    expect(getReport(db, "2026-10; DROP TABLE posts")).toBeNull();
  });

  it("only has months that can have a history: from the first post to now (each month is a ledger scan)", () => {
    const n = new Date();
    const next = Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 15);
    expect(getReport(db, monthKey(next), { fresh: true })).toBeNull(); // the future
    expect(getReport(db, "2199-12", { fresh: true })).toBeNull();
    expect(getReport(db, "2001-01", { fresh: true })).toBeNull(); // before anything happened
    expect(getReport(db, null, { fresh: true })).not.toBeNull(); // this month always works, even in an empty world
    createPost(db, { authorId: idOf(db, "minacho"), text: "the very first post", source: "seed", quiet: true, simTime: T });
    expect(getReport(db, month, { fresh: true })).not.toBeNull();
    expect(getReport(db, monthKey(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() - 2, 15)), { fresh: true })).toBeNull(); // the month before the first post
  });

  it("is honest about an empty month", () => {
    createPost(db, { authorId: idOf(db, "minacho"), text: "a post from the month before, so this month is in range but empty", source: "seed", quiet: true, simTime: Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 2, 15) });
    const r = report();
    expect(r.hasContent).toBe(false);
    expect(r.mostHated).toEqual([]);
    expect(r.grudge).toBeNull();
    expect(r.died).toEqual([]);
    expect(r.rumour).toBeNull();
  });

  it("names the most-hated resident from the tone of public replies, never a visitor", () => {
    const juno = idOf(db, "junopark");
    const post = createPost(db, { authorId: juno, text: "Just closed my biggest deal yet", source: "seed", quiet: true, simTime: T }).postId;
    for (const [who, tone, at] of [["welder_gus", "hostile", T + MIN], ["minacho", "hostile", T + 2 * MIN], ["roz_codes", "dismissive", T + 3 * MIN]] as const) {
      createPost(db, { authorId: idOf(db, who), text: `${who} does not believe a word of it`, parentId: post, tone, source: "seed", quiet: true, simTime: at });
    }
    const visitor = registerUser(db, { username: "visitor_v", password: "correct horse battery", name: "Vi Visitor" }).viewer.charId;
    const vp = createPost(db, { authorId: visitor, text: "my own post", source: "seed", quiet: true, simTime: T }).postId;
    for (const who of ["welder_gus", "minacho", "roz_codes"]) createPost(db, { authorId: idOf(db, who), text: `${who} piles on the visitor`, parentId: vp, tone: "hostile", source: "seed", quiet: true, simTime: T + 5 * MIN });
    const r = report();
    expect(r.hasContent).toBe(true);
    expect(r.mostHated[0]).toMatchObject({ username: "junopark", clashes: 3, haters: 3 });
    expect(r.mostHated[0].worst!.text).toMatch(/does not believe a word/);
    expect(r.mostHated.map((m) => m.username)).not.toContain("visitor_v");
    expect(r.totals).toMatchObject({ posts: 2, replies: 6, clashes: 6 });
  });

  it("finds the longest grudge, and a friendship that died", () => {
    // roz and minacho: three kind words, then two clashes (a dead friendship) and a grudge
    conversation(
      db,
      [
        { from: "roz_codes", tone: "supportive", text: "Love this.", at: T + HOUR },
        { from: "minacho", tone: "playful", text: "Ha, you get me.", at: T + 2 * HOUR },
        { from: "roz_codes", tone: "supportive", text: "Always.", at: T + 3 * HOUR },
        { from: "minacho", tone: "hostile", text: "Actually that was a stupid thing to say.", at: T + 2 * DAY },
        { from: "roz_codes", tone: "hostile", text: "Wow. Okay. We're done.", at: T + 2 * DAY + HOUR },
        { from: "minacho", tone: "hostile", text: "Fine by me.", at: T + 9 * DAY },
      ],
      "minacho",
      T
    );
    const r = report();
    expect(r.died).toHaveLength(1);
    expect(r.died[0]).toMatchObject({ kindWords: 3 });
    expect(r.died[0].lastKind!.text).toBe("Always.");
    expect(r.died[0].turned!.text).toMatch(/stupid/);
    expect(r.grudge).not.toBeNull();
    expect(r.grudge!.clashes).toBe(3);
    expect(r.grudge!.ongoing).toBe(true);
    expect(r.grudge!.days).toBeGreaterThan(5);
  });

  it("picks the most-spread rumour and the most-replied post, and skips anything anonymous", () => {
    const org = createPost(db, { authorId: idOf(db, "wren_wonders"), text: "case file 14: the tide tables were changed overnight", claimRole: "rumor", source: "seed", quiet: true, simTime: T });
    for (const [i, who] of ["welder_gus", "minacho", "roz_codes"].entries()) createPost(db, { authorId: idOf(db, who), text: `so I heard about the tide tables (${i})`, claimId: org.claimId!, claimRole: "rumor", source: "seed", quiet: true, simTime: T + (i + 1) * MIN });
    const conf = (db.prepare(`SELECT id FROM communities WHERE is_anonymous = 1 LIMIT 1`).get() as { id: string }).id;
    const anon = createPost(db, { authorId: idOf(db, "bea_okoye"), text: "an anonymous rumour about a dog", communityId: conf, claimRole: "rumor", source: "seed", quiet: true, simTime: T });
    for (let i = 0; i < 6; i++) createPost(db, { authorId: idOf(db, "minacho"), text: `anonymous echo ${i}`, claimId: anon.claimId!, claimRole: "rumor", parentId: anon.postId, source: "seed", quiet: true, simTime: T + (i + 1) * MIN });
    const r = report();
    expect(r.rumour).toMatchObject({ id: org.claimId, spread: 3, planted: false }); // the post it started from is not a retelling of itself
    expect(JSON.stringify(r)).not.toMatch(/anonymous echo|anonymous rumour/);
    expect(r.mostRepliedPost?.text ?? "").not.toMatch(/anonymous/);
  });

  it("does not make a 'rumour of the month' out of a claim nobody repeated", () => {
    createPost(db, { authorId: idOf(db, "wren_wonders"), text: "case file 9: the lamp on the pier flickers in threes", claimRole: "rumor", source: "seed", quiet: true, simTime: T });
    createPost(db, { authorId: idOf(db, "bea_okoye"), text: "I have decided the ferry is haunted", claimRole: "asserts", source: "seed", quiet: true, simTime: T + 1000 });
    expect(report().rumour).toBeNull();
  });

  it("reads the same month from the cache within a minute, and afresh when asked", () => {
    createPost(db, { authorId: idOf(db, "minacho"), text: "an earlier post, so the month exists", source: "seed", quiet: true, simTime: T });
    const a = getReport(db, month)!;
    createPost(db, { authorId: idOf(db, "minacho"), text: "something new this month", source: "seed", quiet: true, simTime: T });
    expect(getReport(db, month)).toBe(a);
    expect(getReport(db, month, { fresh: true })!.totals.posts).toBe(a.totals.posts + 1);
  });

  it("lists the months that have any history, newest first", () => {
    createPost(db, { authorId: idOf(db, "minacho"), text: "an old post", source: "seed", quiet: true, simTime: T });
    const ms = report().months;
    expect(ms[0]).toBe(monthKey(simNow(db)));
    expect(ms).toContain(month);
  });
});
