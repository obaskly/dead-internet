import type { DB } from "./db";
import { SETTING_DEFS, SettingDef, Effort, ThinkingMode } from "./config";

export interface Settings {
  "sim.running": boolean;
  "sim.speed": number;
  "world.offlineCapSimHours": number;
  "population.target": number;
  "agents.maxActive": number;
  "agents.minTurnGapSec": number;
  "agents.turnsPerSimDay": number;
  "agents.rhythmScale": number;
  "agents.dayRhythm": boolean;
  "llm.model": string;
  "llm.effort": Effort;
  "llm.thinking": ThinkingMode;
  "llm.maxOutputTokens": number;
  "llm.maxRpm": number;
  "llm.maxConcurrency": number;
  "llm.perKeyConcurrency": number;
  "visitors.maxSignupsPerHour": number;
  "visitors.maxGuestsPerHour": number;
  "visitors.maxRumoursPerDay": number;
  "agents.maxRumoursPerDay": number;
  "agents.rumourNudge": number;
  "town.encounters": boolean;
  "town.maxEncountersPerDay": number;
  "town.sightLines": boolean;
  "town.happenings": boolean;
  "town.works": boolean;
  "town.plans": boolean;
  "town.maxInvitesPerDay": number;
  "town.inviteNudge": number;
  "town.flakeChance": number;
  "town.errands": boolean;
  "town.scenes": boolean;
  "town.maxScenesPerDay": number;
  "life.enabled": boolean;
  "economy.enabled": boolean;
  "health.enabled": boolean;
  "health.deaths": boolean;
  "health.minDaysBetweenDeaths": number;
  "projects.enabled": boolean;
  "agents.keyTurnEffort": Effort;
  "agents.keyTurnShare": number;
  "chat.absorbed": boolean;
  "chat.absorbedTurnsPerDay": number;
  "chat.absorbedTurnsPerDayAll": number;
  "town.sceneBubbles": boolean;
  "search.enabled": boolean;
  "search.dailyLimit": number;
  "search.perHour": number;
  "search.nudgeChance": number;
  "search.perCharPerSimDay": number;
  "search.maxUsesPerRequest": number;
  "search.costPerSearchUsd": number;
  "news.enabled": boolean;
  "news.intervalMin": number;
  "news.perDay": number;
  "news.perRun": number;
  "reflection.enabled": boolean;
  "chronicle.enabled": boolean;
  "budget.dailyUsd": number;
  "budget.monthlyUsd": number;
  "budget.reservePct": number;
  "budget.dailyRequests": number;
  "pricing.inputPerMTok": number;
  "pricing.outputPerMTok": number;
  "pricing.cacheReadPerMTok": number;
  "pricing.cacheWritePerMTok": number;
}

const DEF_BY_KEY = new Map(SETTING_DEFS.map((d) => [d.key, d]));

export function coerceSetting(def: SettingDef, raw: unknown): boolean | number | string {
  switch (def.type) {
    case "bool": {
      if (typeof raw === "boolean") return raw;
      if (raw === "true" || raw === 1 || raw === "1") return true;
      if (raw === "false" || raw === 0 || raw === "0") return false;
      throw new Error(`${def.key}: expected boolean`);
    }
    case "int":
    case "float": {
      const n = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(n)) throw new Error(`${def.key}: expected number`);
      const v = def.type === "int" ? Math.round(n) : n;
      if (def.min !== undefined && v < def.min) throw new Error(`${def.key}: must be ≥ ${def.min}`);
      if (def.max !== undefined && v > def.max) throw new Error(`${def.key}: must be ≤ ${def.max}`);
      return v;
    }
    case "enum": {
      if (typeof raw !== "string" || !def.options?.includes(raw)) throw new Error(`${def.key}: must be one of ${def.options?.join(", ")}`);
      return raw;
    }
    case "string": {
      if (typeof raw !== "string") throw new Error(`${def.key}: expected string`);
      const s = raw.trim();
      if (!s || s.length > 120 || !/^[A-Za-z0-9._:\-/]+$/.test(s)) throw new Error(`${def.key}: invalid value`);
      return s;
    }
  }
}

let cache: { at: number; db: DB; value: Settings } | null = null;

/** Read all settings (DB overrides on top of defaults). Cached ~1s per db handle. */
export function getSettings(db: DB, maxAgeMs = 1000): Settings {
  const now = Date.now();
  if (cache && cache.db === db && now - cache.at < maxAgeMs) return cache.value;
  const rows = db.prepare(`SELECT key, value FROM settings`).all() as { key: string; value: string }[];
  const stored = new Map(rows.map((r) => [r.key, r.value]));
  const out: Record<string, unknown> = {};
  for (const def of SETTING_DEFS) {
    let v: unknown = def.default;
    const s = stored.get(def.key);
    if (s !== undefined) {
      try {
        v = coerceSetting(def, JSON.parse(s));
      } catch {
        v = def.default;
      }
    }
    out[def.key] = v;
  }
  cache = { at: now, db, value: out as unknown as Settings };
  return cache.value;
}

export function invalidateSettingsCache(): void {
  cache = null;
}

export function setSetting(db: DB, key: string, raw: unknown): void {
  const def = DEF_BY_KEY.get(key);
  if (!def) throw new Error(`Unknown setting: ${key}`);
  const value = coerceSetting(def, raw);
  db.prepare(
    `INSERT INTO settings (key, value, updated_real) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_real = excluded.updated_real`
  ).run(key, JSON.stringify(value), Date.now());
  invalidateSettingsCache();
}

export function setSettings(db: DB, patch: Record<string, unknown>): void {
  // validate everything first so a bad value changes nothing
  for (const [k, v] of Object.entries(patch)) {
    const def = DEF_BY_KEY.get(k);
    if (!def) throw new Error(`Unknown setting: ${k}`);
    coerceSetting(def, v);
  }
  db.transaction(() => {
    for (const [k, v] of Object.entries(patch)) setSetting(db, k, v);
  })();
}

/** Free-form key/value flags used by the control plane (not user-facing settings). */
export function getFlag(db: DB, key: string): string | null {
  const r = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(`flag.${key}`) as { value: string } | undefined;
  return r ? (JSON.parse(r.value) as string) : null;
}
export function setFlag(db: DB, key: string, value: string | null): void {
  if (value === null) db.prepare(`DELETE FROM settings WHERE key = ?`).run(`flag.${key}`);
  else
    db.prepare(
      `INSERT INTO settings (key, value, updated_real) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_real = excluded.updated_real`
    ).run(`flag.${key}`, JSON.stringify(value), Date.now());
}
