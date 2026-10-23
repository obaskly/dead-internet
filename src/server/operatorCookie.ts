import fs from "node:fs";
import path from "node:path";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { PATHS } from "./config";

/**
 * The operator's signed session cookie, on its own so the request proxy (which runs before any page and must stay light) can verify it
 * without loading the database layer. auth.ts re-exports these.
 *
 * What makes it hard to abuse:
 *  - It is `<expiry ms>.<64 hex>` and nothing else: any other shape (extra parts, upper case, a huge or non-numeric expiry) is refused outright.
 *  - The expiry may not be further away than the 12 hours we hand out, so even a cookie signed with a far-future expiry is worthless.
 *  - The signing key is derived from BOTH the session secret and the current operator token, so changing the token signs everyone out.
 *  - Every signature also covers a revocation value (a small random file next to the database). "Lock operator panel" replaces it, which kills
 *    every cookie ever issued, on every device, at once. Without it a copied cookie stays valid for the rest of its 12 hours.
 *  - In production the name is `__Host-di_admin`: a browser then refuses a cookie with that name unless it is Secure, Path=/ and has no
 *    Domain, so no sibling subdomain can plant or overwrite it.
 */
export const ADMIN_COOKIE = process.env.NODE_ENV === "production" ? "__Host-di_admin" : "di_admin";
export const SESSION_LIFETIME_MS = 12 * 3_600_000;

/** Read a secret from a file, creating it (owner-only) on first use. */
export function readOrCreate(file: string, make: () => string): string {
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

const epochFile = () => path.join(PATHS.dataDir, "admin_epoch");

/**
 * The current revocation value: random, created on first use. Random rather than a counter so that losing the file can only ever SIGN
 * EVERYONE OUT (a new random value matches no old cookie), never bring back a cookie that was revoked. Read on every check on purpose: the
 * proxy and the API routes are separate bundles.
 */
export function operatorEpoch(): string {
  return readOrCreate(epochFile(), () => randomBytes(16).toString("hex"));
}

/** Sign the operator out EVERYWHERE: every cookie issued so far stops verifying. Returns the new value. */
export function revokeOperatorSessions(): string {
  const next = randomBytes(16).toString("hex");
  const file = epochFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, next, { mode: 0o600 });
  fs.renameSync(tmp, file); // atomic: a reader sees the old value or the new one, never half of it
  return next;
}

function sign(exp: number): string {
  const key = createHmac("sha256", sessionSecret()).update("operator-session-key.v2").update(createHash("sha256").update(adminToken()).digest()).digest();
  return createHmac("sha256", key).update(`admin.${exp}.${operatorEpoch()}`).digest("hex");
}

export function issueAdminCookie(): string {
  const exp = Date.now() + SESSION_LIFETIME_MS;
  return `${exp}.${sign(exp)}`;
}

const SHAPE = /^(\d{10,15})\.([0-9a-f]{64})$/;

export function isAdminCookie(value: string | undefined): boolean {
  if (!value || value.length > 100) return false;
  const m = SHAPE.exec(value);
  if (!m) return false;
  const exp = Number(m[1]);
  const now = Date.now();
  if (!(exp > now) || exp > now + SESSION_LIFETIME_MS + 60_000) return false;
  const given = Buffer.from(m[2], "hex");
  const expected = Buffer.from(sign(exp), "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Things worth telling the operator at startup: a weak secret is the one way in that no code can fix. */
export function secretWarnings(): string[] {
  const out: string[] = [];
  const t = process.env.ADMIN_TOKEN?.trim();
  const s = process.env.SESSION_SECRET?.trim();
  if (t && t.length < 24) out.push(`ADMIN_TOKEN is only ${t.length} characters: use at least 24 random ones (openssl rand -base64 32)`);
  if (t && new Set(t).size < 10) out.push("ADMIN_TOKEN has very few distinct characters");
  if (s && s.length < 32) out.push(`SESSION_SECRET is only ${s.length} characters: use at least 32 random ones`);
  if (t && s && t === s) out.push("ADMIN_TOKEN and SESSION_SECRET are the same value: they must differ");
  if (!t) out.push("ADMIN_TOKEN is not set: a token was generated into the data folder instead (set it explicitly in production)");
  if (!s) out.push("SESSION_SECRET is not set: a secret was generated into the data folder instead (set it explicitly in production)");
  return out;
}
