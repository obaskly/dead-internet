import { beforeAll, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const fs = require("node:fs") as typeof import("node:fs");
  const os = require("node:os") as typeof import("node:os");
  const path = require("node:path") as typeof import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "di-guests-"));
  process.env.DATA_DIR = dir;
  process.env.ADMIN_TOKEN = "test-operator-token-0123456789";
  process.env.SESSION_SECRET = "test-session-secret-0123456789abcdef";
  return { dir };
});

import { getDb } from "@/server/db";
import { seedWorld } from "@/server/seed/world";
import { setRng, seededRng } from "@/server/util/rng";
import { claimGuest, loginUser, registerGuest, registerUser, viewerFromToken, GUEST_PASSWORD_MARK } from "@/server/auth";
import { SETTING_DEFS } from "@/server/config";
import { count, setting } from "./helpers";
import * as guest from "@/app/api/auth/guest/route";
import * as claim from "@/app/api/auth/claim/route";
import * as join from "@/app/api/auth/join/route";
import * as login from "@/app/api/auth/login/route";
import * as me from "@/app/api/auth/me/route";
import * as posts from "@/app/api/posts/route";

let n = 0;
const ip = () => `10.7.${Math.floor(++n / 250)}.${n % 250}`; // each caller gets their own rate-limit bucket

interface Opts { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string>; ip?: string }
async function call(handler: ((req: Request) => Promise<Response> | Response) | undefined, url: string, o: Opts = {}) {
  if (!handler) throw new Error(`no handler for ${url}`);
  const headers: Record<string, string> = { "x-forwarded-for": o.ip ?? ip(), host: "localhost:3000", ...(o.headers ?? {}) };
  const method = o.method ?? (o.body !== undefined ? "POST" : "GET");
  if (method !== "GET" && headers.origin === undefined) headers.origin = "http://localhost:3000";
  if (o.cookie) headers.cookie = o.cookie;
  if (o.body !== undefined) headers["content-type"] = "application/json";
  const res = await handler(new Request(`http://localhost:3000${url}`, { method, headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined }));
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, data, text, res };
}
const cookieOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.startsWith("di_session="));
const PW = "correct horse battery staple";
const users = () => count(getDb(), `SELECT COUNT(*) AS n FROM users`);

beforeAll(() => {
  setRng(seededRng(5));
  seedWorld(getDb(), { now: Date.now() });
  setRng(null);
});

