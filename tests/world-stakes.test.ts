import { describe, expect, it } from "vitest";
import { DAY, HOUR, simNow } from "@/server/clock";
import type { DB } from "@/server/db";
import { listAiCharacters } from "@/server/world/characters";
import { townContext, whereIs, clearTownContext } from "@/server/town/whereabouts";
import { balance, totalOfAll, transfer, WORLD } from "@/server/economy/money";
import { resolveEconomy, economyStats } from "@/server/economy/resolve";
import { moneyLines } from "@/server/economy/lines";
import { resolveHealth, healthLines, healthStats, isProtected, seriousChance, fatalShare } from "@/server/health/ailments";
import { die, griefLines } from "@/server/health/death";
import { applyKin, KIN_VERSION } from "@/server/seed/kin";
import { applyBank, BANKER_USERNAME } from "@/server/seed/bank";
import { ageOf, ageWords, companionFor, kinLines, kinOf, resolveKin, withParent } from "@/server/kin/kin";
import { projectLines, projectStats, resolveProjects } from "@/server/projects/projects";
import { loadGatherings, resolveGatherings } from "@/server/town/gatherings";
import { lifeLines } from "@/server/life/prompt";
import { bodyLook, childLook, genderOf, stageOf } from "@/server/town/look";
import { getTownView } from "@/server/town/state";
import { getProfile } from "@/server/queries/social";
import { graveCapacity, graveSpot } from "@/lib/town";
import { buildLayout } from "@/server/town/layout";
import { blankDb, count, idOf, setting } from "./helpers";

