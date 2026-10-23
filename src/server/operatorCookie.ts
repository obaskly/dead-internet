import fs from "node:fs";
import path from "node:path";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { PATHS } from "./config";

/**
 * The operator's signed session cookie, on its own so the request proxy (which runs before any page and must stay light) can verify it
 * without loading the database layer. auth.ts re-exports these.
 */
export const ADMIN_COOKIE = "di_admin";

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

function sessionSecret(): string {
  return process.env.SESSION_SECRET?.trim() || readOrCreate(path.join(PATHS.dataDir, "session_secret"), () => randomBytes(32).toString("base64url"));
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
