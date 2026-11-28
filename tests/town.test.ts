import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  const fs = require("node:fs") as typeof import("node:fs");
  const os = require("node:os") as typeof import("node:os");
  const path = require("node:path") as typeof import("node:path");
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "di-town-"));
  process.env.ADMIN_TOKEN = "test-operator-token-0123456789";
  process.env.SESSION_SECRET = "test-session-secret-0123456789abcdef";
});

import { getDb } from "@/server/db";
import { seedWorld } from "@/server/seed/world";
import { setRng, seededRng } from "@/server/util/rng";
import { createPost } from "@/server/world/social";
import { listAiCharacters } from "@/server/world/characters";
import { buildLayout, townSkeleton, workplaceFor } from "@/server/town/layout";
import { boxesClash, footprint, pointInBox, type Box } from "@/server/town/geometry";
import { PLACE_DEFS } from "@/server/town/plan";
import { getTownView, townPeople } from "@/server/town/state";
import { CROWD } from "@/server/town/causes";
import { findPath, reachable, roadGraph } from "@/lib/townPath";
import { TRUCK, WORLD, type TownLayout } from "@/lib/town";
import * as townApi from "@/app/api/town/route";
import { idOf } from "./helpers";

const owners = () => listAiCharacters(getDb(), { includeDormant: true }).map((c) => ({ seq: c.seq, username: c.username, location: c.location }));

/** The ground every house, lot and building covers. Piers, the beach, the park, the pitch and the market are open ground on purpose. */
const OPEN = new Set(["pier", "beach", "park", "field", "market"]);
function ground(l: TownLayout): { id: string; box: Box }[] {
  return [
    ...l.homes.map((h) => ({ id: `home ${h.owner}`, box: footprint(h.x, h.z, h.rot, h.w, h.d) })),
    ...l.spare.map((h) => ({ id: `lot ${h.id}`, box: footprint(h.x, h.z, h.rot, h.w, h.d) })),
    ...l.places.filter((p) => !OPEN.has(p.shape)).map((p) => ({ id: `place ${p.id}`, box: footprint(p.x, p.z, p.rot, p.w, p.d) })),
  ];
}

/** Many residents, in the order they would arrive, spread over every district. */
const crowd = (n: number) => {
  const where = ["Old Town", "Harbour", "Orlin", "Civic", "Calder", "Marrow", "Brightwater", "Westfield"];
  return Array.from({ length: n }, (_, i) => ({ seq: i + 1, username: `person_${i}`, location: where[i % where.length] }));
};

beforeAll(() => {
  setRng(seededRng(5));
  seedWorld(getDb(), { now: Date.now(), prehistory: false });
  setRng(null);
});

