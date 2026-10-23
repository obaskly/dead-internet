import type { DB } from "../db";
import { tx } from "../db";
import { HOUR, DAY, defaultWorldStart, initClock } from "../clock";
import { randomUUID } from "node:crypto";
import { getFlag, getSettings, setFlag } from "../settings";
import { rng, seededRng, setRng } from "../util/rng";
import { addPersonFact, recordInteraction } from "../world/ledger";
import { addMemory } from "../world/memory";
import { setBelief } from "../world/claims";
import { setRelationship } from "../world/relationships";
import { createStoryline } from "../world/storylines";
import { createCommunity, createPost, follow } from "../world/social";
import { scheduleMissingTurns } from "../sim/scheduler";
import { COMMUNITIES } from "./communities";
import { HEROES } from "./cast";
import { HEROES_2 } from "./cast2";
import { generateResidents } from "./generator";
import { communityIdBySlug, installCharacter } from "./install";
import { CLAIM_DEFS, POSTS, SEED_BELIEFS } from "./posts";
import { RELATIONS } from "./relations";
import { applyArchetypes } from "./archetypes";

export const FOUNDERS = [...HEROES, ...HEROES_2];

export interface SeedResult {
  characters: number;
  founders: number;
  generated: number;
  communities: number;
  posts: number;
  storylines: number;
  relationships: number;
}

const STORYLINES = [
  { title: "The Lumen Pulse question", keywords: ["lumen", "pulse", "launch", "returns", "refund", "battery", "dax", "defect"], communities: ["coldboot", "thewire", "rabbithole"],
    description: "Lumen Labs' Pulse wearable launched to a 'sell-out'. Since then the company has gone quiet about returns, a reporter keeps asking, and rumors are multiplying.",
    unresolved: ["Were the Pulse's returns really 'healthy single digits'?", "Is the rumor about Dax leaving town with investor money true?"],
    members: [["daxattack", "founder"], ["mhale_ledger", "reporter"], ["priya_r", "engineer"], ["wren_wonders", "theorist"], ["roz_codes", "critic"], ["vik_d", "prospective investor"], ["samw_19", "observer"]] },
  { title: "One slot at the Vesper Sound Fest", keywords: ["fest", "vesper sound", "vespersoundfest", "slot", "opening", "showcase", "lineup", "vote"], communities: ["bassline"],
    description: "A single opening slot at Vesper Sound Fest goes to a local act chosen by community vote in Bassline.",
    unresolved: ["Who will the community pick?", "Is the slot already decided, as some claim?"],
    members: [["junopark", "contender"], ["teo_no_signal", "contender"], ["ophelia_s", "newcomer"], ["leila_h", "host"], ["noku_radio", "radio host"]] },
  { title: "Camila and Ingrid", keywords: ["promise", "flaky", "apology", "camila", "ingrid", "friendship", "late reply", "sorry"], communities: ["heartbeats", "studiofloor"],
    description: "A long friendship is straining after a broken promise nobody has talked about.",
    unresolved: ["Will Ingrid apologise properly?", "Can Camila forgive her?"],
    members: [["camilareyes", "hurt friend"], ["ingrid_designs", "the one who flaked"], ["noor_s", "confidant"], ["leila_h", "mutual friend"]] },
  { title: "Fares and the Metro", keywords: ["fare", "fares", "transit", "metro", "hike", "council", "study", "route 14"], communities: ["townhall", "marrowtalk"],
    description: "Whether the council is about to raise Marrow Metro fares, and who will pay.",
    unresolved: ["Is the fare increase already approved?", "Will the public be consulted?"],
    members: [["gmbeki", "council staff"], ["bea_okoye", "organiser"], ["bahar_busdriver", "driver"], ["welder_gus", "rider"], ["sparky_donal", "union rep"], ["prof_brandt", "commentator"]] },
  { title: "Ophelia's first audience", keywords: ["ophelia", "open mic", "openmic", "demo", "bedroom pop", "ep"], communities: ["bassline"],
    description: "A shy songwriter is trying to find her first real audience.",
    unresolved: ["Will she play the open mic?"], members: [["ophelia_s", "songwriter"], ["rowan_zines", "friend"], ["noku_radio", "radio host"], ["teo_no_signal", "inspiration"]] },
  { title: "The old fish market", keywords: ["fish market", "fishmarket", "tower", "waterfront", "hearing", "redevelopment", "glass"], communities: ["townhall"],
    description: "A glass tower is planned for the old fish market; a public hearing is coming.",
    unresolved: ["Will the hearing change the plan?"], members: [["arch_lucca", "architect"], ["realtor_cheryl", "agent"], ["bea_okoye", "organiser"], ["cap_isaksen", "old harbour hand"]] },
  { title: "Orlin Row rents", keywords: ["rent", "lease", "landlord", "orlin row", "grindhouse"], communities: ["vesperlocal"],
    description: "Whispers that the landlord of the Orlin Row block wants to raise rents sharply.",
    unresolved: ["Is a big rent increase coming?"], members: [["leila_h", "tenant"], ["realtor_cheryl", "landlord's agent"], ["rowan_zines", "employee"]] },
] as const;

