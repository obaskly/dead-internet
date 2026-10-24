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
import { buildLayout } from "@/server/town/layout";
import { getTownView, townPeople } from "@/server/town/state";
import * as townApi from "@/app/api/town/route";
import { idOf } from "./helpers";

const owners = () => listAiCharacters(getDb(), { includeDormant: true }).map((c) => ({ seq: c.seq, username: c.username, location: c.location }));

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
  });

  it("does not move anyone's house when a newcomer arrives", () => {
    const before = buildLayout(owners());
    const next = Math.max(...owners().map((o) => o.seq)) + 1;
    const after = buildLayout([...owners(), { seq: next, username: "newcomer_nina", location: "Old Town" }]);
    for (const h of before.homes) expect(after.homes.find((x) => x.owner === h.owner), h.owner).toEqual(h);
    for (const p of before.places) expect(after.places.find((x) => x.id === p.id), p.id).toEqual(p);
  });

  it("keeps houses and places apart", () => {
    const l = buildLayout(owners());
    const all = [...l.homes.map((h) => ({ id: h.owner, x: h.x, z: h.z })), ...l.places.filter((p) => p.shape !== "pier" && p.shape !== "beach").map((p) => ({ id: p.id, x: p.x, z: p.z }))];
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++) expect(Math.hypot(all[i].x - all[j].x, all[i].z - all[j].z), `${all[i].id} / ${all[j].id}`).toBeGreaterThan(4);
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

  it("gives each person exactly the public fields", () => {
    const [p] = townPeople(getDb()).people;
    expect(Object.keys(p).sort()).toEqual(["at", "bubble", "district", "doing", "label", "look", "name", "occupation", "seed", "username", "x", "z"]);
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
    expect(Object.keys(full).sort()).toEqual(["layout", "now", "people"]);
    const part = await (await get("?part=people")).json();
    expect(Object.keys(part).sort()).toEqual(["now", "people"]);
    expect(part.people).toHaveLength(full.people.length);
  });

  it("is the same view the page renders", () => {
    expect(getTownView(getDb(), { fresh: true }).layout.homes).toHaveLength(owners().length);
  });
});
