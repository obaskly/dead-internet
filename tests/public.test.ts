import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { getLiveSnapshot, getPublicStatus, getStatus, publicAiMessage } from "@/server/queries/world";
import { getFeed, getProfile } from "@/server/queries/social";
import { seededDb } from "./helpers";

const ROOT = path.resolve(__dirname, "..");

/**
 * What a stranger can learn about HOW the world is built and run. The public status is a hand-written whitelist: this pins its exact
 * shape, so adding a field to it is a deliberate act that fails here first (and has to be argued for in review).
 */
describe("the public status is a whitelist", () => {
  const db = seededDb();
  const pub = getPublicStatus(db);

  it("has exactly the fields the Observatory and the page chrome need, and no others", () => {
    expect(Object.keys(pub).sort()).toEqual(["activity", "ai", "content", "engine", "memory", "mode", "news", "now", "population", "sim"]);
    expect(Object.keys(pub.ai).sort()).toEqual(["message", "state"]);
    expect(Object.keys(pub.population).sort()).toEqual(["activeRecently", "onBreak", "residents", "visitors"]);
    expect(Object.keys(pub.content).sort()).toEqual(["communities", "events", "generatedPosts", "posts", "privateMessages", "storylines"]);
    expect(Object.keys(pub.memory).sort()).toEqual(["interactions", "memories", "moodReadings", "peopleFacts", "postsSeen", "relationshipChanges"]);
    expect(Object.keys(pub.engine).sort()).toEqual(["heartbeatAgeMs", "running"]);
    expect(Object.keys(pub.news).sort()).toEqual(["enabled", "lastRunAt", "today", "total"]);
    expect(Object.keys(pub.sim).sort()).toEqual(["realMs", "running", "simMs", "speed"]);
    expect(pub.activity).toHaveLength(30);
  });

  it("contains nothing that describes the machinery, at any depth: no keys, models, spend, limits, queues, storage, lookups", () => {
    const names: string[] = [];
    const walk = (o: unknown) => {
      if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { names.push(k); walk(v); }
    };
    walk(pub);
    const forbidden = /key|model|effort|thinking|serv(ed|er)|usage|cost|spend|budget|token|price|limit|rpm|concurren|queue|job|lease|retry|inflight|latency|backup|bucket|snapshot|journal|store|search|lookup|realism|tone|friction|error|fingerprint|secret|maintenance|dormant|seeded/i;
    expect(names.filter((n) => forbidden.test(n))).toEqual([]);
    expect(JSON.stringify(pub)).not.toMatch(/\$\d|s3:|sk-ant|haiku|claude|anthropic|bucket|budget/i);
  });

  it("agrees with the operator's full status wherever they overlap (the whitelist can't drift)", () => {
    const full = getStatus(db, { admin: true });
    expect(pub.population).toEqual({ residents: full.population.residents, visitors: full.population.visitors, activeRecently: full.population.activeRecently, onBreak: full.population.onBreak });
    expect(pub.memory).toEqual({ memories: full.memory.memories, interactions: full.memory.interactions, peopleFacts: full.memory.peopleFacts, relationshipChanges: full.memory.relationshipChanges, moodReadings: full.memory.moodReadings, postsSeen: full.memory.postsSeen });
    expect(pub.content.posts).toBe(full.content.posts);
    expect(pub.content.events).toBe(full.content.events);
    expect(pub.news).toEqual({ enabled: full.news.enabled, today: full.news.today, total: full.news.total, lastRunAt: full.news.lastRunAt });
    expect(pub.mode).toBe(full.mode);
  });

  it("the operator's status still has everything the visitors' doesn't (nothing was lost, only moved behind the login)", () => {
    const full = getStatus(db, { admin: true });
    for (const k of ["keys", "usage", "search", "backup", "realism", "scheduler"]) expect(full, k).toHaveProperty(k);
    expect(full.ai).toHaveProperty("model");
  });
});

describe("why the residents are paused is never public", () => {
  const SCARY = "Daily budget reached (~$2.00 est.). All 5 API keys hit the rate limit of 120 requests per minute; bucket s3:dead-internet-memory";
  const withState = (aiState: string) => {
    const db = seededDb();
    db.prepare(`INSERT INTO api_key_status (label, fingerprint, state, inflight, requests, errors, rate_limited, updated_real) VALUES ('key-1','abcd1234','healthy',0,5,0,0,?)`).run(Date.now());
    db.prepare(`INSERT INTO worker_status (id, instance_id, heartbeat_real, data) VALUES (1, 'x', ?, ?) ON CONFLICT(id) DO UPDATE SET instance_id = 'x', heartbeat_real = excluded.heartbeat_real, data = excluded.data`).run(Date.now(), JSON.stringify({ aiState, aiMessage: SCARY }));
    return db;
  };
  for (const state of ["budget_daily", "budget_monthly", "request_limit", "all_keys_invalid"]) {
    it(`${state}: visitors see one neutral sentence, in the status, the live snapshot and the stream`, () => {
      const db = withState(state);
      const pub = getPublicStatus(db);
      expect(pub.mode).toBe("paused");
      expect(pub.ai).toEqual({ state: "paused", message: publicAiMessage("paused") });
      expect(getLiveSnapshot(db).aiMessage).toBe(publicAiMessage("paused"));
      expect(JSON.stringify([pub, getLiveSnapshot(db)])).not.toMatch(/budget|\$|key|limit|request|bucket|s3|api/i);
      expect(getStatus(db, { admin: true }).ai.message).toBe(SCARY); // the operator still gets the real reason
    });
  }
  it("a running world has no message at all, and a demo world a neutral one", () => {
    expect(publicAiMessage("live")).toBe("");
    expect(publicAiMessage("demo")).not.toMatch(/key|api|budget/i);
    expect(publicAiMessage("paused")).toMatch(/experiment is over/);
    expect(publicAiMessage("paused")).not.toMatch(/key|api|budget/i);
  });
});

