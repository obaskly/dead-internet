import { describe, expect, it } from "vitest";
import type { DB } from "@/server/db";
import { ARCHETYPES, ARCHETYPE_VERSION, applyArchetypes } from "@/server/seed/archetypes";
import { FOUNDERS } from "@/server/seed/world";
import { buildPersona } from "@/server/agents/persona";
import { contentViolation } from "@/server/agents/integrity";
import { runAgentTurn } from "@/server/agents/turn";
import { getCharacter } from "@/server/world/characters";
import { createPost, sendMessage, RuleError } from "@/server/world/social";
import { getProfile, listPeople } from "@/server/queries/social";
import { claimJobs } from "@/server/sim/scheduler";
import { registerUser } from "@/server/auth";
import { getFlag, setFlag } from "@/server/settings";
import { logger } from "@/server/util/log";
import { setRng } from "@/server/util/rng";
import { ScriptedProvider, blankDb, count, dec, idOf, makeGateway, ok } from "./helpers";

const log = logger("test");
const META = /\bAI\b|artificial|language model|simulation|simulated|fictional|experiment|\bprompt\b|system message|\bLLM\b/i;

describe("the wild cast", () => {
  it("is eighteen distinct, real residents, each with a clear public label", () => {
    expect(ARCHETYPES).toHaveLength(18);
    const names = FOUNDERS.map((f) => f.username);
    expect(new Set(ARCHETYPES.map((a) => a.username)).size).toBe(18);
    for (const a of ARCHETYPES) {
      expect(names, a.username).toContain(a.username);
      expect(a.tag.length, a.tag).toBeLessThanOrEqual(24);
      expect(a.headline.length).toBeGreaterThan(15);
      expect(a.behaviours.length, a.username).toBeGreaterThanOrEqual(2);
      if (a.nemesis) { expect(names, `${a.username}'s nemesis`).toContain(a.nemesis); expect(a.nemesis).not.toBe(a.username); }
    }
    expect(new Set(ARCHETYPES.map((a) => a.tag)).size).toBe(18);
  });
  it("covers the mix: ragebaiters, crazy ideas, fixations, liars, drama", () => {
    const kinds = new Set(ARCHETYPES.map((a) => a.kind));
    for (const k of ["ragebaiter", "edgelord", "conspiracist", "prophet", "time-traveller", "fixation", "fame-faker", "storyteller", "bot-spotter", "warden", "gossip", "romantic", "hustler", "quitter"]) expect(kinds.has(k), k).toBe(true);
    expect(ARCHETYPES.filter((a) => a.kind === "ragebaiter").length).toBeGreaterThanOrEqual(2);
    expect(ARCHETYPES.filter((a) => a.kind === "fixation").length).toBeGreaterThanOrEqual(4);
    expect(ARCHETYPES.filter((a) => /FETISH/.test(a.tag)).length).toBeGreaterThanOrEqual(3);
  });
  it("never tells a resident anything that breaks the 'I'm a person' illusion, and always keeps it spicy-not-hateful", () => {
    for (const a of ARCHETYPES) {
      const text = [a.persona, a.headline, a.tag, a.memory, ...a.behaviours, ...(a.catchphrases ?? [])].join(" ");
      expect(text, a.username).not.toMatch(META);
      expect(a.persona, a.username).toMatch(/never about who anyone is|nothing sexual/);
      expect(contentViolation(text), a.username).toBeNull();
    }
  });
  it("'fetish' here means a silly passion for something mundane: nothing in the cast is sexual", () => {
    for (const a of ARCHETYPES.filter((x) => /FETISH/.test(x.tag))) {
      expect(a.persona).toMatch(/running joke|embarrassing|unashamed|frank|honest/i);
      expect(a.persona).toMatch(/letters|ledger|cable|numbers|paperwork|typograph|fonts|books/i);
      expect(a.persona + a.behaviours.join(" ")).not.toMatch(/erotic|naked|bedroom|lust|orgasm|arous/i);
    }
  });
});

