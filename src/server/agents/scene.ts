import type { DB } from "../db";
import { tx } from "../db";
import { formatSim } from "../clock";
import { AiUnavailableError, type LlmGateway } from "../llm/gateway";
import type { Logger } from "../util/log";
import { oneLine, safeJson } from "../util/text";
import { firstName } from "@/lib/names";
import { getSettings } from "../settings";
import { completeJob, failJob, type Job } from "../sim/scheduler";
import { getCharacter, getState } from "../world/characters";
import { factsAbout, addPersonFact } from "../world/ledger";
import { addMemory } from "../world/memory";
import { applyDelta, getRel, touchInteraction } from "../world/relationships";
import type { Character } from "../world/types";
import { townContext } from "../town/whereabouts";
import { loadScene, sceneProblem, type SceneRow } from "../town/scenes";
import { describeTraits } from "./persona";
import { SCENE_JSON_SCHEMA, SceneSchema, type SceneOutput } from "./schema";

/**
 * A scene is the conversation two residents had when they really were in the same place. One small model call writes the few lines (in each
 * person's own voice) and what each of them takes away; code checks every word, then writes the memories and nudges the relationship.
 * It sees only what each person would plainly show a friend across a table: no secrets, fears or private messages go into it.
 * If anything is off the scene is simply dropped ('filtered'): the plain memory of the meeting was written when it happened.
 */

export const SCENE_RULES = `You write one short, ordinary conversation between two people who happen to be in the same place in a small town. You are a careful writer who knows both of them well and keeps each in their own voice.
- 4 to 8 lines in all, taking turns (not always strictly one after the other). Each line is what that person says out loud: spoken, brief, in their own way of talking (their casing, slang, humour and length).
- Spoken the way people really speak: plain, flat, half-finished, a bit dull ("yeah", "oh right", "did you", "not really"). No clever lines, no wordplay on what the other just said, no neat sayings, no playful orders or deals ("you bring this, I'll bring that"). It should read like an overheard chat, not a script.
- Everyday talk: the place, food or drink, work, a plan for the week, something small that happened to one of them, a bit of teasing or sympathy that fits how well they know each other. One small real detail beats a general remark.
- People who hardly know each other are polite and a little stiff; old friends interrupt and tease. Someone who arrived late mentions it lightly.
- Do not invent a crisis, a secret, an illness, a death, a new job, a relative or any big news. Nothing sexual, hateful or cruel. No lists, no speeches, no stage directions.
- The takeaways are what each person will remember, written to that person ("You ..."): one or two plain sentences with a concrete detail of what was said or what you noticed.
- "closeness": -1 if it went a little badly, 0 for an ordinary chat, 1 if it was warm, 2 only for a really good talk.
- "learned": a small ordinary fact one now knows about the other that they did not before ("Dev has switched to black coffee"), or an empty string.
- "small_talk": the positions (starting at 0) of up to two lines that are pure small talk about the weather, food, drink or the place, and say nothing about anyone's feelings, health, money, plans, secrets or other people.
Answer in the required structured format and nothing else.`;

const LENGTH = { terse: "a handful of words", short: "a sentence or two", medium: "a few sentences", long: "long, with tangents" } as const;
const CASING = { lower: "all lowercase", normal: "normal capitalisation", "emphatic-caps": "normal, with the odd word in CAPS" } as const;
const EMOJI = { none: "never uses emoji", rare: "rarely uses emoji", some: "uses emoji now and then", lots: "uses lots of emoji" } as const;
const STATUS: Record<string, string> = {
  stranger: "someone they hardly know", acquaintance: "someone they know a little", friend: "a friend", close_friend: "a close friend",
  colleague: "a colleague", family: "family", partner: "their partner", ex: "an ex", rival: "a rival", estranged: "someone they have fallen out with",
};

const mood = (m: number) => (m <= -0.3 ? "low" : m <= 0.15 ? "so-so" : m <= 0.5 ? "fairly good" : "cheerful");

export function sheet(db: DB, c: Character): string {
  const v = c.voice;
  const st = getState(db, c.id);
  const out = [
    `${c.name}, ${c.age}, ${c.occupation}${c.location ? `, lives in ${c.location}` : ""}.`,
    `Personality: ${c.personalitySummary} ${describeTraits(c.traits).join(" ")}`.trim(),
    c.interests.length ? `Interests: ${c.interests.slice(0, 6).join(", ")}.` : "",
    `Talks: ${LENGTH[v.length]}; ${CASING[v.casing]}; ${EMOJI[v.emoji]}; ${v.formality} register.${v.slang ? ` Vocabulary: ${v.slang}.` : ""}${v.humor ? ` Humour: ${v.humor}.` : ""}${v.quirks.length ? ` Quirks: ${v.quirks.slice(0, 3).join("; ")}.` : ""}`,
    v.examples.length ? `Sounds like: ${v.examples.slice(0, 2).map((e) => `“${oneLine(e, 120)}”`).join(" / ")}` : "",
    c.identity.wild ? `Big part of who they are: ${oneLine(c.identity.wild.persona, 260)}` : "",
    st ? `Today: mood ${mood(st.mood)}, ${st.energy < 0.34 ? "tired" : st.energy > 0.66 ? "full of energy" : "alright for energy"}.` : "",
  ];
  return out.filter(Boolean).join("\n");
}