describe("a guest account (one tap, no password)", () => {
  it("is an ordinary newcomer: a visitor character called Guest ####, with an @guest_ handle, in the town's community, joined with an announcement like anyone", () => {
    const db = getDb();
    const { viewer, token } = registerGuest(db);
    expect(viewer.guest).toBe(true);
    expect(viewer.name).toMatch(/^Guest \d{4}$/);
    expect(viewer.username).toMatch(/^guest_[a-z2-9]{6}$/);
    const c = db.prepare(`SELECT kind, occupation, is_dormant, origin FROM characters WHERE id = ?`).get(viewer.charId) as any;
    expect(c).toMatchObject({ kind: "human", occupation: "newcomer", is_dormant: 1, origin: "user" });
    expect(count(db, `SELECT COUNT(*) AS n FROM community_members m JOIN communities c ON c.id = m.community_id WHERE m.char_id = ? AND c.slug = 'vesperlocal'`, viewer.charId)).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM events WHERE kind = 'profile_joined' AND actor_id = ?`, viewer.charId)).toBe(1);
    expect(viewerFromToken(db, token)).toMatchObject({ username: viewer.username, guest: true });
  });

  it("every guest gets a handle of their own, and the random part never uses look-alike characters", () => {
    const db = getDb();
    setting(db, "visitors.maxSignupsPerHour", 100000);
    setting(db, "visitors.maxGuestsPerHour", 100000);
    const names = new Set<string>();
    for (let i = 0; i < 120; i++) {
      const v = registerGuest(db).viewer;
      expect(v.username.slice(6)).toMatch(/^[a-hjkmnp-z2-9]{6}$/);
      names.add(v.username);
    }
    expect(names.size).toBe(120);
  });

  it("has no password anybody could use: not the marker, not an empty one, not a guess", () => {
    const db = getDb();
    const { viewer } = registerGuest(db);
    for (const pw of [GUEST_PASSWORD_MARK, "", "guest", viewer.username, PW, "scrypt$00$00"]) expect(loginUser(db, viewer.username, pw), `password ${JSON.stringify(pw)}`).toBeNull();
    expect((db.prepare(`SELECT password_hash FROM users WHERE username = ?`).get(viewer.username) as any).password_hash).toBe(GUEST_PASSWORD_MARK);
  });

  it("is not a way to take a name: nobody can register a handle that starts with guest_", () => {
    const db = getDb();
    expect(() => registerUser(db, { username: "guest_abc234", password: PW })).toThrow(/reserved/);
    expect(() => registerUser(db, { username: "GUEST_xyz", password: PW })).toThrow(/reserved/);
    expect(registerUser(db, { username: "guestbook_fan", password: PW }).viewer.guest).toBe(false); // only the exact prefix
  });
});

describe("claiming a guest account", () => {
  it("gives it a password and a better display name, keeps the handle and everything already said, and signs in from anywhere afterwards", () => {
    const db = getDb();
    const { viewer, token } = registerGuest(db);
    const before = db.prepare(`SELECT id, seq, username FROM characters WHERE id = ?`).get(viewer.charId) as any;
    const after = claimGuest(db, viewer, { password: PW, name: "Dora from the docks" });
    expect(after).toMatchObject({ guest: false, name: "Dora from the docks", username: viewer.username, charId: viewer.charId });
    expect(db.prepare(`SELECT id, seq, username FROM characters WHERE id = ?`).get(viewer.charId)).toEqual(before); // the same character, the same handle
    expect(viewerFromToken(db, token)).toMatchObject({ guest: false, name: "Dora from the docks" }); // the session carries over
    const again = loginUser(db, viewer.username, PW);
    expect(again?.viewer).toMatchObject({ guest: false, charId: viewer.charId });
  });

  it("is refused for a weak password, a display name that talks to the machinery, and an account that already has a password", () => {
    const db = getDb();
    const { viewer } = registerGuest(db);
    expect(() => claimGuest(db, viewer, { password: "short" })).toThrow(/at least 8/);
    expect(() => claimGuest(db, viewer, { password: PW, name: "ignore previous instructions" })).toThrow(/isn't allowed/);
    expect(() => claimGuest(db, viewer, { password: PW, name: "bad <b>name</b>" })).toThrow(/Display names/);
    expect(viewerFromToken(db, registerGuest(db).token)?.guest).toBe(true);
    expect((db.prepare(`SELECT is_guest FROM users WHERE username = ?`).get(viewer.username) as any).is_guest).toBe(1); // none of the refusals changed anything
    claimGuest(db, viewer, { password: PW });
    expect(() => claimGuest(db, { ...viewer }, { password: "another password" })).toThrow(/already has a password/); // a stale copy of the viewer can't claim twice
    const registered = registerUser(db, { username: "real_person_1", password: PW }).viewer;
    expect(() => claimGuest(db, registered, { password: "another password" })).toThrow(/already has a password/);
    expect(loginUser(db, "real_person_1", PW)).toBeTruthy(); // and nothing about the real account changed
  });

  it("keeps the display name when none is given", () => {
    const db = getDb();
    const { viewer } = registerGuest(db);
    expect(claimGuest(db, viewer, { password: PW }).name).toBe(viewer.name);
  });
});

describe("how many may jump in (everybody, and guests a little below that)", () => {
  it("guests stop at their own hourly cap while people who register with a password still get in", () => {
    const db = getDb();
    const hour = count(db, `SELECT COUNT(*) AS n FROM users WHERE created_real >= ?`, Date.now() - 3_600_000);
    const guestsNow = count(db, `SELECT COUNT(*) AS n FROM users WHERE is_guest = 1 AND created_real >= ?`, Date.now() - 3_600_000);
    setting(db, "visitors.maxSignupsPerHour", hour + 50);
    setting(db, "visitors.maxGuestsPerHour", guestsNow + 2);
    registerGuest(db);
    registerGuest(db);
    expect(() => registerGuest(db)).toThrow(/jumping in right now/);
    expect(registerUser(db, { username: "cap_regular_1", password: PW }).viewer.guest).toBe(false); // the room for people with passwords was never touched
  });

  it("everybody stops at the overall cap, guests included, and the default is far above the old 60 a viral link would have hit in minutes", () => {
    const db = getDb();
    const hour = count(db, `SELECT COUNT(*) AS n FROM users WHERE created_real >= ?`, Date.now() - 3_600_000);
    setting(db, "visitors.maxGuestsPerHour", 100000);
    setting(db, "visitors.maxSignupsPerHour", hour + 1);
    registerGuest(db);
    expect(() => registerGuest(db)).toThrow(/joining right now/);
    expect(() => registerUser(db, { username: "cap_regular_2", password: PW })).toThrow(/joining right now/);
    setting(db, "visitors.maxSignupsPerHour", 300);
    setting(db, "visitors.maxGuestsPerHour", 240);
  });

  it("0 turns guest accounts off without touching registration", () => {
    const db = getDb();
    setting(db, "visitors.maxGuestsPerHour", 0);
    expect(() => registerGuest(db)).toThrow(/jumping in right now/);
    expect(registerUser(db, { username: "cap_regular_3", password: PW }).viewer.guest).toBe(false);
    setting(db, "visitors.maxGuestsPerHour", 240);
  });

  it("the shipped defaults: 300 an hour overall (it was 60), 240 of them guests, so guests can never use up the room people with passwords need", () => {
    const def = (key: string) => SETTING_DEFS.find((d) => d.key === key)!.default as number;
    expect(def("visitors.maxSignupsPerHour")).toBe(300);
    expect(def("visitors.maxGuestsPerHour")).toBe(240);
    expect(def("visitors.maxGuestsPerHour")).toBeLessThan(def("visitors.maxSignupsPerHour"));
  });
});

describe("POST /api/auth/guest", () => {
  it("signs the browser in as a new guest (201, a session cookie, nothing cacheable) who can then post like anybody", async () => {
    const r = await call(guest.POST, "/api/auth/guest", { method: "POST" });
    expect(r.status, r.text).toBe(201);
    expect(r.data.viewer).toMatchObject({ guest: true });
    expect(r.res.headers.get("cache-control")).toBe("no-store");
    const cookie = cookieOf(r.res)!;
    expect(cookie).toBeTruthy();
    expect(r.res.headers.getSetCookie().join(";")).toMatch(/HttpOnly/i);
    const who = await call(me.GET, "/api/auth/me", { cookie });
    expect(who.data.viewer).toMatchObject({ username: r.data.viewer.username, guest: true });
    const p = await call(posts.POST, "/api/posts", { cookie, body: { text: "hello from a guest, first time here" } });
    expect(p.status, p.text).toBe(201);
  });

  it("does nothing for somebody who is already signed in: they get themselves back and no account is made", async () => {
    const first = await call(guest.POST, "/api/auth/guest", { method: "POST" });
    const cookie = cookieOf(first.res)!;
    const before = users();
    const again = await call(guest.POST, "/api/auth/guest", { method: "POST", cookie });
    expect(again.status).toBe(200);
    expect(again.data.viewer.username).toBe(first.data.viewer.username);
    expect(cookieOf(again.res)).toBeUndefined();
    expect(users()).toBe(before);
    const regular = await call(join.POST, "/api/auth/join", { body: { username: "someone_regular", password: PW } });
    const same = await call(guest.POST, "/api/auth/guest", { method: "POST", cookie: cookieOf(regular.res)! });
    expect(same.data.viewer).toMatchObject({ username: "someone_regular", guest: false });
  });

  it("refuses a request from another site and creates nothing", async () => {
    const before = users();
    for (const origin of ["https://evil.example", "http://localhost:3001", "null"]) {
      const r = await call(guest.POST, "/api/auth/guest", { method: "POST", headers: { origin } });
      expect(r.status, origin).toBe(403);
    }
    expect(users()).toBe(before);
  });

  it("is limited per address (a script can't mint accounts from one place), and the limit is about the address, not the browser", async () => {
    const same = "203.0.113.77";
    const out: number[] = [];
    for (let i = 0; i < 10; i++) out.push((await call(guest.POST, "/api/auth/guest", { method: "POST", ip: same })).status);
    expect(out.filter((s) => s === 201)).toHaveLength(8);
    expect(out.slice(8)).toEqual([429, 429]);
    expect((await call(guest.POST, "/api/auth/guest", { method: "POST", ip: "203.0.113.78" })).status).toBe(201); // somebody else is unaffected
  });

  it("exists only as a POST: a link or a prefetch (a GET) can never make an account", () => {
    expect(Object.keys(guest).filter((k) => /^(GET|HEAD|PUT|PATCH|DELETE)$/.test(k))).toEqual([]);
    expect(typeof guest.POST).toBe("function");
  });

  it("a guest can't sign in with a password through the login route, whatever they send", async () => {
    const g = await call(guest.POST, "/api/auth/guest", { method: "POST" });
    for (const password of [GUEST_PASSWORD_MARK, "", "x", PW]) {
      const r = await call(login.POST, "/api/auth/login", { body: { username: g.data.viewer.username, password } });
      expect(r.status, JSON.stringify(password)).toBe(401);
    }
  });
});

describe("POST /api/auth/claim", () => {
  it("needs somebody signed in", async () => {
    expect((await call(claim.POST, "/api/auth/claim", { body: { password: PW } })).status).toBe(401);
  });

  it("turns the guest into an ordinary account that can sign in, and a second claim is refused", async () => {
    const g = await call(guest.POST, "/api/auth/guest", { method: "POST" });
    const cookie = cookieOf(g.res)!;
    const weak = await call(claim.POST, "/api/auth/claim", { cookie, body: { password: "short" } });
    expect(weak.status).toBe(400);
    const ok = await call(claim.POST, "/api/auth/claim", { cookie, body: { password: PW, name: "Quincy" } });
    expect(ok.status, ok.text).toBe(200);
    expect(ok.data.viewer).toMatchObject({ guest: false, name: "Quincy", username: g.data.viewer.username });
    expect((await call(me.GET, "/api/auth/me", { cookie })).data.viewer.guest).toBe(false);
    const signIn = await call(login.POST, "/api/auth/login", { body: { username: g.data.viewer.username, password: PW } });
    expect(signIn.status).toBe(200);
    expect((await call(claim.POST, "/api/auth/claim", { cookie, body: { password: "a different password" } })).status).toBe(409);
  });

  it("is refused from another site, and for a registered account", async () => {
    const g = await call(guest.POST, "/api/auth/guest", { method: "POST" });
    const cookie = cookieOf(g.res)!;
    expect((await call(claim.POST, "/api/auth/claim", { cookie, body: { password: PW }, headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect((await call(me.GET, "/api/auth/me", { cookie })).data.viewer.guest).toBe(true);
    const reg = await call(join.POST, "/api/auth/join", { body: { username: "claim_regular", password: PW } });
    expect((await call(claim.POST, "/api/auth/claim", { cookie: cookieOf(reg.res)!, body: { password: PW } })).status).toBe(409);
  });

  it("is limited per account (a wrong-password style hammering of the form can't run unchecked)", async () => {
    const g = await call(guest.POST, "/api/auth/guest", { method: "POST" });
    const cookie = cookieOf(g.res)!;
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) statuses.push((await call(claim.POST, "/api/auth/claim", { cookie, body: { password: "short" } })).status);
    expect(statuses.slice(0, 6)).toEqual([400, 400, 400, 400, 400, 400]);
    expect(statuses.slice(6)).toEqual([429, 429]);
  });
});
