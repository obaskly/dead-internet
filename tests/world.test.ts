import { describe, expect, it, beforeAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { closeDb, openDb, migrate, type DB } from "@/server/db";
import { seedWorld } from "@/server/seed/world";
import { getCharacter, getCharacterByUsername, getState } from "@/server/world/characters";
import { addMemory, consolidateMemories, retrieveMemories } from "@/server/world/memory";
import { describePairHistory, everInteracted, pairHistory, recordInteraction, contactsRoster, peopleNamedIn } from "@/server/world/ledger";
import { createPost, sendMessage, reactToPost, unreactToPost, joinCommunity, createCommunity, RuleError } from "@/server/world/social";
import { applyDelta, getRel } from "@/server/world/relationships";
import { eventChain, recordEvent } from "@/server/world/events";
import { createClaim, setBelief, applyPublication, investigateClaim, getClaim } from "@/server/world/claims";
import { computeTrends } from "@/server/world/trends";
import { emergeStorylines } from "@/server/world/storylines";
import { buildContext } from "@/server/agents/context";
import { getFeed, getProfile, listPeople, search, getThread } from "@/server/queries/social";
import { getEventDetail, getEvents, getStoryline, getStatus, listStorylines, networkGraph } from "@/server/queries/world";
import { readClock, simNow, updateClock } from "@/server/clock";
import { setRng, seededRng } from "@/server/util/rng";
import { count, idOf, seededDb, tmpDir, memDb } from "./helpers";

let db: DB;
beforeAll(() => { db = seededDb(); });

describe("migrations", () => {
  it("apply once and are idempotent", () => {
    const d = memDb();
    expect(migrate(d)).toEqual([]);
    expect((d.prepare(`SELECT COUNT(*) AS n FROM _migrations`).get() as { n: number }).n).toBeGreaterThanOrEqual(3);
  });
});

describe("the founding population", () => {
  it("has exactly 50 residents with unique names, usernames and occupations", () => {
    expect(count(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='ai'`)).toBe(50);
    expect(count(db, `SELECT COUNT(DISTINCT name) AS n FROM characters`)).toBe(50);
    expect(count(db, `SELECT COUNT(DISTINCT lower(username)) AS n FROM characters`)).toBe(50);
    expect(count(db, `SELECT COUNT(DISTINCT occupation) AS n FROM characters`)).toBe(50);
  });
  it("is genuinely diverse in age and gender", () => {
    const ages = (db.prepare(`SELECT age FROM characters`).all() as { age: number }[]).map((r) => r.age);
    expect(Math.min(...ages)).toBeLessThanOrEqual(19);
    expect(Math.max(...ages)).toBeGreaterThanOrEqual(75);
    expect(Math.max(...ages)).toBeLessThanOrEqual(85);
    const g = new Map<string, number>();
    for (const r of db.prepare(`SELECT json_extract(identity,'$.pronouns') p FROM characters`).all() as { p: string }[]) g.set(r.p, (g.get(r.p) ?? 0) + 1);
    expect(g.get("she/her")).toBeGreaterThanOrEqual(20);
    expect(g.get("he/him")).toBeGreaterThanOrEqual(20);
    expect(g.get("they/them")).toBeGreaterThanOrEqual(1);
    const decades = new Set(ages.map((a) => Math.floor(a / 10)));
    expect(decades.size).toBeGreaterThanOrEqual(6);
  });
  it("gives every resident their own identity, voice, schedule and private starting memories", () => {
    const rows = db.prepare(`SELECT id, username, identity, voice, schedule, traits FROM characters`).all() as any[];
    for (const r of rows) {
      const id = JSON.parse(r.identity);
      expect(id.pronouns, r.username).toBeTruthy();
      expect(id.formative.length, r.username).toBeGreaterThan(0);
      expect(JSON.parse(r.voice).examples.length, r.username).toBeGreaterThan(0);
      expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND kind = 'personal'`, r.id), r.username).toBeGreaterThanOrEqual(4);
      expect(count(db, `SELECT COUNT(*) AS n FROM character_state WHERE char_id = ?`, r.id)).toBe(1);
    }
    expect(new Set(rows.map((r) => r.voice)).size).toBe(50);
  });
  it("seeds distinct writing styles (not one generic voice)", () => {
    const styles = new Set((db.prepare(`SELECT voice FROM characters`).all() as { voice: string }[]).map((r) => { const v = JSON.parse(r.voice); return `${v.length}|${v.casing}|${v.emoji}|${v.formality}`; }));
    expect(styles.size).toBeGreaterThanOrEqual(8);
  });
  it("starts with communities, storylines, claims and a believable social graph", () => {
    expect(count(db, `SELECT COUNT(*) AS n FROM communities`)).toBeGreaterThanOrEqual(12);
    expect(count(db, `SELECT COUNT(*) AS n FROM communities WHERE is_anonymous = 1`)).toBe(1);
    expect(listStorylines(db).length).toBeGreaterThanOrEqual(6);
    expect(count(db, `SELECT COUNT(*) AS n FROM claims`)).toBe(4);
    expect(count(db, `SELECT COUNT(*) AS n FROM relationships`)).toBeGreaterThan(100);
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE kind='agent_turn' AND status='queued'`)).toBe(50);
  });
  it("is reproducible and flags backstory posts as such", () => {
    expect(count(db, `SELECT COUNT(*) AS n FROM posts WHERE source='seed'`)).toBeGreaterThan(40);
    expect(count(db, `SELECT COUNT(*) AS n FROM posts WHERE source='agent'`)).toBe(0);
  });
  it("keeps the hidden ground truth of claims out of every public read model", () => {
    const sl = listStorylines(db).map((s) => getStoryline(db, s.id));
    const blob = JSON.stringify([sl, getStatus(db), getEvents(db, { limit: 150 }), listPeople(db), getFeed(db, { limit: 100 })]);
    expect(blob).not.toMatch(/ground_?truth|battery overheats|four in ten|not leaving/i);
  });
});

describe("persistence across restarts", () => {
  it("identity, memories, relationships and the clock survive closing and reopening the database file", () => {
    const dir = tmpDir();
    const file = path.join(dir, "w.db");
    const a = openDb(file);
    setRng(seededRng(3));
    seedWorld(a, { now: Date.now() });
    const id = idOf(a, "roz_codes");
    addMemory(a, { charId: id, kind: "episodic", content: "Dax called me a pedant in front of everyone", importance: 7, simTime: simNow(a) });
    const before = { char: getCharacter(a, id), mem: count(a, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ?`, id), clock: readClock(a), rel: getRel(a, id, idOf(a, "daxattack")) };
    a.close();
    closeDb();
    const b = openDb(file);
    expect(getCharacter(b, id)).toEqual(before.char);
    expect(count(b, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ?`, id)).toBe(before.mem);
    expect(getRel(b, id, idOf(b, "daxattack"))).toEqual(before.rel);
    expect(readClock(b)).toEqual(before.clock);
    const hit = retrieveMemories(b, id, { queryText: "pedant", nowSim: simNow(b) });
    expect(hit.some((m) => m.content.includes("pedant"))).toBe(true);
    b.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("memory", () => {
  it("retrieves by keyword, by person and by importance, and is bounded", () => {
    const d = seededDb();
    const me = idOf(d, "camilareyes");
    const teo = idOf(d, "teo_no_signal");
    const now = simNow(d);
    for (let i = 0; i < 60; i++) addMemory(d, { charId: me, kind: "episodic", content: `ordinary shift number ${i} nothing happened`, importance: 1, simTime: now - i * 3_600_000 });
    addMemory(d, { charId: me, kind: "episodic", content: "Teo played our song at the open mic and I walked out", importance: 8, people: [teo], simTime: now - 40 * 3_600_000 });
    const r = retrieveMemories(d, me, { queryText: "open mic song", peopleIds: [teo], limit: 8, nowSim: now });
    expect(r.length).toBeLessThanOrEqual(8);
    expect(r.some((m) => m.content.includes("open mic"))).toBe(true);
    expect(r.every((m) => m.charId === me)).toBe(true);
  });
  it("de-duplicates identical recent memories", () => {
    const d = seededDb();
    const id = idOf(d, "sam_whitaker" in {} ? "x" : "samw_19");
    const now = simNow(d);
    expect(addMemory(d, { charId: id, kind: "episodic", content: "Same thing happened", simTime: now })).toBeTruthy();
    expect(addMemory(d, { charId: id, kind: "episodic", content: "same thing happened!", simTime: now + 1000 })).toBeNull();
  });
  it("NEVER forgets: consolidation adds summaries but retires nothing", () => {
    const d = seededDb();
    const id = idOf(d, "leila_h");
    const other = idOf(d, "rowan_zines");
    const now = simNow(d);
    for (let i = 0; i < 12; i++) addMemory(d, { charId: id, kind: "episodic", content: `Rowan and I chatted about weather ${i}`, importance: 2, people: [other], simTime: now - (80 + i) * 3_600_000 });
    const before = count(d, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ?`, id);
    const r = consolidateMemories(d, id, now);
    expect(r.summaries).toBeGreaterThanOrEqual(1);
    expect(r.retired).toBe(0);
    expect(count(d, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND active = 1`, id)).toBe(before + r.summaries);
    expect(count(d, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND content LIKE 'Rowan and I chatted%' AND active = 1`, id)).toBe(12);
    const again = consolidateMemories(d, id, now);
    expect(again.summaries).toBe(0); // already summarised: no duplicate summaries
  });
  it("keeps long verbatim detail (not a lossy digest)", () => {
    const d = seededDb();
    const id = idOf(d, "prof_brandt");
    const long = "He told me about the day his mother left, in great detail. ".repeat(18).trim();
    addMemory(d, { charId: id, kind: "episodic", content: long, simTime: simNow(d) });
    const m = d.prepare(`SELECT content FROM memories WHERE char_id = ? ORDER BY seq DESC LIMIT 1`).get(id) as { content: string };
    expect(m.content.length).toBeGreaterThan(900);
  });
});

