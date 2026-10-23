import type { DB } from "../db";
import { getSettings } from "../settings";
import { logger } from "../util/log";
import { redact } from "../util/redact";
import type { BackgroundService } from "../sim/engine";
import { httpFetcher, ingestNews, newsPostedSince, type Fetcher } from "./ingest";

const log = logger("news");

/** Runs inside the worker: pulls headlines on a schedule, never throws into the engine, and reports what it's doing. */
export class NewsService implements BackgroundService {
  private lastRun = 0;
  private busy = false;
  private started: number;
  private info: Record<string, unknown> = { enabled: true, lastRunAt: null, lastPosted: 0, lastError: null, runs: 0 };

  constructor(private db: DB, private fetcher: Fetcher = httpFetcher(), private opts: { startDelayMs?: number } = {}) {
    this.started = Date.now();
  }

  status() {
    return this.info;
  }

  async tick(now: number): Promise<void> {
    if (this.busy) return;
    const s = getSettings(this.db);
    if (!s["news.enabled"] || s["news.perDay"] <= 0) {
      this.info = { ...this.info, enabled: false };
      return;
    }
    const gap = s["news.intervalMin"] * 60_000;
    if (this.lastRun ? now - this.lastRun < gap : now - this.started < (this.opts.startDelayMs ?? 20_000)) return;
    this.busy = true;
    this.lastRun = now;
    try {
      const r = await ingestNews(this.db, { fetch: this.fetcher, now: () => now });
      this.info = {
        enabled: true, lastRunAt: now, lastPosted: r.posted.length, lastError: r.errors.length && !r.posted.length ? r.errors[0] : null,
        runs: Number(this.info.runs ?? 0) + 1, postedToday: newsPostedSince(this.db, now - 24 * 3_600_000), capped: r.capped,
      };
    } catch (e) {
      this.info = { ...this.info, lastRunAt: now, lastError: redact(e).slice(0, 160) };
      log.warn("news pull failed (will retry)", { err: redact(e).slice(0, 160) });
    } finally {
      this.busy = false;
    }
  }
}