/** What `me` plainly knows or thinks about `other` (their side of the table). */
function knows(db: DB, me: Character, other: Character): string {
  const rel = getRel(db, me.id, other.id);
  const how = rel ? STATUS[rel.status] ?? "someone they know" : "someone they know a little";
  const facts = factsAbout(db, me.id, other.id, 5).filter((f) => f.source !== "profile").slice(0, 3);
  const mem = db
    .prepare(
      `SELECT m.content FROM memories m JOIN memory_people mp ON mp.memory_id = m.id
        WHERE m.char_id = ? AND mp.person_id = ? AND m.active = 1 AND m.importance >= 3 AND m.content NOT LIKE 'First contact%' ORDER BY m.sim_time DESC LIMIT 2`
    )
    .all(me.id, other.id) as { content: string }[];
  const lines = [`${firstName(me.name)} thinks of ${firstName(other.name)} as ${how}.`];
  if (facts.length) lines.push(`${firstName(me.name)} knows: ${facts.map((f) => oneLine(f.fact, 120)).join(" · ")}`);
  for (const m of mem) lines.push(`${firstName(me.name)} remembers (to themselves): ${oneLine(m.content, 180)}`);
  return lines.join("\n");
}

function lastPost(db: DB, c: Character): string {
  const r = db
    .prepare(
      `SELECT p.text FROM posts p LEFT JOIN communities cm ON cm.id = p.community_id
        WHERE p.author_id = ? AND p.kind <> 'repost' AND COALESCE(cm.is_anonymous, 0) = 0 ORDER BY p.seq DESC LIMIT 1`
    )
    .get(c.id) as { text: string } | undefined;
  return r?.text ? `${firstName(c.name)}'s latest post: “${oneLine(r.text, 160)}”` : "";
}

/** Why they are there, in the words of the writer's brief. */
function why(db: DB, scene: SceneRow, a: Character, b: Character): string {
  if (scene.kind === "plan") {
    const p = db.prepare(`SELECT outcome FROM plans WHERE id = ?`).get(scene.refId) as { outcome: string | null } | undefined;
    const late = /^(\d+) min late/.exec(p?.outcome ?? "");
    return `They had arranged to meet here, and did.${late ? ` One of them arrived about ${late[1]} minutes late (the writer decides which, from who they are).` : ""}`;
  }
  const e = db.prepare(`SELECT kind, beat FROM encounters WHERE id = ?`).get(scene.refId) as { kind: string; beat: string } | undefined;
  const how: Record<string, string> = {
    chance: "They ran into each other by chance.",
    ritual: "They are both regulars at this weekly gathering and ended up together.",
    regular: "They are both regulars here and ran into each other.",
    neighbour: "They live near each other and bumped into each other.",
  };
  return `${how[e?.kind ?? "chance"] ?? how.chance}${e?.beat ? ` (What happened first: ${oneLine(e.beat, 200)})` : ""}`;
}

export function sceneBrief(db: DB, scene: SceneRow, a: Character, b: Character): string {
  const ctx = townContext(db, scene.simTime);
  const place = ctx.places.get(scene.place);
  // the water is scenery on the pier and the beach: they talk about each other and their day, not the view
  const view = scene.place === "pier" || scene.place === "beach" ? " Keep the talk on each other and the day." : "";
  return [
    `PLACE: ${place?.name ?? scene.place}. TIME: ${formatSim(scene.simTime)}.${view}`,
    `WHY: ${why(db, scene, a, b)}`,
    `PERSON A\n${sheet(db, a)}\n${knows(db, a, b)}\n${lastPost(db, a)}`.trim(),
    `PERSON B\n${sheet(db, b)}\n${knows(db, b, a)}\n${lastPost(db, b)}`.trim(),
    `Write the conversation. "a" is ${firstName(a.name)}, "b" is ${firstName(b.name)}.`,
  ].join("\n\n");
}

export interface SceneChecked {
  ok: boolean;
  why?: string;
  lines: { who: "a" | "b"; text: string }[];
  overheard: { who: "a" | "b"; text: string }[];
}

