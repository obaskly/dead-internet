import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { openDb, type DB } from "@/server/db";
import { realignToUtc, simTimeColumns, UTC_FLAG } from "@/server/sim/utc";
import { HOUR, readClock, simNow } from "@/server/clock";
import { formatSimDate } from "@/lib/time";
import { getFlag, getSettings, setFlag } from "@/server/settings";
import { buildContext } from "@/server/agents/context";
import { runMaintenance } from "@/server/sim/maintenance";
import { seedWorld } from "@/server/seed/world";
import { setRng, seededRng } from "@/server/util/rng";
import { idOf, memDb, seededDb, tmpDir } from "./helpers";

const DAY = 24 * HOUR;
const FLOOR = 1e11; // below this a sim column holds a "none yet" placeholder, not a time

/** The world as it was in production: a 24x clock that has run well ahead of the real time. */
function agedWorld(leadMs: number, now = Date.now()): DB {
  const db = seededDb();
  db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 24, running = 1`).run(now + leadMs, now);
  return db;
}

type Snap = Map<string, { r: number; v: number | null }[]>;
function snap(db: DB): Snap {
  const out: Snap = new Map();
  for (const { table, column } of simTimeColumns(db)) {
    const own = table === "events" ? `WHERE COALESCE(dedupe_key, '') <> 'clock-utc-1'` : ""; // the one event the realignment itself adds is not "the world's data"
    out.set(`${table}.${column}`, db.prepare(`SELECT rowid AS r, "${column}" AS v FROM "${table}" ${own} ORDER BY rowid`).all() as { r: number; v: number | null }[]);
  }
  return out;
}
const rowCounts = (db: DB) => Object.fromEntries((db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%fts%'`).all() as { name: string }[]).map(({ name }) => [name, (db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get() as { n: number }).n]));

/** Every value that should have moved by `delta` (and every placeholder that should not have), as a list of mismatches. */
function mismatches(before: Snap, after: Snap, delta: number): string[] {
  const bad: string[] = [];
  for (const [key, rows] of before) {
    const now = after.get(key)!;
    if (now.length !== rows.length) bad.push(`${key}: ${rows.length} rows became ${now.length}`);
    rows.forEach((b, i) => {
      const expected = b.v !== null && b.v > FLOOR ? b.v - delta : b.v;
      if (now[i]?.v !== expected && bad.length < 12) bad.push(`${key} row ${b.r}: ${b.v} -> ${now[i]?.v}, expected ${expected}`);
    });
  }
  return bad;
}