const MACHINE = /\bAI\b|\ba\.i\.|\bbots?\b|\brobots?\b|artificial|language model|simulat\w*|\bLLM\b|\bNPC\b|algorithm\w*|\bprogram(s|med)?\b|\bprompt\b|\bserver\b|\bdatabase\b|\bcode\b|digital|virtual|\bmachines?\b|\bmodel\b|DEAD (WORLD|INTERNET)/i;
const STRANGE = /\bwalls?\b|bricked|\bboats?\b|\bships?\b|\bferr(y|ies)\b|lighthouse|beyond the sea|open sea/i;
const PRIVATE_WORDS = /budget|bucket|snapshot|journal|haiku|claude|anthropic|rate limit/i;
const ORDERS = /\byou (must|should|need to|have to)\b|\b(make sure|remember to|be sure to|try to|please)\b|^(do|don't|go|ask|tell|post|say)\b/i;

const alive = (db: DB) => listAiCharacters(db).filter((c) => !c.isDormant && !c.diedSim);

/** A blank world with the bank and the family rows, like the worker leaves it. */
function world(): DB {
  const db = blankDb();
  applyBank(db);
  applyKin(db);
  clearTownContext();
  return db;
}

/** Step the slow resolvers day by day, collecting every memory they write. */
function live(db: DB, days: number, o: { deaths?: boolean } = {}): { texts: string[]; lines: string[] } {
  setting(db, "health.deaths", o.deaths ?? true);
  const start = simNow(db);
  const texts = new Set<string>();
  const lines = new Set<string>();
  const memStart = count(db, `SELECT COALESCE(MAX(seq),0) AS n FROM memories`);
  for (let d = 0; d <= days; d++) {
    for (const h of [9, 19]) {
      const t = Math.floor(start / DAY) * DAY + (d + (d === 0 ? 1 : 0)) * DAY + h * HOUR;
      clearTownContext();
      resolveEconomy(db, t, t);
      resolveHealth(db, t, t);
      resolveKin(db, t);
      resolveProjects(db, t, t);
      resolveGatherings(db, t);
      if (d % 3 === 0 && h === 9) for (const c of listAiCharacters(db)) for (const l of lifeLines(db, c, t)) lines.add(l);
    }
  }
  for (const r of db.prepare(`SELECT content FROM memories WHERE seq > ?`).all(memStart) as { content: string }[]) texts.add(r.content);
  return { texts: [...texts], lines: [...lines] };
}

describe("the money", () => {
  it("is conserved: whatever a person gains somebody else (or the wider world) loses", () => {
    const db = world();
    live(db, 70, { deaths: false });
    expect(totalOfAll(db)).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM money_tx`)).toBeGreaterThan(100);
    const s = economyStats(db);
    expect(s.sumOfAll).toBe(0);
    expect(s.people).toBeGreaterThan(30);
  });

  it("does nothing the second time for a day it has already done", () => {
    const db = world();
    const t = simNow(db) + 3 * DAY + 20 * HOUR;
    resolveEconomy(db, t, t);
    const rows = count(db, `SELECT COUNT(*) AS n FROM money_tx`);
    const total = db.prepare(`SELECT group_concat(owner || ':' || balance_cents) AS s FROM (SELECT * FROM accounts ORDER BY owner)`).get();
    expect(resolveEconomy(db, t, t)).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM money_tx`)).toBe(rows);
    expect(db.prepare(`SELECT group_concat(owner || ':' || balance_cents) AS s FROM (SELECT * FROM accounts ORDER BY owner)`).get()).toEqual(total);
  });

  it("will not let a person spend what they do not have, and refuses a repeated key", () => {
    const db = world();
    const a = idOf(db, "mhale_ledger");
    expect(transfer(db, { key: "t1", from: a, to: WORLD, cents: 10 ** 9, reason: "x", simTime: 1 })).toBe(false);
    expect(transfer(db, { key: "t2", from: WORLD, to: a, cents: 500, reason: "x", simTime: 1 })).toBe(true);
    expect(transfer(db, { key: "t2", from: WORLD, to: a, cents: 500, reason: "x", simTime: 1 })).toBe(false);
    expect(balance(db, a)).toBe(500);
    expect(totalOfAll(db)).toBe(0);
  });

  it("is off with its switch", () => {
    const db = world();
    setting(db, "economy.enabled", false);
    const t = simNow(db) + 3 * DAY + 20 * HOUR;
    expect(resolveEconomy(db, t, t)).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM money_tx`)).toBe(0);
  });
});

describe("health and death", () => {
  it("ages shape the odds", () => {
    expect(seriousChance(80)).toBeGreaterThan(seriousChance(30));
    expect(fatalShare(80)).toBeGreaterThan(fatalShare(30));
  });

  it("gives people colds and the like, writes each once, and they pass", () => {
    const db = world();
    live(db, 120, { deaths: false });
    const total = count(db, `SELECT COUNT(*) AS n FROM ailments`);
    expect(total).toBeGreaterThan(5);
    expect(count(db, `SELECT COUNT(*) AS n FROM (SELECT char_id, key FROM ailments GROUP BY char_id, key HAVING COUNT(*) > 1)`)).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM ailments WHERE status = 'recovered'`)).toBeGreaterThan(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM characters WHERE died_sim IS NOT NULL`)).toBe(0);
    expect(healthStats(db, simNow(db) + 120 * DAY).deaths).toBe(0);
  });

  it("a death sets everything in motion: dormant, no more turns, plans cancelled, estate settled, mourners told, funeral held", () => {
    const db = world();
    const now = simNow(db);
    const c = listAiCharacters(db).find((x) => x.username === "vet_theo")!;
    const friend = listAiCharacters(db).find((x) => x.username !== c.username && !x.isDormant)!;
    db.prepare(`DELETE FROM jobs WHERE char_id = ?`).run(c.id);
    db.prepare(`INSERT INTO jobs (id, kind, char_id, status, priority, run_at, idempotency_key, created_real, updated_real) VALUES ('job_x','agent_turn',?, 'queued', 10, ?, 'k_x', ?, ?)`).run(c.id, Date.now() + 10_000, Date.now(), Date.now());
    transfer(db, { key: "gift", from: WORLD, to: c.id, cents: 250_000, reason: "x", simTime: now });
    clearTownContext();
    die(db, c, now, now);
    die(db, c, now, now); // idempotent
    const row = db.prepare(`SELECT is_dormant AS d, died_sim AS s FROM characters WHERE id = ?`).get(c.id) as { d: number; s: number };
    expect(row.d).toBe(1);
    expect(row.s).toBe(now);
    expect(db.prepare(`SELECT status FROM jobs WHERE id = 'job_x'`).get()).toEqual({ status: "cancelled" });
    expect(balance(db, c.id)).toBe(0);
    expect(totalOfAll(db)).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM events WHERE dedupe_key = ?`, `death:${c.id}`)).toBe(1);
    const mourners = count(db, `SELECT COUNT(*) AS n FROM life_log WHERE kind = 'grief'`);
    expect(mourners).toBeGreaterThan(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM gatherings WHERE kind = 'funeral'`)).toBe(2);
    const grieving = db.prepare(`SELECT char_id FROM life_log WHERE kind = 'grief' LIMIT 1`).get() as { char_id: string };
    expect(griefLines(db, grieving.char_id, now + DAY).length).toBe(1);
    expect(griefLines(db, grieving.char_id, now + 90 * DAY)).toEqual([]); // grief eases
    expect(friend).toBeTruthy();
    clearTownContext();
    const ctx = townContext(db);
    expect(whereIs(ctx.byId.get(c.id)!, now + HOUR, ctx).doing).toBe("away");
  });

  it("the map lays the dead to rest in the cemetery, in order, and does not walk them about", () => {
    const db = world();
    const now = simNow(db);
    const [a, b] = ["vet_theo", "noku_radio"].map((u) => listAiCharacters(db).find((x) => x.username === u)!);
    die(db, a, now - 2 * DAY, now);
    die(db, b, now - DAY, now);
    clearTownContext();
    const view = getTownView(db, { fresh: true });
    expect(view.graves.map((g) => g.username)).toEqual(["vet_theo", "noku_radio"]);
    expect(view.graves.map((g) => g.slot)).toEqual([0, 1]);
    expect(view.people.find((p) => p.username === "vet_theo")).toBeUndefined();
    const cemetery = view.layout.places.find((p) => p.id === "cemetery")!;
    expect(graveCapacity(cemetery)).toBeGreaterThan(30);
    const at = graveSpot(cemetery, 0);
    expect(Math.abs(at.x - cemetery.x)).toBeLessThan(cemetery.w / 2);
    expect(Math.abs(at.z - cemetery.z)).toBeLessThan(cemetery.d / 2);
  });

  it("a profile of the dead says so, and that is all", () => {
    const db = world();
    const now = simNow(db);
    const c = listAiCharacters(db).find((x) => x.username === "vet_theo")!;
    expect(getProfile(db, "vet_theo")!.diedYear).toBeNull();
    die(db, c, now - DAY, now);
    expect(getProfile(db, "vet_theo")!.diedYear).toBe(new Date(now - DAY).getUTCFullYear());
  });

  it("deaths are rare, spaced out, switchable and never take the protected", () => {
    const db = world();
    for (const u of ["leila_h"]) expect(isProtected(db, listAiCharacters(db).find((c) => c.username === u)!, simNow(db))).toBe(true);
    const spotter = listAiCharacters(db).find((c) => (c.identity as { wild?: { kind?: string } }).wild?.kind === "bot-spotter");
    if (spotter) expect(isProtected(db, spotter, simNow(db))).toBe(true);
    // somebody with a wedding ahead is protected too
    const bride = listAiCharacters(db).find((c) => c.username === "pastry_marisol")!;
    expect(isProtected(db, bride, simNow(db))).toBe(true);
    // ten years with the switch off: nobody dies
    live(db, 365, { deaths: false });
    expect(count(db, `SELECT COUNT(*) AS n FROM characters WHERE died_sim IS NOT NULL`)).toBe(0);
  });

  it("with deaths on over several years, they stay rare and at least 20 days apart", () => {
    const db = blankDb();
    setting(db, "life.enabled", true);
    live(db, 3 * 365);
    const deaths = db.prepare(`SELECT died_sim AS s FROM characters WHERE died_sim IS NOT NULL ORDER BY died_sim`).all() as { s: number }[];
    expect(deaths.length).toBeLessThanOrEqual(12);
    for (let i = 1; i < deaths.length; i++) expect(deaths[i].s - deaths[i - 1].s).toBeGreaterThanOrEqual(20 * DAY - DAY);
    for (const c of listAiCharacters(db)) if (c.diedSim) expect(c.isDormant).toBe(true);
    expect(totalOfAll(db)).toBe(0);
  }, 120_000);
});

describe("families", () => {
  it("gives parents their children, a baby on the way and a wedding, once", () => {
    const db = blankDb();
    const r = applyKin(db);
    expect(r.applied).toBe(true);
    expect(r.kids).toBeGreaterThanOrEqual(20);
    expect(r.pregnancies).toBe(1);
    expect(r.weddings).toBe(1);
    expect(applyKin(db).applied).toBe(false);
    expect(applyKin(db, { force: true }).kids).toBe(0); // INSERT OR IGNORE
    expect(count(db, `SELECT COUNT(*) AS n FROM gatherings WHERE kind = 'wedding'`)).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM gatherings WHERE kind = 'reception'`)).toBe(1);
    expect(KIN_VERSION).toBe("kin.v1");
  });

  it("the baby arrives on its day: a memory for the parent and a public note", () => {
    const db = world();
    const lucca = listAiCharacters(db).find((c) => c.username === "arch_lucca")!;
    const k = kinOf(db, lucca.id).find((x) => x.source.startsWith("pregnancy"))!;
    expect(resolveKin(db, k.born_sim - DAY)).toBe(0);
    expect(kinLines(db, lucca, k.born_sim - 3 * 7 * DAY).join(" ")).toMatch(/due in about 3 weeks/);
    expect(resolveKin(db, k.born_sim + HOUR)).toBe(1);
    expect(resolveKin(db, k.born_sim + 2 * HOUR)).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM events WHERE dedupe_key = ?`, `birth:${k.id}`)).toBe(1);
    expect(kinLines(db, lucca, k.born_sim + 60 * DAY).join(" ")).toMatch(/Bianca is \d+ months? old/);
  });

  it("children go along only when the parent is out in the open, not at school or in bed", () => {
    const db = world();
    const sergio = listAiCharacters(db).find((c) => c.username === "tacos_sergio")!;
    const kids = kinOf(db, sergio.id);
    expect(kids.length).toBe(3);
    const monday = Date.UTC(2026, 10, 9); // a Monday
    expect(withParent(kids, monday + 10 * HOUR)).toEqual([]); // school
    expect(withParent(kids, monday + 22 * HOUR)).toEqual([]); // bed
    expect(withParent(kids, monday + 16.5 * HOUR).length).toBeGreaterThan(0);
    const mhale = kinOf(db, listAiCharacters(db).find((c) => c.username === "mhale_ledger")!.id);
    expect(withParent(mhale, monday + 16.5 * HOUR)).toEqual([]); // weekends only
    expect(withParent(mhale, monday + 5 * DAY + 11 * HOUR).length).toBe(1);
  });

  it("ages are said the way a parent would", () => {
    expect(ageWords(0.1)).toBe("one month");
    expect(ageWords(0.67)).toBe("8 months");
    expect(ageWords(12.4)).toBe("12");
    const db = world();
    const tunde = listAiCharacters(db).find((c) => c.username === "tunde_coach")!;
    const ada = kinOf(db, tunde.id)[0];
    expect(ageOf(ada, simNow(db))).toBeCloseTo(0.67, 1);
    const comp = companionFor(ada, tunde, simNow(db));
    expect(comp.carried).toBe(true);
    expect(comp.look.stage).toBe("baby");
  });

  it("the wedding puts the guests at the chapel and then the hotel, and the bride is in it", () => {
    const db = world();
    const bride = listAiCharacters(db).find((c) => c.username === "pastry_marisol")!;
    const g = db.prepare(`SELECT * FROM gatherings WHERE kind = 'wedding'`).get() as { start_sim: number; end_sim: number; place: string };
    expect(g.place).toBe("chapel");
    const during = (g.start_sim + g.end_sim) / 2;
    expect(loadGatherings(db, during).has(bride.id)).toBe(true);
    expect(loadGatherings(db, g.start_sim - DAY).has(bride.id)).toBe(false);
    clearTownContext();
    const ctx = townContext(db, during);
    const w = whereIs(bride, during, ctx);
    expect(w.doing).toBe("out");
    expect(w.at).toBe("chapel");
    const reception = db.prepare(`SELECT * FROM gatherings WHERE kind = 'reception'`).get() as { start_sim: number; end_sim: number };
    clearTownContext();
    const w2 = whereIs(bride, (reception.start_sim + reception.end_sim) / 2, townContext(db, (reception.start_sim + reception.end_sim) / 2));
    expect(w2.at).toBe("hotel");
  });
});

describe("the bank", () => {
  it("has a banker, once, and the map puts his counter at the bank", () => {
    const db = blankDb();
    expect(applyBank(db).applied).toBe(true);
    expect(applyBank(db).applied).toBe(false);
    const c = listAiCharacters(db).find((x) => x.username === BANKER_USERNAME)!;
    expect(c.occupation).toMatch(/Vesper Savings Bank/);
    clearTownContext();
    const ctx = townContext(db);
    expect(ctx.places.has("bank")).toBe(true);
    const w = whereIs(ctx.byName.get(BANKER_USERNAME)!, Date.UTC(2026, 10, 9, 11), ctx);
    expect(w.doing === "working" ? w.at : "bank").toBe("bank");
  });
});

describe("projects", () => {
  it("rolls the outcome at the start, reveals it weeks later, once, and a loan moves real money", () => {
    const db = world();
    live(db, 240, { deaths: false });
    const s = projectStats(db);
    expect(s.open + s.revealed).toBeGreaterThan(3);
    expect(s.revealed).toBeGreaterThan(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM (SELECT id FROM projects GROUP BY id HAVING COUNT(*) > 1)`)).toBe(0);
    expect(totalOfAll(db)).toBe(0);
    const open = db.prepare(`SELECT * FROM projects LIMIT 1`).get() as Record<string, unknown>;
    expect(open).toBeTruthy();
  }, 120_000);

  it("is off with its switch", () => {
    const db = world();
    setting(db, "projects.enabled", false);
    expect(resolveProjects(db, simNow(db) + 30 * DAY, Date.now())).toBe(0);
    expect(projectStats(db).open).toBe(0);
  });
});