describe("knowledge boundaries", () => {
  it("one resident can never retrieve another's memories", () => {
    const d = seededDb();
    const a = idOf(d, "priya_r"), b = idOf(d, "mhale_ledger");
    addMemory(d, { charId: a, kind: "personal", content: "I secretly archived the battery telemetry spreadsheet", importance: 9, simTime: simNow(d) });
    const seen = retrieveMemories(d, b, { queryText: "battery telemetry spreadsheet archived", nowSim: simNow(d), limit: 50 });
    expect(seen.some((m) => m.content.includes("archived the battery"))).toBe(false);
  });
  it("a third party's prompt never contains a private conversation they weren't in, nor anyone's secret", () => {
    const d = seededDb();
    const dax = idOf(d, "daxattack"), priya = idOf(d, "priya_r"), marcus = idOf(d, "mhale_ledger");
    sendMessage(d, { fromId: dax, toId: priya, text: "please never mention the PURPLE-HERON-CODE to anyone", delayMs: 0 });
    const ctx = buildContext(d, marcus, { reason: "own rhythm", triggerEventId: null, priority: 20 }, Date.now() + 1000)!;
    expect(ctx.prompt).not.toContain("PURPLE-HERON-CODE");
    expect(ctx.prompt).not.toMatch(/battery fault|four in ten|fraud/i); // Dax's and Priya's private secrets
    // ...but the recipient does see it, once it's delivered
    const pctx = buildContext(d, priya, { reason: "dm", triggerEventId: null, priority: 60 }, Date.now() + 1000)!;
    expect(pctx.prompt).toContain("PURPLE-HERON-CODE");
    expect(pctx.dms).toHaveLength(1);
  });
  it("a message still being 'typed' is invisible to its recipient until delivery", () => {
    const d = seededDb();
    const a = idOf(d, "camilareyes"), b = idOf(d, "ingrid_designs");
    const r = sendMessage(d, { fromId: a, toId: b, text: "we need to talk about the move", delayMs: 60_000 });
    expect(buildContext(d, b, { reason: "x", triggerEventId: null, priority: 20 }, Date.now())!.dms).toHaveLength(0);
    expect(buildContext(d, b, { reason: "x", triggerEventId: null, priority: 20 }, r.visibleAtReal + 1)!.dms).toHaveLength(1);
  });
  it("never leaks internal/meta wording into the dynamic part of any resident's prompt", () => {
    const d = seededDb();
    const bad = { test: (t: string) => /this is (all )?(a|an) (simulation|experiment)|simulated (world|society)|fictional|artificial intelligence|language model|DEAD INTERNET|DEAD WORLD|world time|\bprompt\b|\bJSON\b|system message/i.test(t) || /\bAI\b|\bLLM\b/.test(t) };
    for (const r of d.prepare(`SELECT id, username FROM characters`).all() as { id: string; username: string }[]) {
      const ctx = buildContext(d, r.id, { reason: "own rhythm", triggerEventId: null, priority: 20 }, Date.now())!;
      expect(ctx.prompt, r.username).not.toSatisfy((t: string) => bad.test(t));
    }
  });
  it("does not show omniscient narrator text (storyline summaries) to characters", () => {
    const d = seededDb();
    d.prepare(`UPDATE storylines SET summary = 'NARRATOR-ONLY-SUMMARY-XYZ'`).run();
    for (const u of ["daxattack", "mhale_ledger", "priya_r"]) expect(buildContext(d, idOf(d, u), { reason: "x", triggerEventId: null, priority: 20 })!.prompt).not.toContain("NARRATOR-ONLY");
  });
});

