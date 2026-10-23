import fs from "node:fs";
import { createHash } from "node:crypto";
import { PATHS } from "../config";
import { registerSecret, redact } from "../util/redact";

export interface LoadedKey {
  label: string;
  secret: string;
  /** Short SHA-256 prefix — safe to display, identifies a key without revealing it. */
  fingerprint: string;
}

export interface KeyLoadResult {
  keys: LoadedKey[];
  sources: string[];
  problems: string[];
}

const NAMED = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/;
const KEY_SHAPE = /^sk-ant-[A-Za-z0-9_\-]{16,}$/;

function stripQuotes(v: string): string {
  const t = v.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1).trim();
  return t;
}

/**
 * Parse key-file text. Supports `ANTHROPIC_API_KEY_n=...` lines AND bare one-key-per-line files.
 * Blank lines and `#` comments are ignored. Returns raw secrets only — never log the result.
 */
export function parseKeyText(text: string): { secrets: string[]; problems: string[] } {
  const secrets: string[] = [];
  const problems: string[] = [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const named = NAMED.exec(line);
    let value: string;
    if (named) {
      const name = named[1].toUpperCase();
      if (!/KEY|TOKEN|SECRET/.test(name)) return;
      value = stripQuotes(named[2]);
    } else {
      value = stripQuotes(line);
    }
    // a comma/space separated list on one line
    for (const part of value.split(/[\s,;]+/).filter(Boolean)) {
      if (/REPLACE_ME|your_.*_key|placeholder/i.test(part)) {
        problems.push(`line ${i + 1}: placeholder value ignored`);
        continue;
      }
      if (!KEY_SHAPE.test(part)) {
        problems.push(`line ${i + 1}: value does not look like an Anthropic key (sk-ant-…) and was ignored`);
        continue;
      }
      secrets.push(part);
    }
  });
  return { secrets, problems };
}

/** A key file other local users can read is a leak waiting to happen. Returns a one-line warning (POSIX only), or null when it's fine or absent. */
export function keyFilePermissionProblem(file: string = PATHS.keysFile): string | null {
  try {
    if (process.platform === "win32" || !fs.existsSync(file)) return null;
    const mode = fs.statSync(file).mode & 0o777;
    return mode & 0o077 ? `${file.split(/[\\/]/).pop()} is readable by other users (mode ${mode.toString(8)}); run: chmod 600 ${file.split(/[\\/]/).pop()}` : null;
  } catch {
    return null;
  }
}

export function fingerprint(secret: string): string {
  return createHash("sha256").update(secret).digest("hex").slice(0, 8);
}

/** Load keys from api_keys.txt (if present) and/or environment variables (for hosts without files). */
export function loadKeys(opts: { file?: string; env?: NodeJS.ProcessEnv } = {}): KeyLoadResult {
  const file = opts.file ?? PATHS.keysFile;
  const env = opts.env ?? process.env;
  const secrets: string[] = [];
  const sources: string[] = [];
  const problems: string[] = [];

  try {
    if (fs.existsSync(file)) {
      const parsed = parseKeyText(fs.readFileSync(file, "utf8"));
      if (parsed.secrets.length) sources.push("file");
      secrets.push(...parsed.secrets);
      problems.push(...parsed.problems.map((p) => `api_keys.txt ${p}`));
    }
  } catch (e) {
    problems.push(`could not read key file: ${redact(e)}`);
  }

  const envText: string[] = [];
  if (env.ANTHROPIC_API_KEYS) envText.push(env.ANTHROPIC_API_KEYS);
  for (const [k, v] of Object.entries(env)) {
    if (/^ANTHROPIC_API_KEY(_\d+)?$/.test(k) && v) envText.push(v);
  }
  if (envText.length) {
    const parsed = parseKeyText(envText.join("\n"));
    if (parsed.secrets.length) sources.push("env");
    secrets.push(...parsed.secrets);
    problems.push(...parsed.problems.map((p) => `env ${p}`));
  }

  const uniq = [...new Set(secrets)];
  uniq.forEach(registerSecret);
  const keys = uniq.map((secret, i) => ({ label: `key-${i + 1}`, secret, fingerprint: fingerprint(secret) }));
  return { keys, sources, problems };
}

// ---------------------------------------------------------------------------------------------

export type KeyStateName = "healthy" | "cooldown" | "invalid";

export interface KeyRuntime {
  label: string;
  fingerprint: string;
  state: KeyStateName;
  inflight: number;
  requests: number;
  successes: number;
  rateLimited: number;
  authFailures: number;
  errors: number;
  consecutiveFailures: number;
  cooldownUntil: number;
  lastError: string | null;
  lastUsedAt: number | null;
}

export type KeyOutcome =
  | { type: "success"; rateLimitRemaining?: number; rateLimitResetAt?: number }
  | { type: "rate_limited"; retryAfterMs?: number }
  | { type: "auth_failed"; message?: string }
  | { type: "server_error"; message?: string }
  | { type: "timeout" }
  | { type: "client_error"; message?: string }
  | { type: "cancelled" };

export interface KeyLease {
  label: string;
  secret: string;
  release(outcome: KeyOutcome): void;
}

export type AcquireResult =
  | { ok: true; lease: KeyLease }
  | { ok: false; reason: "unavailable" }
  | { ok: false; reason: "wait"; retryAfterMs: number };

