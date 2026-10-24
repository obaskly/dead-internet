import { randomUUID } from "node:crypto";
import type { DB } from "../db";
import { readClock, simNow, updateClock } from "../clock";
import { STATIC } from "../config";
import { getFlag, getSettings, setFlag } from "../settings";
import { LlmGateway } from "../llm/gateway";
import { PERSON_PRIORITY } from "../llm/budget";
import { runAgentTurn } from "../agents/turn";
import { runReflection } from "../agents/reflect";
import { runChronicle } from "../agents/chronicle";
import { runScene } from "../agents/scene";
import { logger, type Logger } from "../util/log";
import { redact } from "../util/redact";
import { countAi } from "../world/characters";
import { claimJobs, failJob, queueStats, releaseLeasedBy, renewLeases, staggerOverdue, type Job } from "./scheduler";
import { runMaintenance } from "./maintenance";

export interface BackgroundService {
  tick(now: number): Promise<void>;
  status(): Record<string, unknown>;
}

export interface EngineOptions {
  db: DB;
  gateway: LlmGateway;
  /** called when the target population exceeds the current one */
  populate?: (count: number) => number;
  background?: BackgroundService | null;
  /** the news desk (runs alongside backups; reported separately) */
  news?: BackgroundService | null;
  log?: Logger;
  workerId?: string;
}

export type AiState = "ok" | "paused" | "no_keys" | "all_keys_invalid" | "budget_daily" | "budget_monthly" | "request_limit";

export class Engine {
  readonly workerId: string;
  private db: DB;
  private gateway: LlmGateway;
  private log: Logger;
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private stopping = false;
  private inflight = new Map<string, Promise<void>>();
  private lastFast = 0;
  private lastSlow = 0;
  private lastKeySave = 0;
  private lastRunning: boolean | null = null;
  private aiState: AiState = "ok";
  private aiMessage = "";
  private lastError: string | null = null;
  private lastMaint: Record<string, number> = {};
  private tickMs = 0;
  private startedReal = Date.now();
  private processed = 0;

  constructor(private o: EngineOptions) {
    this.db = o.db;
    this.gateway = o.gateway;
    this.workerId = o.workerId ?? randomUUID().slice(0, 8);
    this.log = (o.log ?? logger("engine")).child({ worker: this.workerId });
  }