describe("putting the world on real UTC without losing anything", () => {
  const LEAD = 8 * DAY + 9.6 * HOUR; // roughly what production was ahead by

  it("moves every stored simulated time back by exactly the clock's lead, and nothing else", () => {
    const now = Date.now();
    const db = agedWorld(LEAD, now);
    const before = snap(db);
    const counts = rowCounts(db);
    expect(before.size).toBeGreaterThanOrEqual(27);
    const r = realignToUtc(db, { now, backup: false });
    expect(r.status).toBe("done");
    expect(r.shiftedMs).toBe(LEAD);
    expect(r.rows).toBeGreaterThan(1000);
    expect(mismatches(before, snap(db), LEAD)).toEqual([]);
    const after = rowCounts(db);
    for (const t of Object.keys(counts)) {
      if (t === "events") expect(after[t]).toBe(counts[t] + 1); // the honest "the world now runs on real time" event
      else if (t !== "settings") expect(after[t], t).toBe(counts[t]); // nothing deleted, nothing invented
    }
  });

  it("makes the clock the real UTC clock: the real time, speed 1, still running, and it stays in step", () => {
    const now = Date.now();
    const db = agedWorld(LEAD, now);
    realignToUtc(db, { now, backup: false });
    const c = readClock(db);
    expect(c).toMatchObject({ speed: 1, running: 1, sim_ms: now, real_ms: now });
    expect(simNow(db, now)).toBe(now);
    expect(simNow(db, now + 90 * 60_000)).toBe(now + 90 * 60_000);
    expect(getSettings(db)["sim.speed"]).toBe(1);
    expect(JSON.parse(getFlag(db, UTC_FLAG)!)).toMatchObject({ at: now, shiftedMs: LEAD });
  });

  it("turns the history into 'the last few days': nothing is in the future, and everything keeps its distance from everything else", () => {
    const now = Date.now();
    const db = agedWorld(LEAD, now);
    const postsBefore = (db.prepare(`SELECT sim_time FROM posts ORDER BY seq`).all() as { sim_time: number }[]).map((p) => p.sim_time);
    realignToUtc(db, { now, backup: false });
    const postsAfter = (db.prepare(`SELECT sim_time FROM posts ORDER BY seq`).all() as { sim_time: number }[]).map((p) => p.sim_time);
    expect(postsAfter.map((t, i) => t - postsAfter[0] - (postsBefore[i] - postsBefore[0])).every((d) => d === 0)).toBe(true); // same gaps
    for (const { table, column } of simTimeColumns(db)) {
      if (["due_sim", "hiatus_until_sim"].includes(column)) continue; // plans legitimately point forwards
      const m = (db.prepare(`SELECT MAX("${column}") AS m FROM "${table}"`).get() as { m: number | null }).m;
      if (m && m > FLOOR) expect(m, `${table}.${column} is in the future`).toBeLessThanOrEqual(now + 1000);
    }
    expect((db.prepare(`SELECT summary FROM events WHERE dedupe_key = 'clock-utc-1'`).get() as { summary: string }).summary).toMatch(/real time \(UTC\)/);
  });

  it("leaves placeholders alone (0 / NULL mean 'none yet', and must not become huge negative times)", () => {
    const now = Date.now();
    const db = agedWorld(LEAD, now);
    db.prepare(`UPDATE relationships SET updated_sim = 0 WHERE rowid IN (SELECT rowid FROM relationships LIMIT 5)`).run();
    db.prepare(`UPDATE character_state SET hiatus_until_sim = NULL, last_reflection_sim = NULL`).run();
    realignToUtc(db, { now, backup: false });
    expect((db.prepare(`SELECT COUNT(*) AS n FROM relationships WHERE updated_sim = 0`).get() as { n: number }).n).toBeGreaterThanOrEqual(5);
    expect((db.prepare(`SELECT COUNT(*) AS n FROM relationships WHERE updated_sim < 0`).get() as { n: number }).n).toBe(0);
    expect((db.prepare(`SELECT COUNT(*) AS n FROM character_state WHERE hiatus_until_sim IS NOT NULL OR last_reflection_sim IS NOT NULL`).get() as { n: number }).n).toBe(0);
  });

  it("also moves the one simulated time that lives outside a table", () => {
    const now = Date.now();
    const db = agedWorld(LEAD, now);
    setFlag(db, "maint.tensionSim", String(now + LEAD - HOUR));
    realignToUtc(db, { now, backup: false });
    expect(Number(getFlag(db, "maint.tensionSim"))).toBe(now - HOUR);
  });

  it("works for a world that was BEHIND the real time too (it moves forward)", () => {
    const now = Date.now();
    const db = agedWorld(-3 * DAY, now);
    const before = snap(db);
    expect(realignToUtc(db, { now, backup: false })).toMatchObject({ status: "done", shiftedMs: -3 * DAY });
    expect(mismatches(before, snap(db), -3 * DAY)).toEqual([]);
    expect(simNow(db, now)).toBe(now);
  });

  it("lifts the ledger's append-only guard only for the shift: afterwards it is back, byte for byte, and still refuses edits", () => {
    const now = Date.now();
    const db = agedWorld(LEAD, now);
    const triggers = () => db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name`).all();
    const before = triggers();
    expect((before as { name: string }[]).map((t) => t.name)).toContain("interactions_no_update");
    realignToUtc(db, { now, backup: false });
    expect(triggers()).toEqual(before);
    expect(() => db.prepare(`UPDATE interactions SET text = 'rewritten history'`).run()).toThrow(/append-only/);
    expect(() => db.prepare(`UPDATE interactions SET sim_time = 0`).run()).toThrow(/append-only/); // not even a timestamp, any more
  });

  it("is all-or-nothing: if it fails part-way, nothing has moved, the guards are back and the clock is untouched", () => {
    const now = Date.now();
    const db = agedWorld(LEAD, now);
    const before = snap(db);
    const clock = readClock(db);
    const triggers = JSON.stringify(db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name`).all());
    db.exec(`CREATE TRIGGER sabotage BEFORE UPDATE OF sim_time ON posts BEGIN SELECT RAISE(ABORT, 'simulated failure half way through'); END;`); // posts come after characters, memories, goals...: those were already shifted when this fires
    expect(() => realignToUtc(db, { now, backup: false })).toThrow(/simulated failure/);
    db.exec(`DROP TRIGGER sabotage`);
    expect(mismatches(before, snap(db), 0)).toEqual([]); // not a single row moved, including the ones updated before the failure
    expect(readClock(db)).toEqual(clock);
    expect(getFlag(db, UTC_FLAG)).toBeNull(); // so the next start simply tries again
    expect(JSON.stringify(db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name`).all())).toBe(triggers);
  });

  it("runs once: a second call changes nothing", () => {
    const now = Date.now();
    const db = agedWorld(LEAD, now);
    realignToUtc(db, { now, backup: false });
    const once = snap(db);
    const flag = getFlag(db, UTC_FLAG);
    expect(realignToUtc(db, { now: now + 3_600_000, backup: false }).status).toBe("already");
    expect(mismatches(once, snap(db), 0)).toEqual([]);
    expect(getFlag(db, UTC_FLAG)).toBe(flag);
  });

  it("does nothing to a world that is already on real time, and nothing to a world that doesn't exist yet", () => {
    const now = Date.now();
    const db = seededDb();
    db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 1, running = 1`).run(now + 400, now); // 0.4 s off: aligned
    const before = snap(db);
    expect(realignToUtc(db, { now, backup: false })).toMatchObject({ status: "aligned", rows: 0 });
    expect(mismatches(before, snap(db), 0)).toEqual([]);
    expect(getFlag(db, UTC_FLAG)).toBeTruthy();

    const empty = memDb(); // migrated, but never seeded: no clock yet
    expect(realignToUtc(empty, { now }).status).toBe("fresh");
    expect(getFlag(empty, UTC_FLAG)).toBe("fresh");
    expect(realignToUtc(empty, { now }).status).toBe("already");
  });

  it("leaves a world that still works: consistent database, prompts show the real UTC date, maintenance and planning run", () => {
    const now = Date.now();
    const db = agedWorld(LEAD, now);
    realignToUtc(db, { now, backup: false });
    expect((db.prepare(`PRAGMA integrity_check`).all() as { integrity_check: string }[]).map((r) => r.integrity_check)).toEqual(["ok"]);
    expect(db.prepare(`PRAGMA foreign_key_check`).all()).toEqual([]);
    setRng({ next: () => 0.5 });
    const prompt = buildContext(db, idOf(db, "cap_isaksen"), { reason: "own rhythm", triggerEventId: null, priority: 20 })!.prompt;
    expect(prompt).toContain(`NOW: ${formatSimDate(Date.now())}`); // the residents' date and time ARE the real UTC ones
    expect(() => { runMaintenance(db, simNow(db), Date.now(), "fast"); runMaintenance(db, simNow(db), Date.now(), "slow"); }).not.toThrow();
  });

  it("keeps a safety copy of the OLD database next to the real one before touching it", () => {
    const dir = tmpDir("di-utc-");
    const file = path.join(dir, "dead-internet.db");
    setRng(seededRng(3));
    const db = openDb(file);
    seedWorld(db, { now: Date.now(), prehistory: true });
    const now = Date.now();
    db.prepare(`UPDATE sim_clock SET sim_ms = ?, real_ms = ?, speed = 24, running = 1`).run(now + LEAD, now);
    const oldMax = (db.prepare(`SELECT MAX(sim_time) AS m FROM posts`).get() as { m: number }).m;
    const r = realignToUtc(db, { now });
    expect(r.backup).toBe(`${file}.before-utc.bak`);
    expect(fs.existsSync(r.backup!)).toBe(true);
    const copy = new Database(r.backup!, { readonly: true });
    expect((copy.prepare(`SELECT MAX(sim_time) AS m FROM posts`).get() as { m: number }).m).toBe(oldMax); // the copy still has the old times
    expect((copy.prepare(`SELECT speed FROM sim_clock`).get() as { speed: number }).speed).toBe(24);
    copy.close();
    expect((db.prepare(`SELECT MAX(sim_time) AS m FROM posts`).get() as { m: number }).m).toBe(oldMax - LEAD); // while the live one moved
    db.close();
  });
});

