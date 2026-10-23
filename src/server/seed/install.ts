import type { DB } from "../db";
import { ID } from "../util/ids";
import { oneLine } from "../util/text";
import { insertCharacter } from "../world/characters";
import { addMemory } from "../world/memory";
import { joinCommunity } from "../world/social";
import type { Hero } from "./cast";

export function communityIdBySlug(db: DB, slug: string): string | null {
  return (db.prepare(`SELECT id FROM communities WHERE slug = ?`).get(slug) as { id: string } | undefined)?.id ?? null;
}

/**
 * Create one resident with a complete, private starting mind: the persona row, internal state, goals,
 * community memberships, and a set of permanent personal memories (formative events, private truths, life story,
 * family). These memories are theirs alone — nobody else can ever retrieve them.
 */
export function installCharacter(db: DB, h: Hero, simTime: number, origin = "seed"): string {
  const id = insertCharacter(
    db,
    {
      username: h.username, name: h.name, age: h.age, occupation: h.occupation, education: h.education, location: h.location, bio: h.bio,
      personalitySummary: h.personalitySummary, interests: h.interests, hobbies: h.hobbies, lifeHistory: h.lifeHistory, family: h.family,
      socioeconomic: h.socioeconomic, flaws: h.flaws, fears: h.fears, beliefs: h.beliefs, secrets: h.secrets, routine: h.routine,
      voice: h.voice as any, traits: h.traits as any, schedule: h.schedule as any, identity: h.identity, activityLevel: h.activityLevel,
      socialMode: h.socialMode, origin,
    },
    simTime,
    { concerns: h.concerns ?? [] }
  );

  const mem = (kind: "personal" | "goal" | "relationship", content: string, importance: number, intensity: number, goalId?: string) =>
    addMemory(db, { charId: id, kind, content, importance, intensity, source: "seed", goalId: goalId ?? null, simTime });

  mem("personal", `Who I am: ${h.name}, ${h.age}, ${h.occupation}, from ${h.identity.hometown || "here"}, living in ${h.location}.`, 7, 0.5);
  if (h.lifeHistory) mem("personal", `My story: ${oneLine(h.lifeHistory, 600)}`, 6.5, 0.5);
  for (const f of h.identity.formative) mem("personal", `A moment that shaped me: ${f}`, 7.5, 0.7);
  for (const s of h.secrets) mem("personal", `A private truth I carry and don't share lightly: ${s}`, 8.5, 0.8);
  if (h.family) mem("personal", `The people in my life: ${oneLine(h.family, 400)}`, 6, 0.5);
  for (const f of h.fears) mem("personal", `Something I'm afraid of: ${f}`, 5, 0.6);

  for (const g of h.goals) {
    const gid = ID.goal();
    db.prepare(`INSERT INTO goals (id, char_id, kind, text, priority, progress, is_public, created_sim, updated_sim) VALUES (?,?,?,?,?,?,?,?,?)`).run(
      gid, id, g.kind, g.text, g.priority, g.progress ?? 0, g.public ? 1 : 0, simTime, simTime
    );
    mem("goal", `${g.kind === "promise" ? "I promised" : "I want"}: ${g.text}`, 5 + g.priority / 4, 0.5, gid);
  }
  for (const slug of h.communities) {
    const cid = communityIdBySlug(db, slug);
    if (cid) joinCommunity(db, id, cid, simTime, true);
  }
  return id;
}