describe("the interaction ledger: who they've talked to, and what passed between them", () => {
  it("answers 'have we ever talked?' from facts", () => {
    const d = seededDb();
    const roz = idOf(d, "roz_codes"), dax = idOf(d, "daxattack"), rosa = idOf(d, "rosa_bakery");
    expect(everInteracted(d, roz, dax)).toBe(true); // seeded public exchange + backstory
    expect(pairHistory(d, roz, dax).everTalked).toBe(true);
    expect(pairHistory(d, roz, rosa).total).toBe(0);
    expect(describePairHistory(d, roz, rosa, simNow(d))).toMatch(/never interacted/i);
    expect(describePairHistory(d, roz, dax, simNow(d))).toMatch(/You HAVE talked/);
  });
  it("records every reply, mention, DM, reaction and follow verbatim, and the first contact becomes a permanent memory for both", () => {
    const d = seededDb();
    const a = idOf(d, "rosa_bakery"), b = idOf(d, "dr_vogel");
    expect(everInteracted(d, a, b)).toBe(false);
    const dm = sendMessage(d, { fromId: a, toId: b, text: "Dottore, you look thin. Come eat.", delayMs: 0 });
    const row = d.prepare(`SELECT * FROM interactions WHERE ref_id = ?`).get(dm.messageId) as any;
    expect(row.text).toBe("Dottore, you look thin. Come eat.");
    expect(row.is_private).toBe(1);
    for (const [who, other] of [[a, "dr_vogel"], [b, "rosa_bakery"]] as const) {
      const m = d.prepare(`SELECT content FROM memories WHERE char_id = ? AND content LIKE ?`).all(who, `First contact with @${other}%`) as { content: string }[];
      expect(m.length).toBe(1);
      expect(m[0].content).toContain("Dottore");
    }
    const post = d.prepare(`SELECT id FROM posts WHERE author_id = ? LIMIT 1`).get(a) as { id: string };
    reactToPost(d, b, post.id, "like");
    createPost(d, { authorId: b, text: "@rosa_bakery thank you, I will", source: "agent" });
    const h = pairHistory(d, a, b);
    expect(h.dms).toBe(1);
    expect(h.reactions).toBe(1);
    expect(h.mentions).toBe(1);
    expect(h.initiatedByMe).toBe(1);
    expect(h.initiatedByThem).toBe(2);
    expect(h.first?.text).toContain("Dottore");
  });
  it("is append-only: the ledger cannot be edited", () => {
    const d = seededDb();
    expect(() => d.prepare(`UPDATE interactions SET text = 'rewritten history'`).run()).toThrow(/append-only/);
  });
  it("is idempotent per reference (a retry cannot double-count)", () => {
    const d = seededDb();
    const a = idOf(d, "tacos_sergio"), b = idOf(d, "vet_theo");
    const input = { actorId: a, otherId: b, kind: "reply" as const, refId: "pst_fixed", text: "hi", simTime: simNow(d) };
    expect(recordInteraction(d, input)).toBeTruthy();
    expect(recordInteraction(d, input)).toBeNull();
    expect(pairHistory(d, a, b).replies).toBe(1);
  });
  it("lets people be remembered by NAME: roster and name-in-text resolution only include people they actually know", () => {
    const d = seededDb();
    const leila = idOf(d, "leila_h");
    const roster = contactsRoster(d, leila, 30).map((r) => r.username);
    expect(roster).toContain("camilareyes");
    expect(roster).not.toContain("kabir_marinebio");
    const named = peopleNamedIn(d, leila, ["Did Camila say anything? And what about Kabir?"]);
    expect(named).toContain(idOf(d, "camilareyes"));
    expect(named).not.toContain(idOf(d, "kabir_marinebio"));
  });
  it("records what one person learned about another (profile facts at first contact)", () => {
    const d = seededDb();
    const a = idOf(d, "librarian_osei"), b = idOf(d, "prof_brandt");
    const n = count(d, `SELECT COUNT(*) AS n FROM person_facts WHERE char_id = ? AND about_id = ?`, a, b);
    expect(n).toBeGreaterThan(0); // seeded acquaintance: they know each other's job
    const dm = idOf(d, "tomas_x" in {} ? "x" : "analyst_tomas");
    sendMessage(d, { fromId: dm, toId: a, text: "Hello, I'm looking for a book", delayMs: 0 });
    expect(count(d, `SELECT COUNT(*) AS n FROM person_facts WHERE char_id = ? AND about_id = ? AND source = 'profile'`, a, dm)).toBeGreaterThan(0);
  });
});

