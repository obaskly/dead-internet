import { z } from "zod";
import { CLAIM_ROLES, TONES } from "../world/types";

export const ACTIONS = [
  "do_nothing",
  "post",
  "reply",
  "repost",
  "send_message",
  "join_community",
  "leave_community",
  "follow",
  "unfollow",
  "investigate",
  "web_search",
  "plant_rumour",
  "invite",
  "accept_plan",
  "decline_plan",
  "create_community",
  "start_project",
  "take_break",
] as const;
export type ActionName = (typeof ACTIONS)[number];

export const REACTIONS = ["like", "love", "laugh", "insightful", "sad", "angry"] as const;
export const NEXT_CHECK = ["soon", "a_few_hours", "tomorrow", "several_days"] as const;
export const STANCES = ["believes", "doubts", "disbelieves", "unsure"] as const;
export const GOAL_STATUS = ["active", "achieved", "abandoned", "blocked"] as const;
export const NEW_GOAL_KIND = ["none", "short_term", "long_term", "promise", "project"] as const;

/** JSON Schema sent as output_config.format. Every property is required (keeps grammar compilation cheap). */
export const DECISION_JSON_SCHEMA = {
  type: "object",
  properties: {
    inner_thought: { type: "string", description: "One or two private sentences: what you're feeling/thinking right now." },
    action: { type: "string", enum: [...ACTIONS] },
    target: { type: "string", description: "Post id, @username, community slug or claim id depending on the action (or \"anonymous\" for plant_rumour, or the plan's ref for accept_plan / decline_plan); otherwise empty." },
    community: { type: "string", description: "Community slug for a post (or the new community's name); otherwise empty." },
    text: { type: "string", description: "The post / reply / message / description, in your own voice; otherwise empty." },
    topics: { type: "array", items: { type: "string" } },
    tone: { type: "string", enum: [...TONES] },
    claim_status: { type: "string", enum: [...CLAIM_ROLES] },
    claim_ref: { type: "string", description: "Id of an existing claim this text is about; otherwise empty." },
    place: { type: "string", description: "Only for invite: where to meet, by name; otherwise empty." },
    when: { type: "string", description: "Only for invite: the day and time in UTC, like \"tomorrow 10:00\"; otherwise empty." },
    reacting_to: { type: "string", description: "Id of the post / message / notification that prompted this; otherwise empty." },
    reactions: {
      type: "array",
      items: {
        type: "object",
        properties: { post_id: { type: "string" }, type: { type: "string", enum: [...REACTIONS] } },
        required: ["post_id", "type"],
        additionalProperties: false,
      },
    },
    relationship_updates: {
      type: "array",
      items: {
        type: "object",
        properties: {
          username: { type: "string" },
          trust: { type: "integer" },
          affection: { type: "integer" },
          respect: { type: "integer" },
          tension: { type: "integer" },
        },
        required: ["username", "trust", "affection", "respect", "tension"],
        additionalProperties: false,
      },
    },
    belief_updates: {
      type: "array",
      items: {
        type: "object",
        properties: { claim_id: { type: "string" }, stance: { type: "string", enum: [...STANCES] }, confidence: { type: "integer" } },
        required: ["claim_id", "stance", "confidence"],
        additionalProperties: false,
      },
    },
    goal_updates: {
      type: "array",
      items: {
        type: "object",
        properties: { goal_id: { type: "string" }, status: { type: "string", enum: [...GOAL_STATUS] }, progress: { type: "integer" } },
        required: ["goal_id", "status", "progress"],
        additionalProperties: false,
      },
    },
    learned_facts: {
      type: "array",
      items: {
        type: "object",
        properties: { username: { type: "string" }, fact: { type: "string" } },
        required: ["username", "fact"],
        additionalProperties: false,
      },
    },
    new_goal: { type: "string" },
    new_goal_kind: { type: "string", enum: [...NEW_GOAL_KIND] },
    new_goal_public: { type: "boolean" },
    memory_note: { type: "string" },
    memory_importance: { type: "integer" },
    mood_shift: { type: "integer" },
    stress_shift: { type: "integer" },
    interest: { type: "integer", description: "Only when you are writing someone a private message: how much you want this conversation to carry on, 0 (done with it, or only being polite) to 3 (you could talk for hours). Otherwise 0." },
    next_check_in: { type: "string", enum: [...NEXT_CHECK] },
  },
  required: [
    "inner_thought", "action", "target", "community", "text", "topics", "tone", "claim_status", "claim_ref", "place", "when", "reacting_to",
    "reactions", "relationship_updates", "belief_updates", "goal_updates", "learned_facts", "new_goal", "new_goal_kind", "new_goal_public",
    "memory_note", "memory_importance", "mood_shift", "stress_shift", "interest", "next_check_in",
  ],
  additionalProperties: false,
} as const;

const str = (max: number) => z.string().default("").transform((s) => s.trim().slice(0, max));
const int = (lo: number, hi: number) => z.number().catch(0).transform((n) => Math.max(lo, Math.min(hi, Math.round(n))));

