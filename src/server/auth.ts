import path from "node:path";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { ADMIN_COOKIE, adminToken, isAdminCookie, issueAdminCookie, revokeOperatorSessions } from "./operatorCookie";
export { ADMIN_COOKIE, adminToken, isAdminCookie, issueAdminCookie, revokeOperatorSessions };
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

export interface Viewer {
  userId: string;
  charId: string;
  username: string;
  name: string;
  /** a password-free account made with one tap; it can be claimed (given a password) at any time */
  guest: boolean;
}

/** What an unclaimed guest account stores as its password: not a scrypt hash, so no password can ever match it. */
export const GUEST_PASSWORD_MARK = "guest$unclaimed";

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
const RESERVED = new Set(["admin", "administrator", "root", "system", "support", "moderator", "mod", "staff", "anonymous", "anon", "null", "undefined", "api", "everyone", "here", "me", "you", "bot", "ai", "claude", "anthropic", "openai", "deadinternet", "dead_internet", "deadworld", "dead_world", "dead.world", "deadworldxyz", "operator", "owner", "official"]);

const GUEST_PREFIX = "guest_"; // handles of guest accounts; nobody can register a name that starts with it
const GUEST_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no look-alikes (0/o, 1/l/i)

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

/** A name and a bio are shown to the residents: keep them plain, and refuse text that tries to talk to the machinery. */
function checkDisplay(name: string, bio: string): void {
  if (!DISPLAY_RE.test(name)) throw new AuthError("Display names can use letters, numbers, spaces and . ' _ - only.");
  if (looksLikeInjection(name) || looksLikeInjection(bio) || /https?:\/\//i.test(bio)) throw new AuthError("That display name or bio isn't allowed.");
}

function checkPassword(password: string | undefined): void {
  if ((password ?? "").length < 8 || (password as string).length > 200) throw new AuthError("Password must be at least 8 characters.");
}

/**
 * Every visitor becomes a permanent character in a world that never deletes anything, so the flood is capped however many addresses it comes
 * from: everybody together, and guests (who need no password) a little below that, so guests can never use up the room people who register need.
 */
function assertRoomToJoin(db: DB, guest: boolean): void {
  const s = getSettings(db);
  const since = Date.now() - 3_600_000;
  const n = db.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(is_guest), 0) AS guests FROM users WHERE created_real >= ?`).get(since) as { total: number; guests: number };
  if (n.total >= s["visitors.maxSignupsPerHour"]) throw new AuthError("A lot of people are joining right now. Please try again in a little while.", 429);
  if (guest && (s["visitors.maxGuestsPerHour"] <= 0 || n.guests >= s["visitors.maxGuestsPerHour"])) {
    throw new AuthError("A lot of people are jumping in right now. Please try again in a little while, or join with a password.", 429);
  }
}

function createVisitor(db: DB, o: { username: string; name: string; bio: string; passwordHash: string; guest: boolean }): { viewer: Viewer; token: string } {
  const sim = simNow(db);
  const charId = insertCharacter(db, {
    username: o.username, name: o.name, age: 28, occupation: "newcomer", location: "Port Vesper", kind: "human", bio: o.bio, personalitySummary: "New here.",
    activityLevel: 0, origin: "user", isDormant: true, interests: [],
  }, sim);
  const userId = ID.user();
  db.prepare(`INSERT INTO users (id, char_id, username, password_hash, created_real, is_guest) VALUES (?,?,?,?,?,?)`).run(userId, charId, o.username, o.passwordHash, Date.now(), o.guest ? 1 : 0);
  const town = db.prepare(`SELECT id FROM communities WHERE slug = 'vesperlocal'`).get() as { id: string } | undefined;
  if (town) joinCommunity(db, charId, town.id, sim, true);
  recordEvent(db, { kind: "profile_joined", actorId: charId, summary: `@${o.username} joined the network`, simTime: sim });
  return { viewer: { userId, charId, username: o.username, name: o.name, guest: o.guest }, token: createSession(db, userId) };
}

export function registerUser(db: DB, input: { username: string; password: string; name?: string; bio?: string }): { viewer: Viewer; token: string } {
  const username = (input.username ?? "").trim().toLowerCase();
  if (!USERNAME_RE.test(username)) throw new AuthError("Username must be 3-20 characters: lowercase letters, numbers, underscore.");
  checkPassword(input.password);
  if (RESERVED.has(username) || username.startsWith(GUEST_PREFIX)) throw new AuthError("That username is reserved.", 409);
  const name = cleanText(input.name || username, 40) || username;
  const bio = cleanText(input.bio ?? "", 160);
  checkDisplay(name, bio);
  return tx(db, () => {
    if (db.prepare(`SELECT 1 FROM characters WHERE username = ? COLLATE NOCASE`).get(username)) throw new AuthError("That username is taken.", 409);
    assertRoomToJoin(db, false);
    return createVisitor(db, { username, name, bio, passwordHash: hashPassword(input.password), guest: false });
  });
}

/** One tap, no password: an ordinary newcomer called "Guest 1234" (@guest_x7k2mq) who can claim the account later. */
export function registerGuest(db: DB): { viewer: Viewer; token: string } {
  return tx(db, () => {
    assertRoomToJoin(db, true);
    for (let attempt = 0; attempt < 8; attempt++) {
      const bytes = randomBytes(6);
      const username = GUEST_PREFIX + Array.from(bytes, (b) => GUEST_ALPHABET[b % GUEST_ALPHABET.length]).join("");
      if (db.prepare(`SELECT 1 FROM characters WHERE username = ? COLLATE NOCASE`).get(username)) continue;
      const name = `Guest ${1000 + (randomBytes(2).readUInt16BE(0) % 9000)}`;
      return createVisitor(db, { username, name, bio: "", passwordHash: GUEST_PASSWORD_MARK, guest: true });
    }
    throw new AuthError("Couldn't make a guest account just now. Please try again.", 503);
  });
}

/**
 * Turn a guest account into an ordinary one: it keeps everything (posts, messages, the people who know it) and its @handle, and gains a
 * password and, if wanted, a better display name. The handle stays because it is already written into what other people said about it.
 */
export function claimGuest(db: DB, viewer: Viewer, input: { password: string; name?: string }): Viewer {
  if (!viewer.guest) throw new AuthError("This account already has a password.", 409);
  checkPassword(input.password);
  const name = cleanText(input.name || viewer.name, 40) || viewer.name;
  const bio = "";
  checkDisplay(name, bio);
  return tx(db, () => {
    const r = db.prepare(`UPDATE users SET password_hash = ?, is_guest = 0 WHERE id = ? AND is_guest = 1`).run(hashPassword(input.password), viewer.userId);
    if (!r.changes) throw new AuthError("This account already has a password.", 409);
    if (name !== viewer.name) db.prepare(`UPDATE characters SET name = ? WHERE id = ?`).run(name, viewer.charId);
    return { ...viewer, name, guest: false };
  });
}

export function loginUser(db: DB, username: string, password: string): { viewer: Viewer; token: string } | null {
  const u = db.prepare(`SELECT u.id, u.char_id, u.username, u.password_hash, u.is_guest, c.name FROM users u JOIN characters c ON c.id = u.char_id WHERE u.username = ? COLLATE NOCASE`).get((username ?? "").trim()) as
    | { id: string; char_id: string; username: string; password_hash: string; is_guest: number; name: string }
    | undefined;
  // constant-ish work whether or not the user exists
  const ok = verifyPassword(password ?? "", u?.password_hash ?? "scrypt$00$00");
  if (!u || !ok || u.is_guest) return null; // an unclaimed guest has no password to match (and never will have one until it is claimed)
  return { viewer: { userId: u.id, charId: u.char_id, username: u.username, name: u.name, guest: false }, token: createSession(db, u.id) };
}

export function viewerFromToken(db: DB, token: string | undefined): Viewer | null {
  if (!token) return null;
  const r = db
    .prepare(
      `SELECT u.id, u.char_id, u.username, u.is_guest, c.name FROM sessions s JOIN users u ON u.id = s.user_id JOIN characters c ON c.id = u.char_id WHERE s.token_hash = ? AND s.expires_real > ?`
    )
    .get(sha256(token), Date.now()) as { id: string; char_id: string; username: string; is_guest: number; name: string } | undefined;
  return r ? { userId: r.id, charId: r.char_id, username: r.username, name: r.name, guest: !!r.is_guest } : null;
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

export function checkAdminToken(input: string): boolean {
  const a = Buffer.from(sha256(input ?? ""));
  const b = Buffer.from(sha256(adminToken()));
  return timingSafeEqual(a, b);
}
export function isAdminRequest(cookieHeader: string | null | undefined): boolean {
  return isAdminCookie(parseCookies(cookieHeader)[ADMIN_COOKIE]);
}
