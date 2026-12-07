import type { DB } from "../db";
import { SETTING_DEFS } from "../config";
import { HOUR, simNow } from "../clock";
import { getFlag, getSettings } from "../settings";
import { startOfUtcDay, startOfUtcMonth, usageSince } from "../llm/gateway";
import { eventChain } from "../world/events";
import { computeRealism } from "../world/realism";
import { encounterStats } from "../town/encounters";
import { errandStats } from "../town/errandLife";
import { planStats } from "../town/plans";
import { happeningStats } from "../town/happenings";
import { worksStats } from "../town/works";
import { townContext } from "../town/whereabouts";
import { lifeStats } from "../life/resolve";
import { chatStats } from "../agents/waiting";
import { economyStats } from "../economy/resolve";
import { healthStats } from "../health/ailments";
import { projectStats } from "../projects/projects";
import { sceneStats } from "../town/scenes";
import { pageSize, safeJson } from "../util/text";
import { getPost, simInfo, type PersonRef, type PostView } from "./social";

export interface EventView {
  id: string;
  kind: string;
  summary: string;
  significance: number;
  simTime: number;
  seq: number;
  actor: PersonRef | null;
  community: { slug: string; name: string } | null;
  postId: string | null;
  storyline: { id: string; title: string } | null;
  causeId: string | null;
}

const EVENT_SELECT = `
  SELECT e.*, a.username AS a_username, a.name AS a_name, a.avatar_seed AS a_seed, a.kind AS a_kind,
         cm.slug AS c_slug, cm.name AS c_name, COALESCE(cm.is_anonymous,0) AS c_anon,
         s.id AS s_id, s.title AS s_title
    FROM events e LEFT JOIN characters a ON a.id = e.actor_id LEFT JOIN communities cm ON cm.id = e.community_id LEFT JOIN storylines s ON s.id = e.storyline_id`;

function toEvent(r: Record<string, any>): EventView {
  const anon = !!r.c_anon; // never reveal who acted inside an anonymous community
  return {
    id: r.id, kind: r.kind, summary: r.summary, significance: r.significance, simTime: r.sim_time, seq: r.seq,
    actor: r.a_username && !anon ? { username: r.a_username, name: r.a_name, avatarSeed: r.a_seed, isHuman: r.a_kind === "human" } : null,
    community: r.c_slug ? { slug: r.c_slug, name: r.c_name } : null,
    postId: r.post_id, storyline: r.s_id ? { id: r.s_id, title: r.s_title } : null, causeId: r.cause_event_id,
  };
}

export function getEvents(db: DB, o: { limit?: number; before?: number; after?: number; minSig?: number; storylineId?: string; community?: string; kinds?: string[] } = {}): EventView[] {
  const where = ["e.is_public = 1"];
  const p: Record<string, any> = { limit: pageSize(o.limit, 40, 150) };
  if (o.before) { where.push("e.seq < @before"); p.before = o.before; }
  if (o.after) { where.push("e.seq > @after"); p.after = o.after; }
  if (o.minSig) { where.push("e.significance >= @minSig"); p.minSig = o.minSig; }
  if (o.storylineId) { where.push("e.storyline_id = @sid"); p.sid = o.storylineId; }
  if (o.community) { where.push("cm.slug = @community"); p.community = o.community; }
  if (o.kinds?.length) where.push(`e.kind IN (${o.kinds.map((_, i) => `@k${i}`).join(",")})`), o.kinds.forEach((k, i) => (p[`k${i}`] = k));
  const rows = db.prepare(`${EVENT_SELECT} WHERE ${where.join(" AND ")} ORDER BY e.seq ${o.after ? "ASC" : "DESC"} LIMIT @limit`).all(p) as Record<string, any>[];
  const v = rows.map(toEvent);
  return o.after ? v : v;
}

export function getEventDetail(db: DB, id: string, viewerId?: string | null): { event: EventView; causes: EventView[]; effects: EventView[]; post: PostView | null } | null {
  const r = db.prepare(`${EVENT_SELECT} WHERE e.id = ? AND e.is_public = 1`).get(id) as Record<string, any> | undefined;
  if (!r) return null;
  const chain = eventChain(db, id);
  const load = (ids: string[]) =>
    ids.length ? (db.prepare(`${EVENT_SELECT} WHERE e.id IN (${ids.map(() => "?").join(",")}) AND e.is_public = 1 ORDER BY e.sim_time`).all(...ids) as Record<string, any>[]).map(toEvent) : [];
  const ev = toEvent(r);
  return { event: ev, causes: load(chain.causes.map((c) => c.id)), effects: load(chain.effects.map((c) => c.id)), post: ev.postId ? getPost(db, ev.postId, viewerId) : null };
}

