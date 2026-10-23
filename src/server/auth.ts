import fs from "node:fs";
import path from "node:path";
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { DB } from "./db";
import { tx } from "./db";
import { PATHS, STATIC } from "./config";
import { simNow } from "./clock";
import { getSettings } from "./settings";
import { ID } from "./util/ids";
import { cleanText } from "./util/text";
import { looksLikeInjection } from "./agents/integrity";
import { insertCharacter } from "./world/characters";
import { recordEvent } from "./world/events";
import { joinCommunity } from "./world/social";

export const SESSION_COOKIE = "di_session";
export const ADMIN_COOKIE = "di_admin";

export interface Viewer {
  userId: string;
  charId: string;
  username: string;
  name: string;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(pw, salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}
export function verifyPassword(pw: string, stored: string): boolean {
  const [alg, saltHex, hashHex] = stored.split("$");
  if (alg !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(pw, Buffer.from(saltHex, "hex"), expected.length);
  return timingSafeEqual(actual, expected);
}

/** A malformed escape (`a=%`) in ANY cookie on the domain must not take the request down: keep the raw text instead. */
const safeDecode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export function parseCookies(header: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = safeDecode(part.slice(i + 1).trim());
  }
  return out;
}

const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
const DISPLAY_RE = /^[\p{L}\p{N} .'’_-]{1,40}$/u;
const RESERVED = new Set(["admin", "administrator", "root", "system", "support", "moderator", "mod", "staff", "anonymous", "anon", "null", "undefined", "api", "everyone", "here", "me", "you", "bot", "ai", "claude", "anthropic", "openai", "deadinternet", "dead_internet", "operator", "owner", "official"]);

export class AuthError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export function createSession(db: DB, userId: string): string {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  db.prepare(`INSERT INTO sessions (token_hash, user_id, created_real, expires_real) VALUES (?,?,?,?)`).run(sha256(token), userId, now, now + STATIC.sessionDays * 86_400_000);
  return token;
}

export function registerUser(db: DB, input: { username: string; password: string; name?: string; bio?: string }): { viewer: Viewer; token: string } {
  const username = (input.username ?? "").trim().toLowerCase();
  if (!USERNAME_RE.test(username)) throw new AuthError("Username must be 3-20 characters: lowercase letters, numbers, underscore.");
  if ((input.password ?? "").length < 8 || input.password.length > 200) throw new AuthError("Password must be at least 8 characters.");
  if (RESERVED.has(username)) throw new AuthError("That username is reserved.", 409);
  const name = cleanText(input.name || username, 40) || username;
  const bio = cleanText(input.bio ?? "", 160);
  // names and bios are shown to the residents; keep them plain, and refuse text that tries to talk to the machinery
  if (!DISPLAY_RE.test(name)) throw new AuthError("Display names can use letters, numbers, spaces and . ' _ - only.");
  if (looksLikeInjection(name) || looksLikeInjection(bio) || /https?:\/\//i.test(bio)) throw new AuthError("That display name or bio isn't allowed.");
  return tx(db, () => {
    if (db.prepare(`SELECT 1 FROM characters WHERE username = ? COLLATE NOCASE`).get(username)) throw new AuthError("That username is taken.", 409);
    // every visitor becomes a permanent character in a world that never deletes anything, so cap the flood however many addresses it comes from
    const joinedLastHour = (db.prepare(`SELECT COUNT(*) AS n FROM users WHERE created_real >= ?`).get(Date.now() - 3_600_000) as { n: number }).n;
    if (joinedLastHour >= getSettings(db)["visitors.maxSignupsPerHour"]) throw new AuthError("A lot of people are joining right now. Please try again in a little while.", 429);
    const sim = simNow(db);
    const charId = insertCharacter(db, {
      username, name, age: 28, occupation: "newcomer", location: "Port Vesper", kind: "human", bio, personalitySummary: "New here.",
      activityLevel: 0, origin: "user", isDormant: true, interests: [],
    }, sim);
    const userId = ID.user();
    db.prepare(`INSERT INTO users (id, char_id, username, password_hash, created_real) VALUES (?,?,?,?,?)`).run(userId, charId, username, hashPassword(input.password), Date.now());
    const town = db.prepare(`SELECT id FROM communities WHERE slug = 'vesperlocal'`).get() as { id: string } | undefined;
    if (town) joinCommunity(db, charId, town.id, sim, true);
    recordEvent(db, { kind: "profile_joined", actorId: charId, summary: `@${username} joined the network`, simTime: sim });
    return { viewer: { userId, charId, username, name }, token: createSession(db, userId) };
  });
}

export function loginUser(db: DB, username: string, password: string): { viewer: Viewer; token: string } | null {
  const u = db.prepare(`SELECT u.id, u.char_id, u.username, u.password_hash, c.name FROM users u JOIN characters c ON c.id = u.char_id WHERE u.username = ? COLLATE NOCASE`).get((username ?? "").trim()) as
    | { id: string; char_id: string; username: string; password_hash: string; name: string }
    | undefined;
  // constant-ish work whether or not the user exists
  const ok = verifyPassword(password ?? "", u?.password_hash ?? "scrypt$00$00");
  if (!u || !ok) return null;
  return { viewer: { userId: u.id, charId: u.char_id, username: u.username, name: u.name }, token: createSession(db, u.id) };
}

export function viewerFromToken(db: DB, token: string | undefined): Viewer | null {
  if (!token) return null;
  const r = db
    .prepare(
      `SELECT u.id, u.char_id, u.username, c.name FROM sessions s JOIN users u ON u.id = s.user_id JOIN characters c ON c.id = u.char_id WHERE s.token_hash = ? AND s.expires_real > ?`
    )
    .get(sha256(token), Date.now()) as { id: string; char_id: string; username: string; name: string } | undefined;
  return r ? { userId: r.id, charId: r.char_id, username: r.username, name: r.name } : null;
}

export function destroySession(db: DB, token: string | undefined): void {
  if (token) db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(sha256(token));
}

export function viewerFromCookieHeader(db: DB, header: string | null | undefined): Viewer | null {
  return viewerFromToken(db, parseCookies(header)[SESSION_COOKIE]);
}

// ---------------------------------------------------------------------------------------------
// Admin: a single bearer-style token, from ADMIN_TOKEN or auto-generated into data/admin_token.
// ---------------------------------------------------------------------------------------------

function readOrCreate(file: string, make: () => string): string {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    /* create below */
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const value = make();
  try {
    fs.writeFileSync(file, value, { flag: "wx", mode: 0o600 });
    return value;
  } catch {
    return fs.readFileSync(file, "utf8").trim(); // lost the race; use the winner's
  }
}

export function adminToken(): string {
  return process.env.ADMIN_TOKEN?.trim() || readOrCreate(path.join(PATHS.dataDir, "admin_token"), () => randomBytes(24).toString("base64url"));
}
function sessionSecret(): string {
  return process.env.SESSION_SECRET?.trim() || readOrCreate(path.join(PATHS.dataDir, "session_secret"), () => randomBytes(32).toString("base64url"));
}

export function checkAdminToken(input: string): boolean {
  const a = Buffer.from(sha256(input ?? ""));
  const b = Buffer.from(sha256(adminToken()));
  return timingSafeEqual(a, b);
}
export function issueAdminCookie(): string {
  const exp = Date.now() + 12 * 3_600_000;
  const sig = createHmac("sha256", sessionSecret()).update(`admin.${exp}`).digest("hex");
  return `${exp}.${sig}`;
}
export function isAdminCookie(value: string | undefined): boolean {
  if (!value) return false;
  const [exp, sig] = value.split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const expected = createHmac("sha256", sessionSecret()).update(`admin.${exp}`).digest("hex");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function isAdminRequest(cookieHeader: string | null | undefined): boolean {
  return isAdminCookie(parseCookies(cookieHeader)[ADMIN_COOKIE]);
}
