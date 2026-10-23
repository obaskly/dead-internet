import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { openDb, type DB } from "@/server/db";
import { MemoryStore, type ObjectStore } from "@/server/storage/bucket";
import { flushJournal, restoreIfEmpty, snapshotDatabase, localHasWorld } from "@/server/storage/backup";
import { applyWorldGeneration, bucketGeneration, purgeBucketWorld, readLocalGeneration, wipeLocalWorld } from "@/server/storage/generation";
import { seedWorld } from "@/server/seed/world";
import { getFlag, setFlag } from "@/server/settings";
import { setRng, seededRng } from "@/server/util/rng";
import { blankDb, count, idOf, seededDb, tmpDir } from "./helpers";

const dirs: string[] = [];
const dir = () => { const d = tmpDir("di-gen-"); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

/** Write a seeded world to a real file, optionally tagged with a generation, and back it up to the store. */
async function liveWorld(file: string, store: ObjectStore | null, generation?: string, prehistory = true) {
  setRng(seededRng(3));
  const db = openDb(file);
  seedWorld(db, { now: Date.now(), prehistory });
  if (generation) setFlag(db, "world.generation", generation);
  if (store) { await flushJournal(db, store); await snapshotDatabase(db, store); }
  db.close();
  setRng(null);
}
class FailingDelete extends MemoryStore {
  async delete(key: string) { if (key === "snapshots/latest.json") throw new Error("boom while deleting the manifest"); return super.delete(key); }
}
class Unreachable extends MemoryStore {
  async list(): Promise<never> { throw new Error("bucket unreachable: ECONNRESET"); }
  async get(): Promise<never> { throw new Error("bucket unreachable: ECONNRESET"); }
}

describe("a blank launch", () => {
  it("has 50 residents with their character sheets and offline ties, and NO shared online history at all", () => {
    const db = blankDb();
    expect(count(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='ai'`)).toBe(50);
    for (const t of ["posts", "post_topics", "reactions", "events", "storylines", "claims", "beliefs", "messages", "conversations", "notifications", "web_searches", "api_usage", "agent_actions"]) expect(count(db, `SELECT COUNT(*) AS n FROM ${t}`), t).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM interactions WHERE kind <> 'backstory'`)).toBe(0); // nobody has said anything to anybody yet
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE source <> 'seed'`)).toBe(0); // only the life each person arrived with
    expect(count(db, `SELECT COUNT(*) AS n FROM relationships`)).toBeGreaterThan(100); // but they do know their own friends, family and colleagues
    expect(count(db, `SELECT COUNT(*) AS n FROM communities`)).toBeGreaterThanOrEqual(12);
    expect(count(db, `SELECT COUNT(*) AS n FROM jobs WHERE kind='agent_turn' AND status='queued'`)).toBe(50);
  });
  it("the demo backstory is still available on request (and is what the other tests use)", () => {
    const db = seededDb();
    expect(count(db, `SELECT COUNT(*) AS n FROM posts WHERE source='seed'`)).toBeGreaterThan(40);
    expect(count(db, `SELECT COUNT(*) AS n FROM storylines`)).toBeGreaterThanOrEqual(6);
  });
  it("every public read works on an empty world (no crashes, sensible empties)", async () => {
    const db = blankDb();
    const { getFeed, listPeople, search } = await import("@/server/queries/social");
    const { getStatus, getEvents, listStorylines, networkGraph } = await import("@/server/queries/world");
    const { computeTrends } = await import("@/server/world/trends");
    expect(getFeed(db, { limit: 30 })).toEqual([]);
    expect(getEvents(db, { limit: 50 })).toEqual([]);
    expect(listStorylines(db)).toEqual([]);
    expect(computeTrends(db, Date.now())).toEqual([]);
    expect(listPeople(db).length).toBe(50);
    expect(networkGraph(db).nodes).toHaveLength(50);
    expect(search(db, "anything").posts).toEqual([]);
    expect(getStatus(db).population.residents).toBe(50);
  });
});

describe("WORLD_GENERATION: a deliberate, complete reset", () => {
  it("does nothing when it isn't set", async () => {
    const f = path.join(dir(), "w.db");
    await liveWorld(f, null);
    expect(await applyWorldGeneration(null, f, undefined)).toEqual({ action: "none", purged: 0 });
    expect(await applyWorldGeneration(null, f, "   ")).toEqual({ action: "none", purged: 0 });
    expect(localHasWorld(f)).toBe(true);
  });
  it("wipes a world that predates generations: the disk AND every snapshot, journal and archive in the bucket", async () => {
    const f = path.join(dir(), "w.db");
    const store = new MemoryStore();
    await liveWorld(f, store);
    await store.put("snapshots/superseded/old.db.gz", Buffer.from("x"));
    expect(store.objects.size).toBeGreaterThan(100);
    expect(readLocalGeneration(f)).toBeNull();
    const r = await applyWorldGeneration(store, f, "2");
    expect(r.action).toBe("reset");
    expect(r.purged).toBeGreaterThan(100);
    expect(store.objects.size).toBe(0); // nothing of the old world remains
    for (const suffix of ["", "-wal", "-shm"]) expect(fs.existsSync(f + suffix)).toBe(false);
  });
  it("is one-shot: once the new world carries the generation, restarts leave it (and the bucket) alone", async () => {
    const f = path.join(dir(), "w.db");
    const store = new MemoryStore();
    await liveWorld(f, store, "2");
    const before = store.objects.size;
    expect(await applyWorldGeneration(store, f, "2")).toEqual({ action: "current", purged: 0 });
    expect(await applyWorldGeneration(store, f, " 2 ")).toEqual({ action: "current", purged: 0 }); // whitespace tolerant
    expect(store.objects.size).toBe(before);
    expect(localHasWorld(f)).toBe(true);
  });
  it("a changed value resets again (generation 2 → 3)", async () => {
    const f = path.join(dir(), "w.db");
    const store = new MemoryStore();
    await liveWorld(f, store, "2");
    expect((await applyWorldGeneration(store, f, "3")).action).toBe("reset");
    expect(store.objects.size).toBe(0);
    expect(localHasWorld(f)).toBe(false);
  });
  it("without a bucket it simply wipes the local world", async () => {
    const f = path.join(dir(), "w.db");
    await liveWorld(f, null);
    expect(await applyWorldGeneration(null, f, "2")).toEqual({ action: "reset", purged: 0 });
    expect(fs.existsSync(f)).toBe(false);
  });
  it("with no local world but a stale one in the bucket (a fresh volume), the bucket is purged so it can't be restored", async () => {
    const f = path.join(dir(), "w.db");
    const store = new MemoryStore();
    await liveWorld(f, store, "1");
    wipeLocalWorld(f); // volume lost
    expect((await applyWorldGeneration(store, f, "2")).action).toBe("purged-bucket");
    expect(store.objects.size).toBe(0);
    expect(await restoreIfEmpty(store, f)).toMatchObject({ restored: false, reason: "no snapshot in bucket" });
    // a bucket that already belongs to the requested generation is left strictly alone, and still restores
    const store2 = new MemoryStore();
    const g = path.join(dir(), "g.db");
    await liveWorld(g, store2, "2");
    wipeLocalWorld(g);
    expect((await applyWorldGeneration(store2, g, "2")).action).toBe("none");
    expect((await restoreIfEmpty(store2, g)).restored).toBe(true);
  });
  it("an empty bucket and an empty disk is just a normal first start", async () => {
    const f = path.join(dir(), "w.db");
    expect(await applyWorldGeneration(new MemoryStore(), f, "2")).toEqual({ action: "none", purged: 0 });
  });
  it("if the bucket can't be reached, it throws and leaves the local world UNTOUCHED (the caller refuses to start)", async () => {
    const f = path.join(dir(), "w.db");
    await liveWorld(f, null);
    await expect(applyWorldGeneration(new Unreachable(), f, "2")).rejects.toThrow(/unreachable/);
    expect(localHasWorld(f)).toBe(true);
  });
  it("a purge interrupted at the very end is detectable and finishes on the next start (manifest is deleted last)", async () => {
    const f = path.join(dir(), "w.db");
    const store = new FailingDelete();
    await liveWorld(f, store, "1");
    wipeLocalWorld(f);
    await expect(purgeBucketWorld(store)).rejects.toThrow(/manifest/);
    expect((await store.list("characters/")).length).toBe(0); // journals already gone...
    expect(await store.get("snapshots/latest.json")).toBeTruthy(); // ...but the manifest still flags the stale world
    expect((await bucketGeneration(store)).generation).toBe("1");
    const healed = new MemoryStore();
    for (const [k, v] of store.objects) healed.objects.set(k, v);
    expect((await applyWorldGeneration(healed, f, "2")).action).toBe("purged-bucket");
    expect(healed.objects.size).toBe(0);
  });
  it("the manifest records the generation; legacy manifests without one count as stale", async () => {
    const store = new MemoryStore();
    const db = seededDb();
    setFlag(db, "world.generation", "7");
    await snapshotDatabase(db, store);
    expect(await bucketGeneration(store)).toEqual({ exists: true, generation: "7" });
    await store.put("snapshots/latest.json", JSON.stringify({ at: "x" }));
    expect(await bucketGeneration(store)).toEqual({ exists: true, generation: null });
    await store.put("snapshots/latest.json", "}{");
    expect(await bucketGeneration(store)).toEqual({ exists: true, generation: null });
    expect(await bucketGeneration(new MemoryStore())).toEqual({ exists: false, generation: null });
  });
  it("restoring a new world never mixes in leftover journal segments from a different world", async () => {
    const store = new MemoryStore();
    const f = path.join(dir(), "w.db");
    await liveWorld(f, store, "2", false);
    const stray = `characters/chr_from_another_world/memories/0000009998-0000009999.jsonl.gz`;
    await store.put(stray, gzipSync(JSON.stringify({ id: "mem_stray", seq: 9999, char_id: "chr_from_another_world", kind: "episodic", content: "STRAY-MEMORY-FROM-OLD-WORLD", importance: 5, sim_time: 0, created_real: 0 })));
    wipeLocalWorld(f);
    const r = await restoreIfEmpty(store, f);
    expect(r.restored).toBe(true);
    const db = openDb(f);
    expect(count(db, `SELECT COUNT(*) AS n FROM memories WHERE content LIKE 'STRAY-MEMORY%'`)).toBe(0);
    expect(count(db, `SELECT COUNT(*) AS n FROM characters`)).toBe(50);
    db.close();
  });
  it("a reset followed by a brand-new world gives residents NO trace of the old one", async () => {
    const f = path.join(dir(), "w.db");
    const store = new MemoryStore();
    await liveWorld(f, store, "1", true);
    const old = openDb(f);
    const oldIds = new Set((old.prepare(`SELECT id FROM characters`).all() as { id: string }[]).map((r) => r.id));
    expect(count(old, `SELECT COUNT(*) AS n FROM posts`)).toBeGreaterThan(40);
    old.close();
    expect((await applyWorldGeneration(store, f, "2")).action).toBe("reset");
    await liveWorld(f, store, "2", false); // what the worker does next: seed blank, tag, back up
    const fresh = openDb(f);
    expect(count(fresh, `SELECT COUNT(*) AS n FROM posts`)).toBe(0);
    expect(count(fresh, `SELECT COUNT(*) AS n FROM interactions WHERE kind <> 'backstory'`)).toBe(0);
    expect(getFlag(fresh, "world.generation")).toBe("2");
    fresh.close();
    // and the bucket only contains the new world
    for (const o of await store.list("characters/")) expect(oldIds.has(o.key.split("/")[1])).toBe(false);
    expect(await bucketGeneration(store)).toEqual({ exists: true, generation: "2" });
    expect(idOf(seededDb(), "roz_codes")).toBeTruthy();
  });
});
