import { describe, expect, it, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { KeyManager, fingerprint, keyFilePermissionProblem, loadKeys, parseKeyText } from "@/server/llm/keys";
import { redact, registerSecret, resetRegisteredSecretsForTests } from "@/server/util/redact";
import { fakeKey, loadedKeys, tmpDir } from "./helpers";

describe("API key file parsing", () => {
  it("reads the named ANTHROPIC_API_KEY_n=… format (all five)", () => {
    const text = [1, 2, 3, 4, 5].map((i) => `ANTHROPIC_API_KEY_${i}=${fakeKey(i)}`).join("\n");
    expect(parseKeyText(text).secrets).toEqual([1, 2, 3, 4, 5].map(fakeKey));
  });
  it("reads a plain one-key-per-line file (the format actually in use)", () => {
    const r = parseKeyText([1, 2, 3].map(fakeKey).join("\n"));
    expect(r.secrets).toHaveLength(3);
  });
  it("ignores comments, blanks, CRLF, quotes, BOM and export prefixes", () => {
    const text = `\uFEFF# my keys\r\n\r\nexport ANTHROPIC_API_KEY_1="${fakeKey(1)}"\r\n  ${fakeKey(2)}  \r\n# ${fakeKey(3)}\r\n`;
    expect(parseKeyText(text).secrets).toEqual([fakeKey(1), fakeKey(2)]);
  });
  it("accepts a comma separated list on one line", () => {
    expect(parseKeyText(`${fakeKey(1)}, ${fakeKey(2)};${fakeKey(3)}`).secrets).toHaveLength(3);
  });
  it("skips placeholders and malformed values, and the problems list never contains secret material", () => {
    const r = parseKeyText(`ANTHROPIC_API_KEY_1=sk-ant-REPLACE_ME_1\nsomething-else\n${fakeKey(1)}x y\nNOT_A_KEY_NAME=hello`);
    expect(r.secrets).toHaveLength(1); // fakeKey(1)x is a valid-shaped key; "y" is rejected
    expect(r.problems.length).toBeGreaterThan(0);
    for (const p of r.problems) expect(p).not.toContain("sk-ant-test");
  });
  it("returns nothing (not a crash) for an empty or garbage file", () => {
    expect(parseKeyText("").secrets).toEqual([]);
    expect(parseKeyText("\n\n###\n").secrets).toEqual([]);
    expect(parseKeyText("\u0000\u0001binary").secrets).toEqual([]);
  });
  it("loads from a file AND environment variables, de-duplicating", () => {
    const dir = tmpDir();
    const f = path.join(dir, "api_keys.txt");
    fs.writeFileSync(f, `${fakeKey(1)}\n${fakeKey(2)}\n`);
    const r = loadKeys({ file: f, env: { ANTHROPIC_API_KEYS: `${fakeKey(2)},${fakeKey(3)}`, ANTHROPIC_API_KEY_4: fakeKey(4) } as unknown as NodeJS.ProcessEnv });
    expect(r.keys.map((k) => k.secret)).toEqual([1, 2, 3, 4].map(fakeKey));
    expect(r.keys.map((k) => k.label)).toEqual(["key-1", "key-2", "key-3", "key-4"]);
    expect(r.sources.sort()).toEqual(["env", "file"]);
  });
  it("a missing key file is fine (demo mode), not an error", () => {
    const r = loadKeys({ file: "/nonexistent/api_keys.txt", env: {} as NodeJS.ProcessEnv });
    expect(r.keys).toEqual([]);
  });
  it("fingerprints identify a key without containing it", () => {
    const f = fingerprint(fakeKey(1));
    expect(f).toHaveLength(8);
    expect(fakeKey(1)).not.toContain(f);
  });
});

describe("key file permissions", () => {
  const fileWithMode = (mode: number) => {
    const file = path.join(tmpDir(), "api_keys.txt");
    fs.writeFileSync(file, fakeKey(1));
    fs.chmodSync(file, mode); // explicit, so the result doesn't depend on the umask
    return file;
  };
  it.skipIf(process.platform === "win32")("warns when other users can read the file, and says how to fix it", () => {
    for (const mode of [0o644, 0o664, 0o640, 0o604]) expect(keyFilePermissionProblem(fileWithMode(mode)), mode.toString(8)).toMatch(/readable by other users.*chmod 600 api_keys\.txt/);
    expect(keyFilePermissionProblem(fileWithMode(0o664))).toContain("664");
  });
  it.skipIf(process.platform === "win32")("is quiet for an owner-only file, and for a missing file (hosted setups use env vars)", () => {
    expect(keyFilePermissionProblem(fileWithMode(0o600))).toBeNull();
    expect(keyFilePermissionProblem(fileWithMode(0o400))).toBeNull();
    expect(keyFilePermissionProblem("/nonexistent/api_keys.txt")).toBeNull();
  });
  it.skipIf(process.platform === "win32")("never includes key material in the warning", () => {
    expect(keyFilePermissionProblem(fileWithMode(0o644))).not.toContain(fakeKey(1));
  });
});

describe("secret redaction", () => {
  beforeEach(() => resetRegisteredSecretsForTests());
  it("masks registered secrets and anything shaped like a key, in strings and Errors", () => {
    registerSecret("my-weird-format-secret-value");
    expect(redact("auth failed for my-weird-format-secret-value!")).not.toContain("weird-format");
    expect(redact(new Error(`bad key ${fakeKey(9)}`))).not.toContain("test09");
    expect(redact({ headers: { "x-api-key": fakeKey(1) } })).not.toContain("abcdefghijklmnop");
    expect(redact("Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789")).toContain("[redacted]");
  });
});

describe("KeyManager rotation and health", () => {
  let t = 1_000_000;
  const now = () => t;
  const mk = (n = 5, perKey = 2) => new KeyManager(loadedKeys(n), { perKeyConcurrency: () => perKey, now, random: () => 0.5 });
  beforeEach(() => { t = 1_000_000; });

  it("spreads requests evenly across all five keys", () => {
    const m = mk(5, 4);
    const counts = new Map<string, number>();
    for (let i = 0; i < 25; i++) {
      const a = m.tryAcquire();
      expect(a.ok).toBe(true);
      if (a.ok) {
        counts.set(a.lease.label, (counts.get(a.lease.label) ?? 0) + 1);
        a.lease.release({ type: "success" });
      }
    }
    expect([...counts.values()]).toEqual([5, 5, 5, 5, 5]);
  });
  it("prefers the least-busy key under concurrency and respects the per-key cap", () => {
    const m = mk(2, 2);
    const leases = [];
    for (let i = 0; i < 4; i++) { const a = m.tryAcquire(); expect(a.ok).toBe(true); if (a.ok) leases.push(a.lease); }
    expect(leases.map((l) => l.label).sort()).toEqual(["key-1", "key-1", "key-2", "key-2"]);
    const full = m.tryAcquire();
    expect(full.ok).toBe(false);
    if (!full.ok) expect(full.reason).toBe("wait");
    leases[0].release({ type: "success" });
    expect(m.tryAcquire().ok).toBe(true);
  });
  it("marks a key that fails authentication as unavailable and never uses it again", () => {
    const m = mk(3, 4);
    const a = m.tryAcquire();
    if (!a.ok) throw new Error("expected lease");
    const bad = a.lease.label;
    a.lease.release({ type: "auth_failed", message: `rejected ${fakeKey(1)}` });
    for (let i = 0; i < 20; i++) {
      const x = m.tryAcquire();
      if (!x.ok) throw new Error("should still have healthy keys");
      expect(x.lease.label).not.toBe(bad);
      x.lease.release({ type: "success" });
    }
    const snap = m.snapshot().find((k) => k.label === bad)!;
    expect(snap.state).toBe("invalid");
    expect(JSON.stringify(snap)).not.toContain("sk-ant-test"); // the failure message was redacted
  });
  it("reports unavailable when every key is invalid, and recovers on resetAll", () => {
    const m = mk(2, 4);
    for (let i = 0; i < 2; i++) { const a = m.tryAcquire(); if (a.ok) a.lease.release({ type: "auth_failed" }); }
    expect(m.allUnavailable()).toBe(true);
    const r = m.tryAcquire();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("unavailable");
    m.resetAll();
    expect(m.allUnavailable()).toBe(false);
    expect(m.tryAcquire().ok).toBe(true);
  });
  it("puts a rate-limited key on cooldown honouring retry-after, then brings it back", () => {
    const m = mk(2, 4);
    const a = m.tryAcquire();
    if (!a.ok) throw new Error();
    const limited = a.lease.label;
    a.lease.release({ type: "rate_limited", retryAfterMs: 30_000 });
    for (let i = 0; i < 6; i++) { const x = m.tryAcquire(); if (!x.ok) throw new Error(); expect(x.lease.label).not.toBe(limited); x.lease.release({ type: "success" }); }
    expect(m.snapshot().find((k) => k.label === limited)!.state).toBe("cooldown");
    t += 29_000;
    expect(m.healthyCount()).toBe(1);
    t += 2_000;
    expect(m.healthyCount()).toBe(2);
  });
  it("backs off exponentially on repeated failures (with a cap)", () => {
    const m = mk(1, 4);
    const waits: number[] = [];
    for (let i = 0; i < 5; i++) {
      t += 200_000; // let any previous cooldown expire
      const a = m.tryAcquire();
      if (!a.ok) throw new Error("expected lease after cooldown");
      a.lease.release({ type: "server_error" });
      const r = m.tryAcquire();
      if (!r.ok && r.reason === "wait") waits.push(r.retryAfterMs);
    }
    expect(waits[1]).toBeGreaterThan(waits[0] * 0.9);
    expect(Math.max(...waits)).toBeLessThanOrEqual(120_000 * 1.01);
  });
  it("a bad request is our fault, not the key's: no cooldown, no invalidation", () => {
    const m = mk(1, 4);
    const a = m.tryAcquire();
    if (!a.ok) throw new Error();
    a.lease.release({ type: "client_error", message: "400 bad schema" });
    expect(m.snapshot()[0].state).toBe("healthy");
    expect(m.tryAcquire().ok).toBe(true);
  });
  it("releasing a lease twice cannot corrupt in-flight accounting", () => {
    const m = mk(1, 1);
    const a = m.tryAcquire();
    if (!a.ok) throw new Error();
    a.lease.release({ type: "success" });
    a.lease.release({ type: "success" });
    expect(m.snapshot()[0].inflight).toBe(0);
  });
  it("proactively cools a key when the API says it is nearly out of requests", () => {
    const m = mk(1, 4);
    const a = m.tryAcquire();
    if (!a.ok) throw new Error();
    a.lease.release({ type: "success", rateLimitRemaining: 0, rateLimitResetAt: t + 20_000 });
    const r = m.tryAcquire();
    expect(r.ok).toBe(false);
  });
  it("zero keys means unavailable (demo mode), never a crash", () => {
    const m = new KeyManager([], { perKeyConcurrency: () => 4 });
    expect(m.allUnavailable()).toBe(true);
    expect(m.tryAcquire().ok).toBe(false);
  });
});