describe("the town layout", () => {
  it("is the same every time, and gives every resident exactly one house", () => {
    const a = buildLayout(owners());
    const b = buildLayout([...owners()].reverse());
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.homes).toHaveLength(owners().length);
    expect(new Set(a.homes.map((h) => h.owner)).size).toBe(owners().length);
    expect(new Set(a.homes.map((h) => `${h.x},${h.z}`)).size).toBe(owners().length);
  });

  it("does not move anyone's house when a newcomer arrives", () => {
    const before = buildLayout(owners());
    const next = Math.max(...owners().map((o) => o.seq)) + 1;
    const after = buildLayout([...owners(), { seq: next, username: "newcomer_nina", location: "Old Town" }]);
    for (const h of before.homes) expect(after.homes.find((x) => x.owner === h.owner), h.owner).toEqual(h);
    for (const p of before.places) expect(after.places.find((x) => x.id === p.id), p.id).toEqual(p);
    expect(after.homes).toHaveLength(before.homes.length + 1);
    // the roads are not touched, a door is added
    expect(after.streets).toEqual(before.streets);
    expect(after.rev).not.toBe(before.rev);
  });

  it("gives a newcomer the next free plot in their district, nearest the heart", () => {
    const l = buildLayout(crowd(8));
    const l2 = buildLayout(crowd(9));
    const added = l2.homes.find((h) => !l.homes.some((x) => x.owner === h.owner))!;
    expect(added.owner).toBe("person_8");
    expect(added.district).toBe("oldtown");
  });

  it("never lets two houses, plots or buildings overlap", () => {
    for (const n of [3, 50, 70]) {
      const all = ground(buildLayout(crowd(n)));
      for (let i = 0; i < all.length; i++)
        for (let j = i + 1; j < all.length; j++) expect(boxesClash(all[i].box, all[j].box, 0), `${n}: ${all[i].id} / ${all[j].id}`).toBe(false);
    }
  });

  it("keeps everything off the roads and inside the walls", () => {
    const l = buildLayout(crowd(60));
    const asphalt: Box[] = [];
    for (const s of l.streets) {
      for (let i = 1; i < s.pts.length; i++) {
        const [x1, z1] = s.pts[i - 1];
        const [x2, z2] = s.pts[i];
        const len = Math.hypot(x2 - x1, z2 - z1);
        if (len > 0.01) asphalt.push({ x: (x1 + x2) / 2, z: (z1 + z2) / 2, ax: (x2 - x1) / len, az: (z2 - z1) / len, h1: len / 2, h2: s.width / 2 });
      }
    }
    for (const g of ground(l)) {
      expect(asphalt.some((a) => boxesClash(g.box, a, 0)), `${g.id} stands on a road`).toBe(false);
      for (const dx of [-1, 1]) for (const dz of [-1, 1]) {
        const x = g.box.x + g.box.ax * g.box.h1 * dx - g.box.az * g.box.h2 * dz;
        const z = g.box.z + g.box.az * g.box.h1 * dx + g.box.ax * g.box.h2 * dz;
        expect(x, g.id).toBeGreaterThan(WORLD.west + 2);
        expect(x, g.id).toBeLessThan(WORLD.east - 2);
        expect(z, g.id).toBeGreaterThan(WORLD.north + 2);
        expect(z, g.id).toBeLessThan(l.shore);
      }
    }
    for (const [x, z] of l.trees) {
      expect(x).toBeGreaterThan(WORLD.west);
      expect(x).toBeLessThan(WORLD.east);
      expect(z).toBeGreaterThan(WORLD.north);
      expect(z).toBeLessThan(l.shore);
    }
    for (const [x, z] of l.nodes) {
      expect(x).toBeGreaterThan(WORLD.west);
      expect(x).toBeLessThan(WORLD.east);
      expect(z).toBeGreaterThan(WORLD.north);
      expect(z).toBeLessThan(l.shore + 8);
    }
  });

  it("puts no tree in a house, a building or a road", () => {
    const l = buildLayout(crowd(50));
    const boxes = ground(l);
    for (const [x, z] of l.trees) for (const g of boxes) expect(pointInBox(g.box, x, z, 0.2), `a tree in ${g.id}`).toBe(false);
  });

  it("has a workplace and a haunt for everyone, and room for far more people than the world has", () => {
    const sk = townSkeleton();
    expect(sk.unplaced).toEqual([]);
    expect(sk.places).toHaveLength(PLACE_DEFS.length);
    expect(sk.cands.length).toBeGreaterThanOrEqual(65);
    const ids = new Set(sk.places.map((p) => p.id));
    for (const id of ["grindhouse", "bakery", "market", "park", "library", "pier", "tacos", "beach", "pitch", "anchor"]) expect(ids.has(id), id).toBe(true);
    for (const job of ["nurse", "software engineer", "retired teacher", "barista", "bus driver", "something nobody has heard of", "tattoo artist", "welder"]) {
      const w = workplaceFor(job);
      if (w) expect(ids.has(w), job).toBe(true);
    }
  });

  it("does not fall over when there are more residents than plots", () => {
    const sk = townSkeleton();
    const l = buildLayout(crowd(sk.cands.length + 12));
    expect(l.homes).toHaveLength(sk.cands.length);
    expect(l.spare).toHaveLength(0);
  });

  it("leaves empty houses, building sites and garden plots for the next arrivals", () => {
    const l = buildLayout(crowd(50));
    expect(l.spare.length).toBeGreaterThanOrEqual(10);
    expect(new Set(l.spare.map((s) => s.use)).size).toBeGreaterThanOrEqual(2);
  });
});

