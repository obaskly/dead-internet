import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  const fs = require("node:fs") as typeof import("node:fs");
  const os = require("node:os") as typeof import("node:os");
  const path = require("node:path") as typeof import("node:path");
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "di-viral-"));
  process.env.ADMIN_TOKEN = "test-operator-token-0123456789";
  process.env.SESSION_SECRET = "test-session-secret-0123456789abcdef";
});

import { getDb } from "@/server/db";
import { seedWorld } from "@/server/seed/world";
import { setRng, seededRng } from "@/server/util/rng";
import { getSpotterList } from "@/server/world/spotter";
import { createPost } from "@/server/world/social";
import { idOf } from "./helpers";
import * as join from "@/app/api/auth/join/route";
import * as rumours from "@/app/api/rumours/route";
import * as posts from "@/app/api/posts/route";
import RootImage from "@/app/opengraph-image";
import PostImage from "@/app/p/[id]/opengraph-image";
import VsImage from "@/app/u/[username]/vs/[other]/opengraph-image";
import RumourImage from "@/app/rumours/[id]/opengraph-image";
import ReportImage from "@/app/report/opengraph-image";
import ReportMonthImage from "@/app/report/[month]/opengraph-image";
import SpotterImage from "@/app/spotter/opengraph-image";

let n = 0;
const ip = () => `10.7.${Math.floor(++n / 250)}.${n % 250}`;
const PW = "correct horse battery staple";

async function call(handler: (req: Request) => Promise<Response> | Response, url: string, o: { body?: unknown; cookie?: string; origin?: string | null; ip?: string } = {}) {
  const headers: Record<string, string> = { "x-forwarded-for": o.ip ?? ip(), host: "localhost:3000", "content-type": "application/json" };
  if (o.origin !== null) headers.origin = o.origin ?? "http://localhost:3000";
  if (o.cookie) headers.cookie = o.cookie;
  const res = await handler(new Request(`http://localhost:3000${url}`, { method: "POST", headers, body: JSON.stringify(o.body ?? {}) }));
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, data, text, res };
}
async function signUp(username: string) {
  const r = await call(join.POST, "/api/auth/join", { body: { username, password: PW, name: username } });
  expect(r.status, r.text).toBe(201);
  return { cookie: r.res.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("di_session="))!, charId: r.data.viewer.charId as string };
}

beforeAll(() => {
  setRng(seededRng(5));
  seedWorld(getDb(), { now: Date.now(), prehistory: true });
  setRng(null);
});

