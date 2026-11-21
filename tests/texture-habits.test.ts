import { describe, expect, it } from "vitest";
import type { DB } from "@/server/db";
import { DAY, HOUR, simNow } from "@/server/clock";
import { createPost } from "@/server/world/social";
import { closerHabit, openerHabits, openerOf, overusedOpeners, ownWornPhrases } from "@/server/world/texture";
import { PLACE_DEFS } from "@/server/town/plan";
import { buildContext } from "@/server/agents/context";
import { setRng } from "@/server/util/rng";
import { blankDb, idOf } from "./helpers";

const ais = (db: DB, n: number, skip = 0) => (db.prepare(`SELECT id, username FROM characters WHERE kind='ai' ORDER BY seq LIMIT ? OFFSET ?`).all(n, skip) as { id: string; username: string }[]);
const say = (db: DB, authorId: string, text: string, extra: Record<string, unknown> = {}) => createPost(db, { authorId, text, source: "seed", quiet: true, ...extra });
const ctxFor = (db: DB, id: string) => buildContext(db, id, { reason: "own rhythm", triggerEventId: null, priority: 20 })!;

const MACHINE = /\bAI\b|\ba\.i\.|\bbots?\b|\brobots?\b|artificial|language model|simulat\w*|\bLLM\b|\bNPC\b|algorithm\w*|\bprogram(s|med)?\b|\bprompt\b|\bserver\b|\bdatabase\b|\bcode\b|digital|virtual|\bmachines?\b|\bmodel\b/i;
const STRANGE = /\bwalls?\b|bricked|\bdoor\b|\bboats?\b|\bferr(y|ies)\b|lighthouse|\bsea\b/i;
const OWN_LINE = /PHRASES YOU HAVE BEEN LEANING ON YOURSELF[^\n]*/;
const CLOSER_LINE = /Your last three posts each ended on a short line[^\n]*/;

describe("openers: a filler word counts on its own", () => {
  it("openerOf normalises case, punctuation, stretched laughs and 'hot take'", () => {
    expect(openerOf("LOL the tide")).toBe("lol");
    expect(openerOf("lol, ok then")).toBe("lol");
    expect(openerOf("Loooool. no")).toBe("lol");
    expect(openerOf("hahahaha stop")).toBe("haha");
    expect(openerOf("Ha! Gotcha")).toBe("ha");
    expect(openerOf("Okay… fine")).toBe("okay");
    expect(openerOf("Honestly? Yes")).toBe("honestly");
    expect(openerOf("hot take: crusts are fine")).toBe("hot take");
    expect(openerOf("Hot Take - rain is good")).toBe("hot take");
    expect(openerOf("Well, that's that")).toBe("well");
    expect(openerOf("🙂 ok so")).toBe("ok");
    expect(openerOf("🙂")).toBeNull();
    expect(openerOf("")).toBeNull();
    expect(openerOf("The harbour")).toBeNull(); // "the" is still plain filler
    expect(openerOf("Morning. Rain")).toBe("morning");
  });
  it("'lol the' and 'lol ok' and 'LOL!' by different residents are all 'lol'", () => {
    const db = blankDb();
    const people = ais(db, 6);
    ["lol the ferry is back", "lol ok that works", "LOL! seriously", "Lol, no way"].forEach((t, i) => say(db, people[i].id, `${t} ${i * 7}`));
    expect(overusedOpeners(db, simNow(db))).toEqual([{ opener: "lol", authors: 4 }]);
    expect(overusedOpeners(db, simNow(db), { excludeAuthorId: people[0].id })).toEqual([]);
  });
  it("a resident's own repeated filler opener is noticed whatever follows it", () => {
    const db = blankDb();
    const [a] = ais(db, 1);
    ["lol the tide", "lol ok then", "lol what", "lol no"].forEach((t, i) => say(db, a.id, `${t} ${i * 9} again`));
    expect(openerHabits(db, a.id).repeatedOpener).toBe("lol");
  });
  it("does not count one resident repeating themselves as 'everyone', or an old post, or an empty one", () => {
    const db = blankDb();
    const [a, b, c] = ais(db, 3);
    for (let i = 0; i < 6; i++) say(db, a.id, `honestly the number is ${i * 17} today`);
    say(db, b.id, "honestly old news", { simTime: simNow(db) - 30 * HOUR });
    say(db, c.id, "🙂🙂");
    expect(overusedOpeners(db, simNow(db))).toEqual([]);
  });
});

