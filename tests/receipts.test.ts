import { beforeEach, describe, expect, it } from "vitest";
import { registerUser } from "@/server/auth";
import { createPost } from "@/server/world/social";
import { getPairTimeline } from "@/server/queries/timeline";
import { getReport } from "@/server/queries/report";
import { getSpotterList } from "@/server/world/spotter";
import { getRumourSpread, plantRumour } from "@/server/world/rumours";
import { imageSafe, reportReceipt, rumourReceipt, siteReceipt, spotterReceipt, threadReceipt, versusReceipt } from "@/server/og/receipt";
import { fitHeadline, receiptImage, receiptPng, renderStats } from "@/server/og/render";
import { setRng } from "@/server/util/rng";
import { firstName } from "@/lib/names";
import { blankDb, idOf } from "./helpers";

type Tone = "supportive" | "neutral" | "disagree" | "hostile" | "playful" | "dismissive";
const REPLIERS = ["roz_codes", "welder_gus", "wren_wonders", "bea_okoye", "leila_h", "junopark", "tacos_sergio", "amir_frames"];

function thread(db: ReturnType<typeof blankDb>, o: { by: string; text: string; tags?: string[]; community?: string; replies: { tone: Tone; n: number }[] }): string {
  const root = createPost(db, { authorId: idOf(db, o.by), text: o.text, topics: o.tags, communityId: o.community ?? null, source: "seed", quiet: true });
  let i = 0;
  for (const r of o.replies) for (let k = 0; k < r.n; k++) createPost(db, { authorId: idOf(db, REPLIERS[i++ % REPLIERS.length]), text: `reply ${i} about it`, parentId: root.postId, tone: r.tone, source: "seed", quiet: true });
  return root.postId;
}

describe("first names", () => {
  it("skips a title, so nobody is called 'Dr.'", () => {
    expect(firstName("Dr. Imani Okoye")).toBe("Imani");
    expect(firstName("Prof Ada Lovelace")).toBe("Ada");
    expect(firstName("Rosalind Achterberg")).toBe("Rosalind");
    expect(firstName("Madonna")).toBe("Madonna");
    expect(firstName("Dr.")).toBe("Dr.");
    expect(firstName("")).toBe("");
  });
});

describe("what may be drawn", () => {
  it("drops emoji and anything the fonts lack, and tidies the gaps they leave", () => {
    expect(imageSafe("kerning 😤 is a crime 🔥🔥, honestly")).toBe("kerning is a crime, honestly");
    expect(imageSafe("Zoë Ångström — “quoted” … ok")).toBe("Zoë Ångström — “quoted”... ok"); // accents and curly quotes survive; the ellipsis is spelled out
    expect(imageSafe("漢字 привет hello")).toBe("hello");
    expect(imageSafe("a\u200Db\uFE0F   c\n\nd")).toBe("ab c d");
    expect(imageSafe("first line\nsecond line")).toBe("first line second line"); // a newline is a space, not a deletion
    expect(imageSafe(null as unknown as string)).toBe("");
  });
  it("fits a headline into the room it has", () => {
    const short = fitHeadline("HELLO", 250);
    const long = fitHeadline("THE INFRASTRUCTURE FUNDING ALLOCATION DISPUTE: MUNICIPAL COUNCIL AND RESIDENTS ARE AT WAR OVER EVERYTHING, 147 REPLIES", 250);
    expect(short.size).toBeGreaterThan(long.size);
    expect(long.lines * long.size * 1.02).toBeLessThanOrEqual(250);
  });
});