export interface KeyManagerOptions {
  perKeyConcurrency: () => number;
  now?: () => number;
  random?: () => number;
}

export class KeyManager {
  private states: (KeyRuntime & { secret: string })[];
  private cursor = 0;
  private now: () => number;
  private random: () => number;

  constructor(keys: LoadedKey[], private opts: KeyManagerOptions) {
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
    this.states = keys.map((k) => ({
      label: k.label,
      fingerprint: k.fingerprint,
      secret: k.secret,
      state: "healthy",
      inflight: 0,
      requests: 0,
      successes: 0,
      rateLimited: 0,
      authFailures: 0,
      errors: 0,
      consecutiveFailures: 0,
      cooldownUntil: 0,
      lastError: null,
      lastUsedAt: null,
    }));
  }

  get size(): number {
    return this.states.length;
  }

  /** True when every key has been marked invalid (or there are none). */
  allUnavailable(): boolean {
    return this.states.length === 0 || this.states.every((s) => s.state === "invalid");
  }

  healthyCount(): number {
    const t = this.now();
    return this.states.filter((s) => s.state !== "invalid" && s.cooldownUntil <= t).length;
  }

  /** Load-aware round robin: fewest in-flight wins, ties go to the next key after the last one used. */
  tryAcquire(): AcquireResult {
    if (this.allUnavailable()) return { ok: false, reason: "unavailable" };
    const t = this.now();
    const max = Math.max(1, this.opts.perKeyConcurrency());
    const n = this.states.length;
    let bestIdx = -1;
    for (let o = 0; o < n; o++) {
      const idx = (this.cursor + o) % n;
      const s = this.states[idx];
      if (s.state === "invalid") continue;
      if (s.cooldownUntil > t) continue;
      if (s.inflight >= max) continue;
      if (bestIdx === -1 || s.inflight < this.states[bestIdx].inflight) bestIdx = idx;
    }
    if (bestIdx === -1) {
      let wait = Infinity;
      for (const s of this.states) {
        if (s.state === "invalid") continue;
        wait = Math.min(wait, s.cooldownUntil > t ? s.cooldownUntil - t : 200);
      }
      return { ok: false, reason: "wait", retryAfterMs: Math.max(50, Number.isFinite(wait) ? wait : 500) };
    }
    this.cursor = (bestIdx + 1) % n;
    const s = this.states[bestIdx];
    s.inflight++;
    s.requests++;
    s.lastUsedAt = t;
    let released = false;
    return {
      ok: true,
      lease: {
        label: s.label,
        secret: s.secret,
        release: (outcome) => {
          if (released) return;
          released = true;
          s.inflight = Math.max(0, s.inflight - 1);
          this.applyOutcome(s, outcome);
        },
      },
    };
  }

  private backoffMs(consecutive: number): number {
    const base = Math.min(120_000, 2000 * 2 ** Math.max(0, consecutive - 1));
    return base * (0.75 + this.random() * 0.5); // ±25% jitter
  }

  private applyOutcome(s: KeyRuntime, o: KeyOutcome): void {
    const t = this.now();
    switch (o.type) {
      case "success":
        s.successes++;
        s.consecutiveFailures = 0;
        s.lastError = null;
        if (s.state === "cooldown" && s.cooldownUntil <= t) s.state = "healthy";
        // proactive throttle: if the response says we're nearly out of requests, wait for the reset window
        if (o.rateLimitRemaining !== undefined && o.rateLimitRemaining <= 1 && o.rateLimitResetAt && o.rateLimitResetAt > t) {
          s.state = "cooldown";
          s.cooldownUntil = Math.max(s.cooldownUntil, Math.min(o.rateLimitResetAt, t + 60_000));
        }
        break;
      case "rate_limited":
        s.rateLimited++;
        s.consecutiveFailures++;
        s.state = "cooldown";
        s.cooldownUntil = t + Math.max(o.retryAfterMs ?? 0, this.backoffMs(s.consecutiveFailures));
        s.lastError = "rate limited (429)";
        break;
      case "auth_failed":
        s.authFailures++;
        s.state = "invalid"; // never retried until an operator re-checks keys
        s.lastError = redact(o.message ?? "authentication failed");
        break;
      case "server_error":
      case "timeout":
        s.errors++;
        s.consecutiveFailures++;
        s.state = "cooldown";
        s.cooldownUntil = t + this.backoffMs(s.consecutiveFailures);
        s.lastError = o.type === "timeout" ? "timeout" : redact(o.message ?? "server error");
        break;
      case "client_error":
        s.errors++; // a bad request is our fault, not the key's: no cooldown
        s.lastError = redact(o.message ?? "bad request");
        break;
      case "cancelled":
        break;
    }
  }

  /** Operator action: forget auth failures / cooldowns (e.g. after fixing a key). */
  resetAll(): void {
    for (const s of this.states) {
      s.state = "healthy";
      s.cooldownUntil = 0;
      s.consecutiveFailures = 0;
      s.lastError = null;
    }
  }

  snapshot(): KeyRuntime[] {
    const t = this.now();
    return this.states.map(({ secret: _secret, ...rest }) => ({
      ...rest,
      state: rest.state === "cooldown" && rest.cooldownUntil <= t ? "healthy" : rest.state,
    }));
  }
}
