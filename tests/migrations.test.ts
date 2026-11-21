import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { driftedMigrations, migrate, migrationChecksum, openDb } from "@/server/db";
import { MIGRATIONS } from "@/server/db/migrations";

/**
 * Every migration that has shipped is frozen. If this test fails because you edited one, DON'T update the hash:
 * undo the edit and add a new migration instead (databases that already ran the old SQL will never run the edited one).
 * A NEW migration just needs a new line here.
 */
const SHIPPED: Record<string, string> = {
  "001_init": "a7025ec05561d585f3848e00917e2562714b1a4b206d262ab4a901d29ab9c222",
  "002_ledger_search": "df212aa74cd4dd225c6acdc0f0edcb6693775b790f276646d3e77fcf204c6c62",
  "003_histories": "37341f385dca84d241cc4ea4b9d24b3d3e675094aff77a375fb2624bf85a4a70",
  "004_news": "12890a9adc7dc4f230af19551d4a5710adf9568a34e8e888dceb2a607c5f2a3d",
  "005_events_public_index": "8095d20a4cc921a0eb91ee6cd085d64d17d3966c94b2f5b393e5155f615bbb39",
  "006_spotter_rumours": "8987be0a17d20c1c3d7154a50722c9faf6ff4aab215738e3bb63a5a931f956a4",
  "007_anonymous_rumours": "ec2efbfbdb3a00c568a01aafb398bb17c82313066e99473273a72b1516e49a8f",
  "008_guest_accounts": "86600231396b03c0d7e177ae208eb18124ba0b28ef73776f435ca92626f88000",
  "009_town_life": "5880998fee7b9be2322bfed23094f5a22bb170c0804a895afb6979c21fbd3c53",
  "010_plans_errands": "23dcc3c18dcaaabb5fddc97182cca2a7155196aad11211038610420e33cdc30a",
  "011_scenes": "825de8363800116ae5ebe4070a4baa2a1080b818c74613f29fd1b97b96e8a031",
  "012_life": "b915f0bcc15c8dd8db6390450a3f3ad0e1ee31c7416c8093077d1129a663236d",
  "013_economy_health_kin": "c7e70c1941ea68f78cc4dfc72d2cc54d5f807b8fe70ed72b0f86e5d8cd7b85db",
  "014_chat_interest": "038fbe81e753d654730236c914c1c47e2dbb64fb6f3673addee09811466eb2db",
};

describe("migrations are append-only", () => {
  it("every shipped migration is byte-for-byte what it was (add a NEW migration instead of editing one)", () => {
    expect(MIGRATIONS.map((m) => m.id)).toEqual(Object.keys(SHIPPED)); // in order, none removed, none unpinned
    for (const m of MIGRATIONS) expect(migrationChecksum(m), `${m.id} was edited after it shipped`).toBe(SHIPPED[m.id]);
  });
  it("ids are unique and numbered in order", () => {
    const ids = MIGRATIONS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.map((i) => Number(i.slice(0, 3)))).toEqual(ids.map((_, i) => i + 1));
  });
});

describe("the migration runner", () => {
  it("applies everything to a new database, records a checksum for each, and is idempotent", () => {
    const db = openDb(":memory:");
    const rows = db.prepare(`SELECT id, checksum FROM _migrations ORDER BY id`).all() as { id: string; checksum: string }[];
    expect(rows.map((r) => r.id)).toEqual(MIGRATIONS.map((m) => m.id));
    for (const r of rows) expect(r.checksum).toBe(SHIPPED[r.id]);
    expect(migrate(db)).toEqual([]);
    expect(driftedMigrations(db)).toEqual([]);
  });

  it("upgrades a database that predates checksums (like the live one): only the newer migrations run, the rest are recorded as-is", () => {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE _migrations (id TEXT PRIMARY KEY, applied_real INTEGER NOT NULL)`); // the old shape
    for (const m of MIGRATIONS.slice(0, 4)) {
      db.exec(m.sql);
      db.prepare(`INSERT INTO _migrations (id, applied_real) VALUES (?, 1)`).run(m.id);
    }
    expect(migrate(db)).toEqual(["005_events_public_index", "006_spotter_rumours", "007_anonymous_rumours", "008_guest_accounts", "009_town_life", "010_plans_errands", "011_scenes", "012_life", "013_economy_health_kin", "014_chat_interest"]);
    const rows = db.prepare(`SELECT id, checksum FROM _migrations ORDER BY id`).all() as { id: string; checksum: string }[];
    expect(rows).toHaveLength(14);
    for (const r of rows) expect(r.checksum, r.id).toBe(SHIPPED[r.id]);
    expect(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'events_public_seq'`).get()).toBeTruthy();
    expect(migrate(db)).toEqual([]);
  });

  it("reports a database that was built from different SQL than this build's migration (an edited, already-shipped migration)", () => {
    const db = openDb(":memory:");
    expect(driftedMigrations(db)).toEqual([]);
    db.prepare(`UPDATE _migrations SET checksum = 'built-from-older-sql' WHERE id = '001_init'`).run();
    expect(driftedMigrations(db)).toEqual(["001_init"]);
    db.prepare(`UPDATE _migrations SET checksum = NULL WHERE id = '001_init'`).run(); // unknown is not drift
    expect(driftedMigrations(db)).toEqual([]);
  });
});