describe("POST /api/rumours", () => {
  it("needs a signed-in visitor and this site's own origin", async () => {
    const text = "The harbour cafe is quietly closing at the end of the month";
    expect((await call(rumours.POST, "/api/rumours", { body: { text } })).status).toBe(401);
    const { cookie } = await signUp("rumour_rita");
    expect((await call(rumours.POST, "/api/rumours", { body: { text }, cookie, origin: "http://evil.example" })).status).toBe(403);
    const ok = await call(rumours.POST, "/api/rumours", { body: { text }, cookie });
    expect(ok.status, ok.text).toBe(201);
    expect(ok.data).toMatchObject({ whisperedTo: "leila_h", id: expect.stringMatching(/^clm_/), conversationId: expect.stringMatching(/^cnv_/) });
    expect(ok.text).not.toMatch(/ground|false|made this up|belief/i);
    expect(ok.res.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses what can't be a rumour, with a reason a person can act on", async () => {
    const { cookie } = await signUp("rumour_ravi");
    for (const [text, why] of [
      ["short", /at least/],
      ["Leila is secretly a robot and the whole town is a simulation", /Port Vesper/],
      ["@someone_real is stealing from the bakery every single week", /@handles/],
      ["Everything is explained at https://example.com/truth right now", /links/i],
    ] as const) {
      const r = await call(rumours.POST, "/api/rumours", { body: { text }, cookie });
      expect(r.status, text).toBe(422);
      expect(r.data.error).toMatch(why);
    }
    expect((await call(rumours.POST, "/api/rumours", { body: { text: "" }, cookie })).status).toBe(400);
    expect((await call(rumours.POST, "/api/rumours", { body: { nope: 1 }, cookie })).status).toBe(400);
  });

  it("allows three a day per person", async () => {
    const { cookie } = await signUp("rumour_rosa");
    const texts = ["The ferry now skips the lighthouse on Tuesdays", "Someone is paying the pigeons to avoid the square", "The library is hiding a room nobody has seen"];
    for (const text of texts) expect((await call(rumours.POST, "/api/rumours", { body: { text }, cookie })).status).toBe(201);
    const fourth = await call(rumours.POST, "/api/rumours", { body: { text: "The mayor owns every single traffic cone in town" }, cookie });
    expect(fourth.status).toBe(422);
    expect(fourth.data.error).toMatch(/3 rumours a day/);
  });
});

describe("a visitor's first post can get the bot spotter's attention", () => {
  it("posting to town square works as before, with the spotter nudge behind it", async () => {
    const { cookie } = await signUp("first_timer");
    const r = await call(posts.POST, "/api/posts", { body: { text: "hello Port Vesper, I am new here and I like boats" }, cookie });
    expect(r.status, r.text).toBe(201);
    expect(r.data.post.text).toMatch(/new here/);
  });
  it("the list is empty until he rules, then shows the ruling", () => {
    const db = getDb();
    const before = getSpotterList(db).stats.rulings;
    const target = db.prepare(`SELECT id FROM posts WHERE author_id = (SELECT id FROM characters WHERE username = 'first_timer') LIMIT 1`).pluck().get() as string;
    createPost(db, { authorId: idOf(db, "welder_gus"), text: "VERDICT: BOT. Boats? Nobody likes boats that much.", parentId: target, source: "agent" });
    const l = getSpotterList(db);
    expect(l.stats.rulings).toBe(before + 1);
    expect(l.suspects.find((e) => e.subject.username === "first_timer")).toMatchObject({ verdict: "bot", subject: { isHuman: true } });
  });
});

describe("the share images", () => {
  const isPng = async (res: Response) => {
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toMatch(/public/);
    const b = new Uint8Array(await res.arrayBuffer());
    expect([...b.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    return b;
  };
  const db = () => getDb();
  const threadId = () => db().prepare(`SELECT id FROM posts WHERE parent_id IS NULL ORDER BY reply_count DESC LIMIT 1`).pluck().get() as string;

  it("every page type has one, and an unknown one falls back to the site card instead of failing", async () => {
    await isPng(await RootImage());
    await isPng(await PostImage({ params: Promise.resolve({ id: threadId() }) }));
    await isPng(await PostImage({ params: Promise.resolve({ id: "pst_does_not_exist" }) }));
    await isPng(await VsImage({ params: Promise.resolve({ username: "daxattack", other: "roz_codes" }) }));
    await isPng(await VsImage({ params: Promise.resolve({ username: "daxattack", other: "nobody_at_all" }) }));
    const claim = db().prepare(`SELECT id FROM claims LIMIT 1`).pluck().get() as string;
    await isPng(await RumourImage({ params: Promise.resolve({ id: claim }) }));
    await isPng(await RumourImage({ params: Promise.resolve({ id: "clm_nope" }) }));
    await isPng(await ReportImage());
    await isPng(await ReportMonthImage({ params: Promise.resolve({ month: "2026-10" }) }));
    await isPng(await ReportMonthImage({ params: Promise.resolve({ month: "not-a-month" }) }));
    await isPng(await SpotterImage());
  });

  it("different threads get different pictures", async () => {
    const ids = db().prepare(`SELECT id FROM posts WHERE parent_id IS NULL ORDER BY reply_count DESC LIMIT 2`).pluck().all() as string[];
    const [a, b] = await Promise.all(ids.map(async (id) => isPng(await PostImage({ params: Promise.resolve({ id }) }))));
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
  });
});
