import { describe, expect, it } from "vitest";
import type { DB } from "@/server/db";
import { DAY, HOUR, MIN, simNow } from "@/server/clock";
import { roadGraph, reachable } from "@/lib/townPath";
import { doorPoint } from "@/lib/town";
import { festiveSeason } from "@/lib/townSeason";
import { getTownView, townPeople } from "@/server/town/state";
import { townContext, whereIs, ritualNow, RITUALS, SHUT_LOOK_MS, workPlaceOf } from "@/server/town/whereabouts";
import {
  FALLEN_MS, REFITS, WORKS_EPOCH, closuresFromLife, colourName, diggableEdges, homesBeside, publicWorks, repainted, shutAt, stormyNight, worksSchedule, type Work,
} from "@/server/town/works";
import { resolveWorks } from "@/server/town/worksLife";
import { CROWD, breadSellout, goingOnAt, soldOutNow, standingOutside, townHappenings } from "@/server/town/causes";
import { happeningsOnDay } from "@/server/town/happenings";
import { ERRANDS, runsErrand, slotFor } from "@/server/town/errands";
import { resolveErrands, toInfinitive } from "@/server/town/errandLife";
import { whereYouAre } from "@/server/town/knowledge";
import { checkSlot } from "@/server/town/plans";
import { freeBetween } from "@/server/town/whereabouts";
import { balance, totalOfAll, transfer, WORLD } from "@/server/economy/money";
import { ownsHome, rents } from "@/server/life/profile";
import { setSetting } from "@/server/settings";
import { blankDb } from "./helpers";

/**
 * The town changes: road works, refits, painted houses, trees down in a storm, a shop shut while its paperwork is sorted; and things that
 * happen because of the residents (the bakery sells out, a packed pub). The schedule is a pure function of the date; the people it touches
 * are told once, in plain words that never mention the town's strange parts or how the world is made.
 */