describe("005: the hot live-stream queries use the new index instead of scanning the events table", () => {
  const plan = (db: ReturnType<typeof openDb>, sql: string) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail).join(" | ");
  it("newest public event and public-event count", () => {
    const db = openDb(":memory:");
    expect(plan(db, `SELECT COALESCE(MAX(seq),0) AS m FROM events WHERE is_public = 1`)).toMatch(/events_public_seq/);
    expect(plan(db, `SELECT COUNT(*) AS n FROM events WHERE is_public=1`)).toMatch(/events_public_seq/);
  });
});

describe("007: anonymous rumours", () => {
  it("rumours planted before the column existed stay public (anonymous defaults to 0), and new ones can be marked", () => {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE _migrations (id TEXT PRIMARY KEY, applied_real INTEGER NOT NULL)`);
    for (const m of MIGRATIONS.slice(0, 6)) {
      db.exec(m.sql);
      db.prepare(`INSERT INTO _migrations (id, applied_real) VALUES (?, 1)`).run(m.id);
    }
    db.pragma("foreign_keys = OFF");
    db.prepare(`INSERT INTO rumour_seeds (claim_id, planter_id, whisper_to_id, created_sim, created_real) VALUES ('clm_old','chr_a','chr_b',1,1)`).run();
    expect(migrate(db)).toEqual(["007_anonymous_rumours", "008_guest_accounts", "009_town_life", "010_plans_errands", "011_scenes", "012_life", "013_economy_health_kin", "014_chat_interest"]);
    expect(db.prepare(`SELECT anonymous FROM rumour_seeds WHERE claim_id = 'clm_old'`).get()).toEqual({ anonymous: 0 });
    db.prepare(`INSERT INTO rumour_seeds (claim_id, planter_id, whisper_to_id, created_sim, created_real, anonymous) VALUES ('clm_new','chr_a','chr_b',2,2,1)`).run();
    expect(db.prepare(`SELECT anonymous FROM rumour_seeds WHERE claim_id = 'clm_new'`).get()).toEqual({ anonymous: 1 });
  });
});

describe("008: guest accounts", () => {
  it("accounts that existed before the column are ordinary accounts (is_guest defaults to 0), and the sign-up count has an index", () => {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE _migrations (id TEXT PRIMARY KEY, applied_real INTEGER NOT NULL)`);
    for (const m of MIGRATIONS.slice(0, 7)) {
      db.exec(m.sql);
      db.prepare(`INSERT INTO _migrations (id, applied_real) VALUES (?, 1)`).run(m.id);
    }
    db.pragma("foreign_keys = OFF");
    db.prepare(`INSERT INTO users (id, char_id, username, password_hash, created_real) VALUES ('usr_old','chr_old','olduser','scrypt$aa$bb',1)`).run();
    expect(migrate(db)).toEqual(["008_guest_accounts", "009_town_life", "010_plans_errands", "011_scenes", "012_life", "013_economy_health_kin", "014_chat_interest"]);
    expect(db.prepare(`SELECT is_guest FROM users WHERE id = 'usr_old'`).get()).toEqual({ is_guest: 0 });
    const plan = (db.prepare(`EXPLAIN QUERY PLAN SELECT COUNT(*) FROM users WHERE created_real >= 5`).all() as { detail: string }[]).map((r) => r.detail).join(" | ");
    expect(plan).toMatch(/users_created/);
  });
});