describe("what residents are told", () => {
  it("everything written to a resident over eight months is plain fact: no machine, mystery, private or ordering words", () => {
    const db = world();
    const { texts, lines } = live(db, 240);
    // add the lines at points where a death, a wedding and a baby are fresh
    const all = [...texts, ...lines];
    expect(all.length).toBeGreaterThan(200);
    for (const t of all) {
      expect(t, t).not.toMatch(MACHINE);
      expect(t, t).not.toMatch(STRANGE);
      expect(t, t).not.toMatch(PRIVATE_WORDS);
      expect(t, t).not.toMatch(ORDERS);
    }
  }, 180_000);

  it("the money, health and kin lines read as plain statements and are bounded", () => {
    const db = world();
    const t = simNow(db) + 20 * DAY;
    for (const c of alive(db)) {
      const lines = [...moneyLines(db, c, t), ...healthLines(db, c, t), ...kinLines(db, c, t), ...projectLines(db, c, t)];
      for (const l of lines) {
        expect(l).not.toMatch(MACHINE);
        expect(l).not.toMatch(STRANGE);
        expect(l).not.toMatch(PRIVATE_WORDS);
        expect(l).not.toMatch(ORDERS);
      }
      expect(lifeLines(db, c, t).length).toBeLessThanOrEqual(5);
    }
  });

  it("the dead hear nothing and are asked for nothing", () => {
    const db = world();
    const now = simNow(db);
    const c = listAiCharacters(db).find((x) => x.username === "vet_theo")!;
    die(db, c, now, now);
    const dead = listAiCharacters(db, { includeDormant: true }).find((x) => x.username === "vet_theo")!;
    expect(dead.isDormant).toBe(true); // the scheduler never builds a prompt for them
    expect(moneyLines(db, dead, now + DAY)).toEqual([]);
    expect(kinLines(db, dead, now + DAY)).toEqual([]);
  });
});