/** Every word a scene wrote goes through here. A single bad line sinks the whole scene. */
export function checkScene(out: SceneOutput): SceneChecked {
  const bad = (t: string) => sceneProblem(t);
  const all = [...out.lines.map((l) => l.text), out.a_takeaway, out.b_takeaway, out.a_learned, out.b_learned];
  for (const t of all) {
    const p = bad(t);
    if (p) return { ok: false, why: p, lines: [], overheard: [] };
  }
  if (out.lines.length < 3) return { ok: false, why: "too short", lines: [], overheard: [] };
  if (!out.a_takeaway || !out.b_takeaway) return { ok: false, why: "no takeaway", lines: [], overheard: [] };
  const seen = new Set<number>();
  const overheard: { who: "a" | "b"; text: string }[] = [];
  for (const i of out.small_talk) {
    const l = out.lines[i];
    if (!l || seen.has(i) || overheard.length >= 2) continue;
    seen.add(i);
    if (l.text.length > 100 || /@/.test(l.text)) continue;
    overheard.push({ who: l.who, text: l.text });
  }
  return { ok: true, lines: out.lines, overheard };
}

const CLOSE: Record<number, { affection: number; trust: number; tension: number; valence: number }> = {
  [-1]: { affection: -0.015, trust: 0, tension: 0.03, valence: -0.3 },
  0: { affection: 0.004, trust: 0, tension: 0, valence: 0.1 },
  1: { affection: 0.015, trust: 0.008, tension: -0.01, valence: 0.4 },
  2: { affection: 0.03, trust: 0.015, tension: -0.02, valence: 0.6 },
};

export async function runScene(deps: { db: DB; gateway: LlmGateway; log: Logger }, job: Job): Promise<void> {
  const { db, gateway } = deps;
  const log = deps.log.child({ job: job.id, scene: String(job.payload.sceneId ?? "") });
  const now = Date.now();
  const scene = loadScene(db, String(job.payload.sceneId ?? ""));
  if (!scene || scene.status !== "queued") return completeJob(db, job.id, now);
  const a = getCharacter(db, scene.aId);
  const b = getCharacter(db, scene.bId);
  const drop = (status: "failed" | "filtered", why: string) => {
    tx(db, () => {
      db.prepare(`UPDATE scenes SET status = ? WHERE id = ? AND status = 'queued'`).run(status, scene.id);
      completeJob(db, job.id, Date.now());
    });
    log.info("scene dropped", { status, why });
  };
  if (!a || !b || a.kind !== "ai" || b.kind !== "ai" || a.isDormant || b.isDormant) return drop("failed", "someone is gone");
  if (!getSettings(db)["town.scenes"]) return drop("failed", "switched off");

  try {
    const r = await gateway.request({
      input: { system: [{ text: SCENE_RULES, cache: true }], user: sceneBrief(db, scene, a, b), schema: SCENE_JSON_SCHEMA as unknown as Record<string, unknown>, maxTokens: 900 },
      priority: job.priority,
      meta: { kind: "scene", jobId: job.id },
      maxAttempts: 2,
    });
    const parsed = SceneSchema.safeParse(safeJson(r.text, null));
    if (!parsed.success) return drop("failed", "unreadable output");
    const checked = checkScene(parsed.data);
    if (!checked.ok) return drop("filtered", checked.why ?? "not usable");

    const out = parsed.data;
    const feel = CLOSE[out.closeness] ?? CLOSE[0];
    const place = townContext(db, scene.simTime).places.get(scene.place)?.name ?? scene.place;
    tx(db, () => {
      const upd = db
        .prepare(`UPDATE scenes SET status = 'done', transcript = ?, overheard = ? WHERE id = ? AND status = 'queued'`)
        .run(JSON.stringify(checked.lines), JSON.stringify(checked.overheard), scene.id);
      if (!upd.changes) return completeJob(db, job.id, Date.now());
      for (const [me, other, take, learned] of [[a, b, out.a_takeaway, out.a_learned], [b, a, out.b_takeaway, out.b_learned]] as const) {
        addMemory(db, {
          charId: me.id,
          kind: "episodic",
          content: `Your talk with ${firstName(other.name)} (@${other.username}) at ${place}: ${take}`,
          importance: scene.kind === "plan" ? 5 : 4,
          valence: feel.valence,
          intensity: 0.4,
          source: "witnessed",
          people: [other.id],
          simTime: scene.simTime,
        });
        if (learned) addPersonFact(db, { charId: me.id, aboutId: other.id, fact: learned, source: "told", confidence: 0.7, simTime: scene.simTime });
        applyDelta(db, me.id, other.id, { affection: feel.affection, trust: feel.trust, tension: feel.tension }, scene.simTime, "had a proper talk");
      }
      touchInteraction(db, a.id, b.id, scene.simTime, 0.5);
      completeJob(db, job.id, Date.now());
    });
    log.info("scene", { kind: scene.kind, lines: checked.lines.length, closeness: out.closeness });
  } catch (e) {
    if (e instanceof AiUnavailableError) return void failJob(db, job, e.message, Date.now(), { free: true, retryDelayMs: 60_000 });
    const msg = e instanceof Error ? e.message : String(e);
    log.warn("scene failed", { error: msg });
    if (failJob(db, job, msg, Date.now()) === "dead") db.prepare(`UPDATE scenes SET status = 'failed' WHERE id = ? AND status = 'queued'`).run(scene.id);
  }
}