export function latestEventSeq(db: DB): number {
  return (db.prepare(`SELECT COALESCE(MAX(seq),0) AS m FROM events WHERE is_public = 1`).get() as { m: number }).m;
}

// ----- storylines -----------------------------------------------------------------------------

export interface StorylineView {
  id: string;
  title: string;
  description: string;
  summary: string;
  status: string;
  heat: number;
  eventCount: number;
  lastDevelopmentSim: number;
  origin: string;
  unresolved: string[];
  members: (PersonRef & { role: string })[];
  communities: { slug: string; name: string }[];
}

function toStoryline(db: DB, r: Record<string, any>, memberLimit = 6): StorylineView {
  const members = db
    .prepare(`SELECT c.username, c.name, c.avatar_seed, c.kind, m.role FROM storyline_members m JOIN characters c ON c.id = m.char_id WHERE m.storyline_id = ? ORDER BY (m.role <> '') DESC, c.name LIMIT ?`)
    .all(r.id, memberLimit) as any[];
  return {
    id: r.id, title: r.title, description: r.description, summary: r.summary, status: r.status, heat: Math.round(r.heat * 10) / 10, eventCount: r.event_count,
    lastDevelopmentSim: r.last_development_sim, origin: r.origin, unresolved: safeJson<string[]>(r.unresolved, []),
    members: members.map((m) => ({ username: m.username, name: m.name, avatarSeed: m.avatar_seed, isHuman: m.kind === "human", role: m.role })),
    communities: db.prepare(`SELECT cm.slug, cm.name FROM storyline_communities sc JOIN communities cm ON cm.id = sc.community_id WHERE sc.storyline_id = ?`).all(r.id) as any[],
  };
}

export function listStorylines(db: DB, o: { includeResolved?: boolean } = {}): StorylineView[] {
  const rows = db.prepare(`SELECT * FROM storylines ${o.includeResolved ? "" : "WHERE status <> 'resolved'"} ORDER BY heat DESC, last_development_sim DESC`).all() as Record<string, any>[];
  return rows.map((r) => toStoryline(db, r));
}

export function getStoryline(db: DB, id: string) {
  const r = db.prepare(`SELECT * FROM storylines WHERE id = ?`).get(id) as Record<string, any> | undefined;
  if (!r) return null;
  const updates = db.prepare(`SELECT text, sim_time FROM storyline_updates WHERE storyline_id = ? ORDER BY sim_time DESC LIMIT 10`).all(id) as { text: string; sim_time: number }[];
  // claims are shown with their PUBLIC status only; the hidden ground truth is never selected here
  const claims = db.prepare(`SELECT id, text, status, spread_count FROM claims WHERE storyline_id = ? ORDER BY created_sim`).all(id) as any[];
  return {
    ...toStoryline(db, r, 30),
    events: getEvents(db, { storylineId: id, limit: 60 }),
    updates: updates.map((u) => ({ text: u.text, simTime: u.sim_time })),
    claims: claims.map((c) => ({ id: c.id, text: c.text, status: c.status, spread: c.spread_count })),
  };
}

// ----- observatory / status -------------------------------------------------------------------

const n = (db: DB, sql: string, ...a: any[]) => (db.prepare(sql).get(...a) as { n: number }).n;