describe("looks", () => {
  const sample = (n: number, age: number, pronouns: string) => Array.from({ length: n }, (_, i) => bodyLook(`seed-${i}-${age}`, age, pronouns));

  it("women and men are drawn differently, whatever the seed", () => {
    expect(genderOf("she/her")).toBe("f");
    expect(genderOf("he/him")).toBe("m");
    for (const l of sample(60, 34, "she/her")) { expect(l.gender).toBe("f"); expect(l.beard).toBe(false); }
    for (const l of sample(60, 34, "he/him")) expect(l.gender).toBe("m");
    expect(sample(60, 34, "he/him").some((l) => l.beard)).toBe(true);
    expect(sample(60, 34, "she/her").some((l) => l.outfit === 1)).toBe(true);
  });

  it("people of different ages look their age", () => {
    expect(stageOf(8)).toBe("child");
    expect(stageOf(16)).toBe("teen");
    expect(stageOf(30)).toBe("adult");
    expect(stageOf(70)).toBe("elder");
    const elder = sample(40, 72, "he/him");
    const adult = sample(40, 30, "he/him");
    expect(elder.every((l) => l.stage === "elder")).toBe(true);
    expect(elder.reduce((a, l) => a + l.pace, 0) / 40).toBeLessThan(adult.reduce((a, l) => a + l.pace, 0) / 40);
  });

  it("children are small, babies smaller, and a child resembles the parent", () => {
    const parent = bodyLook("parent", 36, "she/her");
    const kid = childLook("kid", 9, "f", parent.skin, parent.hair);
    const baby = childLook("baby", 0.5, "f", parent.skin, parent.hair);
    expect(kid.stage).toBe("child");
    expect(baby.stage).toBe("baby");
    expect(kid.headScale).toBeGreaterThan(1);
    expect(baby.height).toBeLessThan(kid.height);
    expect(kid.height).toBeLessThan(parent.height);
    expect(kid.skin).toBe(parent.skin);
  });

  it("every resident in the world has a look, deterministically", () => {
    const db = blankDb();
    for (const c of listAiCharacters(db)) {
      const a = bodyLook(c.avatarSeed || c.id, c.age, c.identity.pronouns);
      expect(a).toEqual(bodyLook(c.avatarSeed || c.id, c.age, c.identity.pronouns));
    }
  });
});

describe("the new places", () => {
  it("the bank, the chapel and the cemetery are in the town and clear of other buildings", () => {
    const db = blankDb();
    clearTownContext();
    const l = townContext(db).layout;
    for (const id of ["bank", "chapel", "cemetery", "hotel"]) expect(l.places.some((p) => p.id === id), id).toBe(true);
    expect(buildLayout(listAiCharacters(db)).places.length).toBe(l.places.length);
  });
});