describe("walking in the town", () => {
  it("joins every road, every door and every place into one network", () => {
    for (const n of [4, 50, 70]) {
      const l = buildLayout(crowd(n));
      const g = roadGraph(l.nodes, l.edges);
      expect(reachable(g, 0), `${n} residents: the roads are in pieces`).toBe(l.nodes.length);
      for (const h of l.homes) expect(h.node).toBeGreaterThanOrEqual(0);
      for (const p of l.places) expect(p.node, p.id).toBeGreaterThanOrEqual(0);
    }
  });

  it("finds a way from every front door to every place, and it is never a silly detour", () => {
    const l = buildLayout(crowd(50));
    const g = roadGraph(l.nodes, l.edges);
    for (const h of l.homes) {
      for (const p of l.places) {
        const path = findPath(g, h.node, p.node);
        expect(path.length, `${h.owner} -> ${p.id}`).toBeGreaterThan(0);
        expect(path[0]).toBe(h.node);
        expect(path[path.length - 1]).toBe(p.node);
        let len = 0;
        for (let i = 1; i < path.length; i++) len += Math.hypot(l.nodes[path[i]][0] - l.nodes[path[i - 1]][0], l.nodes[path[i]][1] - l.nodes[path[i - 1]][1]);
        // a block is 28 deep, so a short hop can mean walking round it; a long trip is never more than about twice as far
        const straight = Math.hypot(h.x - p.x, h.z - p.z);
        expect(len, `${h.owner} -> ${p.id}`).toBeLessThan(straight * 2 + 100);
      }
    }
  });

  it("walks the shortest way", () => {
    const g = roadGraph([[0, 0], [10, 0], [10, 10], [0, 10], [5, 5]], [[0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4], [0, 4, 4], [4, 2, 4]]);
    expect(findPath(g, 0, 2)).toEqual([0, 4, 2]);
    expect(findPath(g, 3, 3)).toEqual([3]);
    expect(findPath(g, 0, 99)).toEqual([]);
    const apart = roadGraph([[0, 0], [1, 1]], []);
    expect(findPath(apart, 0, 1)).toEqual([]);
  });
});

