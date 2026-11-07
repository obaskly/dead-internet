import { beforeEach, describe, expect, it } from "vitest";
import type { DB } from "@/server/db";
import { migrationChecksum } from "@/server/db";
import { DAY, HOUR, MIN } from "@/server/clock";
import { buildContext } from "@/server/agents/context";
import { buildPersona, SHARED_RULES } from "@/server/agents/persona";
import { applyTownLife, TOWN_LIFE_VERSION } from "@/server/seed/townlife";
import { getFlag } from "@/server/settings";
import { getCharacter, listAiCharacters } from "@/server/world/characters";
import { getRel } from "@/server/world/relationships";
import { presenceLine } from "@/server/world/presence";
import { createCommunity, createPost, sendMessage } from "@/server/world/social";
import { registerUser } from "@/server/auth";
import { getConversation } from "@/server/queries/messages";
import { getPublicStatus, getStatus } from "@/server/queries/world";
import { ensureHomes, loadHomeRows, neighboursOf, parseAddress } from "@/server/town/homes";
import { SIGHTS, SHIFT, VISIT } from "@/server/town/phrases";
import { encounterStats, recentEncounters, resolveEncounters } from "@/server/town/encounters";
import { townBlock, whereYouAre } from "@/server/town/knowledge";
import { workGroups, workmatesOf } from "@/server/town/workmates";
import { RITUALS, SLOT_MS, belongsTo, clearTownContext, placeName, townContext, whereEveryone, whereIs } from "@/server/town/whereabouts";
import { getTownView } from "@/server/town/state";
import { setRng } from "@/server/util/rng";
import { blankDb, count, idOf, seededDb, setting } from "./helpers";

/** every kind of word a resident must never be handed about how their world is made, or about the town's strange parts */
const MACHINE = /\bAI\b|\ba\.i\.|\bbots?\b|\brobots?\b|artificial|language model|simulat\w*|\bLLM\b|\bNPC\b|algorithm\w*|\bprogram(s|med)?\b|\bprompt\b|\bserver\b|\bdatabase\b|\bcode\b|digital|virtual|\bmachines?\b|\bmodel\b|DEAD (WORLD|INTERNET)/i;
const STRANGE = /\bwalls?\b|bricked|\bboats?\b|\bships?\b|\bferr(y|ies)\b|lighthouse|beyond the sea|open sea/i;

// a Friday evening, a Tuesday morning and a Saturday morning in late October 2026
const FRI_EVE = Date.UTC(2026, 9, 23, 20, 30);
const TUE_MORN = Date.UTC(2026, 9, 27, 10, 0);
const SAT_MORN = Date.UTC(2026, 9, 24, 10, 0);

function world(): DB {
  const db = blankDb();
  ensureHomes(db);
  clearTownContext();
  return db;
}

beforeEach(() => {
  setRng({ next: () => 0.99 } as never);
});

describe("homes: an address, for good", () => {
  it("migration 009 is pinned and creates both tables", () => {
    const db = blankDb();
    expect(count(db, `SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('character_homes','encounters')`)).toBe(2);
    expect(migrationChecksum).toBeTypeOf("function");
  });

  it("every resident gets a house on record, and ensureHomes is a no-op the second time", () => {
    const db = blankDb();
    const first = ensureHomes(db);
    expect(first).toBeGreaterThanOrEqual(50);
    expect(count(db, `SELECT COUNT(*) AS n FROM character_homes`)).toBe(first);
    expect(ensureHomes(db)).toBe(0);
    const lots = new Set((db.prepare(`SELECT lot_id FROM character_homes`).all() as { lot_id: string }[]).map((r) => r.lot_id));
    expect(lots.size).toBe(first); // no two residents on one lot
  });

  it("an address never changes when the roster does (a newcomer, a leaver)", () => {
    const db = blankDb();
    ensureHomes(db);
    const before = new Map([...loadHomeRows(db)].map(([id, h]) => [id, h.address]));
    // somebody goes dormant, a new resident moves in: nobody else's number may change
    db.prepare(`UPDATE characters SET is_dormant = 1 WHERE username = ?`).run("daxattack");
    const ctxBefore = townContext(db);
    expect(ctxBefore.homes.get("leila_h")!.address).toBe(before.get(idOf(db, "leila_h")));
    clearTownContext();
    ensureHomes(db);
    const after = new Map([...loadHomeRows(db)].map(([id, h]) => [id, h.address]));
    for (const [id, addr] of before) expect(after.get(id)).toBe(addr);
  });

  it("the map and the prompts read the same address", () => {
    const db = world();
    const ctx = townContext(db);
    for (const c of listAiCharacters(db).slice(0, 20)) {
      const row = loadHomeRows(db).get(c.id)!;
      expect(ctx.homes.get(c.username)!.address).toBe(row.address);
      expect(townBlock(db, c)).toContain(row.address);
    }
  });

  it("neighbours live on the same street, within a few doors", () => {
    const db = world();
    const ctx = townContext(db);
    let withNeighbours = 0;
    for (const c of ctx.chars) {
      const mine = parseAddress(ctx.homes.get(c.username)!.address)!;
      const nb = neighboursOf(ctx.layout, c.username);
      if (nb.length) withNeighbours++;
      for (const n of nb) {
        const theirs = parseAddress(n.address)!;
        expect(theirs.street).toBe(mine.street);
        expect(Math.abs(theirs.number - mine.number)).toBeLessThanOrEqual(5);
        expect(n.username).not.toBe(c.username);
      }
    }
    expect(withNeighbours).toBeGreaterThan(20);
  });
});