export const DecisionSchema = z.object({
  inner_thought: str(400),
  action: z.enum(ACTIONS),
  target: str(80),
  community: str(60),
  text: str(1200),
  topics: z.array(z.string()).catch([]).transform((a) => a.slice(0, 5)),
  tone: z.enum(TONES as [string, ...string[]]).catch("neutral"),
  claim_status: z.enum(CLAIM_ROLES as [string, ...string[]]).catch("none"),
  claim_ref: str(40),
  place: str(60),
  when: str(40),
  reacting_to: str(40),
  reactions: z
    .array(z.object({ post_id: str(40), type: z.enum(REACTIONS).catch("like") }))
    .catch([])
    .transform((a) => a.slice(0, 3)),
  relationship_updates: z
    .array(z.object({ username: str(40), trust: int(-3, 3), affection: int(-3, 3), respect: int(-3, 3), tension: int(-3, 3) }))
    .catch([])
    .transform((a) => a.slice(0, 4)),
  belief_updates: z
    .array(z.object({ claim_id: str(40), stance: z.enum(STANCES).catch("unsure"), confidence: int(0, 10) }))
    .catch([])
    .transform((a) => a.slice(0, 3)),
  goal_updates: z
    .array(z.object({ goal_id: str(40), status: z.enum(GOAL_STATUS).catch("active"), progress: int(0, 100) }))
    .catch([])
    .transform((a) => a.slice(0, 3)),
  learned_facts: z
    .array(z.object({ username: str(40), fact: str(280) }))
    .catch([])
    .transform((a) => a.filter((f) => f.username && f.fact).slice(0, 4)),
  new_goal: str(240),
  new_goal_kind: z.enum(NEW_GOAL_KIND).catch("none"),
  new_goal_public: z.boolean().catch(false),
  memory_note: str(300),
  memory_importance: int(0, 10),
  mood_shift: int(-3, 3),
  stress_shift: int(-3, 3),
  interest: int(0, 3),
  next_check_in: z.enum(NEXT_CHECK).catch("a_few_hours"),
});

export type Decision = z.infer<typeof DecisionSchema>;

export function parseDecision(text: string): { ok: true; decision: Decision } | { ok: false; error: string } {
  let raw: unknown;
  try {
    const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "");
    raw = JSON.parse(trimmed);
  } catch (e) {
    return { ok: false, error: `not valid JSON: ${(e as Error).message}` };
  }
  const r = DecisionSchema.safeParse(raw);
  if (!r.success) return { ok: false, error: r.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
  return { ok: true, decision: r.data };
}

export const REFLECTION_JSON_SCHEMA = {
  type: "object",
  properties: {
    insights: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: { type: "string" },
          kind: { type: "string", enum: ["personal", "semantic", "relationship"] },
          about_username: { type: "string" },
          importance: { type: "integer" },
        },
        required: ["text", "kind", "about_username", "importance"],
        additionalProperties: false,
      },
    },
    concerns: { type: "array", items: { type: "string" } },
    mood_shift: { type: "integer" },
  },
  required: ["insights", "concerns", "mood_shift"],
  additionalProperties: false,
} as const;

export const ReflectionSchema = z.object({
  insights: z
    .array(z.object({ text: str(300), kind: z.enum(["personal", "semantic", "relationship"]).catch("personal"), about_username: str(40), importance: int(1, 10) }))
    .catch([])
    .transform((a) => a.filter((i) => i.text).slice(0, 3)),
  concerns: z.array(z.string()).catch([]).transform((a) => a.map((s) => s.trim().slice(0, 140)).filter(Boolean).slice(0, 4)),
  mood_shift: int(-2, 2),
});

export const CHRONICLE_JSON_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    summary: { type: "string" },
    development: { type: "string" },
    status: { type: "string", enum: ["brewing", "active", "escalating", "cooling", "resolved"] },
    unresolved: { type: "array", items: { type: "string" } },
  },
  required: ["title", "summary", "development", "status", "unresolved"],
  additionalProperties: false,
} as const;

export const ChronicleSchema = z.object({
  title: str(70),
  summary: str(600),
  development: str(300),
  status: z.enum(["brewing", "active", "escalating", "cooling", "resolved"]).catch("active"),
  unresolved: z.array(z.string()).catch([]).transform((a) => a.map((s) => s.trim().slice(0, 140)).filter(Boolean).slice(0, 4)),
});

// A scene: what two residents said to each other in person (see agents/scene.ts). Speakers are "a" and "b", the two people in the order given.
export const SCENE_JSON_SCHEMA = {
  type: "object",
  properties: {
    lines: {
      type: "array",
      items: {
        type: "object",
        properties: { who: { type: "string", enum: ["a", "b"] }, text: { type: "string" } },
        required: ["who", "text"],
        additionalProperties: false,
      },
    },
    a_takeaway: { type: "string" },
    b_takeaway: { type: "string" },
    closeness: { type: "integer" },
    a_learned: { type: "string" },
    b_learned: { type: "string" },
    small_talk: { type: "array", items: { type: "integer" } },
  },
  required: ["lines", "a_takeaway", "b_takeaway", "closeness", "a_learned", "b_learned", "small_talk"],
  additionalProperties: false,
} as const;

export const SceneSchema = z.object({
  lines: z
    .array(z.object({ who: z.enum(["a", "b"]), text: str(220) }))
    .catch([])
    .transform((a) => a.filter((l) => l.text).slice(0, 10)),
  a_takeaway: str(320),
  b_takeaway: str(320),
  closeness: int(-1, 2),
  a_learned: str(160),
  b_learned: str(160),
  small_talk: z.array(z.number().catch(-1)).catch([]).transform((a) => a.map((n) => Math.round(n)).slice(0, 4)),
});
export type SceneOutput = z.infer<typeof SceneSchema>;