describe("a resident's own worn-out phrases", () => {
  const frames = [(i: number) => `Look, on balance i think the tide wins. ${i} things`, (i: number) => `also on balance i think the harbour stays ${i}`, (i: number) => `not sure but on balance i think it rains ${i}`, (i: number) => `${i} reasons: on balance i think tea`];
  it("a brand-new resident, with no posts or two, gets nothing and nothing breaks", () => {
    const db = blankDb();
    const [a] = ais(db, 1);
    expect(ownWornPhrases(db, a.id, simNow(db))).toEqual([]);
    say(db, a.id, "on balance i think the tide wins");
    say(db, a.id, "on balance i think the tide wins again");
    expect(ownWornPhrases(db, a.id, simNow(db))).toEqual([]);
    expect(ownWornPhrases(db, "chr_nobody", simNow(db))).toEqual([]);
    expect(CLOSER_LINE.test(ctxFor(db, a.id).prompt)).toBe(false);
    expect(OWN_LINE.test(ctxFor(db, a.id).prompt)).toBe(false);
  });
  it("finds a 3-5 word run used in three or more of their own posts, and keeps one form of it", () => {
    const db = blankDb();
    const [a, b] = ais(db, 2);
    frames.forEach((f, i) => say(db, a.id, f(i * 3 + 1)));
    const found = ownWornPhrases(db, a.id, simNow(db));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^on balance i think( the)?$/);
    expect(found[0].split(" ").length).toBeGreaterThanOrEqual(3);
    expect(ownWornPhrases(db, b.id, simNow(db))).toEqual([]); // other people's habits are theirs
  });
  it("two uses are not a habit; old posts are not counted", () => {
    const db = blankDb();
    const [a] = ais(db, 2);
    frames.slice(0, 2).forEach((f, i) => say(db, a.id, f(i)));
    expect(ownWornPhrases(db, a.id, simNow(db))).toEqual([]);
    frames.slice(2).forEach((f, i) => say(db, a.id, f(i + 5), { simTime: simNow(db) - 20 * DAY }));
    expect(ownWornPhrases(db, a.id, simNow(db))).toEqual([]);
  });
  it("ignores runs of only stop-words, @handles and the names of places in town", () => {
    const db = blankDb();
    const [a, b] = ais(db, 2);
    const place = PLACE_DEFS[0].name;
    for (let i = 0; i < 4; i++) say(db, a.id, `i do not know what to say here ${i * 5}, @${b.username} saw it, friday at ${place} again ${i * 7}`);
    const found = ownWornPhrases(db, a.id, simNow(db));
    for (const f of found) {
      expect(f).not.toContain(b.username);
      expect(f).not.toContain(place.toLowerCase());
    }
    expect(found.join("|")).not.toMatch(/^(i do not know what)$/);
  });
  it("never reads posts made in an anonymous community", () => {
    const db = blankDb();
    const [a] = ais(db, 1);
    const conf = (db.prepare(`SELECT id FROM communities WHERE is_anonymous = 1 LIMIT 1`).get() as { id: string }).id;
    frames.forEach((f, i) => say(db, a.id, f(i * 3 + 1), { communityId: conf }));
    expect(ownWornPhrases(db, a.id, simNow(db))).toEqual([]);
    expect(OWN_LINE.test(ctxFor(db, a.id).prompt)).toBe(false);
  });
  it("copes with emoji-only, emoji-laden and huge posts (a blank post cannot exist: createPost refuses it), and gives JSON-safe text", () => {
    const db = blankDb();
    const [a] = ais(db, 1);
    const huge = ("on balance i think the tide wins ").repeat(400);
    say(db, a.id, "🙂");
    say(db, a.id, "🌊🌊🌊 on balance i think 🌊 the tide wins 😀\ud83d");
    say(db, a.id, huge + "x1");
    say(db, a.id, `${huge} y2 🙂`);
    const found = ownWornPhrases(db, a.id, simNow(db));
    expect(found.length).toBeGreaterThan(0);
    for (const f of found) {
      expect(f).toMatch(/^[a-z0-9' ]+$/);
      expect(JSON.parse(JSON.stringify(f))).toBe(f);
    }
    expect(ctxFor(db, a.id).prompt).toBeTruthy();
  });
  it("shows up in the resident's prompt in the same plain style, and only theirs", () => {
    const db = blankDb();
    const [a, b] = ais(db, 2);
    setRng({ next: () => 0.99 });
    frames.forEach((f, i) => say(db, a.id, f(i * 3 + 1)));
    const line = ctxFor(db, a.id).prompt.match(OWN_LINE)?.[0] ?? "";
    expect(line).toMatch(/“on balance i think( the)?”/);
    expect(line).not.toMatch(MACHINE);
    expect(line).not.toMatch(STRANGE);
    expect(OWN_LINE.test(ctxFor(db, b.id).prompt)).toBe(false);
  });
  it("is cheap: one indexed, bounded query", () => {
    const db = blankDb();
    const [a] = ais(db, 1);
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT p.text FROM posts p LEFT JOIN communities cm ON cm.id = p.community_id WHERE p.author_id = ? AND p.kind <> 'repost' AND p.sim_time >= ? AND COALESCE(cm.is_anonymous, 0) = 0 ORDER BY p.seq DESC LIMIT 120`).all(a.id, 0) as { detail: string }[];
    expect(plan.map((r) => r.detail).join(" ")).toMatch(/posts_author/);
  });
});

describe("closers", () => {
  const long = (i: number) => `This is a longer first sentence about the harbour number ${i * 13}. Anyway, ok.`;
  it("fewer than three posts: no habit", () => {
    const db = blankDb();
    const [a] = ais(db, 1);
    expect(closerHabit(db, a.id)).toBe(false);
    say(db, a.id, long(1));
    say(db, a.id, long(2));
    expect(closerHabit(db, a.id)).toBe(false);
  });
  it("three in a row ending on a sentence of 28 characters or fewer is a habit; one longer closer breaks it", () => {
    const db = blankDb();
    const [a] = ais(db, 1);
    for (let i = 1; i <= 3; i++) say(db, a.id, long(i));
    expect(closerHabit(db, a.id)).toBe(true);
    say(db, a.id, "Short one here for the tide table. But this last sentence is definitely much longer than twenty-eight characters.");
    expect(closerHabit(db, a.id)).toBe(false);
  });
  it("28 characters exactly counts, 29 does not", () => {
    const db = blankDb();
    const [a, b] = ais(db, 2);
    const t28 = "a".repeat(27) + "."; // 28
    const t29 = "a".repeat(28) + "."; // 29
    expect(t28).toHaveLength(28);
    for (let i = 1; i <= 3; i++) say(db, a.id, `Opening about thing ${i * 11} harbour. ${t28}`);
    for (let i = 1; i <= 3; i++) say(db, b.id, `Opening about thing ${i * 11} harbour. ${t29}`);
    expect(closerHabit(db, a.id)).toBe(true);
    expect(closerHabit(db, b.id)).toBe(false);
  });
  it("emoji-only and empty posts are skipped, a one-sentence post has no separate closer, other people's posts and reposts don't count", () => {
    const db = blankDb();
    const [a, b] = ais(db, 2);
    for (let i = 1; i <= 3; i++) say(db, a.id, long(i));
    say(db, a.id, "🙂🙂");
    expect(closerHabit(db, a.id)).toBe(true);
    say(db, a.id, "just one short sentence");
    expect(closerHabit(db, a.id)).toBe(false);
    expect(closerHabit(db, b.id)).toBe(false);
  });
  it("puts one plain line in the prompt, and says nothing otherwise", () => {
    const db = blankDb();
    const [a] = ais(db, 1);
    setRng({ next: () => 0.99 });
    expect(CLOSER_LINE.test(ctxFor(db, a.id).prompt)).toBe(false);
    for (let i = 1; i <= 3; i++) say(db, a.id, long(i));
    const line = ctxFor(db, a.id).prompt.match(CLOSER_LINE)?.[0] ?? "";
    expect(line).toBeTruthy();
    expect(line).not.toMatch(MACHINE);
    expect(line).not.toMatch(STRANGE);
    expect(line).not.toMatch(/\b(must|never|always|do not|don't)\b/i);
  });
  it("never refuses a post for it (nothing in createPost looks at closers)", () => {
    const db = blankDb();
    const [a] = ais(db, 1);
    for (let i = 1; i <= 5; i++) expect(() => say(db, a.id, long(i), { source: "agent" })).not.toThrow();
  });
});

describe("the wild-resident wording", () => {
  it("no longer says the thing leaks into almost everything", async () => {
    const { buildPersona } = await import("@/server/agents/persona");
    const db = blankDb();
    const row = db.prepare(`SELECT id FROM characters WHERE kind='ai' AND json_extract(identity, '$.wild') IS NOT NULL LIMIT 1`).get() as { id: string };
    const { getCharacter } = await import("@/server/world/characters");
    const text = buildPersona(getCharacter(db, row.id)!);
    expect(text).toMatch(/YOUR THING \(a big part of who you are; it comes up when it fits, you have a whole life besides it/);
    expect(text).not.toMatch(/leaks into almost everything/);
    void idOf;
  });
});

describe("every new resident-facing line, swept over many shapes of history", () => {
  const SLIPS = /undefined|\bnull\b|NaN|\[object|\$\{|\{\{|  +\S|, ,|\(\)/;
  const ORDERS = /\b(you must|you should|make sure|be sure|always|never)\b/i;
  it("the own-worn and closer lines are plain facts: no machine words, no town mystery, no orders, no template slips", () => {
    const db = blankDb();
    const people = ais(db, 6);
    const words = ["tide", "kettle", "bakery", "rain", "bus", "tea"];
    people.forEach((p, k) => {
      for (let i = 0; i < 5; i++) say(db, p.id, `Right, so ${words[k]} again. I keep saying the ${words[(k + 1) % 6]} thing number ${i * 3}. Fine.`);
    });
    let seenOwn = 0, seenCloser = 0;
    for (const p of people) {
      for (const r of [0.01, 0.5, 0.99]) {
        setRng({ next: () => r });
        const prompt = ctxFor(db, p.id).prompt;
        for (const re of [OWN_LINE, CLOSER_LINE]) {
          const line = prompt.match(re)?.[0];
          if (!line) continue;
          if (re === OWN_LINE) seenOwn++; else seenCloser++;
          expect(line, line).not.toMatch(MACHINE);
          expect(line, line).not.toMatch(STRANGE);
          expect(line, line).not.toMatch(SLIPS);
          expect(line.replace(/\(you've used each[^)]*\)/, ""), line).not.toMatch(ORDERS);
        }
      }
    }
    expect(seenOwn).toBeGreaterThan(0);
    expect(seenCloser).toBeGreaterThan(0);
  });
  it("a resident's own anonymous posts never reach the own-worn line, even when they are the only habit", () => {
    const db = blankDb();
    const [a] = ais(db, 1);
    const conf = (db.prepare(`SELECT id FROM communities WHERE is_anonymous = 1 LIMIT 1`).get() as { id: string }).id;
    for (let i = 0; i < 5; i++) say(db, a.id, `my secret shame phrase is here ${i * 4}. quiet.`, { communityId: conf });
    setRng({ next: () => 0.99 });
    expect(ctxFor(db, a.id).prompt).not.toMatch(/secret shame phrase/);
    expect(ownWornPhrases(db, a.id, simNow(db))).toEqual([]);
  });
});
