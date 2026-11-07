export interface Traits {
  openness: number;
  conscientiousness: number;
  extraversion: number;
  agreeableness: number;
  neuroticism: number;
  ambition: number;
  humor: number;
  honesty: number;
  curiosity: number;
  trusting: number;
  impulsivity: number;
  conflict: number; // appetite for / willingness to confront
  confidence: number; // social confidence
}

export interface Voice {
  length: "terse" | "short" | "medium" | "long";
  casing: "lower" | "normal" | "emphatic-caps";
  emoji: "none" | "rare" | "some" | "lots";
  formality: "casual" | "neutral" | "formal";
  punctuation: string;
  slang: string;
  humor: string;
  quirks: string[];
  examples: string[];
}

export interface Schedule {
  wake: number; // hour 0-24
  sleep: number; // hour 0-24 (may be < wake for night owls, wraps midnight)
  workStart: number | null;
  workEnd: number | null;
  workDays: number[]; // 0=Sun
}

export type SocialMode = "poster" | "replier" | "lurker" | "balanced" | "conversationalist";

/** The one thing that makes a resident worth watching (a ragebaiter, a conspiracy theorist, a fixation...). Part of who they are. */
export interface WildTrait {
  kind: string;
  /** short public label, e.g. "RAGEBAITER" */
  tag: string;
  /** public one-liner for their profile */
  headline: string;
  /** private: how it feels from the inside (goes into their persona; never shown publicly) */
  persona: string;
  /** private: concrete ways it shows up */
  behaviours: string[];
  /** private: the username of the one person they can't resist picking at */
  nemesis?: string;
}

/** Stable sense-of-self: what makes this person *this* person, independent of any conversation. */
export interface Identity {
  pronouns: string;
  hometown: string;
  values: string[]; // what they care about most
  catchphrases: string[]; // verbal habits they genuinely repeat
  formative: string[]; // defining life events; seeded as permanent personal memories
  wild?: WildTrait;
}

export interface Character {
  seq: number;
  id: string;
  username: string;
  name: string;
  kind: "ai" | "human" | "wire";
  age: number;
  occupation: string;
  education: string;
  location: string;
  bio: string;
  personalitySummary: string;
  interests: string[];
  lifeHistory: string;
  family: string;
  socioeconomic: string;
  flaws: string;
  fears: string[];
  beliefs: string[];
  secrets: string[];
  hobbies: string[];
  routine: string;
  voice: Voice;
  traits: Traits;
  schedule: Schedule;
  identity: Identity;
  activityLevel: number;
  socialMode: SocialMode;
  avatarSeed: string;
  origin: string;
  isDormant: boolean;
  /** set when the resident has died (their row is kept; they are also dormant, and never woken) */
  diedSim?: number | null;
  createdSim: number;
}

export interface CharacterState {
  charId: string;
  mood: number;
  baselineMood: number;
  energy: number;
  stress: number;
  confidence: number;
  currentActivity: string;
  concerns: string[];
  intentions: string[];
  feedCursor: number;
  hiatusUntilSim: number | null;
  lastTurnReal: number | null;
  lastTurnSim: number | null;
  lastDecaySim: number | null;
  importanceAccum: number;
  lastReflectionSim: number | null;
  turnsTotal: number;
}

export type MemoryKind = "episodic" | "relationship" | "semantic" | "personal" | "goal";
export type MemorySource = "witnessed" | "told" | "inferred" | "rumor" | "self" | "seed";
export type TruthStatus = "n/a" | "verified" | "unverified" | "disputed" | "false";

export interface Memory {
  id: string;
  charId: string;
  kind: MemoryKind;
  content: string;
  importance: number;
  valence: number;
  intensity: number;
  source: MemorySource;
  truthStatus: TruthStatus;
  eventId: string | null;
  storylineId: string | null;
  claimId: string | null;
  simTime: number;
  score?: number;
}

export type RelStatus = "stranger" | "acquaintance" | "friend" | "close_friend" | "colleague" | "family" | "partner" | "ex" | "rival" | "estranged";

export interface Relationship {
  charId: string;
  otherId: string;
  familiarity: number;
  trust: number;
  affection: number;
  respect: number;
  tension: number;
  status: RelStatus;
  label: string;
  summary: string;
  interactionCount: number;
  lastInteractionSim: number | null;
  isPublic: boolean;
  pinnedStatus: boolean;
}

export type Tone = "supportive" | "neutral" | "disagree" | "hostile" | "playful" | "curious" | "apologetic" | "flirty" | "dismissive";
export const TONES: Tone[] = ["supportive", "neutral", "disagree", "hostile", "playful", "curious", "apologetic", "flirty", "dismissive"];

export type ClaimRole = "none" | "asserts" | "rumor" | "question" | "evidence" | "correction";
export const CLAIM_ROLES: ClaimRole[] = ["none", "asserts", "rumor", "question", "evidence", "correction"];