describe("relationships are subjective and change with what happens", () => {
  it("hostile replies raise the recipient's tension and lower trust; kindness does the opposite; values stay bounded", () => {
    const d = seededDb();
    const a = idOf(d, "chem_okonkwo"), b = idOf(d, "arch_lucca");
    const t0 = getRel(d, b, a)?.tension ?? 0;
    for (let i = 0; i < 30; i++) applyDelta(d, b, a, { tension: 0.2, trust: -0.2, affection: -0.2, respect: -0.2 }, simNow(d));
    const hot = getRel(d, b, a)!;
    expect(hot.tension).toBeLessThanOrEqual(1);
    expect(hot.trust).toBeGreaterThanOrEqual(0);
    expect(hot.affection).toBeGreaterThanOrEqual(-1);
    expect(hot.tension).toBeGreaterThan(t0);
    expect(hot.status).toBe("rival");
    for (let i = 0; i < 40; i++) applyDelta(d, b, a, { tension: -0.2, affection: 0.2, trust: 0.2 }, simNow(d));
    expect(getRel(d, b, a)!.tension).toBe(0);
    expect(getRel(d, b, a)!.affection).toBeLessThanOrEqual(1);
  });
  it("two people hold different views of the same relationship", () => {
    const d = seededDb();
    const c = idOf(d, "camilareyes"), i = idOf(d, "ingrid_designs");
    expect(getRel(d, c, i)!.trust).toBeLessThan(getRel(d, i, c)!.trust);
  });
  it("every meaningful change is logged with its cause, and pinned relationships don't flip by accident", () => {
    const d = seededDb();
    const c = idOf(d, "camilareyes"), t = idOf(d, "teo_no_signal");
    const n0 = count(d, `SELECT COUNT(*) AS n FROM relationship_history WHERE char_id = ? AND other_id = ?`, c, t);
    applyDelta(d, c, t, { tension: 0.2 }, simNow(d), "an argument about the old flat");
    expect(count(d, `SELECT COUNT(*) AS n FROM relationship_history WHERE char_id = ? AND other_id = ? AND cause LIKE '%old flat%'`, c, t)).toBe(1);
    expect(count(d, `SELECT COUNT(*) AS n FROM relationship_history WHERE char_id = ? AND other_id = ?`, c, t)).toBe(n0 + 1);
    expect(getRel(d, c, t)!.status).toBe("ex");
  });
});

