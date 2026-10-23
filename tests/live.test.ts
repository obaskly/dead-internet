import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db";
import { EVENT_POLL_MS, LiveHub, SNAPSHOT_MS, type LiveEvent, type LiveListener, type LiveSnapshot } from "@/server/live";
import { recordEvent } from "@/server/world/events";
import { simNow } from "@/server/clock";
import { seededDb } from "./helpers";

function listener(): LiveListener & { events: LiveEvent[]; ticks: LiveSnapshot[]; polls: number } {
  const l = { events: [] as LiveEvent[], ticks: [] as LiveSnapshot[], polls: 0, onEvent: (e: LiveEvent) => void l.events.push(e), onTick: (s: LiveSnapshot) => void l.ticks.push(s), onPoll: () => void l.polls++ };
  return l;
}
let db: DB;
const say = (summary: string, isPublic = true) => recordEvent(db, { kind: "world", summary, simTime: simNow(db), isPublic });

beforeEach(() => {
  vi.useFakeTimers();
  db = seededDb();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the shared live hub", () => {
  it("does no work until somebody is listening, and stops when the last connection closes", () => {
    const hub = new LiveHub(() => db);
    expect(hub.running).toBe(false);
    const a = hub.subscribe(listener());
    const b = hub.subscribe(listener());
    expect(hub.running).toBe(true);
    expect(hub.size).toBe(2);
    a();
    expect(hub.running).toBe(true); // still one watcher
    b();
    expect(hub.running).toBe(false);
    expect(hub.size).toBe(0);
    a(); // closing twice is harmless
    expect(hub.running).toBe(false);
  });

  it("hands every new public event to every open connection exactly once, in order, and never to someone who joined later", () => {
    const hub = new LiveHub(() => db);
    const first = listener();
    hub.subscribe(first);
    say("one");
    say("two");
    vi.advanceTimersByTime(EVENT_POLL_MS + 50);
    expect(first.events.map((e) => e.summary)).toEqual(["one", "two"]);

    const late = listener();
    hub.subscribe(late); // joins after those two
    say("three");
    vi.advanceTimersByTime(EVENT_POLL_MS + 50);
    expect(first.events.map((e) => e.summary)).toEqual(["one", "two", "three"]);
    expect(late.events.map((e) => e.summary)).toEqual(["three"]);
    vi.advanceTimersByTime(EVENT_POLL_MS * 3); // nothing new ⇒ nothing repeated
    expect(first.events).toHaveLength(3);
    expect(late.events).toHaveLength(1);
  });

  it("starts from 'now' when the first connection opens, not from the beginning of history", () => {
    say("old news");
    const hub = new LiveHub(() => db);
    const l = listener();
    hub.subscribe(l);
    vi.advanceTimersByTime(EVENT_POLL_MS * 2);
    expect(l.events).toEqual([]);
  });

  it("never streams private events", () => {
    const hub = new LiveHub(() => db);
    const l = listener();
    hub.subscribe(l);
    say("secret", false);
    say("public");
    vi.advanceTimersByTime(EVENT_POLL_MS + 50);
    expect(l.events.map((e) => e.summary)).toEqual(["public"]);
  });

  it("reads the world once per tick and gives every connection the same snapshot (cost no longer grows with viewers)", () => {
    const hub = new LiveHub(() => db);
    const ls = Array.from({ length: 25 }, listener);
    ls.forEach((l) => hub.subscribe(l));
    vi.advanceTimersByTime(SNAPSHOT_MS + 50);
    for (const l of ls) expect(l.ticks).toHaveLength(1);
    expect(new Set(ls.map((l) => l.ticks[0])).size).toBe(1); // one object ⇒ computed once
    expect(ls[0].ticks[0]).toHaveProperty("sim");
    expect(ls[0].ticks[0]).toHaveProperty("workerAlive");
  });

  it("runs each connection's own check on every poll (the unread-message count is the only per-viewer thing)", () => {
    const hub = new LiveHub(() => db);
    const l = listener();
    hub.subscribe(l);
    vi.advanceTimersByTime(EVENT_POLL_MS * 3 + 50);
    expect(l.polls).toBe(3);
  });

  it("one broken connection can't stop the others, and a transient database error just skips a tick", () => {
    const hub = new LiveHub(() => db);
    const good = listener();
    hub.subscribe({ onEvent: () => { throw new Error("socket gone"); }, onTick: () => { throw new Error("socket gone"); }, onPoll: () => { throw new Error("socket gone"); } });
    hub.subscribe(good);
    say("still delivered");
    vi.advanceTimersByTime(SNAPSHOT_MS + 50);
    expect(good.events.map((e) => e.summary)).toEqual(["still delivered"]);
    expect(good.ticks).toHaveLength(1);

    let failing = true;
    const flaky = new LiveHub(() => {
      if (failing && flaky.running) throw new Error("database is locked");
      return db;
    });
    const l = listener();
    flaky.subscribe(l); // the first read (the start cursor) happens before it starts failing
    say("after a hiccup");
    vi.advanceTimersByTime(EVENT_POLL_MS + 50);
    expect(l.events).toEqual([]); // that tick failed quietly
    failing = false;
    vi.advanceTimersByTime(EVENT_POLL_MS + 50);
    expect(l.events.map((e) => e.summary)).toEqual(["after a hiccup"]); // and the next one caught up
  });
});