describe("no simulated time can escape the realignment", () => {
  const db = memDb();
  const covered = new Set(simTimeColumns(db).map((c) => `${c.table}.${c.column}`));

  it("covers the known time columns across the schema", () => {
    for (const k of ["posts.sim_time", "events.sim_time", "memories.sim_time", "memories.last_accessed_sim", "character_state.hiatus_until_sim", "character_state.last_turn_sim", "goals.due_sim", "relationships.last_interaction_sim", "messages.read_sim", "storylines.last_chronicle_sim", "agent_actions.sim_time", "interactions.sim_time"]) expect(covered.has(k), k).toBe(true);
    expect(new Set([...covered].map((c) => c.split(".")[0])).size).toBeGreaterThanOrEqual(27);
  });

  it("every numeric column with 'sim' in its name is covered (a new one added later can't be missed)", () => {
    const missed: string[] = [];
    for (const { name } of db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('sim_clock','_migrations')`).all() as { name: string }[]) {
      for (const col of db.prepare(`PRAGMA table_info("${name}")`).all() as { name: string; type: string }[]) {
        if (/sim/i.test(col.name) && /^(INTEGER|REAL)$/i.test(col.type) && !covered.has(`${name}.${col.name}`)) missed.push(`${name}.${col.name}`);
      }
    }
    expect(missed, "name new simulated-time columns *_sim or sim_time, or extend simTimeColumns() and realignToUtc()").toEqual([]);
  });
});

describe("the real-time defaults", () => {
  it("run the world on real UTC, with no daily limit, at a pace the monthly budget can carry", () => {
    const s = getSettings(memDb());
    expect(s).toMatchObject({ "sim.speed": 1, "agents.rhythmScale": 0.45, "agents.turnsPerSimDay": 12, "budget.dailyUsd": 0, "budget.dailyRequests": 0, "budget.monthlyUsd": 30 });
    // worst case if every resident used their whole allowance every day: bounded by the monthly budget
    const perTurnUsd = 0.0009;
    expect(50 * s["agents.turnsPerSimDay"] * 1.3 * 1.5 * perTurnUsd * 30).toBeLessThan(s["budget.monthlyUsd"] * 1.2);
  });
});