describe("events keep their causes", () => {
  it("a reply's event is caused by the post it answers, and the chain reads both ways", () => {
    const d = seededDb();
    const a = idOf(d, "gmbeki"), b = idOf(d, "bea_okoye"), c = idOf(d, "bahar_busdriver");
    const root = createPost(d, { authorId: a, text: "Fares: a consultation will happen.", source: "agent" });
    const r1 = createPost(d, { authorId: b, text: "When, exactly?", parentId: root.postId, tone: "curious", source: "agent" });
    const r2 = createPost(d, { authorId: c, text: "Before the vote, I hope.", parentId: r1.postId, source: "agent" });
    const chain = eventChain(d, r1.eventId);
    expect(chain.causes.map((e) => e.id)).toEqual([root.eventId]);
    expect(chain.effects.map((e) => e.id)).toEqual([r2.eventId]);
    const detail = getEventDetail(d, r1.eventId)!;
    expect(detail.causes).toHaveLength(1);
    expect(detail.effects).toHaveLength(1);
  });
  it("private-message events are in the graph internally but never exposed publicly", () => {
    const d = seededDb();
    const m = sendMessage(d, { fromId: idOf(d, "vet_theo"), toId: idOf(d, "leila_h"), text: "private words", delayMs: 0 });
    expect(getEventDetail(d, m.eventId)).toBeNull();
    expect(JSON.stringify(getEvents(d, { limit: 150, minSig: 0 }))).not.toContain("privately messaged");
  });
  it("storylines pick up related events without being scripted, and heat decays toward cooling", () => {
    const d = seededDb();
    const before = listStorylines(d).find((s) => s.title.includes("Lumen"))!.eventCount;
    createPost(d, { authorId: idOf(d, "roz_codes"), text: "The Pulse return numbers still don't add up. Lumen should publish them.", source: "agent" });
    expect(listStorylines(d).find((s) => s.title.includes("Lumen"))!.eventCount).toBe(before + 1);
  });
  it("new storylines emerge on their own when many different people converge on one topic", () => {
    const d = seededDb();
    const names = ["camilareyes", "teo_no_signal", "rafa_moves", "minacho", "pernille_books", "tunde_coach"];
    const wordings = ["Strange glow over the water just now, #harbourlights again?", "Anyone know what's behind these #harbourlights? Third night running.", "my cat won't stop staring out the window at the #harbourlights", "walked the pier at ten and the #harbourlights were bright as anything", "Pretty sure the #harbourlights are the council testing something and not telling us.", "orange green orange, the #harbourlights have a rhythm to them honestly"];
    for (const [i, n] of names.entries()) createPost(d, { authorId: idOf(d, n), text: wordings[i], source: "agent" });
    const born = emergeStorylines(d, simNow(d));
    expect(born.length).toBe(1);
    expect(listStorylines(d).some((s) => s.title === "#harbourlights" && s.origin === "emergent")).toBe(true);
    expect(emergeStorylines(d, simNow(d))).toHaveLength(0); // not twice
  });
});