describe("posts and profiles don't publish how they were made", () => {
  const db = seededDb();
  it("no 'source' (resident / seed / visitor / wire), no claim role, no 'fictional' flag", () => {
    for (const p of getFeed(db, { limit: 60 })) {
      expect(p).not.toHaveProperty("source");
      expect(p).not.toHaveProperty("claimRole");
    }
    const prof = getProfile(db, "daxattack", null);
    expect(prof).toBeTruthy();
    expect(prof).not.toHaveProperty("fictional");
  });
});

describe("the code a visitor's browser receives", () => {
  const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel, out);
      else if (/\.(ts|tsx)$/.test(e.name)) out.push(rel);
    }
    return out;
  };
  // the operator's own files: they only render after the operator login (and /control hands strangers just the login form)
  const OPERATOR_ONLY = (f: string) => /AdminPanels\.tsx$|ControlPanel\.tsx$|OperatorLogin\.tsx$|src\/app\/api\/admin\/|src\/app\/control\//.test(f);
  const publicFiles = [...walk("src/components"), ...walk("src/app"), ...walk("src/lib")].filter((f) => !OPERATOR_ONLY(f));

  it("no public page, component or route speaks of keys, buckets, snapshots, budgets, rate limits, concurrency, latency or job queues", () => {
    const forbidden = /\bapi[ -]?keys?\b|bucket|snapshot|\bbudget|rate[ -]?limit|concurrency|latency|dead-?letter|journal|keys healthy|fingerprint|\bs3\b|\brpm\b|\bsk-ant/i;
    // import paths and the helper named getLiveSnapshot are code, not something a visitor reads
    const visible = (line: string) => (/^\s*import\s/.test(line) ? "" : line.replace(/\b(get)?LiveSnapshot\b|@\/server\/ratelimit|\bclientKey\b/g, ""));
    const hits = publicFiles.flatMap((f) => read(f).split("\n").map((line, i) => ({ f, i: i + 1, line })).filter((x) => forbidden.test(visible(x.line))).map((x) => `${x.f}:${x.i}: ${x.line.trim().slice(0, 110)}`));
    expect(hits).toEqual([]);
  });

  it("the public Observatory is typed on the whitelist and cannot reach the operator-only panels", () => {
    const obs = read("src/components/Observatory.tsx");
    expect(obs).toMatch(/PublicStatus/);
    expect(obs).not.toMatch(/AdminPanels|AdminStatus|getStatus\b/);
    expect(read("src/app/observatory/page.tsx")).toMatch(/getPublicStatus/);
    expect(read("src/app/observatory/page.tsx")).not.toMatch(/\bgetStatus\b/);
    expect(read("src/app/api/status/route.ts")).toMatch(/getPublicStatus/);
    expect(read("src/app/api/status/route.ts")).not.toMatch(/\bgetStatus\b/);
  });

  it("a stranger who opens /control gets only the login form's code, and /control/panel is guarded before any page renders", () => {
    const login = read("src/components/OperatorLogin.tsx");
    expect(login).not.toMatch(/ControlPanel|AdminPanels|\/api\/admin\/overview/);
    const page = read("src/app/control/page.tsx");
    expect(page).toMatch(/from "@\/components\/OperatorLogin"/);
    expect(page).not.toMatch(/ControlPanel|AdminPanels/); // the page strangers get never references the panel
    expect(read("src/app/control/panel/page.tsx")).toMatch(/from "@\/components\/ControlPanel"/);
    expect(read("src/components/ControlPanel.tsx")).not.toMatch(/export function OperatorLogin/);
    const proxy = read("src/proxy.ts");
    // the proxy sees every page and API request (it turns away a malformed path with a 400), but only these two get the operator logic
    expect(proxy).toMatch(/matcher: \["\/\(\(\?!_next\/static\|_next\/image\|favicon\.ico\)\.\*\)"\]/);
    expect(proxy).toMatch(/if \(pathname !== "\/control" && pathname !== "\/control\/panel"\) return NextResponse\.next\(\);/);
    expect(proxy).toMatch(/NextResponse\.rewrite/); // a rewrite, not a redirect: nothing depends on the host name
    expect(proxy).not.toMatch(/NextResponse\.redirect\(|["']Location["']/); // (the comment explains why; the code must not do it)
    expect(proxy).not.toMatch(/ControlPanel|AdminPanels|@\/server\/db|@\/server\/auth"/); // light: no database layer in the proxy
  });

  it("scans something (guards against silently checking nothing)", () => {
    expect(publicFiles.length).toBeGreaterThan(50);
    expect(publicFiles).toContain("src/components/Observatory.tsx");
    expect(publicFiles).not.toContain("src/components/AdminPanels.tsx");
  });
});
