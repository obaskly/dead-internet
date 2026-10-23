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
import { setSetting } from "@/server/settings";
import { createPost } from "@/server/world/social";
import { idOf } from "./helpers";
import * as join from "@/app/api/auth/join/route";
import * as me from "@/app/api/auth/me/route";
import * as rumours from "@/app/api/rumours/route";
import * as posts from "@/app/api/posts/route";
import * as messagesApi from "@/app/api/messages/route";
import { generateMetadata as threadMeta } from "@/app/p/[id]/page";
import { generateMetadata as rumourMeta } from "@/app/rumours/[id]/page";
import { generateMetadata as vsMeta } from "@/app/u/[username]/vs/[other]/page";
import { generateMetadata as spotterMeta } from "@/app/spotter/page";
import { generateMetadata as reportMeta } from "@/app/report/page";
import { generateMetadata as reportMonthMeta } from "@/app/report/[month]/page";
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
    expect(Object.keys(ok.data).sort()).toEqual(["anonymous", "conversationId", "id", "whisperedTo"]); // exactly this, nothing about the claim's hidden truth or anyone's beliefs
    expect(ok.text).not.toMatch(/ground|made this up|belief/i);
    expect(ok.res.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses what can't be a rumour, with a reason a person can act on", async () => {
    const { cookie } = await signUp("rumour_ravi");
    for (const [text, why] of [
      ["short", /at least/],
      ["Leila is secretly a robot and the whole town is a simulation", /Port Vesper/],
      ["@someone_real is stealing from the bakery every single week", /nobody in Port Vesper called @someone_real/],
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

async function getJson(handler: (req: Request) => Promise<Response> | Response, url: string, cookie: string) {
  const res = await handler(new Request(`http://localhost:3000${url}`, { headers: { "x-forwarded-for": ip(), host: "localhost:3000", cookie } }));
  return { status: res.status, data: await res.json() };
}

describe("POST /api/rumours: about residents, and anonymously", () => {
  it("a rumour can be about a resident: the example that used to be refused is planted exactly as written", async () => {
    const { cookie } = await signUp("rumour_about_ada");
    const r = await call(rumours.POST, "/api/rumours", { body: { text: "@leila_h doesnt keep secrets" }, cookie });
    expect(r.status, r.text).toBe(201);
    expect(r.data).toMatchObject({ anonymous: false, id: expect.stringMatching(/^clm_/) });
    expect(r.data.whisperedTo).not.toBe("leila_h"); // a rumour about the gossip is told to somebody else
    const stored = getDb().prepare(`SELECT text FROM claims WHERE id = ?`).pluck().get(r.data.id);
    expect(stored).toBe("@leila_h doesnt keep secrets");
  });
  it("still refuses to name a visitor, or anybody who isn't there, with a reason that says what to do", async () => {
    const { cookie } = await signUp("rumour_about_bea");
    await signUp("named_visitor");
    const v = await call(rumours.POST, "/api/rumours", { body: { text: "@named_visitor hides biscuits in the old lighthouse" }, cookie });
    expect(v.status).toBe(422);
    expect(v.data.error).toMatch(/not about visitors/);
    const n = await call(rumours.POST, "/api/rumours", { body: { text: "@ghost_of_vesper hides biscuits in the old lighthouse" }, cookie });
    expect(n.status).toBe(422);
    expect(n.data.error).toMatch(/nobody in Port Vesper called @ghost_of_vesper/);
  });
  it("anonymous: true plants it with no private conversation, and the planter's inbox stays empty", async () => {
    const { cookie } = await signUp("rumour_anna");
    const r = await call(rumours.POST, "/api/rumours", { body: { text: "The pier clock is seven minutes fast on purpose", anonymous: true }, cookie });
    expect(r.status, r.text).toBe(201);
    expect(r.data).toMatchObject({ anonymous: true, conversationId: null });
    const inbox = await getJson(messagesApi.GET, "/api/messages", cookie);
    expect(inbox.data.conversations).toEqual([]);
    const seed = getDb().prepare(`SELECT anonymous FROM rumour_seeds WHERE claim_id = ?`).get(r.data.id);
    expect(seed).toEqual({ anonymous: 1 });
  });
  it("without the flag, or with false, it's in the planter's name, with a conversation with the ear", async () => {
    const { cookie } = await signUp("rumour_noel");
    const a = await call(rumours.POST, "/api/rumours", { body: { text: "The library hides a room nobody has ever seen" }, cookie });
    const b = await call(rumours.POST, "/api/rumours", { body: { text: "The bakery uses the same dough every single day", anonymous: false }, cookie });
    for (const r of [a, b]) {
      expect(r.status, r.text).toBe(201);
      expect(r.data).toMatchObject({ anonymous: false, conversationId: expect.stringMatching(/^cnv_/) });
    }
  });
  it.each([["the string 'true'", "true"], ["the string 'yes'", "yes"], ["the number 1", 1], ["null", null], ["an object", {}], ["an array", [true]]])("a non-boolean flag is refused (%s), never guessed at: a wrong guess would name someone who wanted to hide", async (_n, anonymous) => {
    const { cookie } = await signUp(`rumour_flag_${n++}`);
    const r = await call(rumours.POST, "/api/rumours", { body: { text: "The ferry captain feeds the gulls cheese on toast", anonymous }, cookie });
    expect(r.status).toBe(400);
    expect(r.data.error).toMatch(/anonymous/);
    expect(getDb().prepare(`SELECT COUNT(*) FROM rumour_seeds WHERE planter_id = ?`).pluck().get((await getJson(me.GET, "/api/auth/me", cookie)).data.viewer.charId)).toBe(0);
  });
  it("extra fields are ignored: nobody can plant as someone else, or choose the ear", async () => {
    const victim = await signUp("rumour_victim");
    const { cookie, charId } = await signUp("rumour_sneak");
    const r = await call(rumours.POST, "/api/rumours", { body: { text: "The old mill hums at night when nobody is there", planterId: victim.charId, planter_id: victim.charId, whisperTo: "minacho", anonymous: false }, cookie });
    expect(r.status, r.text).toBe(201);
    const seed = getDb().prepare(`SELECT planter_id, whisper_to_id FROM rumour_seeds WHERE claim_id = ?`).get(r.data.id) as { planter_id: string; whisper_to_id: string };
    expect(seed.planter_id).toBe(charId);
    expect(seed.whisper_to_id).toBe(idOf(getDb(), "leila_h"));
  });
  it("anonymous attempts count against the same limits (an anonymous planter can't plant without end)", async () => {
    const { cookie } = await signUp("rumour_limit");
    const texts = ["Somebody keeps leaving a single glove on the harbour wall", "The tide tables are written in pencil for a reason", "A very small man runs the whole of the ferry office"];
    for (const text of texts) expect((await call(rumours.POST, "/api/rumours", { body: { text, anonymous: true }, cookie })).status).toBe(201);
    const fourth = await call(rumours.POST, "/api/rumours", { body: { text: "The chip shop owner has been a lighthouse keeper before", anonymous: true }, cookie });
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
  it("tagging him in a post wakes him past his daily budget (his answer is the whole point of tagging him)", async () => {
    const db = getDb();
    const gus = idOf(db, "welder_gus");
    db.prepare(`DELETE FROM jobs WHERE char_id = ?`).run(gus);
    setSetting(db, "agents.turnsPerSimDay", 1);
    for (let i = 0; i < 12; i++) db.prepare(`INSERT INTO agent_actions (id, char_id, action, status, sim_time, created_real) VALUES (?,?,?,?,?,?)`).run(`act_api${i}`, gus, "post", "executed", Date.now(), Date.now());
    const { cookie } = await signUp("challenger_cleo");
    const r = await call(posts.POST, "/api/posts", { body: { text: "@welder_gus I am a real person and my knee hurts when it rains" }, cookie });
    expect(r.status, r.text).toBe(201);
    const job = db.prepare(`SELECT priority, reason FROM jobs WHERE char_id = ? AND kind = 'agent_turn' AND status = 'queued'`).get(gus) as { priority: number; reason: string } | undefined;
    expect(job?.priority).toBeGreaterThanOrEqual(70);
    expect(job?.reason).toBe("a visitor has put their case to you");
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

describe("every shared link names the site", () => {
  it("the link-preview site name is DEAD WORLD on every kind of page that sets its own tags", async () => {
    const db = getDb();
    const threadId = db.prepare(`SELECT id FROM posts WHERE parent_id IS NULL ORDER BY reply_count DESC LIMIT 1`).pluck().get() as string;
    const claim = db.prepare(`SELECT id FROM claims LIMIT 1`).pluck().get() as string;
    const metas: [string, any][] = [
      ["a thread", await threadMeta({ params: Promise.resolve({ id: threadId }) })],
      ["a rumour", await rumourMeta({ params: Promise.resolve({ id: claim }) })],
      ["a rivalry", await vsMeta({ params: Promise.resolve({ username: "daxattack", other: "roz_codes" }) })],
      ["the bot list", await spotterMeta()],
      ["the report", await reportMeta()],
      ["a month's report", await reportMonthMeta({ params: Promise.resolve({ month: new Date().toISOString().slice(0, 7) }) })],
    ];
    for (const [what, m] of metas) {
      expect(m.openGraph, what).toBeTruthy();
      expect(m.openGraph.siteName, what).toBe("DEAD WORLD");
      expect(JSON.stringify(m), what).not.toMatch(/dead[ _-]?internet/i);
    }
  });
});