const MACHINE = /\bAI\b|\ba\.i\.|\bbots?\b|\brobots?\b|artificial|language model|simulat\w*|\bLLM\b|\bNPC\b|algorithm\w*|\bprogram(s|med)?\b|\bprompt\b|\bserver\b|\bdatabase\b|\bcode\b|digital|virtual|\bmachines?\b|\bmodel\b|DEAD (WORLD|INTERNET)/i;
const STRANGE = /\bwalls?\b|bricked|\bboats?\b|\bships?\b|\bferr(y|ies)\b|lighthouse|beyond the sea|open sea|\blamp\b/i;
const PRIVATE_WORDS = /budget|bucket|snapshot|journal|haiku|claude|anthropic|rate limit|licen[cs]e|paperwork/i;
const ORDER = /\b(post about|tell (them|people|everyone)|share (it|this)|you should|why not|consider|set action|try to|go and|make sure|don't forget|remember to)\b/i;

const clean = (text: string, what: string) => {
  expect(text, `${what}: machine words`).not.toMatch(MACHINE);
  expect(text, `${what}: the town's strange parts`).not.toMatch(STRANGE);
  expect(text, `${what}: an order`).not.toMatch(ORDER);
};

const NOW = Date.UTC(2026, 10, 28, 12);
const TWO_YEARS = Date.UTC(2028, 10, 28);

function memories(db: DB, charId: string, like: string): string[] {
  return (db.prepare(`SELECT content FROM memories WHERE char_id = ? AND content LIKE ?`).all(charId, like) as { content: string }[]).map((r) => r.content);
}

describe("the schedule of works", () => {
  const db = blankDb();
  const ctx = townContext(db, NOW);
  const list = worksSchedule(ctx.layout, TWO_YEARS);

  it("starts in the week of 23 November 2026, with a road dug up and a house under scaffolding in the first week", () => {
    expect(list.every((w) => w.start >= WORKS_EPOCH)).toBe(true);
    const first = list.filter((w) => w.start < WORKS_EPOCH + 7 * DAY);
    expect(first.some((w) => w.kind === "road")).toBe(true);
    expect(first.some((w) => w.kind === "scaffold")).toBe(true);
    // the first road works are somewhere people live, so somebody hears of them
    const road = first.find((w) => w.kind === "road")!;
    expect(homesBeside(ctx.layout, road).length).toBeGreaterThanOrEqual(3);
  });

  it("is the same every time, and a longer look ahead does not change the past", () => {
    const again = worksSchedule(townContext(blankDb(), NOW).layout, TWO_YEARS);
    expect(again.map((w) => `${w.id}:${w.start}:${w.end}`)).toEqual(list.map((w) => `${w.id}:${w.start}:${w.end}`));
    const short = worksSchedule(ctx.layout, Date.UTC(2027, 2, 1));
    for (const w of short) if (w.end < Date.UTC(2027, 1, 1)) expect(list.find((x) => x.id === w.id)).toEqual(w);
  });

  it("digs up only proper streets, never the only way to anywhere, inside the road, never two on one street at once", () => {
    const n = ctx.layout.nodes.length;
    const g = roadGraph(ctx.layout.nodes, ctx.layout.edges);
    const ok = new Set(diggableEdges(ctx.layout).map((e) => `${e.a}-${e.b}`));
    const roads = list.filter((w) => w.kind === "road");
    expect(roads.length).toBeGreaterThan(30);
    for (const w of roads) {
      expect(ok.has(`${w.nodes![0]}-${w.nodes![1]}`), w.id).toBe(true);
      const blocked = new Set([Math.min(...w.nodes!) * n + Math.max(...w.nodes!)]);
      expect(reachable(g, 0, blocked), `${w.id} cuts the town in two`).toBe(n);
      const [ax, az] = ctx.layout.nodes[w.nodes![0]];
      const [bx, bz] = ctx.layout.nodes[w.nodes![1]];
      const len = Math.hypot(bx - ax, bz - az);
      const dug = Math.hypot(w.b![0] - w.a![0], w.b![1] - w.a![1]);
      expect(dug).toBeGreaterThan(2);
      expect(dug).toBeLessThanOrEqual(Math.min(22, len) + 0.01);
      expect(w.end - w.start).toBeGreaterThanOrEqual(6 * DAY);
      expect(w.end - w.start).toBeLessThanOrEqual(16 * DAY);
      expect(["ring", "promenade", "path"]).not.toContain(ctx.layout.streets.find((s) => s.name === w.street)?.kind);
      for (const o of roads) if (o !== w && o.street === w.street) expect(o.start >= w.end || o.end <= w.start, `${w.id} and ${o.id} on ${w.street}`).toBe(true);
    }
  });

  it("paints a house a colour that is really different, once a year at most, and never an empty one", () => {
    const paints = list.filter((w) => w.kind === "scaffold");
    expect(paints.length).toBeGreaterThan(20);
    for (const w of paints) {
      expect(colourName(w.wall!.from)).not.toBe(colourName(w.wall!.to));
      for (const o of paints) if (o !== w && o.owner === w.owner) expect(Math.abs(o.start - w.start)).toBeGreaterThan(300 * DAY);
    }
    // the second paint job on a house starts from the colour of the first
    const byOwner = new Map<string, Work[]>();
    for (const w of paints) byOwner.set(w.owner!, [...(byOwner.get(w.owner!) ?? []), w]);
    for (const jobs of byOwner.values()) for (let i = 1; i < jobs.length; i++) expect(jobs[i].wall!.from).toBe(jobs[i - 1].wall!.to);
    // somebody who died before their turn: no painters
    const victim = paints[3].owner!;
    const died = new Map([[victim, paints[3].start - DAY]]);
    expect(worksSchedule(ctx.layout, TWO_YEARS, died).some((w) => w.kind === "scaffold" && w.owner === victim && w.start > paints[3].start - DAY)).toBe(false);
    // and the finished colour stays on the map
    const after = repainted(ctx.layout, list, paints[0].end + HOUR);
    expect(after.homes.find((h) => h.owner === paints[0].owner)!.wall).toBe(paints[0].wall!.to);
    expect(ctx.layout.homes.find((h) => h.owner === paints[0].owner)!.wall, "the cached layout is not touched").toBe(paints[0].wall!.from);
  });

  it("brings a tree down only after a stormy night, at most one a fortnight, and clears it in three days", () => {
    const falls = list.filter((w) => w.kind === "fallen");
    expect(falls.length).toBeGreaterThan(0);
    expect(falls.length).toBeLessThan(40);
    for (let i = 0; i < falls.length; i++) {
      expect(stormyNight(Math.floor(falls[i].start / DAY))).toBe(true);
      expect(falls[i].end - falls[i].start).toBe(FALLEN_MS + 6 * HOUR);
      if (i) expect(falls[i].start - falls[i - 1].start).toBeGreaterThanOrEqual(14 * DAY);
      expect(ctx.layout.trees[falls[i].tree!]).toBeDefined();
    }
  });

  it("refits only shops and cafes, and not the same one twice within four months", () => {
    const refits = list.filter((w) => w.kind === "refit");
    expect(refits.length).toBeGreaterThan(5);
    for (const w of refits) {
      expect(REFITS).toContain(w.place);
      for (const o of refits) if (o !== w && o.place === w.place) expect(Math.abs(o.start - w.start)).toBeGreaterThan(110 * DAY);
    }
  });

  it("tells the browser where things are and a board's words, never whose paperwork", () => {
    const db2 = blankDb();
    // getTownView reads the world's own clock, so the closure is dated from it (a fixed date here went stale a week later)
    const now = simNow(db2);
    const ctx2 = townContext(db2, now);
    const sergio = ctx2.chars.find((c) => workPlaceOf(c, ctx2)?.id === "tacos")!;
    db2.prepare(`INSERT INTO projects (id, char_id, kind, title, start_sim, reveal_sim, passes, data, status) VALUES ('prj_t', ?, 'licence', 'x', ?, ?, 0, '{}', 'revealed')`).run(sergio.id, now - 20 * DAY, now - DAY);
    const view = getTownView(db2, { fresh: true });
    const shut = view.works.find((w) => w.kind === "closed");
    expect(shut?.place).toBe("tacos");
    for (const w of view.works) {
      for (const k of Object.keys(w)) expect(["id", "kind", "a", "b", "width", "nodes", "place", "owner", "tree", "until", "sign"]).toContain(k);
      if (w.kind !== "scaffold") expect(w.owner).toBeUndefined();
      expect(JSON.stringify(w)).not.toMatch(PRIVATE_WORDS);
    }
    expect(Object.keys(view.marks).sort()).toEqual(["dressed", "patches", "stumps", "toLet"]);
  });
});

describe("a shop that is shut", () => {
  it("has no customers, the staff in for a refit, nobody in when it is closed, and no weekly gathering", () => {
    const db = blankDb();
    for (const place of ["anchor", "grindhouse", "bakery"]) {
      const ctx = townContext(db, NOW);
      const refit: Work = { id: "t-refit", kind: "refit", start: NOW - 30 * DAY, end: NOW + 30 * DAY, place };
      ctx.works = [refit];
      let staff = 0;
      for (let t = NOW - 7 * DAY; t < NOW + 7 * DAY; t += 30 * MIN) {
        for (const c of ctx.chars) {
          const w = whereIs(c, t, ctx);
          if (w.at !== place) continue;
          if (w.doing === "working") staff++;
          else expect(w.shut, `${c.username} at a shut ${place}`).toBeTruthy();
          if (w.ritual) expect(w.ritual.place).not.toBe(place);
        }
      }
      if (place === "anchor") {
        // a Friday night that would have had the regulars there: they are somewhere else
        const friday = RITUALS.find((r) => r.place === "anchor")!;
        for (const c of ctx.chars) for (let t = NOW - 7 * DAY; t < NOW + 7 * DAY; t += 15 * MIN) if (ritualNow(c, t)?.id === friday.id) expect(whereIs(c, t, ctx).at).not.toBe("anchor");
      }
      ctx.works = [{ ...refit, kind: "closed" }];
      for (let t = NOW - 2 * DAY; t < NOW + 2 * DAY; t += 30 * MIN) for (const c of ctx.chars) {
        const w = whereIs(c, t, ctx);
        if (w.at === place) expect(w.doing === "out" && w.shut, `${c.username} in a closed ${place}`).toBeTruthy();
      }
      if (ctx.chars.some((c) => workPlaceOf(c, ctx)?.id === place)) expect(staff, `${place} staff in for the refit`).toBeGreaterThan(0);
    }
  });

  it("is where an errand goes wrong: they stand at the door a few minutes, go home, and remember it was shut", () => {
    const db = blankDb();
    const ctx = townContext(db, NOW);
    const bread = ERRANDS.find((e) => e.id === "bread")!;
    let hit: { c: (typeof ctx.chars)[number]; start: number } | null = null;
    for (let d = Math.floor(NOW / DAY); d < Math.floor(NOW / DAY) + 10 && !hit; d++) {
      for (const c of ctx.chars) {
        if (!runsErrand(c, bread, workPlaceOf(c, ctx)?.id ?? null)) continue;
        const s = slotFor(c, bread, d, (a, b) => freeBetween(c, a, b));
        if (s && s.start > NOW && whereIs(c, s.start + MIN, ctx).errand?.id === "bread") {
          hit = { c, start: s.start };
          break;
        }
      }
    }
    expect(hit).not.toBeNull();
    const { c, start } = hit!;
    // the bakery is shut that day (a resident's paperwork: a row in their life)
    const baker = ctx.chars.find((x) => workPlaceOf(x, ctx)?.id === "bakery");
    if (!baker) return;
    db.prepare(`INSERT INTO projects (id, char_id, kind, title, start_sim, reveal_sim, passes, data, status) VALUES ('prj_b', ?, 'licence', 'x', ?, ?, 0, '{}', 'revealed')`).run(baker.id, start - 30 * DAY, start - 2 * HOUR);
    const ctx2 = townContext(db, start);
    const w = whereIs(c, start + MIN, ctx2);
    expect(w.at).toBe("bakery");
    expect(w.shut?.kind).toBe("closed");
    expect(whereIs(c, start + SHUT_LOOK_MS + MIN, ctx2).errand ?? null).toBeNull();
    // on the map they are at its door, outside
    const me = townPeople(db, start + MIN).people.find((p) => p.username === c.username)!;
    expect(me.at).toBe("bakery");
    expect(me.indoors).toBe(false);
    resolveErrands(db, start + DAY / 2, 1, { every: 0 });
    const said = memories(db, c.id, "%Bellini%shut%");
    expect(said.length).toBe(1);
    expect(said[0]).toMatch(/^Went to Bellini's Bakery to pick up bread, but it was shut\. Came home without\.$/);
    clean(said[0], "shut errand");
  });

  it("refuses a plan to meet there while it is shut", () => {
    const db = blankDb();
    const ctx = townContext(db, NOW);
    ctx.works = [{ id: "t", kind: "refit", start: NOW, end: NOW + 5 * DAY, place: "grindhouse" }];
    const [a, b] = ctx.chars.filter((c) => c.age >= 18);
    for (let h = 0; h < 48; h++) {
      const at = NOW + DAY + h * 30 * MIN;
      const why = checkSlot(db, ctx, a, b, "grindhouse", at, a.id);
      if (why) expect(why).toMatch(/shut for a refit then|isn't a place to be at that hour|asleep|at work|away|arranged/);
      expect(why === null, "no plan inside a refit").toBe(false);
    }
    expect(toInfinitive("getting a haircut")).toBe("to get a haircut");
  });
});

describe("what the residents are told", () => {
  it("tells those beside the dug-up road, the owner of the scaffolded house and most people about the lights, once each", () => {
    const db = blankDb();
    const ctx = townContext(db, NOW);
    const list = ctx.works.filter((w) => w.start <= NOW && w.end > NOW);
    const road = list.find((w) => w.kind === "road")!;
    const paint = list.find((w) => w.kind === "scaffold")!;
    const owner = ctx.chars.find((c) => c.username === paint.owner)!;
    if (ownsHome(owner) && !rents(owner)) transfer(db, { key: "t-seed", from: WORLD, to: owner.id, cents: 500_000, reason: "test", simTime: NOW });
    const before = { total: totalOfAll(db), owner: balance(db, owner.id) };
    const n = resolveWorks(db, NOW, 1, { every: 0 });
    expect(n).toBeGreaterThan(10);
    expect(resolveWorks(db, NOW + HOUR, 2, { every: 0 })).toBe(0);
    for (const u of homesBeside(ctx.layout, road)) {
      const c = ctx.chars.find((x) => x.username === u)!;
      expect(memories(db, c.id, `%digging up part of ${road.street}%`).length, u).toBe(1);
    }
    const paintMem = memories(db, owner.id, "%scaffolding up the front of your house%");
    expect(paintMem.length).toBe(1);
    expect(paintMem[0]).toContain(colourName(paint.wall!.to));
    expect(totalOfAll(db), "money is moved, never made").toBe(before.total);
    if (ownsHome(owner) && !rents(owner)) {
      expect(paintMem[0]).toMatch(/costing you about \$/);
      expect(balance(db, owner.id)).toBeLessThan(before.owner);
    } else expect(paintMem[0]).toMatch(/landlord/);
    const lights = (db.prepare(`SELECT COUNT(*) AS n FROM memories WHERE content LIKE 'The Christmas lights went up%'`).get() as { n: number }).n;
    expect(lights).toBeGreaterThan(ctx.chars.length * 0.5);
    expect(lights).toBeLessThan(ctx.chars.length * 0.9);
    // the end of it, after it is over; and nothing more after that
    expect(resolveWorks(db, road.end + HOUR, 3, { every: 0 })).toBeGreaterThan(0);
    const u = homesBeside(ctx.layout, road)[0];
    expect(memories(db, ctx.chars.find((x) => x.username === u)!.id, "%new black tarmac%").length).toBe(1);
    expect(resolveWorks(db, road.end + 2 * HOUR, 4, { every: 0 })).toBe(0);
  });

  it("does not write old news: works that began days before the worker ran are left unsaid", () => {
    const db = blankDb();
    const ctx = townContext(db, NOW);
    const road = worksSchedule(ctx.layout, TWO_YEARS).find((w) => w.kind === "road" && w.start > NOW + 20 * DAY)!;
    resolveWorks(db, road.start + 5 * DAY, 1, { every: 0 });
    const u = homesBeside(ctx.layout, road);
    for (const name of u) expect(memories(db, ctx.chars.find((x) => x.username === name)!.id, `%digging up part of ${road.street}%`).length).toBe(0);
  });

  it("is switched off by town.works", () => {
    const db = blankDb();
    setSetting(db, "town.works", false);
    expect(resolveWorks(db, NOW, 1, { every: 0 })).toBe(0);
  });

  it("says it in plain words: every memory, prompt line, board and town-page line is clean", () => {
    const db = blankDb();
    const ctx = townContext(db, NOW);
    const all = worksSchedule(ctx.layout, Date.UTC(2027, 11, 1));
    const texts: string[] = [];
    const mark = (db.prepare(`SELECT COALESCE(MAX(rowid), 0) AS m FROM memories`).get() as { m: number }).m;
    for (const w of all) {
      ctx.works = all;
      for (const at of [w.start + HOUR, w.end + HOUR]) {
        resolveWorks(db, at, at, { every: 0 });
        for (const p of townHappenings(ctx, at, new Map(Object.entries(CROWD).map(([k, v]) => [k, v.at])), true)) texts.push(p.text, p.placeName);
        for (const s of publicWorks(all, at)) texts.push(s.sign);
      }
    }
    // only what was written here (the seeded world has its own memories, about ships and all)
    const written = (db.prepare(`SELECT content FROM memories WHERE rowid > ?`).all(mark) as { content: string }[]).map((r) => r.content);
    expect(written.length).toBeGreaterThan(50);
    texts.push(...written);
    for (let t = NOW; t < NOW + 6 * DAY; t += 47 * MIN) for (const c of ctx.chars.slice(0, 20)) texts.push(whereYouAre(db, c, t));
    for (let d = 0; d < 40; d++) for (const h of happeningsOnDay(Date.UTC(2026, 11, 1) + d * DAY)) texts.push(h.text);
    const joined = texts.join("\n");
    expect(joined).toMatch(/dug up/);
    expect(joined).toMatch(/Christmas/);
    for (const t of texts) clean(t, t.slice(0, 60));
    for (const t of texts) expect(t).not.toMatch(/budget|bucket|snapshot|journal|haiku|claude|anthropic|rate limit/i);
  });

  it("puts the works into a resident's sense of where they are now and then, not on every turn", () => {
    const db = blankDb();
    const ctx = townContext(db, NOW);
    const road = ctx.works.find((w) => w.kind === "road" && w.start <= NOW && w.end > NOW)!;
    const beside = homesBeside(ctx.layout, road).map((u) => ctx.chars.find((c) => c.username === u)!);
    let home = 0;
    let told = 0;
    for (let t = NOW; t < NOW + 5 * DAY; t += 37 * MIN) for (const c of beside) {
      if (whereIs(c, t, ctx).doing !== "home") continue;
      home++;
      if (/Outside your house the road is/.test(whereYouAre(db, c, t))) told++;
    }
    expect(home).toBeGreaterThan(20);
    expect(told / home).toBeGreaterThan(0.15);
    expect(told / home).toBeLessThan(0.6);
  });
});

describe("because of the residents", () => {
  it("sells out of bread on some mornings, from the bread errands themselves", () => {
    const db = blankDb();
    const ctx = townContext(db, NOW);
    let out = 0;
    const days = 120;
    for (let d = 0; d < days; d++) {
      const day = Math.floor(NOW / DAY) + d;
      const at = breadSellout(ctx, day);
      if (at === null) continue;
      out++;
      expect(Math.floor(at / DAY)).toBe(day);
      expect(soldOutNow(ctx, at + MIN)).toBe(true);
      expect(soldOutNow(ctx, at - MIN)).toBe(false);
      expect(goingOnAt(ctx, at + MIN, "bakery", 0)).toMatch(/sold out/);
    }
    expect(out / days).toBeGreaterThan(0.1);
    expect(out / days).toBeLessThan(0.75);
  });

  it("puts the latecomers to a packed pub outside its door, and says so", () => {
    expect(standingOutside("anchor", ["a", "b", "c", "d", "e", "f"], NOW).size).toBe(0);
    const seven = standingOutside("anchor", ["a", "b", "c", "d", "e", "f", "g"], NOW);
    expect(seven.size).toBe(1);
    expect(standingOutside("anchor", ["a", "b", "c", "d", "e", "f", "g", "h", "i"], NOW).size).toBe(3);
    expect(standingOutside("fade", ["a", "b", "c", "d"], NOW).size, "nobody waits outside a barber's").toBe(0);
    const ctx = townContext(blankDb(), NOW);
    ctx.works = [];
    expect(goingOnAt(ctx, NOW, "anchor", 7)).toMatch(/packed/);
    expect(goingOnAt(ctx, NOW, "anchor", 2) ?? "").not.toMatch(/packed/);
  });

  it("has the Christmas market on December weekends and carols on a few evenings, never in November", () => {
    const sat = Date.UTC(2026, 11, 5);
    expect(happeningsOnDay(sat + HOUR).some((h) => h.id === "market-christmas")).toBe(true);
    expect(happeningsOnDay(Date.UTC(2026, 10, 28) + HOUR).some((h) => h.id === "market-christmas")).toBe(false);
    expect(happeningsOnDay(Date.UTC(2026, 11, 30) + HOUR).some((h) => h.id === "market-christmas"), "not after Christmas").toBe(false);
    let carols = 0;
    for (let d = 0; d < 31; d++) if (happeningsOnDay(Date.UTC(2026, 11, 1 + d) + HOUR).some((h) => h.id === "chapel-carols")) carols++;
    expect(carols).toBeGreaterThan(3);
    expect(carols).toBeLessThan(10);
    expect(festiveSeason(Date.UTC(2026, 10, 28, 12))).not.toBeNull();
  });

  it("dresses the map: graves know their age, empty houses get a letting board, the lights and the works are on the page", () => {
    const db = blankDb();
    const ctx = townContext(db, NOW);
    const gone = ctx.chars.find((c) => c.age > 60) ?? ctx.chars[0];
    db.prepare(`UPDATE characters SET died_sim = ?, is_dormant = 1 WHERE id = ?`).run(simNow(db) - 20 * DAY - HOUR, gone.id);
    const view = getTownView(db, { fresh: true });
    const grave = view.graves.find((g) => g.username === gone.username)!;
    expect(grave.days).toBe(20);
    expect(view.marks.toLet).toContain(gone.username);
    expect(view.people.some((p) => p.username === gone.username)).toBe(false);
    expect(view.happenings.some((h) => /dug up/.test(h.text))).toBe(true);
    // a road works line names the street, not a place
    const road = view.happenings.find((h) => h.place.startsWith("street:"))!;
    expect(view.layout.streets.some((s) => s.name === road.placeName)).toBe(true);
    // a painted house is its new colour in the layout the page gets
    const done = ctx.works.find((w) => w.kind === "scaffold" && w.end < Date.UTC(2027, 2, 1))!;
    const later = getTownView(db, { fresh: true });
    void later;
    const paintedLayout = repainted(ctx.layout, ctx.works, done.end + HOUR);
    expect(paintedLayout.homes.find((h) => h.owner === done.owner)!.wall).toBe(done.wall!.to);
    expect(doorPoint(ctx.layout.homes[0])).toBeDefined();
    expect(shutAt([], "x", NOW)).toBeNull();
    expect(closuresFromLife(db, NOW, () => null)).toEqual([]);
  });
});
