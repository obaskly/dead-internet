import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb, type DB } from "@/server/db";
import { seedWorld } from "@/server/seed/world";
import { KeyManager, type LoadedKey, fingerprint } from "@/server/llm/keys";
import { LlmGateway } from "@/server/llm/gateway";
import { LlmError, ZERO_USAGE, type LlmCallInput, type LlmCallContext, type LlmCallOutput, type LlmProvider } from "@/server/llm/provider";
import { invalidateSettingsCache, setSetting } from "@/server/settings";
import { setRng, seededRng } from "@/server/util/rng";

export const fakeKey = (i: number) => `sk-ant-test${String(i).padStart(2, "0")}_${"abcdefghijklmnopqrstuvwxyz0123456789".repeat(2)}`;
export const loadedKeys = (n: number): LoadedKey[] => Array.from({ length: n }, (_, i) => ({ label: `key-${i + 1}`, secret: fakeKey(i + 1), fingerprint: fingerprint(fakeKey(i + 1)) }));

export function memDb(): DB {
  return openDb(":memory:");
}

let seededTemplate: Buffer | null = null;
/** A freshly seeded 50-resident world in memory (seeded once per process, then copied: ~100x faster). */
export function seededDb(): DB {
  setRng(seededRng(7));
  const db = memDb();
  if (!seededTemplate) {
    seedWorld(db, { now: Date.now(), prehistory: true }); // the rich demo backstory is the fixture most tests rely on
    seededTemplate = db.serialize();
    db.close();
  } else db.close();
  const Database = require("better-sqlite3");
  const copy = new Database(seededTemplate!);
  copy.pragma("foreign_keys = ON");
  setRng(seededRng(11));
  return copy as DB;
}

let blankTemplate: Buffer | null = null;
/** A freshly BLANK-launched world (the production default): 50 residents with character sheets and offline ties, no online history. */
export function blankDb(): DB {
  setRng(seededRng(7));
  const db = memDb();
  if (!blankTemplate) {
    seedWorld(db, { now: Date.now() });
    blankTemplate = db.serialize();
    db.close();
  } else db.close();
  const Database = require("better-sqlite3");
  const copy = new Database(blankTemplate!);
  copy.pragma("foreign_keys = ON");
  setRng(seededRng(11));
  return copy as DB;
}

export function tmpDir(prefix = "di-test-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function setting(db: DB, key: string, value: unknown) {
  setSetting(db, key, value);
  invalidateSettingsCache();
}

export interface Call {
  input: LlmCallInput;
  ctx: LlmCallContext;
}
export type Handler = (input: LlmCallInput, ctx: LlmCallContext, n: number) => LlmCallOutput | LlmError | Promise<LlmCallOutput | LlmError>;

export class ScriptedProvider implements LlmProvider {
  name = "scripted";
  calls: Call[] = [];
  constructor(public handler: Handler) {}
  async complete(input: LlmCallInput, ctx: LlmCallContext): Promise<LlmCallOutput> {
    this.calls.push({ input, ctx });
    const r = await this.handler(input, ctx, this.calls.length);
    if (r instanceof LlmError) throw r;
    return r;
  }
  get labels() {
    return this.calls.map((c) => c.ctx.label);
  }
}

export const ok = (text: string, extra: Partial<LlmCallOutput> = {}): LlmCallOutput => ({
  text,
  stopReason: "end_turn",
  usage: { ...ZERO_USAGE, inputTokens: 1200, outputTokens: 150 },
  ...extra,
});

/** A complete, schema-valid decision with sensible empty defaults. */
export function dec(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    inner_thought: "thinking", action: "do_nothing", target: "", community: "", text: "", topics: [], tone: "neutral", claim_status: "none", claim_ref: "", place: "", when: "",
    reacting_to: "", reactions: [], relationship_updates: [], belief_updates: [], goal_updates: [], learned_facts: [], new_goal: "", new_goal_kind: "none",
    new_goal_public: false, memory_note: "", memory_importance: 0, mood_shift: 0, stress_shift: 0, next_check_in: "a_few_hours", ...over,
  });
}

export function makeGateway(db: DB, provider: LlmProvider, nKeys = 2, opts: { perKey?: number; now?: () => number } = {}) {
  const keys = new KeyManager(loadedKeys(nKeys), { perKeyConcurrency: () => opts.perKey ?? 4, now: opts.now, random: () => 0.5 });
  const gateway = new LlmGateway({ db, provider, keys, now: opts.now });
  return { gateway, keys };
}

export const idOf = (db: DB, username: string): string => (db.prepare(`SELECT id FROM characters WHERE username = ?`).get(username) as { id: string }).id;

export const count = (db: DB, sql: string, ...a: unknown[]): number => (db.prepare(sql).get(...a) as { n: number }).n;

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