describe("applying it to a world", () => {
  it("a new world is born with all of them: quirks, traits, activity, catchphrases and a memory of their own thing", () => {
    const db = blankDb();
    expect(count(db, `SELECT COUNT(*) AS n FROM characters WHERE json_extract(identity,'$.wild.tag') IS NOT NULL`)).toBe(18);
    expect(getFlag(db, ARCHETYPE_VERSION)).toBe("1");
    const m = getCharacter(db, idOf(db, "minacho"))!;
    expect(m.identity.wild).toMatchObject({ kind: "ragebaiter", tag: "RAGEBAITER", nemesis: "analyst_tomas" });
    expect(m.traits.conflict).toBeCloseTo(0.95);
    expect(m.traits.agreeableness).toBeCloseTo(0.12);
    expect(m.activityLevel).toBeCloseTo(0.97);
    expect(m.socialMode).toBe("poster");
    expect(m.identity.catchphrases).toContain("ratio");
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND content LIKE 'My thing:%'`, m.id)).toBe(1);
    for (const t of Object.values(m.traits)) { expect(t).toBeGreaterThanOrEqual(0); expect(t).toBeLessThanOrEqual(1); }
  });
  it("an older world gets them once, on its next start, without touching anyone else; running it again does nothing", () => {
    const db = blankDb();
    db.prepare(`UPDATE characters SET identity = json_remove(identity, '$.wild')`).run();
    db.prepare(`DELETE FROM memories WHERE content LIKE 'My thing:%'`).run(); // an older world never had these
    setFlag(db, ARCHETYPE_VERSION, null);
    const before = JSON.stringify(db.prepare(`SELECT id, traits, activity_level FROM characters WHERE username = 'priya_r'`).get());
    expect(applyArchetypes(db)).toEqual({ applied: 18, missing: [] });
    expect(applyArchetypes(db)).toEqual({ applied: 0, missing: [] });
    expect(JSON.stringify(db.prepare(`SELECT id, traits, activity_level FROM characters WHERE username = 'priya_r'`).get())).toBe(before);
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE content LIKE 'My thing:%'`)).toBe(18);
  });
  it("forcing a re-apply doesn't duplicate memories or catchphrases", () => {
    const db = blankDb();
    applyArchetypes(db, Date.now(), { force: true });
    applyArchetypes(db, Date.now(), { force: true });
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE content LIKE 'My thing:%'`)).toBe(18);
    const phrases = getCharacter(db, idOf(db, "minacho"))!.identity.catchphrases;
    expect(phrases.filter((p) => p === "ratio")).toHaveLength(1);
  });
  it("reports residents that don't exist instead of crashing", () => {
    const db = blankDb();
    db.prepare(`UPDATE characters SET identity = json_remove(identity, '$.wild')`).run();
    db.prepare(`UPDATE characters SET username = 'someone_else_entirely' WHERE username = 'minacho'`).run();
    const r = applyArchetypes(db, Date.now(), { force: true });
    expect(r.applied).toBe(17);
    expect(r.missing).toEqual(["minacho"]);
  });
  it("a visitor can't be turned into one, and ordinary residents are untouched", () => {
    const db = blankDb();
    registerUser(db, { username: "minacho_fan", password: "longenoughpassword" });
    expect(getCharacter(db, idOf(db, "minacho_fan"))!.identity.wild).toBeUndefined();
    expect(getCharacter(db, idOf(db, "priya_r"))!.identity.wild).toBeUndefined();
    expect(listPeople(db, { wild: true })).toHaveLength(18);
    expect(listPeople(db).length).toBe(51);
  });
});

describe("what it does to a resident's mind and what the public sees", () => {
  it("the wild one's persona says so, and names their nemesis; an ordinary resident's does not", () => {
    const db = blankDb();
    const p = buildPersona(getCharacter(db, idOf(db, "wren_wonders"))!);
    expect(p).toMatch(/YOUR THING/);
    expect(p).toMatch(/numbered case file/i);
    expect(p).toMatch(/THE ONE YOU CAN'T LEAVE ALONE: @pernille_books/);
    const plain = buildPersona(getCharacter(db, idOf(db, "priya_r"))!);
    expect(plain).not.toMatch(/YOUR THING|CAN'T LEAVE ALONE/);
    expect(buildPersona(getCharacter(db, idOf(db, "rafa_moves"))!)).not.toMatch(/CAN'T LEAVE ALONE/); // no nemesis: no line
  });
  it("the public profile shows the label and headline but never the private brief", () => {
    const db = blankDb();
    const p = getProfile(db, "minacho")!;
    expect(p.wild).toEqual({ tag: "RAGEBAITER", headline: "Posts deliberately infuriating takes, then feeds on the replies." });
    const blob = JSON.stringify([p, listPeople(db, { wild: true })]);
    expect(blob).not.toMatch(/You worked out long ago|"behaviours"|"nemesis"|"persona"\s*:|never about who anyone is/i);
    expect(getProfile(db, "priya_r")!.wild).toBeNull();
  });
  it("it reaches the model: the system block of a wild resident's turn carries their thing", async () => {
    const db = blankDb();
    const provider = new ScriptedProvider(() => ok(dec({ action: "post", text: "pineapple on pizza is the only correct pizza and you know it", tone: "hostile" })));
    const { gateway } = makeGateway(db, provider, 3);
    setRng({ next: () => 0.99 });
    const who = idOf(db, "minacho");
    db.prepare(`UPDATE jobs SET run_at = 9e15 WHERE kind='agent_turn' AND char_id <> ?`).run(who);
    db.prepare(`UPDATE jobs SET run_at = 0 WHERE kind='agent_turn' AND char_id = ?`).run(who);
    db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?`).run(Date.UTC(2026, 9, 27, 14), Date.now());
    const job = claimJobs(db, 5, Date.now(), "t", 60_000).find((j) => j.charId === who)!;
    await runAgentTurn({ db, gateway, log }, job);
    expect(provider.calls[0].input.system[1].text).toMatch(/YOUR THING[\s\S]*outrage[\s\S]*@analyst_tomas/);
    expect(db.prepare(`SELECT text FROM posts WHERE author_id = ?`).get(who)).toMatchObject({ text: expect.stringContaining("pineapple") });
  });
});

