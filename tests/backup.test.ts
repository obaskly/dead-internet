import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { openDb, type DB } from "@/server/db";
import { MemoryStore, objectStoreFromEnv, S3Store, type ObjectStore } from "@/server/storage/bucket";
import { BackupService, archiveForeignSnapshot, characterProfile, flushJournal, flushProfiles, localHasWorld, restoreIfEmpty, snapshotDatabase } from "@/server/storage/backup";
import { registerUser } from "@/server/auth";
import { addMemory } from "@/server/world/memory";
import { createPost, sendMessage } from "@/server/world/social";
import { getFlag, setFlag } from "@/server/settings";
import { ensureWorldId } from "@/server/seed/world";
import { HOUR, MIN, simNow } from "@/server/clock";
import { ensureHomes } from "@/server/town/homes";
import { resolveEncounters } from "@/server/town/encounters";
import { clearTownContext } from "@/server/town/whereabouts";
import { count, idOf, seededDb, tmpDir } from "./helpers";

const dirs: string[] = [];
const newDir = () => { const d = tmpDir("di-bk-"); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const rows = (db: DB, t: string) => count(db, `SELECT COUNT(*) AS n FROM ${t}`);
const segments = async (store: ObjectStore, charId: string, table: string) => (await store.list(`characters/${charId}/${table}/`)).map((o) => o.key);
const readSeg = async (store: ObjectStore, key: string) => gunzipSync((await store.get(key))!).toString("utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

class FlakyStore extends MemoryStore {
  failing = true;
  async put(key: string, body: Buffer | string) {
    if (this.failing) throw new Error("bucket unreachable: ECONNRESET");
    return super.put(key, body);
  }
}

describe("object store configuration", () => {
  it("is off without credentials, and understands both Railway/AWS-style and BUCKET_* names", () => {
    expect(objectStoreFromEnv({} as NodeJS.ProcessEnv)).toBeNull();
    expect(objectStoreFromEnv({ AWS_S3_BUCKET_NAME: "b" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    const railway = objectStoreFromEnv({ AWS_S3_BUCKET_NAME: "b1", AWS_ACCESS_KEY_ID: "id", AWS_SECRET_ACCESS_KEY: "sec", AWS_ENDPOINT_URL: "https://storage.example", AWS_DEFAULT_REGION: "auto" } as unknown as NodeJS.ProcessEnv);
    expect(railway).toBeInstanceOf(S3Store);
    expect(railway!.describe()).toBe("s3:b1");
    expect(objectStoreFromEnv({ BUCKET_NAME: "b2", BUCKET_ACCESS_KEY_ID: "id", BUCKET_SECRET_ACCESS_KEY: "sec" } as unknown as NodeJS.ProcessEnv)!.describe()).toBe("s3:b2");
    expect(objectStoreFromEnv({ AWS_S3_BUCKET_NAME: "  ", AWS_ACCESS_KEY_ID: "id", AWS_SECRET_ACCESS_KEY: "sec" } as unknown as NodeJS.ProcessEnv)).toBeNull(); // blank counts as unset
  });
  it("the describe() label never contains credentials", () => {
    const s = objectStoreFromEnv({ AWS_S3_BUCKET_NAME: "b", AWS_ACCESS_KEY_ID: "AKIDSECRETID", AWS_SECRET_ACCESS_KEY: "SUPERSECRETVALUE" } as unknown as NodeJS.ProcessEnv)!;
    expect(s.describe()).not.toMatch(/AKID|SUPERSECRET/);
  });
});

describe("journal: every character's memory is written out, privately", () => {
  it("writes one segment per owner, advances its cursor, and then writes nothing until something new happens", async () => {
    const db = seededDb();
    const store = new MemoryStore();
    const first = await flushJournal(db, store);
    expect(first.rows).toBeGreaterThan(300);
    expect(first.files).toBeGreaterThan(50);
    const roz = idOf(db, "roz_codes");
    const mem = await readSeg(store, (await segments(store, roz, "memories"))[0]);
    expect(mem.length).toBe(rows(db, "memories") && count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ?`, roz));
    expect(await flushJournal(db, store)).toEqual({ rows: 0, files: 0 });
    addMemory(db, { charId: roz, kind: "episodic", content: "Brand new memory after the first flush", importance: 6, simTime: simNow(db) });
    const next = await flushJournal(db, store);
    expect(next.rows).toBe(1);
    const segs = await segments(store, roz, "memories");
    expect(segs).toHaveLength(2);
    expect((await readSeg(store, segs[1]))[0].content).toBe("Brand new memory after the first flush");
  });
  it("a character's folder contains only their own memories; a private DM appears only under its two participants", async () => {
    const db = seededDb();
    const a = idOf(db, "rosa_bakery"), b = idOf(db, "dr_vogel"), outsider = idOf(db, "leila_h");
    sendMessage(db, { fromId: a, toId: b, text: "PRIVATE-DM-MARKER-7731 Dottore, eat something", delayMs: 0 });
    const store = new MemoryStore();
    await flushJournal(db, store);
    for (const [key, v] of store.objects) {
      if (!key.startsWith("characters/")) continue;
      const body = gunzipSync(v.body).toString("utf8");
      const owner = key.split("/")[1];
      if (body.includes("PRIVATE-DM-MARKER-7731")) expect([a, b], key).toContain(owner);
      if (key.includes("/memories/")) for (const row of body.split("\n").filter(Boolean).map((l) => JSON.parse(l))) expect(row.char_id, key).toBe(owner);
    }
    const outsiderBlob = (await Promise.all((await store.list(`characters/${outsider}/`)).map(async (o) => gunzipSync((await store.get(o.key))!).toString("utf8")))).join("\n");
    expect(outsiderBlob).not.toContain("PRIVATE-DM-MARKER-7731");
    expect(await segments(store, a, "interactions")).not.toHaveLength(0);
    expect(await segments(store, b, "interactions")).not.toHaveLength(0);
  });
  it("is at-least-once: a failed upload does not advance the cursor, and the next attempt writes everything", async () => {
    const db = seededDb();
    const store = new FlakyStore();
    await expect(flushJournal(db, store)).rejects.toThrow(/unreachable/);
    expect(getFlag(db, "journal.memories")).toBeNull();
    store.failing = false;
    const r = await flushJournal(db, store);
    expect(r.rows).toBeGreaterThan(300);
    expect(Number(getFlag(db, "journal.memories"))).toBe(count(db, `SELECT MAX(seq) AS n FROM memories`));
  });
  it("pages through a large backlog (more than one batch) without losing rows", async () => {
    const db = seededDb();
    const who = idOf(db, "roz_codes");
    const ins = db.prepare(`INSERT INTO memories (id, char_id, kind, content, importance, sim_time, created_real) VALUES (?, ?, 'episodic', ?, 3, 0, 0)`);
    db.transaction(() => { for (let i = 0; i < 4500; i++) ins.run(`mem_bulk_${i}`, who, `bulk memory ${i}`); })();
    const store = new MemoryStore();
    await flushJournal(db, store);
    let total = 0;
    for (const k of await segments(store, who, "memories")) total += (await readSeg(store, k)).length;
    expect(total).toBe(count(db, `SELECT COUNT(*) AS n FROM memories WHERE char_id = ?`, who));
  });
  it("writes a readable profile per character, only when it changed, with no credentials in it", async () => {
    const db = seededDb();
    registerUser(db, { username: "visitor_p", password: "a-very-secret-passphrase", name: "Visitor" });
    const store = new MemoryStore();
    const n = await flushProfiles(db, store);
    expect(n).toBe(51);
    expect(await flushProfiles(db, store)).toBe(0);
    for (const [k, v] of store.objects) if (k.endsWith("profile.json")) expect(v.body.toString()).not.toMatch(/password|a-very-secret|scrypt|token_hash/i);
    const p = characterProfile(db, idOf(db, "roz_codes"))!;
    expect(p.counts).toMatchObject({ memories: expect.any(Number), posts: expect.any(Number) });
    expect(characterProfile(db, "chr_missing")).toBeNull();
  });
});

describe("snapshot and restore: the world survives losing the disk", () => {
  async function backedUp() {
    const db = seededDb();
    const store = new MemoryStore();
    await flushJournal(db, store);
    await snapshotDatabase(db, store);
    return { db, store };
  }

  it("restores the complete world from the bucket into an empty volume", async () => {
    const { db, store } = await backedUp();
    const dir = newDir();
    const file = path.join(dir, "data", "dead-internet.db");
    const r = await restoreIfEmpty(store, file);
    expect(r).toMatchObject({ restored: true, reason: "restored from bucket snapshot" });
    expect(fs.existsSync(file + ".restoring")).toBe(false);
    const re = openDb(file);
    for (const t of ["characters", "memories", "interactions", "relationships", "posts", "communities", "storylines", "claims", "person_facts", "jobs"]) expect(rows(re, t), t).toBe(rows(db, t));
    expect(getFlag(re, "world.id")).toBe(getFlag(db, "world.id"));
    const roz = idOf(db, "roz_codes");
    expect((re.prepare(`SELECT identity FROM characters WHERE id = ?`).get(roz) as any).identity).toBe((db.prepare(`SELECT identity FROM characters WHERE id = ?`).get(roz) as any).identity);
    expect(re.prepare(`SELECT COUNT(*) AS n FROM memories_fts WHERE memories_fts MATCH 'pedant OR Dax'`).get()).toBeTruthy(); // full-text index came along too
    expect(re.pragma("integrity_check", { simple: true })).toBe("ok");
    re.close();
  });

  it("also recovers what happened AFTER the last snapshot, from the journal — no memory is lost, none is duplicated", async () => {
    const { db, store } = await backedUp();
    const roz = idOf(db, "roz_codes"), dax = idOf(db, "daxattack");
    const m = addMemory(db, { charId: roz, kind: "episodic", content: "After the snapshot: Dax finally admitted the number was wrong", importance: 8, people: [dax], simTime: simNow(db) });
    createPost(db, { authorId: roz, text: "@daxattack so we are agreed then", source: "agent" });
    sendMessage(db, { fromId: dax, toId: roz, text: "agreed. sorry.", delayMs: 0 });
    await flushJournal(db, store); // newer than the snapshot
    const file = path.join(newDir(), "db.sqlite");
    const r = await restoreIfEmpty(store, file);
    expect(r.replayed).toBeGreaterThanOrEqual(3);
    const re = openDb(file);
    expect(rows(re, "memories")).toBe(rows(db, "memories"));
    expect(rows(re, "interactions")).toBe(rows(db, "interactions"));
    expect((re.prepare(`SELECT content FROM memories WHERE id = ?`).get(m) as any).content).toMatch(/finally admitted/);
    expect(count(re, `SELECT COUNT(*) AS n FROM memory_people WHERE memory_id = ? AND person_id = ?`, m, dax)).toBe(1);
    expect(count(re, `SELECT COUNT(*) AS n FROM interactions WHERE text = 'agreed. sorry.'`)).toBe(1);
    expect(count(re, `SELECT COUNT(*) AS n FROM memories_fts WHERE memories_fts MATCH 'finally admitted'`)).toBe(1);
    // seqs are preserved, so the journal cursor stays valid for the restored world
    expect(count(re, `SELECT MAX(seq) AS n FROM memories`)).toBe(count(db, `SELECT MAX(seq) AS n FROM memories`));
    expect(Number(getFlag(re, "journal.memories"))).toBe(count(re, `SELECT MAX(seq) AS n FROM memories`));
    re.close();
  });

  it("the run-ins of the town after the last snapshot are kept too, once each, with their memories", async () => {
    const { db, store } = await backedUp();
    ensureHomes(db);
    clearTownContext();
    const from = Date.UTC(2026, 9, 23, 17, 0); // a Friday evening: plenty of the town is out
    for (let t = from; t < from + 5 * HOUR; t += 25 * MIN) resolveEncounters(db, t, t, { every: 0 });
    const n = rows(db, "encounters");
    expect(n).toBeGreaterThan(2);
    await flushJournal(db, store);
    const file = path.join(newDir(), "db.sqlite");
    await restoreIfEmpty(store, file);
    const re = openDb(file);
    expect(rows(re, "encounters")).toBe(n);
    expect(rows(re, "memories")).toBe(rows(db, "memories"));
    expect(count(re, `SELECT COUNT(*) AS n FROM interactions WHERE kind = 'meeting' AND is_private = 0`)).toBe(0);
    expect(count(re, `SELECT COUNT(*) AS n FROM interactions WHERE kind = 'meeting'`)).toBe(count(db, `SELECT COUNT(*) AS n FROM interactions WHERE kind = 'meeting'`));
    expect(Number(getFlag(re, "journal.encounters"))).toBe(count(re, `SELECT MAX(seq) AS n FROM encounters`));
    re.close();
  });

  it("does nothing when the disk already has a world (it never overwrites live data), and says why", async () => {
    const { store } = await backedUp();
    const file = path.join(newDir(), "db.sqlite");
    await restoreIfEmpty(store, file);
    const re = openDb(file);
    addMemory(re, { charId: idOf(re, "roz_codes"), kind: "episodic", content: "local-only fresh memory", simTime: 1 });
    re.close();
    const again = await restoreIfEmpty(store, file);
    expect(again).toEqual({ restored: false, replayed: 0, reason: "local database already has data" });
    const chk = openDb(file);
    expect(count(chk, `SELECT COUNT(*) AS n FROM memories WHERE content = 'local-only fresh memory'`)).toBe(1);
    chk.close();
  });

  it("an empty or brand-new bucket is not an error and creates nothing", async () => {
    const file = path.join(newDir(), "x", "db.sqlite");
    expect(await restoreIfEmpty(new MemoryStore(), file)).toEqual({ restored: false, replayed: 0, reason: "no snapshot in bucket" });
    expect(fs.existsSync(file)).toBe(false);
  });

  it("replaces a zero-byte or corrupt local file left by an interrupted start", async () => {
    const { store, db } = await backedUp();
    const file = path.join(newDir(), "db.sqlite");
    fs.writeFileSync(file, "");
    expect((await restoreIfEmpty(store, file)).restored).toBe(true);
    const re = openDb(file);
    expect(rows(re, "characters")).toBe(rows(db, "characters"));
    re.close();
    const file2 = path.join(newDir(), "db2.sqlite");
    fs.writeFileSync(file2, "this is not a sqlite database at all");
    expect((await restoreIfEmpty(store, file2)).restored).toBe(true);
    expect(localHasWorld(file2)).toBe(true);
  });

  it("survives damaged journal segments: bad lines and unreadable files are skipped, everything else is restored", async () => {
    const { db, store } = await backedUp();
    const roz = idOf(db, "roz_codes");
    addMemory(db, { charId: roz, kind: "episodic", content: "good memory one after snapshot", simTime: simNow(db) });
    await flushJournal(db, store);
    const key = (await segments(store, roz, "memories")).pop()!;
    const lines = gunzipSync((await store.get(key))!).toString().split("\n");
    await store.put(key, gzipSync(["{not json", ...lines, "{\"half\":"].join("\n")));
    addMemory(db, { charId: roz, kind: "episodic", content: "good memory two after snapshot", simTime: simNow(db) });
    await flushJournal(db, store);
    const bad = (await segments(store, roz, "memories")).pop()!;
    const goodBody = (await store.get(bad))!;
    await store.put(bad.replace(/\/(\d{10})-(\d{10})/, "/0000999999-0000999999"), Buffer.from("this is not gzip")); // an unreadable segment too
    const file = path.join(newDir(), "db.sqlite");
    const r = await restoreIfEmpty(store, file);
    expect(r.restored).toBe(true);
    expect(r.reason).toMatch(/unreadable segment/);
    const re = openDb(file);
    expect(count(re, `SELECT COUNT(*) AS n FROM memories WHERE content = 'good memory one after snapshot'`)).toBe(1);
    expect(count(re, `SELECT COUNT(*) AS n FROM memories WHERE content = 'good memory two after snapshot'`)).toBe(1);
    expect(rows(re, "characters")).toBe(50);
    re.close();
    void goodBody;
  });

  it("a crash during restore leaves no half-world behind: the next attempt starts clean", async () => {
    const { store } = await backedUp();
    const file = path.join(newDir(), "db.sqlite");
    fs.writeFileSync(file + ".restoring", "partial garbage from a killed process");
    fs.writeFileSync(file + ".restoring-wal", "junk");
    expect(localHasWorld(file)).toBe(false); // the final path was never touched
    const r = await restoreIfEmpty(store, file);
    expect(r.restored).toBe(true);
    expect(localHasWorld(file)).toBe(true);
    expect(fs.existsSync(file + ".restoring")).toBe(false);
  });

  it("keeps only the 8 newest history snapshots but always refreshes 'latest'", async () => {
    const db = seededDb();
    const store = new MemoryStore();
    for (let i = 0; i < 11; i++) await snapshotDatabase(db, store, Date.UTC(2026, 9, 27, 0, i));
    const hist = await store.list("snapshots/history/");
    expect(hist).toHaveLength(8);
    expect(hist[0].key).toContain("2026-10-27T00-03");
    const meta = JSON.parse((await store.get("snapshots/latest.json"))!.toString());
    expect(meta.at).toBe(new Date(Date.UTC(2026, 9, 27, 0, 10)).toISOString());
    expect(meta.worldId).toBe(getFlag(db, "world.id"));
  }, 120_000); // eleven full snapshots of a seeded world: slow when the whole suite runs in parallel
});

describe("a saved world is never overwritten by a different one", () => {
  it("worlds created before identities existed get one, once, and keep it", () => {
    const db = seededDb();
    setFlag(db, "world.id", null);
    expect(getFlag(db, "world.id")).toBeNull();
    const id = ensureWorldId(db);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(ensureWorldId(db)).toBe(id);
    expect(getFlag(db, "world.id")).toBe(id);
  });
  it("archives a foreign snapshot before the new world's first upload; leaves the same world's alone", async () => {
    const saved = seededDb();
    const store = new MemoryStore();
    await snapshotDatabase(saved, store);
    const original = (await store.get("snapshots/latest.db.gz"))!;
    expect(await archiveForeignSnapshot(saved, store)).toBe(false); // same world: nothing to protect
    const other = seededDb();
    setFlag(other, "world.id", "brand-new-world-id");
    expect(await archiveForeignSnapshot(other, store, Date.UTC(2026, 9, 27))).toBe(true);
    const arch = await store.list("snapshots/superseded/");
    expect(arch).toHaveLength(1);
    expect(arch[0].key).toContain(getFlag(saved, "world.id")!);
    expect((await store.get(arch[0].key))!.equals(original)).toBe(true);
  });
  it("is a no-op when there is nothing to protect (empty bucket, legacy manifest, unreadable manifest)", async () => {
    const db = seededDb();
    const store = new MemoryStore();
    expect(await archiveForeignSnapshot(db, store)).toBe(false);
    await store.put("snapshots/latest.json", JSON.stringify({ at: "x" }));
    await store.put("snapshots/latest.db.gz", Buffer.from("x"));
    expect(await archiveForeignSnapshot(db, store)).toBe(false);
    await store.put("snapshots/latest.json", "}{");
    expect(await archiveForeignSnapshot(db, store)).toBe(false);
  });
  it("the backup service runs that guard before its first snapshot, so a fresh seed can't erase the saved one", async () => {
    const saved = seededDb();
    const store = new MemoryStore();
    await snapshotDatabase(saved, store);
    const fresh = seededDb();
    setFlag(fresh, "world.id", "fresh-volume-world");
    const svc = new BackupService(fresh, store, { flushMs: 1, snapshotMs: 1 });
    await svc.tick(Date.now());
    expect(await store.list("snapshots/superseded/")).toHaveLength(1);
    expect(JSON.parse((await store.get("snapshots/latest.json"))!.toString()).worldId).toBe("fresh-volume-world");
  });
});

describe("the background backup service", () => {
  it("flushes and snapshots on its own schedule, and reports status", async () => {
    const db = seededDb();
    const store = new MemoryStore();
    const svc = new BackupService(db, store, { flushMs: 1000, snapshotMs: 10_000 });
    expect(svc.status()).toMatchObject({ enabled: true, store: "memory" });
    await svc.tick(100_000);
    expect(await store.get("snapshots/latest.db.gz")).toBeTruthy();
    expect(svc.status()).toMatchObject({ lastJournalAt: 100_000, lastError: null });
    expect((svc.status() as any).lastJournalRows).toBeGreaterThan(300);
    const putCount = store.objects.size;
    await svc.tick(100_500); // too soon: nothing happens
    expect(store.objects.size).toBe(putCount);
    addMemory(db, { charId: idOf(db, "roz_codes"), kind: "episodic", content: "something new to remember", simTime: 5 });
    await svc.tick(101_500);
    expect((svc.status() as any).lastJournalRows).toBe(1);
  });
  it("an unreachable bucket never throws into the engine; it records the error (without secrets) and recovers", async () => {
    const db = seededDb();
    const store = new FlakyStore();
    const svc = new BackupService(db, store, { flushMs: 1, snapshotMs: 1 });
    await expect(svc.tick(1000)).resolves.toBeUndefined();
    expect((svc.status() as any).lastError).toMatch(/unreachable/);
    store.failing = false;
    await svc.tick(5000);
    expect((svc.status() as any).lastError).toBeNull();
    expect(await store.get("snapshots/latest.db.gz")).toBeTruthy();
  });
  it("a final flush on shutdown writes the unjournaled tail and a fresh snapshot, and never throws", async () => {
    const db = seededDb();
    const store = new MemoryStore();
    const svc = new BackupService(db, store);
    const m = addMemory(db, { charId: idOf(db, "roz_codes"), kind: "episodic", content: "last words before shutdown", simTime: 5 })!;
    await svc.finalFlush();
    expect(await store.get("snapshots/latest.db.gz")).toBeTruthy();
    const file = path.join(newDir(), "db.sqlite");
    await restoreIfEmpty(store, file);
    const re = openDb(file);
    expect(count(re, `SELECT COUNT(*) AS n FROM memories WHERE id = ?`, m)).toBe(1);
    re.close();
    await expect(new BackupService(db, new FlakyStore()).finalFlush()).resolves.toBeUndefined();
  });
});