describe("the drama headline of a thread", () => {
  let db: ReturnType<typeof blankDb>;
  beforeEach(() => {
    setRng({ next: () => 0.99 } as any);
    db = blankDb();
  });

  it("calls a hostile thread a war, in capitals, with the reply count (no model involved)", () => {
    const id = thread(db, { by: "minacho", text: "Nobody respects kerning anymore and it shows #kerning", tags: ["kerning"], replies: [{ tone: "hostile", n: 5 }, { tone: "disagree", n: 3 }] });
    const r = threadReceipt(db, id)!;
    expect(r.mood).toBe("heat");
    expect(r.stamp).toBe("DRAMA ALERT");
    expect(r.headline).toBe(r.headline.toUpperCase());
    expect(r.headline).toMatch(/KERNING|PEOPLE|SPLITS/);
    expect(r.headline.length).toBeLessThan(120);
    expect(r.stats.map((s) => s.label)).toEqual(["REPLIES", "VOICES", "DRAMA"]);
    expect(r.stats[0].value).toBe("8");
    expect(r.quote).toMatch(/kerning/i);
    const name = db.prepare(`SELECT name FROM characters WHERE username = 'minacho'`).pluck().get() as string;
    expect(r.quoteBy).toBe(`${name} (@minacho)`);
    expect(r.title.length).toBeLessThanOrEqual(111);
    expect(r.description).toMatch(/8 replies · \d+ voices · drama \d+%/);
  });

  it("gives the same post the same headline every time, and different posts a different mix", () => {
    const a = thread(db, { by: "minacho", text: "Fonts are an act of war #fonts", tags: ["fonts"], replies: [{ tone: "hostile", n: 6 }] });
    expect(threadReceipt(db, a)!.headline).toBe(threadReceipt(db, a)!.headline);
    const seen = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const id = thread(db, { by: "minacho", text: `Hot take number ${i} about margins #margins${i}`, tags: [`margins${i}`], replies: [{ tone: "hostile", n: 5 }] });
      seen.add(threadReceipt(db, id)!.headline.replace(/MARGINS\d+/g, "X").replace(/\d+ REPLIES/g, "N REPLIES"));
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  it("is warm when the replies are kind, and quiet when nobody answers", () => {
    const warm = threadReceipt(db, thread(db, { by: "bea_okoye", text: "Finished my first marathon today #running", tags: ["running"], replies: [{ tone: "supportive", n: 5 }] }))!;
    expect(warm.mood).toBe("warm");
    expect(warm.stamp).toBe("WHOLESOME");
    const none = threadReceipt(db, thread(db, { by: "bea_okoye", text: "Is anyone there", replies: [] }))!;
    expect(none.mood).toBe("quiet");
    expect(none.headline).toMatch(/NOBODY ANSWERS|BUSY/);
  });

  it("never names a visitor in a headline, and never draws an anonymous author", () => {
    const v = registerUser(db, { username: "real_rhea", password: "correct horse battery", name: "Rhea Vale" }).viewer.charId;
    const vid = createPost(db, { authorId: v, text: "Unpopular opinion about pineapple #pineapple", topics: ["pineapple"], source: "seed", quiet: true }).postId;
    for (const [i, u] of ["roz_codes", "welder_gus", "bea_okoye", "junopark"].entries()) createPost(db, { authorId: idOf(db, u), text: `no way ${i}`, parentId: vid, tone: "hostile", source: "seed", quiet: true });
    const vr = threadReceipt(db, vid)!;
    expect(JSON.stringify(vr)).not.toMatch(/Rhea|Vale|real_rhea/i);
    expect(vr.quoteBy).toBe("a visitor");

    const conf = (db.prepare(`SELECT id FROM communities WHERE is_anonymous = 1 LIMIT 1`).get() as { id: string }).id;
    const aid = createPost(db, { authorId: idOf(db, "bea_okoye"), text: "I let the cat out and I never told anyone", communityId: conf, source: "seed", quiet: true }).postId;
    createPost(db, { authorId: idOf(db, "roz_codes"), text: "same, honestly", parentId: aid, source: "seed", quiet: true });
    const ar = threadReceipt(db, aid)!;
    expect(ar.mood).toBe("quiet");
    expect(ar.stamp).toBe("CONFIDENTIAL");
    expect(JSON.stringify(ar)).not.toMatch(/bea|okoye|roz|Rosalind|@/i);
    expect(ar.stats.find((s) => s.label === "VOICES")!.value).toBe("ANON");
  });

  it("strips emoji from what it draws and from the preview text", () => {
    const id = thread(db, { by: "minacho", text: "kerning is a crime 😤🔥 and I will die on this hill", replies: [{ tone: "hostile", n: 4 }] });
    const r = threadReceipt(db, id)!;
    expect(JSON.stringify(r)).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(r.quote).not.toMatch(/ ,|\s{2}/);
  });

  it("answers null for a post that isn't there", () => {
    expect(threadReceipt(db, "pst_nope")).toBeNull();
  });
});

describe("the other cards", () => {
  let db: ReturnType<typeof blankDb>;
  beforeEach(() => {
    setRng({ next: () => 0.99 } as any);
    db = blankDb();
  });
  const T = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 15, 12);

  it("a rivalry card says who is at war and quotes the sharpest line", () => {
    const root = createPost(db, { authorId: idOf(db, "minacho"), text: "my take", source: "seed", quiet: true, simTime: T });
    let parent = root.postId;
    for (const [i, [who, tone]] of ([["roz_codes", "hostile"], ["minacho", "hostile"], ["roz_codes", "hostile"]] as const).entries())
      parent = createPost(db, { authorId: idOf(db, who), text: `line ${i}: you are wrong`, parentId: parent, tone, source: "seed", quiet: true, simTime: T + (i + 1) * 60_000 }).postId;
    const r = versusReceipt(getPairTimeline(db, "minacho", "roz_codes")!);
    expect(r.mood).toBe("versus");
    expect(r.stamp).toBe("EXHIBIT A");
    expect(r.headline).toMatch(/MORTAL ENEMIES|AT WAR|COLD WAR|NOT A MATCH/);
    expect(r.quote).toMatch(/you are wrong/);
    expect(r.stats.map((s) => s.label)).toEqual(["MESSAGES", "CLASHES", "DAYS"]);
  });

  it("a rumour card shows how many heard it and the latest retelling", () => {
    const v = registerUser(db, { username: "rhea_v", password: "correct horse battery", name: "Rhea Vale" }).viewer.charId;
    const { claimId } = plantRumour(db, { planterId: v, text: "The harbour cafe is quietly closing at the end of the month" });
    createPost(db, { authorId: idOf(db, "leila_h"), text: "no names, but a certain cafe is on its last legs", claimId, claimRole: "rumor", source: "agent" });
    const r = rumourReceipt(getRumourSpread(db, claimId)!);
    expect(r.mood).toBe("rumour");
    expect(r.stamp).toBe("UNVERIFIED");
    expect(r.headline).toContain("HARBOUR CAFE");
    expect(r.quote).toMatch(/last legs/);
    expect(r.quoteBy).toMatch(/Leila/);
    expect(r.kicker).toMatch(/PLANTED BY A VISITOR/);
  });

  it("the report and bot-list cards read sensibly even when nothing has happened", () => {
    const rep = reportReceipt(getReport(db, null, { fresh: true })!);
    expect(rep.mood).toBe("report");
    expect(rep.headline.length).toBeGreaterThan(5);
    const sp = spotterReceipt(getSpotterList(db));
    expect(sp.headline).toMatch(/EMPTY/);
    expect(siteReceipt().mood).toBe("site");
  });

  it("the bot-list card is honest in every state: empty, only cleared, suspects, real people accused", () => {
    const v = registerUser(db, { username: "real_rhea", password: "correct horse battery", name: "Rhea Vale" }).viewer.charId;
    const p = createPost(db, { authorId: v, text: "hi gus, test me", source: "seed", quiet: true }).postId;
    expect(spotterReceipt(getSpotterList(db)).headline).toMatch(/EMPTY/);
    createPost(db, { authorId: idOf(db, "welder_gus"), text: "VERDICT: HUMAN. Cold pasta. Grudgingly.", parentId: p, source: "agent" });
    const cleared = spotterReceipt(getSpotterList(db));
    expect(cleared.headline).not.toMatch(/EMPTY/); // one person cleared is not an empty list
    expect(cleared.headline).toMatch(/NO BOTS FOUND YET.*CLEARED 1 PERSON/);
    expect(cleared.quote).toMatch(/Cold pasta/);
    expect(cleared.quoteBy).toMatch(/a real person/);
    expect(cleared.description).toMatch(/1 cleared/);
    expect(JSON.stringify(cleared)).not.toMatch(/Rhea|real_rhea/);
  });

  it("the bot-list card counts the real people he got wrong", () => {
    const v = registerUser(db, { username: "real_rhea", password: "correct horse battery", name: "Rhea Vale" }).viewer.charId;
    const p = createPost(db, { authorId: v, text: "hi gus", source: "seed", quiet: true }).postId;
    createPost(db, { authorId: idOf(db, "welder_gus"), text: "VERDICT: BOT. Far too polite.", parentId: p, source: "agent" });
    const sp = spotterReceipt(getSpotterList(db));
    expect(sp.headline).toMatch(/1 REAL PERSON OF BEING ROBOTS/);
    expect(JSON.stringify(sp)).not.toMatch(/Rhea|real_rhea/);
  });
});

describe("the picture itself", () => {
  it("is a real 1200x630 PNG, and the same card is only drawn once", async () => {
    const png = await receiptPng(siteReceipt());
    expect([...png.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(png.buffer, png.byteOffset);
    expect(view.getUint32(16)).toBe(1200);
    expect(view.getUint32(20)).toBe(630);
    expect(await receiptPng(siteReceipt())).toBe(png);
  });
  it("survives awkward text: very long, empty quote, emoji-only", async () => {
    const base = siteReceipt();
    for (const r of [
      { ...base, headline: "X".repeat(400), quote: "y ".repeat(200) },
      { ...base, quote: "", quoteBy: "" },
      { ...base, headline: imageSafe("🔥🔥🔥").toUpperCase() || "—" },
    ]) expect((await receiptPng(r)).length).toBeGreaterThan(2000);
  });
});

describe("a crowd asking for the same new card", () => {
  it("draws it once, however many ask at the same time, and never more than two cards at once", async () => {
    const r = { ...siteReceipt(), headline: "A BRAND NEW CARD NOBODY HAS DRAWN YET", date: "TEST" };
    let peak = 0;
    const watch = setInterval(() => { peak = Math.max(peak, renderStats().running); }, 1);
    const all = await Promise.all(Array.from({ length: 30 }, () => receiptPng(r)));
    clearInterval(watch);
    expect(new Set(all).size).toBe(1); // every caller got the very same render
    expect(peak).toBeLessThanOrEqual(2);
    expect(renderStats().inflight).toBe(0);
  });
  it("different cards in a crowd are all drawn, two at a time, with nothing left hanging", async () => {
    const cards = Array.from({ length: 10 }, (_, i) => ({ ...siteReceipt(), headline: `DISTINCT CARD NUMBER ${i}`, date: "TEST2" }));
    let peak = 0;
    const watch = setInterval(() => { peak = Math.max(peak, renderStats().running); }, 1);
    const pngs = await Promise.all(cards.map((c) => receiptPng(c)));
    clearInterval(watch);
    expect(pngs.every((p) => p.length > 2000)).toBe(true);
    expect(peak).toBeLessThanOrEqual(2);
    expect(renderStats()).toMatchObject({ running: 0, waiting: 0, inflight: 0 });
  });
  it("answers a flood of different cards with 'try again' instead of an unbounded queue, and recovers", async () => {
    const cards = Array.from({ length: 60 }, (_, i) => ({ ...siteReceipt(), headline: `FLOOD CARD ${i}`, date: "TEST3" }));
    const res = await Promise.all(cards.map((c) => receiptImage(c)));
    const busy = res.filter((r) => r.status === 503);
    expect(busy.length).toBeGreaterThan(0);
    expect(busy[0].headers.get("retry-after")).toBe("5");
    expect(res.filter((r) => r.status === 200).length).toBeGreaterThan(0);
    expect(renderStats()).toMatchObject({ running: 0, waiting: 0, inflight: 0 });
    expect((await receiptImage({ ...siteReceipt(), headline: "AFTER THE FLOOD", date: "TEST3" })).status).toBe(200);
  });
});
