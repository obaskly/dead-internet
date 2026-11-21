import type { DB } from "../db";
import { clamp01, safeJson } from "../util/text";
import { ID } from "../util/ids";
import { DAY, HOUR, dayOfWeek, hourOfDay, simDayKey } from "../clock";
import { voiceFactor } from "../sim/rhythm";
import type { Character, CharacterState, Identity, Schedule, Traits, Voice } from "./types";

const DEFAULT_IDENTITY: Identity = { pronouns: "", hometown: "", values: [], catchphrases: [], formative: [] };

const DEFAULT_TRAITS: Traits = {
  openness: 0.5, conscientiousness: 0.5, extraversion: 0.5, agreeableness: 0.5, neuroticism: 0.5,
  ambition: 0.5, humor: 0.5, honesty: 0.6, curiosity: 0.5, trusting: 0.5, impulsivity: 0.4, conflict: 0.4, confidence: 0.5,
};
const DEFAULT_VOICE: Voice = { length: "short", casing: "normal", emoji: "rare", formality: "casual", punctuation: "", slang: "", humor: "", quirks: [], examples: [] };
const DEFAULT_SCHEDULE: Schedule = { wake: 7, sleep: 23, workStart: 9, workEnd: 17, workDays: [1, 2, 3, 4, 5] };

export function rowToCharacter(r: Record<string, any>): Character {
  return {
    seq: r.seq,
    id: r.id,
    username: r.username,
    name: r.name,
    kind: r.kind,
    age: r.age,
    occupation: r.occupation,
    education: r.education,
    location: r.location,
    bio: r.bio,
    personalitySummary: r.personality_summary,
    interests: safeJson<string[]>(r.interests, []),
    lifeHistory: r.life_history,
    family: r.family,
    socioeconomic: r.socioeconomic,
    flaws: r.flaws,
    fears: safeJson<string[]>(r.fears, []),
    beliefs: safeJson<string[]>(r.beliefs, []),
    secrets: safeJson<string[]>(r.secrets, []),
    hobbies: safeJson<string[]>(r.hobbies, []),
    routine: r.routine,
    voice: { ...DEFAULT_VOICE, ...safeJson<Partial<Voice>>(r.voice, {}) },
    traits: { ...DEFAULT_TRAITS, ...safeJson<Partial<Traits>>(r.traits, {}) },
    schedule: { ...DEFAULT_SCHEDULE, ...safeJson<Partial<Schedule>>(r.schedule, {}) },
    identity: { ...DEFAULT_IDENTITY, ...safeJson<Partial<Identity>>(r.identity, {}) },
    activityLevel: r.activity_level,
    socialMode: r.social_mode,
    avatarSeed: r.avatar_seed || r.id,
    origin: r.origin,
    isDormant: !!r.is_dormant,
    diedSim: r.died_sim ?? null,
    createdSim: r.created_sim,
  };
}

export function rowToState(r: Record<string, any>): CharacterState {
  return {
    charId: r.char_id,
    mood: r.mood,
    baselineMood: r.baseline_mood,
    energy: r.energy,
    stress: r.stress,
    confidence: r.confidence,
    currentActivity: r.current_activity,
    concerns: safeJson<string[]>(r.concerns, []),
    intentions: safeJson<string[]>(r.intentions, []),
    feedCursor: r.feed_cursor,
    hiatusUntilSim: r.hiatus_until_sim,
    lastTurnReal: r.last_turn_real,
    lastTurnSim: r.last_turn_sim,
    lastDecaySim: r.last_decay_sim,
    importanceAccum: r.importance_accum,
    lastReflectionSim: r.last_reflection_sim,
    turnsTotal: r.turns_total,
  };
}

export function getCharacter(db: DB, id: string): Character | null {
  const r = db.prepare(`SELECT * FROM characters WHERE id = ?`).get(id);
  return r ? rowToCharacter(r as Record<string, any>) : null;
}

export function getCharacterByUsername(db: DB, username: string): Character | null {
  const r = db.prepare(`SELECT * FROM characters WHERE username = ? COLLATE NOCASE`).get(username.replace(/^@/, ""));
  return r ? rowToCharacter(r as Record<string, any>) : null;
}

export function getState(db: DB, id: string): CharacterState | null {
  const r = db.prepare(`SELECT * FROM character_state WHERE char_id = ?`).get(id);
  return r ? rowToState(r as Record<string, any>) : null;
}

export function usernameOf(db: DB, id: string): string {
  const r = db.prepare(`SELECT username FROM characters WHERE id = ?`).get(id) as { username: string } | undefined;
  return r?.username ?? "unknown";
}

export interface NewCharacter extends Partial<Omit<Character, "seq" | "createdSim" | "id">> {
  username: string;
  name: string;
  age: number;
  occupation: string;
  id?: string;
}