function ensureRelProfile(db: DB, a: string, b: string, simTime: number) {
  const row = (id: string) => db.prepare(`SELECT name, username, occupation, location, age FROM characters WHERE id = ?`).get(id) as { name: string; username: string; occupation: string; location: string; age: number };
  const o = row(b);
  addPersonFact(db, { charId: a, aboutId: b, fact: `${o.name} (@${o.username}) is a ${o.age}-year-old ${o.occupation} in ${o.location}`, source: "profile", confidence: 0.95, simTime });
}

/** Give a world that predates world identities (or was restored from such a snapshot) an id, so backups can tell worlds apart. */
export function ensureWorldId(db: DB): string {
  let id = getFlag(db, "world.id");
  if (!id) {
    id = randomUUID();
    setFlag(db, "world.id", id);
  }
  return id;
}

/**
 * Create the world. By default it is a BLANK LAUNCH: every resident exists with their full character sheet (who they are,
 * their family, formative life events, secrets) and the offline ties they already had (friends, family, colleagues,
 * rivals), but there is no shared online history at all: no posts, storylines or rumours. Pass `prehistory: true` to also
 * lay down the old demo backstory (storylines, ~60 posts, rumours); the test-suite uses it as a rich fixture.
 */
export function seedWorld(db: DB, opts: { population?: number; now?: number; prehistory?: boolean } = {}): SeedResult {
  const now = opts.now ?? Date.now();
  setRng(seededRng(20261022));
  try {
    return tx(db, () => {
      const settings = getSettings(db, 0);
      const target = Math.max(opts.population ?? settings["population.target"], FOUNDERS.length);
      const start = defaultWorldStart(now);
      initClock(db, { speed: settings["sim.speed"], realNow: now, simStart: start });
      if (!getFlag(db, "world.id")) setFlag(db, "world.id", randomUUID());

      // communities
      for (const c of COMMUNITIES) createCommunity(db, { name: c.name, description: c.description, norms: c.norms, category: c.category, anonymous: c.anonymous, keywords: c.keywords, simTime: start - 60 * DAY, quiet: true });
      // createCommunity slugifies the name; make slugs match the seeded ones exactly
      for (const c of COMMUNITIES) db.prepare(`UPDATE communities SET slug = ? WHERE name = ?`).run(c.slug, c.name);

      // the founding cast (each with a private mind of their own)
      const ids = new Map<string, string>();
      for (const h of FOUNDERS) ids.set(h.username, installCharacter(db, h, start - 40 * DAY));
      const id = (u: string) => {
        const v = ids.get(u);
        if (!v) throw new Error(`unknown seed username ${u}`);
        return v;
      };

      // relationships (subjective, directed) + the backstory that goes with them
      for (const r of RELATIONS) {
        for (const [from, to, side] of [[r.a, r.b, r.ab], [r.b, r.a, r.ba]] as const) {
          setRelationship(db, id(from), id(to), {
            familiarity: side.fam, trust: side.trust, affection: side.aff, respect: side.resp, tension: side.ten,
            status: side.status, label: side.label, summary: "", isPublic: true, pinned: side.pin,
          }, start - 30 * DAY);
          if (side.sum) addMemory(db, { charId: id(from), kind: "relationship", content: side.sum, importance: 6.5, intensity: 0.5, source: "seed", people: [id(to)], simTime: start - 30 * DAY });
          if ((side.fam ?? 0) >= 0.25) {
            ensureRelProfile(db, id(from), id(to), start - 30 * DAY);
            recordInteraction(db, { actorId: id(from), otherId: id(to), kind: "backstory", refId: `seed:${from}>${to}`, text: side.label || r.ab.label || "they already knew each other before this record began", simTime: start - 30 * DAY });
          }
        }
      }

      // storylines (starting situations, not scripts)
      const storyIds: string[] = [];
      for (const s of opts.prehistory ? STORYLINES : []) {
        storyIds.push(createStoryline(db, {
          title: s.title, description: s.description, keywords: [...s.keywords], unresolved: [...s.unresolved], origin: "seed", status: "active",
          members: s.members.map(([u, role]) => ({ charId: id(u), role })),
          communityIds: s.communities.map((c) => communityIdBySlug(db, c)!).filter(Boolean), simTime: start - 3 * DAY,
        }));
      }

      // history: posts, replies, anonymous confessions (flagged source='seed' = founding backstory)
      const postIds = new Map<string, string>();
      const claimIds = new Map<string, string>();
      let posts = 0;
      for (const p of opts.prehistory ? [...POSTS].sort((a, b) => b.hoursAgo - a.hoursAgo) : []) {
        const communityId = p.community ? communityIdBySlug(db, p.community) : null;
        const def = p.claim ? CLAIM_DEFS[p.claim] : null;
        const r = createPost(db, {
          authorId: id(p.by), text: p.text, communityId, parentId: p.replyTo ? postIds.get(p.replyTo) ?? null : null,
          tone: p.tone ?? "neutral", claimRole: p.role ?? "none", claimId: p.claim && !p.newClaim ? claimIds.get(p.claim) ?? null : null,
          newClaim: p.newClaim && def ? { text: def.text, groundTruth: def.truth, note: def.note, keywords: def.keywords } : undefined,
          topics: p.topics, source: "seed", quiet: true, simTime: start - p.hoursAgo * HOUR,
        });
        postIds.set(p.key, r.postId);
        if (p.claim && p.newClaim && r.claimId) claimIds.set(p.claim, r.claimId);
        posts++;
      }
      // seeded claims belong to their storylines
      const storyOf: Record<string, number> = { LUMEN: 0, FLEE: 0, FEST: 1, FARE: 3 };
      for (const [k, cid] of claimIds) db.prepare(`UPDATE claims SET storyline_id = ? WHERE id = ?`).run(storyIds[storyOf[k]], cid);

      // what the founders already believe about those claims
      for (const b of opts.prehistory ? SEED_BELIEFS : []) {
        const cid = claimIds.get(b.claim);
        if (cid) setBelief(db, id(b.who), cid, b.stance, b.conf, null, start - 2 * DAY, !!b.learned, "backstory");
      }

      // follows: relationships, shared communities, and a few well-known voices
      const founderIds = FOUNDERS.map((f) => id(f.username));
      for (const r of RELATIONS) {
        const bond = (s: string | undefined) => !!s && ["friend", "close_friend", "partner", "family", "colleague", "rival", "ex"].includes(s);
        if (bond(r.ab.status) && rng.chance(0.85)) follow(db, id(r.a), id(r.b), start - 20 * DAY, true);
        if (bond(r.ba.status) && rng.chance(0.85)) follow(db, id(r.b), id(r.a), start - 20 * DAY, true);
      }
      for (const f of FOUNDERS) {
        const me = id(f.username);
        const peers = db
          .prepare(`SELECT DISTINCT char_id AS id FROM community_members WHERE char_id <> ? AND community_id IN (SELECT community_id FROM community_members WHERE char_id = ?) ORDER BY RANDOM() LIMIT ?`)
          .all(me, me, rng.int(3, 6)) as { id: string }[];
        for (const p of peers) follow(db, me, p.id, start - 15 * DAY, true);
        for (const star of ["junopark", "mhale_ledger", "noku_radio", "leila_h"]) if (star !== f.username && rng.chance(0.3)) follow(db, me, id(star), start - 12 * DAY, true);
      }
      void founderIds;

      // beyond the founders: procedural residents, each with their own private memories too
      const generated = target > FOUNDERS.length ? generateResidents(db, target - FOUNDERS.length) : 0;

      // the wild ones: ragebaiters, conspiracists, fixations...
      applyArchetypes(db, start - 40 * DAY);

      // everybody gets a first turn. A blank launch spreads them over ~12 real minutes (almost 5 simulated hours): fifty
      // people reacting to the same empty feed in the same minute all write the same thing. LAUNCH_SPREAD_SEC overrides.
      const spreadMs = (Number(process.env.LAUNCH_SPREAD_SEC) || (opts.prehistory ? 90 : 720)) * 1000;
      scheduleMissingTurns(db, now, spreadMs);
      const n = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
      return { characters: n("characters"), founders: FOUNDERS.length, generated, communities: n("communities"), posts, storylines: storyIds.length, relationships: n("relationships") };
    });
  } finally {
    setRng(null);
  }
}
