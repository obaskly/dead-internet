import type { DB } from "../db";
import type { Settings } from "../settings";
import { getSettings } from "../settings";
import type { Effort } from "../config";
import { KeyManager } from "./keys";
import { PERSON_PRIORITY, budgetCaps } from "./budget";
import { LlmCallInput, LlmCallOutput, LlmError, LlmProvider, LlmUsage, ZERO_USAGE } from "./provider";
import { logger } from "../util/log";
import { rng } from "../util/rng";

const log = logger("llm");

export type AiUnavailableReason = "no_keys" | "all_keys_invalid" | "budget_daily" | "budget_monthly" | "request_limit";

export class AiUnavailableError extends Error {
  constructor(public reason: AiUnavailableReason, message?: string) {
    super(message ?? `AI unavailable: ${reason}`);
    this.name = "AiUnavailableError";
  }
}

export interface GatewayRequest {
  input: Omit<LlmCallInput, "model" | "effort" | "thinking" | "maxTokens"> & Partial<Pick<LlmCallInput, "maxTokens">>;
  priority?: number;
  meta: { kind: string; charId?: string; jobId?: string };
  maxAttempts?: number;
  /** Thinking effort for this one call; the setting `llm.effort` when absent. */
  effort?: Effort;
}

export interface GatewayResult extends LlmCallOutput {
  keyLabel: string;
  latencyMs: number;
  model: string;
  costUsd: number;
  attempts: number;
}

interface Pending {
  req: GatewayRequest;
  priority: number;
  enq: number;
  notBefore: number;
  attempts: number;
  maxAttempts: number;
  resolve: (r: GatewayResult) => void;
  reject: (e: unknown) => void;
}

export function estimateCost(
  u: LlmUsage,
  s: Pick<Settings, "pricing.inputPerMTok" | "pricing.outputPerMTok" | "pricing.cacheReadPerMTok" | "pricing.cacheWritePerMTok" | "search.costPerSearchUsd">
): number {
  return (
    (u.inputTokens * s["pricing.inputPerMTok"] +
      u.outputTokens * s["pricing.outputPerMTok"] +
      u.cacheReadTokens * s["pricing.cacheReadPerMTok"] +
      u.cacheWriteTokens * s["pricing.cacheWritePerMTok"]) /
      1_000_000 +
    (u.webSearches ?? 0) * s["search.costPerSearchUsd"]
  );
}

export interface UsageWindow {
  requests: number;
  okRequests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  thinkingTokens: number;
  webSearches: number;
  costUsd: number;
}

export function usageSince(db: DB, sinceReal: number): UsageWindow {
  const r = db
    .prepare(
      `SELECT COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN status='ok' THEN 1 ELSE 0 END),0) AS okRequests,
              COALESCE(SUM(input_tokens),0) AS inputTokens,
              COALESCE(SUM(output_tokens),0) AS outputTokens,
              COALESCE(SUM(cache_read_tokens),0) AS cacheReadTokens,
              COALESCE(SUM(thinking_tokens),0) AS thinkingTokens,
              COALESCE(SUM(web_searches),0) AS webSearches,
              COALESCE(SUM(cost_usd),0) AS costUsd
         FROM api_usage WHERE created_real >= ?`
    )
    .get(sinceReal) as UsageWindow;
  return r;
}

export const startOfUtcDay = (t = Date.now()) => {
  const d = new Date(t);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
};
export const startOfUtcMonth = (t = Date.now()) => {
  const d = new Date(t);
  d.setUTCDate(1);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
};

export interface GatewayOptions {
  db: DB;
  provider: LlmProvider;
  keys: KeyManager;
  settings?: () => Settings;
  now?: () => number;
  /** injectable for tests */
  sleep?: (ms: number) => Promise<void>;
}

export class LlmGateway {
  private queue: Pending[] = [];
  private inflight = 0;
  private starts: number[] = [];
  private timer: NodeJS.Timeout | null = null;
  private budgetCache: { at: number; day: UsageWindow; month: UsageWindow } | null = null;
  private now: () => number;
  private getS: () => Settings;
  stats = { completed: 0, failed: 0, retried: 0, lastError: null as string | null };

  constructor(private o: GatewayOptions) {
    this.now = o.now ?? Date.now;
    this.getS = o.settings ?? (() => getSettings(o.db));
  }

  get queued(): number {
    return this.queue.length;
  }
  get active(): number {
    return this.inflight;
  }
  get keys(): KeyManager {
    return this.o.keys;
  }

  rpmUsed(): number {
    const cutoff = this.now() - 60_000;
    this.starts = this.starts.filter((t) => t > cutoff);
    return this.starts.length;
  }