export function getStatus(db: DB, opts: { admin?: boolean } = {}) {
  const now = Date.now();
  const sNow = simNow(db);
  const s = getSettings(db, 0);
  const ws = db.prepare(`SELECT instance_id, heartbeat_real, started_real, data FROM worker_status WHERE id = 1`).get() as { instance_id: string | null; heartbeat_real: number | null; started_real: number | null; data: string } | undefined;
  const data = safeJson<Record<string, any>>(ws?.data, {});
  const hbAge = ws?.heartbeat_real ? now - ws.heartbeat_real : null;
  const alive = !!ws?.instance_id && hbAge !== null && hbAge < 15_000;

  const keys = db.prepare(`SELECT * FROM api_key_status ORDER BY label`).all() as Record<string, any>[];
  const day = usageSince(db, startOfUtcDay());
  const month = usageSince(db, startOfUtcMonth());
  const all = usageSince(db, 0);
  const lat = db.prepare(`SELECT COALESCE(AVG(latency_ms),0) AS a FROM api_usage WHERE status='ok' AND created_real >= ?`).get(now - 3_600_000) as { a: number };
  const byKind = db.prepare(`SELECT kind, COUNT(*) AS n, COALESCE(SUM(cost_usd),0) AS cost FROM api_usage WHERE created_real >= ? GROUP BY kind ORDER BY n DESC`).all(startOfUtcDay()) as any[];

  const active15 = n(db, `SELECT COUNT(DISTINCT char_id) AS n FROM agent_actions WHERE created_real >= ? AND status IN ('executed','rejected')`, now - 15 * 60_000);
  const bins: number[] = Array(30).fill(0);
  for (const r of db.prepare(`SELECT created_real FROM agent_actions WHERE created_real >= ? AND status = 'executed' AND action <> 'do_nothing'`).all(now - 60 * 60_000) as { created_real: number }[]) {
    const i = 29 - Math.floor((now - r.created_real) / 120_000);
    if (i >= 0 && i < 30) bins[i]++;
  }
  const realism = computeRealism(db, sNow);
  const searchUnavailable = getFlag(db, "search.unavailable");
  const noKeys = keys.length === 0;

  return {
    now,
    sim: simInfo(db),
    mode: noKeys ? "demo" : data.aiState && data.aiState !== "ok" ? "paused" : "live",
    realism,
    town: { ...encounterStats(db, sNow), plans: planStats(db, sNow), errands: errandStats(db, sNow), scenes: sceneStats(db, sNow), happenings: happeningStats(sNow), works: worksStats(townContext(db, sNow).works, sNow) },
    life: lifeStats(db, sNow),
    chat: chatStats(db, sNow),
    economy: economyStats(db),
    health: healthStats(db, sNow),
    projects: projectStats(db),
    // Which model runs the residents is the operator's business: the public status (this feeds the Observatory page and /api/status) never names it.
    ai: {
      state: (data.aiState as string) ?? (noKeys ? "no_keys" : "unknown"),
      message: (data.aiMessage as string) ?? "",
      ...(opts.admin
        ? {
            model: s["llm.model"], effort: s["llm.effort"], thinking: s["llm.thinking"],
            servedModels: db.prepare(`SELECT model, COUNT(*) AS n FROM api_usage WHERE status = 'ok' AND created_real >= ? GROUP BY model ORDER BY n DESC LIMIT 5`).all(now - 6 * 3_600_000) as { model: string; n: number }[],
          }
        : {}),
    },
    population: {
      residents: n(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='ai'`),
      visitors: n(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='human'`),
      activeRecently: active15,
      dormant: n(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='ai' AND is_dormant=1`),
      onBreak: n(db, `SELECT COUNT(*) AS n FROM character_state WHERE hiatus_until_sim IS NOT NULL AND hiatus_until_sim > ?`, sNow),
    },
    content: {
      posts: n(db, `SELECT COUNT(*) AS n FROM posts`),
      generatedPosts: n(db, `SELECT COUNT(*) AS n FROM posts WHERE source='agent'`),
      seededPosts: n(db, `SELECT COUNT(*) AS n FROM posts WHERE source='seed'`),
      userPosts: n(db, `SELECT COUNT(*) AS n FROM posts WHERE source='user'`),
      communities: n(db, `SELECT COUNT(*) AS n FROM communities`),
      events: n(db, `SELECT COUNT(*) AS n FROM events WHERE is_public=1`),
      storylines: n(db, `SELECT COUNT(*) AS n FROM storylines WHERE status <> 'resolved'`),
      privateMessages: n(db, `SELECT COUNT(*) AS n FROM messages`),
    },
    memory: {
      memories: n(db, `SELECT COUNT(*) AS n FROM memories`),
      interactions: n(db, `SELECT COUNT(*) AS n FROM interactions`),
      peopleFacts: n(db, `SELECT COUNT(*) AS n FROM person_facts`),
      relationshipChanges: n(db, `SELECT COUNT(*) AS n FROM relationship_history`),
      moodReadings: n(db, `SELECT COUNT(*) AS n FROM state_history`),
      postsSeen: n(db, `SELECT COUNT(*) AS n FROM post_views`),
      webLookups: n(db, `SELECT COUNT(*) AS n FROM web_searches WHERE status='ok'`),
    },
    scheduler: {
      workerAlive: alive,
      heartbeatAgeMs: hbAge,
      uptimeMs: alive && ws?.started_real ? now - ws.started_real : null,
      queue: data.queue ?? null,
      inFlight: data.inFlight ?? 0,
      processed: data.processed ?? 0,
      rpmUsed: data.rpmUsed ?? 0,
      maxRpm: s["llm.maxRpm"],
      tickMs: data.tickMs ?? null,
      keysHealthy: data.keysHealthy ?? 0,
      keysTotal: data.keysTotal ?? keys.length,
      lastError: opts.admin ? data.lastError ?? null : null,
      maintenance: opts.admin ? data.lastMaintenance ?? {} : undefined,
    },
    keys: keys.map((k) => ({
      label: k.label,
      state: k.state === "cooldown" && k.cooldown_until && k.cooldown_until <= now ? "healthy" : k.state,
      requests: k.requests, successes: k.successes, rateLimited: k.rate_limited, authFailures: k.auth_failures, errors: k.errors, inflight: k.inflight,
      cooldownMs: k.cooldown_until && k.cooldown_until > now ? k.cooldown_until - now : 0,
      ...(opts.admin ? { fingerprint: k.fingerprint, lastError: k.last_error } : {}),
    })),
    usage: {
      note: "Token counts are exact (from the API). Costs are ESTIMATES from the configured price list.",
      today: day, month, allTime: all, avgLatencyMs: Math.round(lat.a), byKind,
      budget: { dailyUsd: s["budget.dailyUsd"], monthlyUsd: s["budget.monthlyUsd"], dailyRequests: s["budget.dailyRequests"] },
    },
    search: { enabled: s["search.enabled"], unavailable: searchUnavailable, today: day.webSearches, dailyLimit: s["search.dailyLimit"] },
    activity: bins,
    backup: data.background ?? null,
    news: {
      enabled: s["news.enabled"] && s["news.perDay"] > 0,
      today: n(db, `SELECT COUNT(*) AS n FROM news_items WHERE post_id IS NOT NULL AND fetched_real >= ?`, now - 24 * 3_600_000),
      total: n(db, `SELECT COUNT(*) AS n FROM news_items WHERE post_id IS NOT NULL`),
      lastRunAt: (data.news?.lastRunAt as number | null) ?? null,
      lastError: (data.news?.lastError as string | null) ?? null,
    },
    settings: { running: s["sim.running"], speed: s["sim.speed"], maxActive: s["agents.maxActive"], targetPopulation: s["population.target"], maxConcurrency: s["llm.maxConcurrency"] },
  };
}

/** What visitors are told when the residents are not running. Never the reason: that can name budgets, keys or limits. */
export function publicAiMessage(mode: "live" | "demo" | "paused"): string {
  return mode === "paused" ? "The experiment is over. The residents have gone quiet for good." : mode === "demo" ? "The residents are paused. You're browsing a saved snapshot of the town." : "";
}

/**
 * Everything a stranger may see about how the world is doing: /api/status and the Observatory page. It is a WHITELIST, written out
 * field by field on purpose, so something added to the operator's status can never become public by accident. Deliberately NOT
 * here (they say how the system is built or run, which is the operator's business): the model and its settings, API keys and
 * their health, requests, tokens, costs, budgets and limits, rate limits and concurrency, queue and job internals, web lookups,
 * backups and storage, the realism meters (they describe how the writing is steered), and error texts.
 */
export function getPublicStatus(db: DB) {
  const now = Date.now();
  const sNow = simNow(db, now);
  const ws = db.prepare(`SELECT instance_id, heartbeat_real FROM worker_status WHERE id = 1`).get() as { instance_id: string | null; heartbeat_real: number | null } | undefined;
  const hbAge = ws?.heartbeat_real ? now - ws.heartbeat_real : null;
  const live = getLiveSnapshot(db);
  const news = db.prepare(`SELECT data FROM worker_status WHERE id = 1`).get() as { data: string } | undefined;
  const newsData = safeJson<Record<string, any>>(news?.data, {}).news as { lastRunAt?: number } | undefined;
  const s = getSettings(db, 0);

  const bins: number[] = Array(30).fill(0);
  for (const r of db.prepare(`SELECT created_real FROM agent_actions WHERE created_real >= ? AND status = 'executed' AND action <> 'do_nothing'`).all(now - 60 * 60_000) as { created_real: number }[]) {
    const i = 29 - Math.floor((now - r.created_real) / 120_000);
    if (i >= 0 && i < 30) bins[i]++;
  }

  return {
    now,
    sim: live.sim,
    mode: live.mode,
    ai: { state: live.mode === "live" ? ("ok" as const) : ("paused" as const), message: live.aiMessage },
    population: {
      residents: n(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='ai'`),
      visitors: n(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='human'`),
      activeRecently: live.activeRecently,
      onBreak: n(db, `SELECT COUNT(*) AS n FROM character_state WHERE hiatus_until_sim IS NOT NULL AND hiatus_until_sim > ?`, sNow),
    },
    content: {
      posts: live.posts,
      generatedPosts: n(db, `SELECT COUNT(*) AS n FROM posts WHERE source='agent'`),
      communities: n(db, `SELECT COUNT(*) AS n FROM communities`),
      events: live.events,
      storylines: n(db, `SELECT COUNT(*) AS n FROM storylines WHERE status <> 'resolved'`),
      privateMessages: n(db, `SELECT COUNT(*) AS n FROM messages`),
    },
    memory: {
      memories: n(db, `SELECT COUNT(*) AS n FROM memories`),
      interactions: n(db, `SELECT COUNT(*) AS n FROM interactions`),
      peopleFacts: n(db, `SELECT COUNT(*) AS n FROM person_facts`),
      relationshipChanges: n(db, `SELECT COUNT(*) AS n FROM relationship_history`),
      moodReadings: n(db, `SELECT COUNT(*) AS n FROM state_history`),
      postsSeen: n(db, `SELECT COUNT(*) AS n FROM post_views`),
    },
    engine: { running: live.workerAlive, heartbeatAgeMs: hbAge },
    activity: bins,
    news: {
      enabled: s["news.enabled"] && s["news.perDay"] > 0,
      today: n(db, `SELECT COUNT(*) AS n FROM news_items WHERE post_id IS NOT NULL AND fetched_real >= ?`, now - 24 * 3_600_000),
      total: n(db, `SELECT COUNT(*) AS n FROM news_items WHERE post_id IS NOT NULL`),
      lastRunAt: newsData?.lastRunAt ?? null,
    },
  };
}
export type PublicStatus = ReturnType<typeof getPublicStatus>;

/** Cheap subset of getStatus used on every page render and SSE tick. */
export function getLiveSnapshot(db: DB) {
  const now = Date.now();
  const sNow = simNow(db, now);
  const ws = db.prepare(`SELECT instance_id, heartbeat_real, data FROM worker_status WHERE id = 1`).get() as { instance_id: string | null; heartbeat_real: number | null; data: string } | undefined;
  const data = safeJson<Record<string, any>>(ws?.data, {});
  const alive = !!ws?.instance_id && !!ws.heartbeat_real && now - ws.heartbeat_real < 15_000;
  const keys = n(db, `SELECT COUNT(*) AS n FROM api_key_status`);
  const aiState = (data.aiState as string) ?? (keys === 0 ? "no_keys" : "unknown");
  const mode = (keys === 0 || aiState === "no_keys" ? "demo" : aiState !== "ok" && aiState !== "unknown" ? "paused" : "live") as "live" | "demo" | "paused";
  return {
    sim: simInfo(db),
    mode,
    aiMessage: publicAiMessage(mode), // the real reason (budget, keys...) is the operator's business
    workerAlive: alive,
    residents: n(db, `SELECT COUNT(*) AS n FROM characters WHERE kind='ai'`),
    activeRecently: n(db, `SELECT COUNT(DISTINCT char_id) AS n FROM agent_actions WHERE created_real >= ? AND status IN ('executed','rejected')`, now - 15 * 60_000),
    posts: n(db, `SELECT COUNT(*) AS n FROM posts`),
    events: n(db, `SELECT COUNT(*) AS n FROM events WHERE is_public=1`),
    simNow: sNow,
  };
}

export function simHour(): number {
  return HOUR;
}

// ----- admin ---------------------------------------------------------------------------------

export function recentActions(db: DB, limit = 80) {
  const rows = db
    .prepare(
      `SELECT a.*, c.username, c.name FROM agent_actions a JOIN characters c ON c.id = a.char_id ORDER BY a.seq DESC LIMIT ?`
    )
    .all(Math.min(limit, 300)) as Record<string, any>[];
  return rows.map((r) => ({
    id: r.id, username: r.username, name: r.name, action: r.action, status: r.status, reason: r.reason, target: r.target,
    // private-message content is withheld even from this operator view
    text: r.action === "send_message" ? "[private message — withheld]" : r.text,
    innerThought: r.inner_thought, trigger: r.trigger_summary, tokensIn: r.tokens_in, tokensOut: r.tokens_out, latencyMs: r.latency_ms, simTime: r.sim_time, createdReal: r.created_real,
  }));
}

export function failedJobs(db: DB, limit = 50) {
  return (db.prepare(`SELECT j.id, j.kind, j.status, j.attempts, j.max_attempts, j.last_error, j.updated_real, c.username FROM jobs j LEFT JOIN characters c ON c.id = j.char_id WHERE j.status = 'dead' ORDER BY j.updated_real DESC LIMIT ?`).all(limit) as Record<string, any>[]).map((r) => ({
    id: r.id, kind: r.kind, attempts: r.attempts, maxAttempts: r.max_attempts, error: r.last_error, updatedReal: r.updated_real, username: r.username,
  }));
}

export function settingsView(db: DB) {
  const s = getSettings(db, 0) as unknown as Record<string, unknown>;
  return SETTING_DEFS.map((d) => ({ ...d, value: s[d.key] }));
}

export function recentSearches(db: DB, limit = 20) {
  return (db.prepare(`SELECT w.query, w.status, w.cost_usd, w.created_real, c.username FROM web_searches w JOIN characters c ON c.id = w.char_id ORDER BY w.seq DESC LIMIT ?`).all(limit) as Record<string, any>[]).map((r) => ({ query: r.query, status: r.status, costUsd: r.cost_usd, createdReal: r.created_real, username: r.username }));
}

/** Visitor accounts the operator made to check releases on the live site. They stay in the record (nothing is deleted)
 *  but are kept off the public network map. */
export const MAP_HIDDEN_USERNAMES: ReadonlySet<string> = new Set([
  "release_check", "release_check2", "release_check3",
  "guest_pwb622", "guest_8qe82h", "guest_6b35fx", "guest_bc2h4p",
]);

/** Social graph for the network map: top relationships by familiarity, public-safe (no feelings, only that a link exists). */
export function networkGraph(db: DB) {
  const nodes = (db.prepare(`SELECT username, name, avatar_seed, kind, age, occupation FROM characters ORDER BY seq`).all() as any[]).filter((c) => !MAP_HIDDEN_USERNAMES.has(c.username)).map((c) => ({ id: c.username, name: c.name, avatarSeed: c.avatar_seed, human: c.kind === "human", occupation: c.occupation }));
  const links = db
    .prepare(
      `SELECT a.username AS s, b.username AS t, MAX(r.familiarity) AS w
         FROM relationships r JOIN characters a ON a.id = r.char_id JOIN characters b ON b.id = r.other_id
        WHERE r.familiarity >= 0.25 AND a.username < b.username GROUP BY a.username, b.username
       UNION
       SELECT a.username AS s, b.username AS t, MAX(r.familiarity) AS w
         FROM relationships r JOIN characters a ON a.id = r.other_id JOIN characters b ON b.id = r.char_id
        WHERE r.familiarity >= 0.25 AND a.username < b.username GROUP BY a.username, b.username`
    )
    .all() as { s: string; t: string; w: number }[];
  const uniq = new Map<string, { s: string; t: string; w: number }>();
  for (const l of links) {
    if (MAP_HIDDEN_USERNAMES.has(l.s) || MAP_HIDDEN_USERNAMES.has(l.t)) continue;
    const k = `${l.s}|${l.t}`;
    const cur = uniq.get(k);
    if (!cur || cur.w < l.w) uniq.set(k, l);
  }
  return { nodes, links: [...uniq.values()] };
}