  /** Refuse to run two schedulers against one database; wait briefly for a dying predecessor's heartbeat to go stale. */
  async acquireLock(waitMs = 25_000): Promise<{ ok: boolean; previousHeartbeat: number }> {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const r = this.db.prepare(`SELECT instance_id, heartbeat_real FROM worker_status WHERE id = 1`).get() as { instance_id: string | null; heartbeat_real: number | null } | undefined;
      const previousHeartbeat = r?.heartbeat_real ?? 0; // captured BEFORE we overwrite it: this is how downtime is measured
      const stale = !r || !r.heartbeat_real || Date.now() - r.heartbeat_real > STATIC.heartbeatStaleMs || r.instance_id === this.workerId;
      const graceful = r?.instance_id === null;
      if (stale || graceful) {
        this.db.prepare(
          `INSERT INTO worker_status (id, instance_id, pid, started_real, heartbeat_real, data) VALUES (1,?,?,?,?, '{}')
           ON CONFLICT(id) DO UPDATE SET instance_id=excluded.instance_id, pid=excluded.pid, started_real=excluded.started_real, heartbeat_real=excluded.heartbeat_real`
        ).run(this.workerId, process.pid, Date.now(), Date.now());
        return { ok: true, previousHeartbeat };
      }
      if (Date.now() > deadline) return { ok: false, previousHeartbeat };
      await new Promise((res) => setTimeout(res, 1000));
    }
  }

  start(): void {
    this.log.info("engine started");
    // deliberately NOT unref'd: this timer is what keeps the worker process alive
    this.timer = setInterval(() => void this.tick(), STATIC.workerTickMs);
    void this.tick();
  }

  private ownsLock(): boolean {
    const r = this.db.prepare(`SELECT instance_id FROM worker_status WHERE id = 1`).get() as { instance_id: string | null } | undefined;
    return r?.instance_id === this.workerId;
  }

  async tick(): Promise<void> {
    if (this.ticking || this.stopping) return;
    this.ticking = true;
    const t0 = Date.now();
    try {
      if (!this.ownsLock()) {
        this.log.error("another worker took over the scheduler lock; stopping this one");
        await this.stop();
        process.exit(0);
      }
      const s = getSettings(this.db, 500);
      const now = Date.now();

      // operator requests picked up from the control panel
      if (getFlag(this.db, "keys.recheck")) {
        this.gateway.keys.resetAll();
        setFlag(this.db, "keys.recheck", null);
        this.log.info("API keys re-enabled for re-checking by operator");
      }

      // keep the sim clock in step with the settings (re-anchoring means no jumps)
      const clock = readClock(this.db);
      if (!!clock.running !== s["sim.running"] || Math.abs(clock.speed - s["sim.speed"]) > 1e-9) {
        updateClock(this.db, { running: s["sim.running"], speed: s["sim.speed"] }, now);
      }
      // The control panel may already have re-anchored the clock itself, so detect resume from OUR last observation.
      if (this.lastRunning === false && s["sim.running"]) {
        const n = staggerOverdue(this.db, now, 60_000); // everything that came due while paused must not fire at once
        this.log.info("simulation resumed", { staggered: n });
      } else if (this.lastRunning === true && !s["sim.running"]) this.log.info("simulation paused");
      this.lastRunning = s["sim.running"];

      // renew leases of work we are still doing
      renewLeases(this.db, [...this.inflight.keys()], now, STATIC.leaseMs);

      if (s["sim.running"]) {
        const sNow = simNow(this.db, now);
        if (now - this.lastFast > 8_000) {
          this.lastFast = now;
          this.lastMaint = { ...this.lastMaint, ...runMaintenance(this.db, sNow, now, "fast") };
        }
        if (now - this.lastSlow > 25_000) {
          this.lastSlow = now;
          const target = s["population.target"];
          if (this.o.populate && countAi(this.db) < target) this.lastMaint.populated = this.o.populate(Math.min(3, target - countAi(this.db)));
          this.lastMaint = { ...this.lastMaint, ...runMaintenance(this.db, sNow, now, "slow") };
        }
        const avail = this.gateway.availability();
        if (avail.ok) {
          this.aiState = "ok";
          this.aiMessage = "";
          const room = s["llm.maxConcurrency"] - this.inflight.size;
          const backlog = this.gateway.queued;
          if (room > 0 && backlog < s["llm.maxConcurrency"] * 2) {
            for (const job of claimJobs(this.db, room, now, this.workerId, STATIC.leaseMs)) this.run(job);
          }
        } else {
          this.aiState = avail.reason;
          this.aiMessage = avail.message;
          // Only the residents' own share of the month's budget is gone: what a person is waiting on (a message, a reply, a whispered rumour) still runs
          const room = s["llm.maxConcurrency"] - this.inflight.size;
          if (avail.reason === "budget_monthly" && this.gateway.availability(PERSON_PRIORITY).ok && room > 0 && this.gateway.queued < s["llm.maxConcurrency"] * 2) {
            for (const job of claimJobs(this.db, room, now, this.workerId, STATIC.leaseMs, undefined, PERSON_PRIORITY)) this.run(job);
          }
        }
      } else {
        this.aiState = "paused";
        this.aiMessage = "Simulation paused by operator.";
      }

      if (now - this.lastKeySave > 3000) {
        this.lastKeySave = now;
        this.gateway.persistKeyStatus();
      }
      if (this.o.background && s["sim.running"]) await this.o.background.tick(now).catch((e) => this.log.warn("background service failed", { err: redact(e) }));
      if (this.o.news && s["sim.running"]) await this.o.news.tick(now).catch((e) => this.log.warn("news service failed", { err: redact(e) }));
      this.heartbeat(now);
    } catch (e) {
      this.lastError = redact(e).slice(0, 300);
      this.log.error("tick failed", { err: this.lastError });
    } finally {
      this.tickMs = Date.now() - t0;
      this.ticking = false;
    }
  }

  private run(job: Job): void {
    const deps = { db: this.db, gateway: this.gateway, log: this.log };
    const p = (async () => {
      try {
        if (job.kind === "agent_turn") await runAgentTurn(deps, job);
        else if (job.kind === "reflection") await runReflection(deps, job);
        else if (job.kind === "chronicle") await runChronicle(deps, job);
        else if (job.kind === "scene") await runScene(deps, job);
        else failJob(this.db, job, `unknown job kind ${job.kind}`);
        this.processed++;
      } catch (e) {
        this.lastError = redact(e).slice(0, 300);
        this.log.error("job crashed", { job: job.id, kind: job.kind, err: this.lastError });
        try {
          failJob(this.db, job, this.lastError);
        } catch {
          /* ignore */
        }
      } finally {
        this.inflight.delete(job.id);
      }
    })();
    this.inflight.set(job.id, p);
  }

  private heartbeat(now: number): void {
    const q = queueStats(this.db);
    const data = {
      aiState: this.aiState,
      aiMessage: this.aiMessage,
      inFlight: this.inflight.size,
      gatewayQueued: this.gateway.queued,
      gatewayActive: this.gateway.active,
      rpmUsed: this.gateway.rpmUsed(),
      queue: q,
      processed: this.processed,
      tickMs: this.tickMs,
      lastError: this.lastError,
      lastMaintenance: this.lastMaint,
      keysHealthy: this.gateway.keys.healthyCount(),
      keysTotal: this.gateway.keys.size,
      llm: this.gateway.stats,
      startedReal: this.startedReal,
      background: this.o.background?.status() ?? null,
      news: this.o.news?.status() ?? null,
    };
    this.db.prepare(`UPDATE worker_status SET heartbeat_real = ?, data = ? WHERE id = 1 AND instance_id = ?`).run(now, JSON.stringify(data), this.workerId);
  }

  /** Graceful shutdown: stop claiming, let in-flight work finish (bounded), return anything unfinished to the queue. */
  async stop(graceMs = 20_000): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.log.info("shutting down", { inflight: this.inflight.size });
    await Promise.race([Promise.allSettled([...this.inflight.values()]), new Promise((r) => setTimeout(r, graceMs))]);
    try {
      const released = releaseLeasedBy(this.db, this.workerId);
      if (released) this.log.info("returned unfinished jobs to the queue", { released });
      this.db.prepare(`UPDATE worker_status SET instance_id = NULL, heartbeat_real = ? WHERE id = 1 AND instance_id = ?`).run(Date.now(), this.workerId);
    } catch {
      /* db may already be closed */
    }
  }
}