  /**
   * Synchronous availability check used by the scheduler to pause autonomous activity gracefully. `priority` says what the work is: the
   * residents' own activity (the default) stops at the monthly budget minus the reserve, work a person is waiting on (PERSON_PRIORITY and
   * up) only at the whole budget.
   */
  availability(priority = 0): { ok: true } | { ok: false; reason: AiUnavailableReason; message: string } {
    if (this.o.keys.size === 0) return { ok: false, reason: "no_keys", message: "No API keys configured — AI activity is paused (demo mode)." };
    if (this.o.keys.allUnavailable()) return { ok: false, reason: "all_keys_invalid", message: "All API keys failed authentication — AI activity is paused." };
    const b = this.budget();
    const s = this.getS();
    // 0 means "no daily limit": the monthly budget is then the only one
    if (s["budget.dailyUsd"] > 0 && b.day.costUsd >= s["budget.dailyUsd"]) return { ok: false, reason: "budget_daily", message: `Daily budget reached (~$${b.day.costUsd.toFixed(2)} est.). Resumes at 00:00 UTC.` };
    const caps = budgetCaps(s);
    if (b.month.costUsd >= caps.monthly) return { ok: false, reason: "budget_monthly", message: `Monthly budget reached (~$${b.month.costUsd.toFixed(2)} est.). Resumes on the 1st (UTC).` };
    if (priority < PERSON_PRIORITY && b.month.costUsd >= caps.autonomous) {
      return { ok: false, reason: "budget_monthly", message: `The residents' own activity is paused (~$${b.month.costUsd.toFixed(2)} est. spent of the month's budget; the rest is kept for answering people). Resumes on the 1st (UTC).` };
    }
    if (s["budget.dailyRequests"] > 0 && b.day.requests >= s["budget.dailyRequests"]) return { ok: false, reason: "request_limit", message: "Daily request limit reached. Resumes at 00:00 UTC." };
    return { ok: true };
  }

  private budget() {
    const t = this.now();
    if (!this.budgetCache || t - this.budgetCache.at > 3000) {
      this.budgetCache = {
        at: t,
        day: usageSince(this.o.db, startOfUtcDay(t)),
        month: usageSince(this.o.db, startOfUtcMonth(t)),
      };
    }
    return this.budgetCache;
  }

  /** Enqueue a model call. Rejects with AiUnavailableError if keys/budget make it impossible right now. */
  request(req: GatewayRequest): Promise<GatewayResult> {
    const avail = this.availability(req.priority ?? 20);
    if (!avail.ok) return Promise.reject(new AiUnavailableError(avail.reason, avail.message));
    return new Promise<GatewayResult>((resolve, reject) => {
      this.queue.push({
        req,
        priority: req.priority ?? 20,
        enq: this.now(),
        notBefore: 0,
        attempts: 0,
        maxAttempts: req.maxAttempts ?? 3,
        resolve,
        reject,
      });
      this.pump();
    });
  }

