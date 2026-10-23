import { getDb, type DB } from "./db";
import { getEvents, getLiveSnapshot, latestEventSeq } from "./queries/world";

export type LiveEvent = ReturnType<typeof getEvents>[number];
export type LiveSnapshot = ReturnType<typeof getLiveSnapshot>;

export interface LiveListener {
  onEvent(e: LiveEvent): void;
  onTick(s: LiveSnapshot): void;
  /** Runs on every event poll, for the one thing that is per-viewer (a signed-in connection's unread-message count). */
  onPoll?(): void;
}

export const EVENT_POLL_MS = 1200;
export const SNAPSHOT_MS = 4000;

/**
 * One poller for the whole process, however many browsers are watching.
 *
 * Every live connection used to run its own event query every 1.2 s and its own set of COUNT(*) scans every 4 s, so the
 * database load grew with viewers x history (and the history never shrinks). Now the world is read once per tick and the
 * result is handed to every open connection. The timers only run while somebody is listening.
 */
export class LiveHub {
  private listeners = new Set<LiveListener>();
  private cursor = 0;
  private timers: NodeJS.Timeout[] = [];

  constructor(private readonly db: () => DB) {}

  get size(): number {
    return this.listeners.size;
  }
  get running(): boolean {
    return this.timers.length > 0;
  }
  /** What a connection that opens now should treat as "the present": it receives every public event after this. */
  get seq(): number {
    return this.cursor;
  }

  subscribe(l: LiveListener): () => void {
    if (!this.listeners.size) this.start();
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
      if (!this.listeners.size) this.stop();
    };
  }

  private start(): void {
    this.cursor = latestEventSeq(this.db());
    const poll = setInterval(() => this.poll(), EVENT_POLL_MS);
    const snap = setInterval(() => this.snapshot(), SNAPSHOT_MS);
    poll.unref?.();
    snap.unref?.();
    this.timers = [poll, snap];
  }

  private stop(): void {
    this.timers.forEach(clearInterval);
    this.timers = [];
  }

  private each(fn: (l: LiveListener) => void): void {
    for (const l of [...this.listeners]) {
      try {
        fn(l); // one broken connection must never stop the others
      } catch {
        /* that listener will be cleaned up when its stream closes */
      }
    }
  }

  poll(): void {
    try {
      for (const e of getEvents(this.db(), { after: this.cursor, limit: 60 })) {
        this.cursor = Math.max(this.cursor, e.seq);
        this.each((l) => l.onEvent(e));
      }
    } catch {
      /* transient (e.g. db busy): next tick */
    }
    this.each((l) => l.onPoll?.());
  }

  snapshot(): void {
    let s: LiveSnapshot;
    try {
      s = getLiveSnapshot(this.db());
    } catch {
      return;
    }
    this.each((l) => l.onTick(s));
  }
}

const g = globalThis as unknown as { __diLiveHub?: LiveHub };
/** Process-wide singleton (survives Next.js dev HMR via globalThis, like the database handle). */
export function getLiveHub(): LiveHub {
  return (g.__diLiveHub ??= new LiveHub(getDb));
}