export function insertCharacter(
  db: DB,
  c: NewCharacter,
  simTime: number,
  stateInit: Partial<CharacterState> = {}
): string {
  const id = c.id ?? ID.character();
  const traits = { ...DEFAULT_TRAITS, ...(c.traits ?? {}) };
  const baseMood = clamp01(0.5 + (0.5 - traits.neuroticism) * 0.5 + (traits.extraversion - 0.5) * 0.2) * 2 - 1; // -1..1
  db.prepare(
    `INSERT INTO characters (id, username, name, kind, age, occupation, education, location, bio, personality_summary, interests,
       life_history, family, socioeconomic, flaws, fears, beliefs, secrets, hobbies, routine, voice, traits, schedule, identity,
       activity_level, social_mode, avatar_seed, origin, is_dormant, created_sim, created_real)
     VALUES (@id,@username,@name,@kind,@age,@occupation,@education,@location,@bio,@personality_summary,@interests,
       @life_history,@family,@socioeconomic,@flaws,@fears,@beliefs,@secrets,@hobbies,@routine,@voice,@traits,@schedule,@identity,
       @activity_level,@social_mode,@avatar_seed,@origin,@is_dormant,@created_sim,@created_real)`
  ).run({
    id,
    username: c.username,
    name: c.name,
    kind: c.kind ?? "ai",
    age: c.age,
    occupation: c.occupation,
    education: c.education ?? "",
    location: c.location ?? "",
    bio: c.bio ?? "",
    personality_summary: c.personalitySummary ?? "",
    interests: JSON.stringify(c.interests ?? []),
    life_history: c.lifeHistory ?? "",
    family: c.family ?? "",
    socioeconomic: c.socioeconomic ?? "",
    flaws: c.flaws ?? "",
    fears: JSON.stringify(c.fears ?? []),
    beliefs: JSON.stringify(c.beliefs ?? []),
    secrets: JSON.stringify(c.secrets ?? []),
    hobbies: JSON.stringify(c.hobbies ?? []),
    routine: c.routine ?? "",
    voice: JSON.stringify({ ...DEFAULT_VOICE, ...(c.voice ?? {}) }),
    traits: JSON.stringify(traits),
    schedule: JSON.stringify({ ...DEFAULT_SCHEDULE, ...(c.schedule ?? {}) }),
    identity: JSON.stringify({ ...DEFAULT_IDENTITY, ...(c.identity ?? {}) }),
    activity_level: c.activityLevel ?? 0.5,
    social_mode: c.socialMode ?? "balanced",
    avatar_seed: c.avatarSeed ?? id,
    origin: c.origin ?? "seed",
    is_dormant: c.isDormant ? 1 : 0,
    created_sim: simTime,
    created_real: Date.now(),
  });
  db.prepare(
    `INSERT INTO character_state (char_id, mood, baseline_mood, energy, stress, confidence, current_activity, concerns, intentions, last_decay_sim, updated_real)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    stateInit.mood ?? baseMood * 0.6,
    stateInit.baselineMood ?? baseMood * 0.6,
    stateInit.energy ?? 0.7,
    stateInit.stress ?? clamp01(0.15 + traits.neuroticism * 0.3),
    stateInit.confidence ?? clamp01(traits.confidence),
    stateInit.currentActivity ?? "",
    JSON.stringify(stateInit.concerns ?? []),
    JSON.stringify(stateInit.intentions ?? []),
    simTime,
    Date.now()
  );
  return id;
}

// ------------------------------------------------------------------------------------------
// Availability: sleep / work / free, driven by each character's own schedule.
// ------------------------------------------------------------------------------------------

export type Availability = "asleep" | "working" | "free";

function inWindow(h: number, start: number, end: number): boolean {
  return start <= end ? h >= start && h < end : h >= start || h < end;
}

export function availabilityAt(c: Pick<Character, "schedule">, simMs: number): Availability {
  const h = hourOfDay(simMs);
  const s = c.schedule;
  if (inWindow(h, s.sleep, s.wake)) return "asleep";
  const dow = dayOfWeek(simMs);
  if (s.workStart !== null && s.workEnd !== null && s.workDays.includes(dow)) {
    const lunch = h >= 12 && h < 13;
    if (!lunch && h >= s.workStart && h < s.workEnd) return "working";
  }
  return "free";
}

/** Next simulated time (ms) at which the character is awake. */
export function nextWakeTime(c: Pick<Character, "schedule">, simMs: number): number {
  const s = c.schedule;
  const h = hourOfDay(simMs);
  if (!inWindow(h, s.sleep, s.wake)) return simMs;
  const dayStart = Math.floor(simMs / DAY) * DAY;
  let t = dayStart + s.wake * HOUR;
  if (t <= simMs) t += DAY;
  return t;
}

export function describeActivity(c: Character, simMs: number): string {
  const a = availabilityAt(c, simMs);
  if (a === "asleep") return "asleep";
  if (a === "working") return `at work (${c.occupation})`;
  const h = hourOfDay(simMs);
  if (h < 9) return "getting the day started";
  if (h >= 17 && h < 20) return "winding down after the day";
  if (h >= 20) return "relaxing in the evening";
  return "free for now";
}

/**
 * Turns per simulated day this character is allowed (their action budget). With `dayRhythm` (setting `agents.dayRhythm`, on by default) it is also
 * scaled by their own voice (`sim/rhythm.ts`): a few loud residents, a broad middle, some who mostly read, with the same total as before.
 */
export function dailyTurnBudget(c: Character, baseTurns: number, dayRhythm = true): number {
  const mult = 0.5 + c.activityLevel * 1.6 + (c.socialMode === "lurker" ? -0.25 : c.socialMode === "poster" ? 0.35 : 0);
  return Math.max(1, Math.round(baseTurns * mult * (dayRhythm ? voiceFactor(c) : 1)));
}

export function turnsInSimDay(db: DB, charId: string, simMs: number): number {
  const start = simDayKey(simMs) * DAY;
  const r = db
    .prepare(`SELECT COUNT(*) AS n FROM agent_actions WHERE char_id = ? AND sim_time >= ? AND status <> 'skipped'`)
    .get(charId, start) as { n: number };
  return r.n;
}

export function listAiCharacters(db: DB, opts: { includeDormant?: boolean } = {}): Character[] {
  const rows = db
    .prepare(`SELECT * FROM characters WHERE kind = 'ai' ${opts.includeDormant ? "" : "AND is_dormant = 0"} ORDER BY seq`)
    .all() as Record<string, any>[];
  return rows.map(rowToCharacter);
}

export function countAi(db: DB): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM characters WHERE kind='ai'`).get() as { n: number }).n;
}