  private schedulePump(ms: number) {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.pump();
    }, Math.max(20, ms));
    this.timer.unref?.();
  }

  private failAll(err: Error) {
    const q = this.queue;
    this.queue = [];
    for (const p of q) p.reject(err);
  }

  /** Refuse just the queued work that `pick` selects. */
  private failWhere(pick: (p: Pending) => boolean, err: Error) {
    const out = this.queue.filter(pick);
    this.queue = this.queue.filter((p) => !pick(p));
    for (const p of out) p.reject(err);
  }

  private pump(): void {
    const s = this.getS();
    while (this.queue.length) {
      const avail = this.availability();
      if (!avail.ok) {
        const person = this.availability(PERSON_PRIORITY);
        if (!person.ok) {
          this.failAll(new AiUnavailableError(person.reason, person.message));
          return;
        }
        // only the residents' own share of the month's budget is gone: what a person is waiting on still runs
        this.failWhere((p) => p.priority < PERSON_PRIORITY, new AiUnavailableError(avail.reason, avail.message));
        if (!this.queue.length) return;
      }
      if (this.inflight >= s["llm.maxConcurrency"]) return;

      if (this.rpmUsed() >= s["llm.maxRpm"]) {
        const oldest = this.starts[0] ?? this.now();
        this.schedulePump(oldest + 60_000 - this.now() + 25);
        return;
      }

      // pick the best due item: highest priority, then oldest
      const t = this.now();
      let idx = -1;
      let soonest = Infinity;
      for (let i = 0; i < this.queue.length; i++) {
        const p = this.queue[i];
        if (p.notBefore > t) {
          soonest = Math.min(soonest, p.notBefore);
          continue;
        }
        if (idx === -1 || p.priority > this.queue[idx].priority || (p.priority === this.queue[idx].priority && p.enq < this.queue[idx].enq)) idx = i;
      }
      if (idx === -1) {
        if (Number.isFinite(soonest)) this.schedulePump(soonest - t);
        return;
      }

      const acq = this.o.keys.tryAcquire();
      if (!acq.ok) {
        if (acq.reason === "unavailable") {
          this.failAll(new AiUnavailableError("all_keys_invalid", "All API keys failed authentication — AI activity is paused."));
          return;
        }
        this.schedulePump(acq.retryAfterMs);
        return;
      }

      const [item] = this.queue.splice(idx, 1);
      this.inflight++;
      this.starts.push(this.now());
      void this.execute(item, acq.lease, s);
    }
  }

  private async execute(item: Pending, lease: { label: string; secret: string; release: (o: any) => void }, s: Settings) {
    const started = this.now();
    item.attempts++;
    const input: LlmCallInput = {
      ...item.req.input,
      model: s["llm.model"],
      effort: item.req.effort ?? s["llm.effort"],
      thinking: s["llm.thinking"],
      maxTokens: item.req.input.maxTokens ?? s["llm.maxOutputTokens"],
    };
    try {
      const out = await this.o.provider.complete(input, { apiKey: lease.secret, label: lease.label });
      const latencyMs = this.now() - started;
      lease.release({ type: "success", rateLimitRemaining: out.rateLimit?.requestsRemaining, rateLimitResetAt: out.rateLimit?.resetAt });
      const cost = estimateCost(out.usage, s);
      const served = out.servedModel || input.model; // record what the API says it ran, not just what we asked for
      this.record(lease.label, served, item, out.usage, cost, latencyMs, "ok", null);
      this.stats.completed++;
      item.resolve({ ...out, keyLabel: lease.label, latencyMs, model: served, costUsd: cost, attempts: item.attempts });
    } catch (e) {
      const latencyMs = this.now() - started;
      const err = e instanceof LlmError ? e : new LlmError("unknown", String((e as Error)?.message ?? e));
      this.stats.lastError = `${err.kind}: ${err.message}`.slice(0, 300);
      switch (err.kind) {
        case "rate_limited":
          lease.release({ type: "rate_limited", retryAfterMs: err.retryAfterMs });
          break;
        case "auth":
          lease.release({ type: "auth_failed", message: err.message });
          log.warn("API key rejected; marking unavailable", { key: lease.label, status: err.status });
          break;
        case "timeout":
          lease.release({ type: "timeout" });
          break;
        case "server":
          lease.release({ type: "server_error", message: err.message });
          break;
        default:
          lease.release({ type: "client_error", message: err.message });
      }
      this.record(
        lease.label,
        input.model,
        item,
        { ...ZERO_USAGE },
        0,
        latencyMs,
        err.kind === "rate_limited" ? "rate_limited" : err.kind === "auth" ? "auth_error" : err.kind === "bad_request" ? "bad_request" : err.kind === "timeout" ? "timeout" : "server_error",
        err.message.slice(0, 200)
      );

      // auth failures are retried on a *different* key (this one is now invalid); others use backoff
      const retryable = err.retryable || err.kind === "auth";
      if (retryable && item.attempts < item.maxAttempts) {
        this.stats.retried++;
        const backoff = err.kind === "auth" ? 0 : Math.min(30_000, 1500 * 2 ** (item.attempts - 1)) * rng.range(0.75, 1.25);
        item.notBefore = this.now() + Math.max(backoff, err.retryAfterMs ?? 0);
        this.queue.push(item);
      } else {
        this.stats.failed++;
        item.reject(err);
      }
    } finally {
      this.inflight--;
      this.pump();
    }
  }

  private record(label: string, model: string, item: Pending, u: LlmUsage, cost: number, latencyMs: number, status: string, errorType: string | null) {
    try {
      this.o.db
        .prepare(
          `INSERT INTO api_usage (key_label, model, kind, char_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, thinking_tokens, web_searches, cost_usd, latency_ms, status, error_type, created_real)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(label, model, item.req.meta.kind, item.req.meta.charId ?? null, u.inputTokens, u.outputTokens, u.cacheReadTokens, u.cacheWriteTokens, u.thinkingTokens, u.webSearches ?? 0, cost, latencyMs, status, errorType, this.now());
      this.budgetCache = null;
    } catch (e) {
      log.error("failed to record usage", { err: String(e) });
    }
  }

  /** Persist a redacted key-status snapshot so the (separate) web process can display it. */
  persistKeyStatus(): void {
    const snap = this.o.keys.snapshot();
    const now = this.now();
    const up = this.o.db.prepare(
      `INSERT INTO api_key_status (label, fingerprint, state, inflight, requests, successes, rate_limited, auth_failures, errors, cooldown_until, last_error, last_used_real, updated_real)
       VALUES (@label,@fingerprint,@state,@inflight,@requests,@successes,@rateLimited,@authFailures,@errors,@cooldownUntil,@lastError,@lastUsedAt,@now)
       ON CONFLICT(label) DO UPDATE SET fingerprint=excluded.fingerprint, state=excluded.state, inflight=excluded.inflight, requests=excluded.requests,
         successes=excluded.successes, rate_limited=excluded.rate_limited, auth_failures=excluded.auth_failures, errors=excluded.errors,
         cooldown_until=excluded.cooldown_until, last_error=excluded.last_error, last_used_real=excluded.last_used_real, updated_real=excluded.updated_real`
    );
    this.o.db.transaction(() => {
      this.o.db.prepare(`DELETE FROM api_key_status WHERE label NOT IN (${snap.map(() => "?").join(",") || "''"})`).run(...snap.map((k) => k.label));
      for (const k of snap) up.run({ ...k, cooldownUntil: k.cooldownUntil || null, now });
    })();
  }
}
