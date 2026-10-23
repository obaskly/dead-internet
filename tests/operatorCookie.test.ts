import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

/** Each test gets its own data folder and fresh modules, so the revocation file and the secrets are really exercised. */
let dir: string;
async function load() {
  vi.resetModules();
  return await import("@/server/operatorCookie");
}
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "di-cookie-"));
  vi.stubEnv("DATA_DIR", dir);
  vi.stubEnv("ADMIN_TOKEN", "unit-test-operator-token-0123456789-abcdef");
  vi.stubEnv("SESSION_SECRET", "unit-test-session-secret-0123456789-abcdef-xyz");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("the operator cookie", () => {
  it("a cookie we issue is accepted, and is nothing but an expiry and a signature", async () => {
    const c = await load();
    const v = c.issueAdminCookie();
    expect(v).toMatch(/^\d{13}\.[0-9a-f]{64}$/);
    expect(c.isAdminCookie(v)).toBe(true);
    expect(v).not.toContain(process.env.ADMIN_TOKEN!);
    expect(v).not.toContain(process.env.SESSION_SECRET!);
  });

  it("any other shape is refused outright, even with a correct signature inside it", async () => {
    const c = await load();
    const v = c.issueAdminCookie();
    const [exp, sig] = v.split(".");
    for (const [what, bad] of Object.entries({
      "extra part": `${v}.extra`, "extra part (dots)": `${v}..`, "upper-case signature": `${exp}.${sig.toUpperCase()}`, "signature too short": `${exp}.${sig.slice(0, 63)}`,
      "signature too long": `${exp}.${sig}0`, "swapped": `${sig}.${exp}`, "doubled": `${v}${v}`, "leading space": ` ${v}`, "trailing newline": `${v}\n`, "scientific expiry": `1e13.${sig}`,
      "hex expiry": `0x1fffffffffff.${sig}`, "negative expiry": `-${exp}.${sig}`, "decimal expiry": `${exp}.5.${sig}`, "Infinity": `Infinity.${sig}`, "NaN": `NaN.${sig}`, "empty": "", "dot": ".", "only expiry": exp, "only signature": sig,
      "very long": "9".repeat(5000), "null bytes": `${exp}\0.${sig}`, "url-encoded": encodeURIComponent(v).replace(/\./g, "%2E"),
    })) expect(c.isAdminCookie(bad), what).toBe(false);
    expect(c.isAdminCookie(undefined)).toBe(false);
  });

  it("a changed expiry or a changed signature never verifies", async () => {
    const c = await load();
    const [exp, sig] = c.issueAdminCookie().split(".");
    expect(c.isAdminCookie(`${Number(exp) + 1000}.${sig}`)).toBe(false); // living longer needs a new signature
    expect(c.isAdminCookie(`${Number(exp) - 1000}.${sig}`)).toBe(false);
    for (let i = 0; i < 64; i += 7) {
      const flipped = sig.slice(0, i) + (sig[i] === "0" ? "1" : "0") + sig.slice(i + 1);
      expect(c.isAdminCookie(`${exp}.${flipped}`), `bit flip at ${i}`).toBe(false);
    }
  });

  it("expires after 12 hours, and refuses an expiry further out than we ever hand out (even if somebody could sign it)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-23T12:00:00Z"));
    const c = await load();
    const v = c.issueAdminCookie();
    vi.setSystemTime(new Date("2026-10-24T00:00:00Z").getTime() - 60_000);
    expect(c.isAdminCookie(v)).toBe(true); // 11h59m
    vi.setSystemTime(new Date("2026-10-24T00:00:01Z"));
    expect(c.isAdminCookie(v)).toBe(false); // 12h
    // a cookie whose expiry is a year away, correctly signed by us, is still refused: nothing we issue lives that long
    vi.setSystemTime(new Date("2026-10-23T12:00:00Z"));
    const { createHash, createHmac } = await import("node:crypto");
    const far = Date.now() + 365 * 86_400_000;
    const key = createHmac("sha256", process.env.SESSION_SECRET!).update("operator-session-key.v2").update(createHash("sha256").update(process.env.ADMIN_TOKEN!).digest()).digest();
    const sig = createHmac("sha256", key).update(`admin.${far}.${c.operatorEpoch()}`).digest("hex");
    expect(c.isAdminCookie(`${far}.${sig}`)).toBe(false);
  });

  it("is tied to the current operator token: changing the token signs everybody out", async () => {
    const c = await load();
    const v = c.issueAdminCookie();
    expect(c.isAdminCookie(v)).toBe(true);
    vi.stubEnv("ADMIN_TOKEN", "a-brand-new-operator-token-9876543210-zyxwvu");
    expect(c.isAdminCookie(v)).toBe(false);
    vi.stubEnv("ADMIN_TOKEN", "unit-test-operator-token-0123456789-abcdef");
    expect(c.isAdminCookie(v)).toBe(true); // (and back, so this really is the token and nothing else)
  });

  it("is tied to the session secret too", async () => {
    const c = await load();
    const v = c.issueAdminCookie();
    vi.stubEnv("SESSION_SECRET", "a-different-session-secret-0123456789-abcdef");
    expect(c.isAdminCookie(v)).toBe(false);
  });

  it("revoking signs the operator out everywhere at once, and a cookie issued afterwards works", async () => {
    const c = await load();
    const phone = c.issueAdminCookie();
    const laptop = c.issueAdminCookie();
    expect(c.isAdminCookie(phone) && c.isAdminCookie(laptop)).toBe(true);
    const before = c.operatorEpoch();
    const after = c.revokeOperatorSessions();
    expect(after).not.toBe(before);
    expect(c.isAdminCookie(phone)).toBe(false);
    expect(c.isAdminCookie(laptop)).toBe(false);
    expect(c.isAdminCookie(c.issueAdminCookie())).toBe(true);
  });

  it("the revocation value is random and owner-only, and LOSING it signs everyone out instead of reviving revoked cookies", async () => {
    const c = await load();
    const file = path.join(dir, "admin_epoch");
    const live = c.issueAdminCookie();
    expect(fs.readFileSync(file, "utf8")).toMatch(/^[0-9a-f]{32}$/);
    expect(fs.statSync(file).mode & 0o077).toBe(0); // not readable by other users
    const old = c.issueAdminCookie();
    c.revokeOperatorSessions();
    fs.rmSync(file); // the file vanishes (a volume problem, a mistaken delete...)
    expect(c.isAdminCookie(live)).toBe(false);
    expect(c.isAdminCookie(old)).toBe(false); // a revoked cookie does not come back to life
    expect(fs.readFileSync(file, "utf8")).toMatch(/^[0-9a-f]{32}$/); // a fresh value was created
  });

  it("reads the revocation value on every check, so the proxy and the API routes (separate bundles) always agree", async () => {
    const a = await load();
    const b = await load(); // a second, independent copy of the module, like another bundle
    const v = a.issueAdminCookie();
    expect(b.isAdminCookie(v)).toBe(true);
    b.revokeOperatorSessions();
    expect(a.isAdminCookie(v)).toBe(false);
  });

  it("in production the cookie is a __Host- cookie (the browser then refuses one planted by a sibling subdomain)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect((await load()).ADMIN_COOKIE).toBe("__Host-di_admin");
    vi.stubEnv("NODE_ENV", "development");
    expect((await load()).ADMIN_COOKIE).toBe("di_admin");
  });
});

describe("telling the operator about a weak secret", () => {
  it("is quiet for strong, different secrets", async () => {
    expect((await load()).secretWarnings()).toEqual([]);
  });
  it("flags short, repetitive, reused or missing ones (never printing them)", async () => {
    const c = await load();
    vi.stubEnv("ADMIN_TOKEN", "short");
    vi.stubEnv("SESSION_SECRET", "alsoshort");
    const w = c.secretWarnings().join(" | ");
    expect(w).toMatch(/ADMIN_TOKEN is only 5 characters/);
    expect(w).toMatch(/SESSION_SECRET is only 9 characters/);
    expect(w).not.toContain("alsoshort");
    vi.stubEnv("ADMIN_TOKEN", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(c.secretWarnings().join(" ")).toMatch(/very few distinct characters/);
    vi.stubEnv("ADMIN_TOKEN", "the-same-value-for-both-0123456789-abcdef");
    vi.stubEnv("SESSION_SECRET", "the-same-value-for-both-0123456789-abcdef");
    expect(c.secretWarnings().join(" ")).toMatch(/must differ/);
    vi.stubEnv("ADMIN_TOKEN", "");
    expect(c.secretWarnings().join(" ")).toMatch(/ADMIN_TOKEN is not set/);
  });
});