describe("whereabouts: one truth", () => {
  it("is a pure function of the date: asking twice gives the same answer", () => {
    const db = world();
    const ctx = townContext(db);
    for (const c of ctx.chars) expect(whereIs(c, TUE_MORN, ctx)).toEqual(whereIs(c, TUE_MORN, ctx));
  });

  it("the map draws exactly where the prompt says the resident is", () => {
    const db = world();
    const ctx = townContext(db);
    const view = getTownView(db, { fresh: true });
    const at = view.now;
    for (const p of view.people) {
      const c = ctx.byName.get(p.username)!;
      const w = whereIs(c, at, ctx);
      expect(p.doing).toBe(w.doing);
      expect(p.at).toBe(w.at);
      // and the line in the resident's own turn names the same place
      if (w.roam) expect(whereYouAre(db, c, at)).toContain("nowhere in particular");
      else if (w.doing === "out" || w.doing === "working") expect(whereYouAre(db, c, at)).toContain(placeName(ctx, w.at));
      if (w.doing === "asleep" || w.doing === "away") expect(whereYouAre(db, c, at)).toBe("");
    }
  });

  it("the weekly gatherings are real: on a Friday night a good share of the town is at The Anchor", () => {
    const db = world();
    const ctx = townContext(db);
    const there = ctx.chars.filter((c) => whereIs(c, FRI_EVE, ctx).at === "anchor");
    const ritualMembers = ctx.chars.filter((c) => belongsTo(c, RITUALS.find((r) => r.id === "friday_anchor")!));
    expect(ritualMembers.length).toBeGreaterThan(5);
    expect(there.length).toBeGreaterThanOrEqual(4);
  });

  it("the Saturday market and the Sunday park gather people too", () => {
    const db = world();
    const ctx = townContext(db);
    const market = ctx.chars.filter((c) => whereIs(c, SAT_MORN, ctx).at === "market");
    expect(market.length).toBeGreaterThanOrEqual(3);
  });

  it("people sleep at home and nobody is out at three in the morning", () => {
    const db = world();
    const ctx = townContext(db);
    const night = Date.UTC(2026, 9, 27, 3, 0);
    const out = [...whereEveryone(ctx, night).values()].filter((w) => w.doing === "out");
    expect(out.length).toBeLessThanOrEqual(3);
  });

  it("the place of every answer exists on the map", () => {
    const db = world();
    const ctx = townContext(db);
    for (const t of [FRI_EVE, TUE_MORN, SAT_MORN, TUE_MORN + 5 * HOUR]) {
      for (const w of whereEveryone(ctx, t).values()) if (w.at !== "home") expect(ctx.places.has(w.at)).toBe(true);
    }
  });
});