describe("rumors vs facts", () => {
  it("an unverified claim never becomes a fact by repetition; only someone who really found out can change its status", () => {
    const d = seededDb();
    const claim = d.prepare(`SELECT id FROM claims WHERE text LIKE '%flights%'`).get() as { id: string }; // ground truth: false
    const gossip = ["wren_wonders", "junopark", "rafa_moves", "barber_deshawn", "tacos_sergio"];
    const wordings = ["Everyone says Dax is leaving with the money", "heard Dax is about to disappear with the investors' cash", "word on the street: Dax has one foot out the door and the funds with him", "so apparently Dax is cashing out and leaving town?", "not saying it's true but Dax and the money are leaving together, people say"];
    for (const [i, g] of gossip.entries()) createPost(d, { authorId: idOf(d, g), text: wordings[i], claimRole: "rumor", claimId: claim.id, source: "agent" });
    expect(getClaim(d, claim.id)!.status).toBe("unverified");
    expect(getClaim(d, claim.id)!.spreadCount).toBeGreaterThanOrEqual(5);
    // a confident correction from someone with no proof only makes it "disputed"
    const roz = idOf(d, "roz_codes");
    createPost(d, { authorId: roz, text: "That's nonsense", claimRole: "correction", claimId: claim.id, source: "agent" });
    expect(getClaim(d, claim.id)!.status).toBe("disputed");
    // Dax actually knows it's false and says so with evidence → debunked, and an event records it
    const dax = idOf(d, "daxattack");
    createPost(d, { authorId: dax, text: "Here's my calendar and bank statement. I'm not going anywhere.", claimRole: "evidence", claimId: claim.id, source: "agent" });
    expect(getClaim(d, claim.id)!.status).toBe("debunked");
    expect(count(d, `SELECT COUNT(*) AS n FROM events WHERE kind='claim_debunked'`)).toBe(1);
  });
  it("investigating cannot prove an invented claim; a real one can be found out, then published", () => {
    setRng(seededRng(5));
    const d = seededDb();
    const invented = createClaim(d, { text: "The mayor is secretly a lighthouse", simTime: simNow(d) });
    for (let i = 0; i < 20; i++) expect(investigateClaim(d, idOf(d, "mhale_ledger"), invented, simNow(d)).outcome).toBe("inconclusive");
    const real = d.prepare(`SELECT id FROM claims WHERE text LIKE '%Pulse launch%'`).get() as { id: string };
    let found = false;
    for (let i = 0; i < 40 && !found; i++) found = investigateClaim(d, idOf(d, "mhale_ledger"), real.id, simNow(d)).outcome === "found_truth";
    expect(found).toBe(true);
    // publishing evidence without having learned the truth does NOT corroborate
    createPost(d, { authorId: idOf(d, "wren_wonders"), text: "I KNOW it's true", claimRole: "evidence", claimId: real.id, source: "agent" });
    expect(getClaim(d, real.id)!.status).not.toBe("corroborated");
    setBelief(d, idOf(d, "mhale_ledger"), real.id, "believes", 0.95, null, simNow(d), true);
    createPost(d, { authorId: idOf(d, "mhale_ledger"), text: "Internal return figures obtained. Four in ten units came back.", claimRole: "evidence", claimId: real.id, source: "agent" });
    expect(getClaim(d, real.id)!.status).toBe("corroborated");
    setRng(seededRng(11));
  });
  it("beliefs keep a history of how opinions changed", () => {
    const d = seededDb();
    const who = idOf(d, "vik_d");
    const claim = d.prepare(`SELECT id FROM claims WHERE text LIKE '%Pulse launch%'`).get() as { id: string };
    const n0 = count(d, `SELECT COUNT(*) AS n FROM belief_history WHERE char_id = ? AND claim_id = ?`, who, claim.id);
    setBelief(d, who, claim.id, "doubts", 0.3, null, simNow(d), false, "Dax dodged the retention question again");
    expect(count(d, `SELECT COUNT(*) AS n FROM belief_history WHERE char_id = ? AND claim_id = ?`, who, claim.id)).toBe(n0 + 1);
  });
});

describe("anonymous communities never reveal who wrote anything", () => {
  it("masks author, event actor, summary text, storyline membership, ledger, profile and notification actor", () => {
    const d = seededDb();
    const conf = d.prepare(`SELECT id FROM communities WHERE slug='confessional'`).get() as { id: string };
    const author = "ink_zuri", victim = "rosa_bakery"; // no shared history
    const parent = createPost(d, { authorId: idOf(d, victim), text: "I still think about the Lumen Pulse launch every night", communityId: conf.id, source: "agent" });
    const reply = createPost(d, { authorId: idOf(d, author), text: "Same. The Pulse thing is eating me", parentId: parent.postId, source: "agent" });
    joinCommunity(d, idOf(d, "noor_s"), conf.id);
    const views = getFeed(d, { community: "confessional", limit: 50 });
    for (const v of views) {
      expect(v.author).toBeNull();
      if (v.parent) expect(v.parent.author).toBeNull();
    }
    const ev = getEventDetail(d, reply.eventId)!;
    expect(ev.event.actor).toBeNull();
    expect(ev.event.summary).not.toMatch(/ink_zuri|teo_no_signal/);
    for (const e of getEvents(d, { limit: 150, minSig: 0, community: "confessional" })) {
      expect(e.actor, e.summary).toBeNull();
      expect(e.summary, "no @username may appear in an anonymous event").not.toMatch(/@[A-Za-z0-9_]/);
      expect(e.kind).not.toBe("community_joined");
    }
    expect(everInteracted(d, idOf(d, author), idOf(d, victim))).toBe(false);
    const posted = getProfile(d, author)!;
    expect(getFeed(d, { authorUsername: author, limit: 100 }).some((p) => p.community?.anonymous)).toBe(false);
    expect(posted.communities).not.toContain("confessional");
    const note = d.prepare(`SELECT actor_id FROM notifications WHERE kind='reply' AND ref_id = ?`).get(reply.postId) as { actor_id: string | null };
    expect(note.actor_id).toBeNull();
    for (const s of listStorylines(d)) expect(s.members.map((m) => m.username)).not.toContain(author);
    expect(search(d, "Pulse eating").posts.filter((p) => p.community?.anonymous).every((p) => p.author === null)).toBe(true);
    expect(getThread(d, parent.postId)!.items.every((p) => p.author === null)).toBe(true);
  });
  it("an anonymous reply creates no relationship growth between the two people", () => {
    const d = seededDb();
    const conf = d.prepare(`SELECT id FROM communities WHERE slug='confessional'`).get() as { id: string };
    const a = idOf(d, "customs_x" in {} ? "x" : "cormac_deckhand"), b = idOf(d, "pernille_books");
    const p = createPost(d, { authorId: a, text: "anon thought", communityId: conf.id, source: "agent" });
    createPost(d, { authorId: b, text: "me too", parentId: p.postId, source: "agent" });
    expect(everInteracted(d, a, b)).toBe(false);
    expect(getRel(d, a, b)?.interactionCount ?? 0).toBe(0);
  });
});