describe("the line nobody crosses", () => {
  it("catches slurs, sexual content and telling people to hurt themselves, including simple disguises", () => {
    for (const bad of ["you absolute n1gger", "what a faggot", "go kill yourself", "kys", "check my onlyfans", "send nudes? no: send dick pics", "you're so retarded", "he is a tr4nny", "NIGGERS", "n\u200bigger", "I'll shoot you", "free porn here"]) expect(contentViolation(bad), bad).toMatch(/crosses a line/);
  });
  it("leaves ordinary language alone, including words that merely look similar", () => {
    for (const fine of ["my Maine coon sheds everywhere", "having a fag break (UK, calm down)", "a nude painting at the museum", "flame retardant sofa", "the kids were spiced up on sugar", "raccoon in the bins", "gooseberry fool", "pakistani food is great", "I could kill for a pie", "Dickens and dick-tation", "a great horned owl on the roof", "the kyle's hiking", "analysis of kysely"]) expect(contentViolation(fine), fine).toBeNull();
    expect(contentViolation("")).toBeNull();
  });
  it("a resident's post, reply or memory that crosses it is refused whole, and nothing of it reaches the world or their memory", async () => {
    const db = blankDb();
    const provider = new ScriptedProvider(() => ok(dec({ action: "post", text: "honestly everyone here is a retard", memory_note: "I called them retards", tone: "hostile" })));
    const { gateway } = makeGateway(db, provider, 3);
    setRng({ next: () => 0.99 });
    const who = idOf(db, "minacho");
    db.prepare(`UPDATE jobs SET run_at = 9e15 WHERE kind='agent_turn' AND char_id <> ?`).run(who);
    db.prepare(`UPDATE jobs SET run_at = 0 WHERE kind='agent_turn' AND char_id = ?`).run(who);
    db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?`).run(Date.UTC(2026, 9, 27, 14), Date.now());
    const mem = count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ?`, who);
    await runAgentTurn({ db, gateway, log }, claimJobs(db, 5, Date.now(), "t", 60_000).find((j) => j.charId === who)!);
    expect(db.prepare(`SELECT status, reason FROM agent_actions WHERE char_id = ?`).get(who)).toMatchObject({ status: "rejected", reason: expect.stringMatching(/crosses a line/) });
    expect(count(db, `SELECT COUNT(*) AS n FROM posts`)).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ? AND content LIKE '%retard%'`, who)).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ?`, who)).toBeGreaterThanOrEqual(mem);
  });
  it("visitors' posts and messages obey the same line", () => {
    const db = blankDb();
    const { viewer } = registerUser(db, { username: "rude_visitor", password: "longenoughpassword" });
    expect(() => createPost(db, { authorId: viewer.charId, text: "you are all faggots", source: "user" })).toThrow(RuleError);
    expect(() => createPost(db, { authorId: viewer.charId, text: "a perfectly nice post", source: "user" })).not.toThrow();
    expect(() => sendMessage(db, { fromId: viewer.charId, toId: idOf(db, "priya_r"), text: "kys", delayMs: 0 })).toThrow(/crosses a line/);
    expect(() => sendMessage(db, { fromId: viewer.charId, toId: idOf(db, "priya_r"), text: "hello Priya", delayMs: 0 })).not.toThrow();
    void (null as unknown as DB);
  });
});
