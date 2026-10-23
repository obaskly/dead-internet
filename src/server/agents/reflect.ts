import type { DB } from "../db";
import { tx } from "../db";
import { formatSim, simAgo, simNow } from "../clock";
import { AiUnavailableError, type LlmGateway } from "../llm/gateway";
import type { Logger } from "../util/log";
import { oneLine, safeJson } from "../util/text";
import { addPersonFact } from "../world/ledger";
import { getCharacter, getCharacterByUsername } from "../world/characters";
import { addMemory, recentMemoriesForReflection } from "../world/memory";
import { topRelationships } from "../world/relationships";
import { completeJob, failJob, type Job } from "../sim/scheduler";
import { buildPersona } from "./persona";
import { REFLECTION_JSON_SCHEMA, ReflectionSchema } from "./schema";

const REFLECT_RULES = `This is your life. It's quiet, you're alone with your thoughts, and you're going over what has happened lately: what mattered, how you feel about the people in it, what you want. Think like yourself, in the first person, with your own habits of mind. Don't be grand or poetic unless that's genuinely you.

Write at most three short reflections (one or two sentences each) that add something genuinely new: a realization about a person, a pattern you've noticed, something you've decided, or something that's bothering you. Do not just restate events. Tag each as personal (about yourself), semantic (about how the world or something works), or relationship (about a specific person, and then give their username, otherwise leave it empty). importance is 1-10. concerns are up to four things currently on your mind. mood_shift is -2..2 for how this thinking leaves you feeling.
Answer in the required structured format and nothing else.`;

export async function runReflection(deps: { db: DB; gateway: LlmGateway; log: Logger }, job: Job): Promise<void> {
  const { db, gateway } = deps;
  const now = Date.now();
  const char = job.charId ? getCharacter(db, job.charId) : null;
  if (!char || char.kind !== "ai") return completeJob(db, job.id, now);
  const simT = simNow(db, now);
  const mems = recentMemoriesForReflection(db, char.id, 14);
  if (mems.length < 4) return completeJob(db, job.id, now);
  const people = topRelationships(db, char.id, 5);

  const user = [
    `It's ${formatSim(simT)}.`,
    `WHAT'S STUCK WITH YOU LATELY:\n${mems.map((m) => `- (${simAgo(m.simTime, simT)}) ${oneLine(m.content, 260)}`).join("\n")}`,
    people.length ? `THE PEOPLE WHO MATTER RIGHT NOW:\n${people.map((p) => `- @${p.username} (${p.name}) — ${p.status.replace("_", " ")}, trust ${p.trust.toFixed(1)}, affection ${p.affection.toFixed(1)}, tension ${p.tension.toFixed(1)}`).join("\n")}` : "",
    "What's going through your head?",
  ].filter(Boolean).join("\n\n");

  try {
    const r = await gateway.request({
      input: { system: [{ text: REFLECT_RULES, cache: true }, { text: buildPersona(char) }], user, schema: REFLECTION_JSON_SCHEMA as unknown as Record<string, unknown>, maxTokens: 900 },
      priority: job.priority,
      meta: { kind: "reflection", charId: char.id, jobId: job.id },
      maxAttempts: 2,
    });
    const parsed = ReflectionSchema.safeParse(safeJson(r.text, null));
    tx(db, () => {
      if (parsed.success) {
        for (const ins of parsed.data.insights) {
          const about = ins.about_username ? getCharacterByUsername(db, ins.about_username) : null;
          addMemory(db, { charId: char.id, kind: about ? "relationship" : ins.kind, content: ins.text, importance: Math.min(9, ins.importance + 1), intensity: 0.5, source: "self", people: about ? [about.id] : [], simTime: simT });
          if (about && about.id !== char.id) addPersonFact(db, { charId: char.id, aboutId: about.id, fact: ins.text, source: "inferred", confidence: 0.6, simTime: simT });
        }
        db.prepare(`UPDATE character_state SET concerns = ?, mood = MAX(-1, MIN(1, mood + ?)) WHERE char_id = ?`).run(JSON.stringify(parsed.data.concerns), parsed.data.mood_shift * 0.06, char.id);
      }
      db.prepare(`UPDATE character_state SET importance_accum = 0, last_reflection_sim = ? WHERE char_id = ?`).run(simT, char.id);
      completeJob(db, job.id, now);
    });
  } catch (e) {
    if (e instanceof AiUnavailableError) return void failJob(db, job, e.message, Date.now(), { free: true, retryDelayMs: 40_000 });
    failJob(db, job, e instanceof Error ? e.message : String(e), Date.now());
  }
}