describe("where everybody is", () => {
  it("places every resident somewhere with a plain-words label, and never shows a model or a budget", () => {
    const { people } = townPeople(getDb());
    expect(people).toHaveLength(owners().length);
    for (const p of people) {
      expect(Number.isFinite(p.x) && Number.isFinite(p.z), p.username).toBe(true);
      expect(p.label.length).toBeGreaterThan(3);
    }
    expect(JSON.stringify(people)).not.toMatch(/haiku|claude|anthropic|sonnet|opus|budget|bucket|api[_ -]?key/i);
  });

  it("stands everybody in the open: never inside a house or a building, never on the road", () => {
    const view = getTownView(getDb(), { fresh: true });
    const boxes = ground(view.layout).filter((g) => !g.id.startsWith("lot "));
    const g = roadGraph(view.layout.nodes, view.layout.edges);
    for (const p of view.people) {
      expect(p.node, p.username).toBeGreaterThanOrEqual(0);
      expect(p.node, p.username).toBeLessThan(view.layout.nodes.length);
      expect(findPath(g, p.node, 0).length, `${p.username} cannot walk anywhere`).toBeGreaterThan(0);
      if (p.lift > 0) continue; // the cook in the food truck stands in it on purpose (own test below)
      for (const b of boxes) expect(pointInBox(b.box, p.x, p.z, 0.05), `${p.username} (${p.at}) is inside ${b.id}`).toBe(false);
    }
  });

  it("keeps people who are home, at work or asleep INSIDE their building, with the door as their spot, at every hour of a week", () => {
    const db = getDb();
    const view = getTownView(db, { fresh: true });
    const places = new Map(view.layout.places.map((pl) => [pl.id, pl]));
    const homes = new Map(view.layout.homes.map((h) => [h.owner, h]));
    const start = view.now;
    const seen = { home: 0, working: 0, asleep: 0, outEnclosed: 0, outOpen: 0, away: 0 };
    let outside = 0;
    for (let i = 0; i < 7 * 48; i++) {
      const at = start + i * 30 * 60_000;
      const snap = townPeople(db, at);
      const out = new Map<string, number>();
      for (const p of snap.people) if (p.doing === "out") out.set(p.at, (out.get(p.at) ?? 0) + 1);
      const shut = new Set(snap.works.filter((w) => w.place).map((w) => w.place));
      for (const p of snap.people) {
        const place = p.at === "home" ? null : places.get(p.at)!;
        const b = place ?? homes.get(p.username)!;
        const enclosed = !place || ["block", "tower", "hall", "shop"].includes(place.shape);
        if (p.doing === "away") {
          expect(p.indoors, `${p.username} is away`).toBe(false);
          seen.away++;
          continue;
        }
        // the one exception: a customer at a packed place stands outside it, and so does anyone at the door of a shut one
        if (p.doing === "out" && enclosed && !p.indoors) {
          const crowd = CROWD[p.at];
          expect(shut.has(p.at) || (!!crowd?.outside && (out.get(p.at) ?? 0) >= crowd.at), `${p.username} outside ${p.at}`).toBe(true);
          outside++;
          continue;
        }
        expect(p.indoors, `${p.username} ${p.doing} at ${p.at}`).toBe(enclosed);
        expect(p.facing).toBeCloseTo(b.rot, 1);
        if (p.indoors) {
          // the door: on the building's front, a hand's width off the wall
          const dx = p.x - b.x;
          const dz = p.z - b.z;
          const along = dx * Math.sin(b.rot) + dz * Math.cos(b.rot);
          const across = dx * Math.cos(b.rot) - dz * Math.sin(b.rot);
          expect(along, p.username).toBeCloseTo(b.d / 2 + 0.25, 0);
          expect(Math.abs(across), p.username).toBeLessThan(0.2);
        }
        if (p.doing === "home" || p.doing === "asleep") (p.doing === "home" ? seen.home++ : seen.asleep++, expect(p.indoors).toBe(true));
        if (p.doing === "working" && enclosed) seen.working++;
        if (p.doing === "out") enclosed ? seen.outEnclosed++ : seen.outOpen++;
      }
    }
    // the sweep really covered each case (otherwise the checks above prove nothing)
    expect(seen.home).toBeGreaterThan(0);
    expect(seen.asleep).toBeGreaterThan(0);
    expect(seen.working).toBeGreaterThan(0);
    expect(seen.outEnclosed + seen.outOpen).toBeGreaterThan(0);
  });

  it("puts whoever works the food truck INSIDE it, at the hatch on the street side, on the kitchen floor; nobody else is lifted", () => {
    const db = getDb();
    const view = getTownView(db, { fresh: true });
    const truck = view.layout.places.find((pl) => pl.shape === "truck")!;
    expect(truck, "the town has a food truck").toBeTruthy();
    let cooks = 0;
    for (let i = 0; i < 7 * 48; i++) {
      for (const p of townPeople(db, view.now + i * 30 * 60_000).people) {
        if (p.lift === 0) {
          // nobody else is ever inside the truck's body (the truck is 5 x 3 around its middle)
          if (!p.indoors && p.doing !== "away") {
            const dx = p.x - truck.x;
            const dz = p.z - truck.z;
            const lx = dx * Math.cos(truck.rot) - dz * Math.sin(truck.rot);
            const lz = dx * Math.sin(truck.rot) + dz * Math.cos(truck.rot);
            expect(Math.abs(lx) < truck.w / 2 && Math.abs(lz) < truck.d / 2, `${p.username} stands in the truck`).toBe(false);
          }
          continue;
        }
        cooks++;
        expect(p.at).toBe(truck.id);
        expect(p.doing).toBe("working");
        expect(p.indoors).toBe(false);
        expect(p.lift).toBeCloseTo(TRUCK.floor, 5);
        const dx = p.x - truck.x;
        const dz = p.z - truck.z;
        const lx = dx * Math.cos(truck.rot) - dz * Math.sin(truck.rot);
        const lz = dx * Math.sin(truck.rot) + dz * Math.cos(truck.rot);
        expect(lx).toBeCloseTo(TRUCK.hatchX, 1);
        expect(lz).toBeCloseTo(TRUCK.cookZ, 1);
        expect(Math.abs(lz)).toBeLessThan(truck.d / 2 - 0.5); // well inside the walls
      }
    }
    expect(cooks, "somebody cooks in the truck during the week").toBeGreaterThan(0);
  });

  it("keeps the people on the layout they were placed on", () => {
    const view = getTownView(getDb(), { fresh: true });
    expect(view.rev).toBe(view.layout.rev);
    expect(townPeople(getDb()).rev).toBe(view.layout.rev);
  });

  it("gives each person exactly the public fields", () => {
    const [p] = townPeople(getDb()).people;
    expect(Object.keys(p).sort()).toEqual(["at", "bubble", "district", "doing", "facing", "indoors", "label", "lift", "look", "name", "node", "occupation", "ride", "seed", "username", "x", "z"]);
  });

  it("shows a public post over a head, but never one from an anonymous community", () => {
    const db = getDb();
    const awake = townPeople(db).people.filter((p) => p.doing !== "asleep" && p.doing !== "away");
    expect(awake.length).toBeGreaterThan(2);
    const [open, hidden] = awake;
    const anon = db.prepare(`SELECT id FROM communities WHERE is_anonymous = 1 LIMIT 1`).get() as { id: string } | undefined;
    expect(anon, "the seed has an anonymous community").toBeTruthy();
    createPost(db, { authorId: idOf(db, open.username), text: "Public words for the whole square to hear", source: "seed", quiet: true });
    createPost(db, { authorId: idOf(db, hidden.username), text: "A confession nobody should connect to a face", communityId: anon!.id, source: "seed", quiet: true });
    const { people } = townPeople(db);
    expect(people.find((p) => p.username === open.username)?.bubble?.text).toContain("Public words");
    expect(people.find((p) => p.username === hidden.username)?.bubble).toBeNull();
    expect(JSON.stringify(people)).not.toContain("A confession nobody");
  });
});

describe("GET /api/town", () => {
  const get = (q = "") => townApi.GET(new Request(`http://localhost:3000/api/town${q}`, { headers: { host: "localhost:3000" } }));

  it("serves the map and the people, and just the people for a refresh", async () => {
    const full = await (await get()).json();
    expect(Object.keys(full).sort()).toEqual(["companions", "graves", "happenings", "layout", "marks", "now", "people", "rev", "works"]);
    const part = await (await get("?part=people")).json();
    expect(Object.keys(part).sort()).toEqual(["companions", "graves", "happenings", "marks", "now", "people", "rev", "works"]);
    expect(part.happenings).toEqual(full.happenings); // the refresh must carry them, or the list would vanish after the first poll
    expect(part.people).toHaveLength(full.people.length);
    expect(part.rev).toBe(full.layout.rev);
  });

  it("is the same view the page renders", () => {
    expect(getTownView(getDb(), { fresh: true }).layout.homes).toHaveLength(owners().length);
  });

  it("says nothing about how the world is built or run", async () => {
    const text = JSON.stringify(await (await get()).json());
    expect(text).not.toMatch(/haiku|claude|anthropic|sonnet|opus|budget|bucket|snapshot|rate limit|api[_ -]?key|dead[ -]internet/i);
  });
});