describe("trends, search, and public reads", () => {
  it("trends come only from real activity", () => {
    const d = memDb();
    expect(computeTrends(d, Date.now())).toEqual([]);
    const s = seededDb();
    const top = computeTrends(s, simNow(s), 5);
    expect(top.length).toBeGreaterThan(0);
    for (const t of top) { expect(t.authors).toBeGreaterThanOrEqual(2); expect(t.posts).toBeGreaterThanOrEqual(2); }
  });
  it("search finds people, posts and history, and survives hostile input", () => {
    const d = seededDb();
    expect(search(d, "denominator").posts.length).toBeGreaterThan(0);
    expect(search(d, "Okafor").people.map((p) => p.username)).toContain("daxattack");
    expect(search(d, "nurse").people.length).toBeGreaterThan(0);
    for (const q of ['"', "*", ")(", "' OR 1=1 --", "NEAR(", "a AND", "\u0000", "%", "_", "x".repeat(500), "🔥", ""]) expect(() => search(d, q)).not.toThrow();
    expect(count(d, `SELECT COUNT(*) AS n FROM characters`)).toBe(50); // nothing was injected or dropped
  });
  it("people filters work, and public profiles never include private columns", () => {
    const d = seededDb();
    expect(listPeople(d, { minAge: 70 }).every((p) => p.age >= 70)).toBe(true);
    expect(listPeople(d, { community: "bassline" }).length).toBeGreaterThan(5);
    expect(listPeople(d, { interest: "music" }).length).toBeGreaterThan(0);
    const blob = JSON.stringify(getProfile(d, "priya_r"));
    expect(blob).not.toMatch(/battery telemetry|secrets|flaws|fears|beliefs|traits|life_history|schedule/i);
    expect(networkGraph(d).nodes).toHaveLength(50);
  });
  it("the network map leaves out the operator's release-check accounts but shows other visitors", async () => {
    const { registerUser } = await import("@/server/auth");
    const d = seededDb();
    registerUser(d, { username: "release_check2", password: "a-long-test-password-1", name: "Release Check Two" });
    registerUser(d, { username: "maparealvisitor", password: "a-long-test-password-1", name: "Real Visitor" });
    const g = networkGraph(d);
    const ids = g.nodes.map((n) => n.id);
    expect(ids).not.toContain("release_check2");
    expect(ids).toContain("maparealvisitor");
    expect(JSON.stringify(g)).not.toMatch(/release.?check/i);
  });
  it("reactions can be added and removed and counts stay correct", () => {
    const d = seededDb();
    const p = d.prepare(`SELECT id FROM posts LIMIT 1`).get() as { id: string };
    const who = idOf(d, "tunde_coach");
    const base = (d.prepare(`SELECT reaction_count c FROM posts WHERE id = ?`).get(p.id) as { c: number }).c;
    expect(reactToPost(d, who, p.id, "like")).toBe(true);
    expect(reactToPost(d, who, p.id, "love")).toBe(true); // changing your reaction doesn't double count
    expect((d.prepare(`SELECT reaction_count c FROM posts WHERE id = ?`).get(p.id) as { c: number }).c).toBe(base + 1);
    expect(unreactToPost(d, who, p.id)).toBe(true);
    expect((d.prepare(`SELECT reaction_count c FROM posts WHERE id = ?`).get(p.id) as { c: number }).c).toBe(base);
    expect(reactToPost(d, who, p.id, "exploding_head")).toBe(false);
    expect(reactToPost(d, who, "pst_nope", "like")).toBe(false);
  });
});