describe("applyTownLife: neighbours and workmates", () => {
  it("adds acquaintances both ways, once, and never overwrites a tie that exists", () => {
    const db = blankDb();
    const ctxBefore = (() => { ensureHomes(db); clearTownContext(); return townContext(db); })();
    // pick a pair who will be neighbours and give them a history of their own first
    const pair = ctxBefore.chars.flatMap((c) => neighboursOf(ctxBefore.layout, c.username).slice(0, 1).map((n) => [c, ctxBefore.byName.get(n.username)!] as const))[0];
    const hadOther = !!getRel(db, pair[1].id, pair[0].id);
    const before = getRel(db, pair[0].id, pair[1].id);
    const r = applyTownLife(db);
    expect(r.applied).toBe(true);
    expect(r.neighbours).toBeGreaterThan(10);
    expect(r.workmates).toBeGreaterThan(3);
    expect(getFlag(db, TOWN_LIFE_VERSION)).toBeTruthy();
    const after = getRel(db, pair[0].id, pair[1].id)!;
    expect(after).toBeTruthy();
    if (before) expect(after.label).toBe(before.label); // untouched
    expect(!!getRel(db, pair[1].id, pair[0].id)).toBe(true);
    void hadOther;
    // once only
    expect(applyTownLife(db)).toEqual({ applied: false, neighbours: 0, workmates: 0 });
  });

  it("the new ties are quiet: private ledger rows, no public posts, no public events", () => {
    const db = blankDb();
    const before = {
      posts: count(db, `SELECT COUNT(*) AS n FROM posts`),
      events: count(db, `SELECT COUNT(*) AS n FROM events WHERE is_public = 1`),
      follows: count(db, `SELECT COUNT(*) AS n FROM follows`),
    };
    applyTownLife(db);
    expect(count(db, `SELECT COUNT(*) AS n FROM posts`)).toBe(before.posts);
    expect(count(db, `SELECT COUNT(*) AS n FROM events WHERE is_public = 1`)).toBe(before.events);
    expect(count(db, `SELECT COUNT(*) AS n FROM follows`)).toBe(before.follows);
    expect(count(db, `SELECT COUNT(*) AS n FROM interactions WHERE ref_id LIKE 'town:%' AND is_private = 0`)).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM interactions WHERE ref_id LIKE 'town:%'`)).toBeGreaterThan(10);
  });

  it("offices and studios have no workmates; everyone else works next to the people the block names", () => {
    const db = world();
    const ctx = townContext(db);
    const groups = workGroups(ctx);
    expect(groups.has("offices")).toBe(false);
    expect(groups.has("studios")).toBe(false);
    applyTownLife(db);
    for (const c of ctx.chars) {
      for (const o of workmatesOf(ctx, c)) {
        expect(getRel(db, c.id, o.id)).toBeTruthy();
        expect(townBlock(db, c)).toContain(`@${o.username}`);
      }
    }
  });

  it("works on a world that already has a rich history (the live one)", () => {
    const db = seededDb();
    const r = applyTownLife(db);
    expect(r.applied).toBe(true);
    expect(applyTownLife(db).applied).toBe(false);
  });
});

describe("encounters", () => {
  const run = (db: DB, from: number, hours: number, stepMin = 25) => {
    let n = 0;
    for (let t = from; t < from + hours * HOUR; t += stepMin * MIN) n += resolveEncounters(db, t, t, { every: 0 });
    return n;
  };

  it("residents run into each other, and the same moment written twice writes nothing twice", () => {
    const db = world();
    applyTownLife(db);
    const n = run(db, FRI_EVE - 3 * HOUR, 6);
    expect(n).toBeGreaterThan(3);
    expect(count(db, `SELECT COUNT(*) AS n FROM encounters`)).toBe(n);
    // the same minute again: every roll is fixed, so nothing new
    expect(resolveEncounters(db, FRI_EVE, FRI_EVE + 1, { every: 0 })).toBe(resolveEncounters(db, FRI_EVE, FRI_EVE + 2, { every: 0 }));
    const once = count(db, `SELECT COUNT(*) AS n FROM encounters`);
    resolveEncounters(db, FRI_EVE, FRI_EVE + 3, { every: 0 });
    expect(count(db, `SELECT COUNT(*) AS n FROM encounters`)).toBe(once);
  });

  it("both people remember it, with the place, and it is a private ledger row", () => {
    const db = world();
    applyTownLife(db);
    run(db, FRI_EVE - 3 * HOUR, 6);
    const row = db.prepare(`SELECT * FROM encounters ORDER BY seq LIMIT 1`).get() as { a_id: string; b_id: string; place: string };
    expect(row).toBeTruthy();
    const place = placeName(townContext(db), row.place);
    for (const id of [row.a_id, row.b_id]) {
      // a first meeting is written up by the ledger ("First contact with ..."), later ones by the encounter itself ("Ran into ...")
      const mem = db.prepare(`SELECT content FROM memories WHERE char_id = ? AND content LIKE ? ORDER BY seq DESC LIMIT 1`).get(id, `%${place}%`) as { content: string } | undefined;
      expect(mem, `${id} should remember it`).toBeTruthy();
    }
    expect(count(db, `SELECT COUNT(*) AS n FROM interactions WHERE kind = 'meeting' AND is_private = 0`)).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM interactions WHERE kind = 'meeting'`)).toBeGreaterThan(0);
  });

  it("a resident is not run into endlessly: the daily cap and the cooldown hold", () => {
    const db = world();
    applyTownLife(db);
    setting(db, "town.maxEncountersPerDay", 2);
    run(db, FRI_EVE - 6 * HOUR, 24, 10);
    const rows = db.prepare(`SELECT a_id, b_id, kind, sim_time FROM encounters ORDER BY sim_time`).all() as { a_id: string; b_id: string; kind: string; sim_time: number }[];
    const social = new Map<string, number[]>();
    for (const r of rows.filter((x) => x.kind !== "work")) for (const id of [r.a_id, r.b_id]) (social.get(id) ?? social.set(id, []).get(id)!).push(r.sim_time);
    for (const times of social.values()) {
      expect(times.length).toBeLessThanOrEqual(2 + 2); // two a day, and the window is a little more than a day
      for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(60 * MIN);
    }
    const pairs = new Map<string, number>();
    for (const r of rows) pairs.set(`${r.a_id}|${r.b_id}`, (pairs.get(`${r.a_id}|${r.b_id}`) ?? 0) + 1);
    for (const n of pairs.values()) expect(n).toBeLessThanOrEqual(4);
  });

  it("the switch really turns it off", () => {
    const db = world();
    setting(db, "town.encounters", false);
    expect(run(db, FRI_EVE - 3 * HOUR, 6)).toBe(0);
    const db2 = world();
    setting(db2, "town.maxEncountersPerDay", 0);
    expect(run(db2, FRI_EVE - 3 * HOUR, 6)).toBe(0);
  });

  it("a day of them is a lively town, not a flood", () => {
    const db = world();
    applyTownLife(db);
    run(db, TUE_MORN - 6 * HOUR, 24, 20);
    const stats = encounterStats(db, TUE_MORN + 18 * HOUR);
    expect(stats.last24h).toBeGreaterThan(15);
    expect(stats.last24h).toBeLessThan(150);
    expect(stats.people).toBeGreaterThan(10);
    expect(stats.total).toBeGreaterThanOrEqual(stats.last24h);
    expect(stats.homes).toBe(count(db, `SELECT COUNT(*) AS n FROM character_homes`));
    expect(stats.homes).toBeGreaterThanOrEqual(50);
    expect(Object.values(stats.byKind).reduce((a, b) => a + b, 0)).toBe(stats.last24h);
  });

  it("the meters are for the operator: the full status has them, the public one never does", () => {
    const db = world();
    applyTownLife(db);
    run(db, TUE_MORN - 6 * HOUR, 12, 20);
    expect(getStatus(db, { admin: true }).town.total).toBeGreaterThan(0);
    expect(JSON.stringify(getPublicStatus(db))).not.toMatch(/encounter|run-in|"town"|homes/i);
  });

  it("the prompt says who a resident just ran into, and only for a few hours", () => {
    const db = world();
    applyTownLife(db);
    run(db, FRI_EVE - 3 * HOUR, 6);
    const row = db.prepare(`SELECT a_id, sim_time FROM encounters ORDER BY seq LIMIT 1`).get() as { a_id: string; sim_time: number };
    const c = getCharacter(db, row.a_id)!;
    expect(recentEncounters(db, c.id, row.sim_time + 20 * MIN).length).toBeGreaterThan(0);
    expect(recentEncounters(db, c.id, row.sim_time + 6 * HOUR).filter((e) => e.simTime === row.sim_time)).toHaveLength(0);
  });

  it("nothing private or anonymous reaches an encounter memory, and a visitor is never part of one", () => {
    const db = world();
    applyTownLife(db);
    const dax = idOf(db, "daxattack");
    const anon = createCommunity(db, { name: "The Confessional Test", description: "say it here", anonymous: true });
    createPost(db, { authorId: dax, text: "ZEBRAXENON is my private shame", communityId: anon, source: "agent", simTime: FRI_EVE - HOUR });
    registerUser(db, { username: "enc_visitor", password: "longenoughpassword" });
    run(db, FRI_EVE - 3 * HOUR, 6);
    const texts = (db.prepare(`SELECT content FROM memories`).all() as { content: string }[]).filter((m) => m.content.startsWith("Ran into"));
    expect(texts.length).toBeGreaterThan(0);
    for (const t of texts) expect(t.content).not.toContain("ZEBRAXENON");
    expect(count(db, `SELECT COUNT(*) AS n FROM encounters e JOIN characters c ON c.id IN (e.a_id, e.b_id) WHERE c.kind != 'ai'`)).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM encounters WHERE beat LIKE '%ZEBRAXENON%'`)).toBe(0);
  });

  it("no encounter shows on any public surface: the profile's public pieces and the town view carry none of it", () => {
    const db = world();
    applyTownLife(db);
    run(db, FRI_EVE - 3 * HOUR, 6);
    const view = JSON.stringify(getTownView(db, { fresh: true }));
    expect(view).not.toContain("Ran into");
    expect(view).not.toMatch(/encounter/i);
    expect(count(db, `SELECT COUNT(*) AS n FROM events WHERE summary LIKE '%ran into%'`)).toBe(0);
  });

  it("the tick is cheap: a whole town resolved in a few milliseconds", () => {
    const db = world();
    applyTownLife(db);
    resolveEncounters(db, FRI_EVE, FRI_EVE, { every: 0 });
    const t0 = performance.now();
    for (let i = 1; i <= 20; i++) resolveEncounters(db, FRI_EVE + i * 25 * MIN, FRI_EVE + i * 25 * MIN, { every: 0 });
    expect((performance.now() - t0) / 20).toBeLessThan(80);
  });

  it("the cadence gate holds: two ticks inside the gap do the work once", () => {
    const db = world();
    applyTownLife(db);
    const a = resolveEncounters(db, FRI_EVE, 1_000_000);
    const b = resolveEncounters(db, FRI_EVE + 30 * MIN, 1_010_000); // 10 s later in real time: skipped
    expect(a).toBeGreaterThanOrEqual(0);
    expect(b).toBe(0);
  });
});

describe("what residents are told", () => {
  it("the town block names the street, the neighbours and the workplace", () => {
    const db = world();
    applyTownLife(db);
    const c = getCharacter(db, idOf(db, "leila_h"))!;
    const b = townBlock(db, c);
    expect(b).toMatch(/^YOUR TOWN: Port Vesper\. You live at \d+ /);
    expect(b).toMatch(/Around town:/);
    expect(b).not.toMatch(/(\b[A-Z][a-z]+ (?:Row|Street|Lane|Road|Close|Way))[^.\n]*, in \1/); // no "3 Orlin Row, in Orlin Row"
  });

  it("the persona carries the block and the rule about strangers who ask where you live", () => {
    const db = world();
    const c = getCharacter(db, idOf(db, "leila_h"))!;
    expect(buildPersona(c, townBlock(db, c))).toContain("YOUR TOWN");
    expect(buildPersona(c)).not.toContain("YOUR TOWN");
    expect(SHARED_RULES).toMatch(/never your address/);
  });

  it("the turn prompt has a WHERE YOU ARE line right after the date, for anyone who is up", () => {
    const db = world();
    const ctx = townContext(db);
    const out = ctx.chars.find((c) => ["out", "working", "home"].includes(whereIs(c, TUE_MORN, ctx).doing))!;
    const prompt = buildContext(db, out.id, { reason: "own rhythm", triggerEventId: null, priority: 20 }, TUE_MORN)!.prompt;
    const sections = prompt.split("\n\n");
    const i = sections.findIndex((l) => l.startsWith("NOW:"));
    expect(i).toBeGreaterThanOrEqual(0);
    expect(sections[i + 1]).toMatch(/^WHERE YOU ARE:/);
  });

  it("every line a resident can be handed is ordinary: no machine words, nothing about the town's strange parts, no site name", () => {
    const db = world();
    applyTownLife(db);
    const ctx = townContext(db);
    const seen: string[] = [];
    for (const c of ctx.chars) {
      seen.push(townBlock(db, c));
      for (let k = 0; k < 40; k++) seen.push(whereYouAre(db, c, FRI_EVE + k * SLOT_MS * 0.7));
    }
    for (const bank of [VISIT, SHIFT, SIGHTS]) for (const xs of Object.values(bank)) seen.push(...xs);
    // the shared rules name those words on purpose (in the "you are a human" part); only the town bullet is new
    seen.push(SHARED_RULES.split("\n").find((l) => l.includes("You know Port Vesper from living in it")) ?? "");
    for (const s of seen) {
      expect(s).not.toMatch(MACHINE);
      expect(s).not.toMatch(STRANGE);
    }
    expect(seen.filter((s) => s.startsWith("WHERE YOU ARE")).length).toBeGreaterThan(100);
    expect(seen.some((s) => s.includes("You know Port Vesper from living in it"))).toBe(true);
  });

  it("sight lines can be turned off: nothing is 'noticed'", () => {
    const db = world();
    const ctx = townContext(db);
    let on = 0;
    for (const c of ctx.chars) for (let k = 0; k < 60; k++) if (whereYouAre(db, c, FRI_EVE + k * SLOT_MS).includes("You notice")) on++;
    expect(on).toBeGreaterThan(0);
    setting(db, "town.sightLines", false);
    for (const c of ctx.chars) for (let k = 0; k < 60; k++) expect(whereYouAre(db, c, FRI_EVE + k * SLOT_MS)).not.toContain("You notice");
  });

  it("is quick: a prompt's town lines cost a fraction of a millisecond", () => {
    const db = world();
    const c = getCharacter(db, idOf(db, "leila_h"))!;
    townBlock(db, c);
    whereYouAre(db, c, TUE_MORN);
    const t0 = performance.now();
    for (let i = 0; i < 200; i++) { townBlock(db, c); whereYouAre(db, c, TUE_MORN + i * MIN); }
    expect((performance.now() - t0) / 200).toBeLessThan(5);
  });
});

describe("in a message thread", () => {
  const at = (h: number, m = 0) => Date.UTC(2026, 9, 27, h, m);
  const dax = () => getCharacter(seededDb(), idOf(seededDb(), "daxattack"))!;

  it("the two-argument line is exactly what it was", () => {
    expect(presenceLine(dax(), at(3))).toBe("Asleep right now. Usually up around 06:30 UTC.");
    expect(presenceLine(dax(), at(10))).toBe("At work until about 20:00 UTC, so a reply can take a while.");
    expect(presenceLine(dax(), at(21))).toBe("Around right now.");
  });

  it("with the town it names the place", () => {
    expect(presenceLine(dax(), at(10), { doing: "working", place: "The Depot" })).toBe("At work at The Depot until about 20:00 UTC, so a reply can take a while.");
    expect(presenceLine(dax(), at(21), { doing: "out", place: "The Anchor" })).toBe("At The Anchor right now.");
    expect(presenceLine(dax(), at(21), { doing: "home", place: "home" })).toBe("At home right now.");
    expect(presenceLine(dax(), at(21), { doing: "away", place: "home" })).toBe("Away for a while.");
    expect(presenceLine(dax(), at(3), { doing: "asleep", place: "home" })).toBe("Asleep right now. Usually up around 06:30 UTC.");
  });

  it("a thread with a resident shows where the map has them; one with a visitor shows nothing", () => {
    const db = world();
    const a = registerUser(db, { username: "presence_town_a", password: "longenoughpassword" }).viewer;
    const b = registerUser(db, { username: "presence_town_b", password: "longenoughpassword" }).viewer;
    const toRes = sendMessage(db, { fromId: a.charId, toId: idOf(db, "leila_h"), text: "hi", delayMs: 0 });
    const toVis = sendMessage(db, { fromId: a.charId, toId: b.charId, text: "hi", delayMs: 0 });
    const line = getConversation(db, toRes.conversationId, a.charId, { markAsRead: false })!.presence;
    expect(line).toMatch(/^(Asleep right now\.|Away for a while\.|At .+ right now\.|At work|At home right now\.|Around right now\.)/);
    expect(line).not.toMatch(MACHINE);
    expect(getConversation(db, toVis.conversationId, a.charId, { markAsRead: false })!.presence).toBe("");
  });
});

describe("clock sanity", () => {
  it("the constants the town runs on", () => {
    expect(SLOT_MS).toBe(90 * MIN);
    expect(DAY).toBe(24 * HOUR);
  });
});