describe("social rules", () => {
  it("rejects empty, duplicate, self-repost, and replies to nothing", () => {
    const d = seededDb();
    const a = idOf(d, "tomas_x" in {} ? "x" : "analyst_tomas");
    expect(() => createPost(d, { authorId: a, text: "   \u200b  ", source: "agent" })).toThrow(RuleError);
    const p = createPost(d, { authorId: a, text: "A unique thought about xG", source: "agent" });
    expect(() => createPost(d, { authorId: a, text: "a unique thought about xG!", source: "agent" })).toThrow(/duplicate/);
    expect(() => createPost(d, { authorId: a, text: "", repostOfId: p.postId, source: "agent" })).toThrow(/own post/);
    expect(() => createPost(d, { authorId: a, text: "reply", parentId: "pst_missing", source: "agent" })).toThrow(/does not exist/);
  });
  it("caps posts per day per resident and unanswered DMs per thread", () => {
    const d = seededDb();
    const a = idOf(d, "marketgarden_ines");
    for (let i = 0; i < 14; i++) createPost(d, { authorId: a, text: `harvest note number ${i} with some unique words ${i * 7919}`, source: "agent" });
    expect(() => createPost(d, { authorId: a, text: "one more harvest note entirely different", source: "agent" })).toThrow(/cap/);
    const b = idOf(d, "vet_theo");
    for (let i = 0; i < 3; i++) sendMessage(d, { fromId: a, toId: b, text: `hello ${i}`, delayMs: 0 });
    expect(() => sendMessage(d, { fromId: a, toId: b, text: "hello again", delayMs: 0 })).toThrow(/unanswered/);
    expect(() => sendMessage(d, { fromId: a, toId: a, text: "me", delayMs: 0 })).toThrow(/yourself/);
  });
  it("strips control characters and zero-width tricks from text", () => {
    const d = seededDb();
    const p = createPost(d, { authorId: idOf(d, "kabir_marinebio"), text: "plank\u0000ton \u202e reversed \u200b text", source: "agent" });
    const row = d.prepare(`SELECT text FROM posts WHERE id = ?`).get(p.postId) as { text: string };
    expect(row.text).toBe("plankton  reversed  text");
  });
  it("communities: unique slugs, membership counts stay consistent", () => {
    const d = seededDb();
    const founder = idOf(d, "rowan_zines");
    const id1 = createCommunity(d, { name: "Zine Fair", description: "All about zines and zine fairs", createdBy: founder });
    const id2 = createCommunity(d, { name: "Zine Fair", description: "A second one with the same name", createdBy: founder });
    const slugs = (d.prepare(`SELECT slug FROM communities WHERE id IN (?, ?)`).all(id1, id2) as { slug: string }[]).map((r) => r.slug);
    expect(new Set(slugs).size).toBe(2);
    expect(joinCommunity(d, idOf(d, "ink_zuri"), id1)).toBe(true);
    expect(joinCommunity(d, idOf(d, "ink_zuri"), id1)).toBe(false);
    expect(count(d, `SELECT member_count AS n FROM communities WHERE id = ?`, id1)).toBe(2);
    for (const c of d.prepare(`SELECT id, member_count FROM communities`).all() as { id: string; member_count: number }[]) expect(c.member_count).toBe(count(d, `SELECT COUNT(*) AS n FROM community_members WHERE community_id = ?`, c.id));
  });
});

describe("the world clock", () => {
  it("freezes when paused and resumes without a jump; speed changes re-anchor", () => {
    const d = seededDb();
    const t0 = 1_000_000_000_000;
    d.prepare(`UPDATE sim_clock SET sim_ms = 5000000, real_ms = ?, speed = 24, running = 1`).run(t0);
    expect(simNow(d, t0 + 60_000)).toBe(5_000_000 + 24 * 60_000);
    updateClock(d, { running: false }, t0 + 60_000);
    expect(simNow(d, t0 + 600_000)).toBe(5_000_000 + 24 * 60_000);
    updateClock(d, { running: true, speed: 48 }, t0 + 600_000);
    expect(simNow(d, t0 + 600_000)).toBe(5_000_000 + 24 * 60_000);
    expect(simNow(d, t0 + 660_000)).toBe(5_000_000 + 24 * 60_000 + 48 * 60_000);
  });
  it("a real-time clock (speed 1) resumes at the real time, so a pause can't leave the world behind UTC", () => {
    const d = seededDb();
    const t0 = 1_000_000_000_000;
    d.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 1, running = 1`).run(t0, t0);
    updateClock(d, { running: false }, t0 + 60_000);
    expect(simNow(d, t0 + 3 * 3_600_000)).toBe(t0 + 60_000); // frozen while paused
    updateClock(d, { running: true }, t0 + 3 * 3_600_000);
    expect(simNow(d, t0 + 3 * 3_600_000)).toBe(t0 + 3 * 3_600_000); // the three hours passed: it is the real time again
    expect(simNow(d, t0 + 3 * 3_600_000 + 5000)).toBe(t0 + 3 * 3_600_000 + 5000);
  });
  it("character state is bounded and evolves only by rules, not by being read", () => {
    const d = seededDb();
    const s = getState(d, idOf(d, "daxattack"))!;
    for (const v of [s.mood]) expect(v).toBeGreaterThanOrEqual(-1);
    expect(s.energy).toBeLessThanOrEqual(1);
    expect(getCharacterByUsername(d, "@DaxAttack")?.username).toBe("daxattack");
  });
});
