import type { DB } from "../db";
import { readClock, simNow } from "../clock";
import { availabilityAt, rowToCharacter } from "../world/characters";
import { computeTrends } from "../world/trends";
import { ftsQuery, pageSize, safeJson } from "../util/text";

/** Everything here returns plain, public-safe objects. Private columns (secrets, flaws, memories, traits…) are never selected into views. */

export interface PersonRef {
  username: string;
  name: string;
  avatarSeed: string;
  isHuman: boolean;
  /** a news-wire account (relays headlines; not a resident) */
  isWire?: boolean;
}
export interface PostView {
  id: string;
  seq: number;
  kind: "post" | "reply" | "repost";
  text: string;
  tone: string;
  simTime: number;
  author: PersonRef | null; // null ⇒ anonymous
  community: { slug: string; name: string; anonymous: boolean } | null;
  parent: { id: string; text: string; author: PersonRef | null } | null;
  repostOf: { id: string; text: string; author: PersonRef | null } | null;
  replyCount: number;
  repostCount: number;
  reactionCount: number;
  myReaction: string | null;
  topics: string[];
  claim: { id: string; text: string; status: string } | null;
  /** set when this post is a relayed real headline */
  news: { outlet: string; category: string; url: string } | null;
}

export interface SimInfo {
  simMs: number;
  realMs: number;
  speed: number;
  running: boolean;
}
export function simInfo(db: DB): SimInfo {
  const c = readClock(db);
  return { simMs: simNow(db), realMs: Date.now(), speed: c.speed, running: !!c.running };
}

const POST_SELECT = `
  SELECT p.*, a.username AS a_username, a.name AS a_name, a.avatar_seed AS a_seed, a.kind AS a_kind,
         cm.slug AS c_slug, cm.name AS c_name, cm.is_anonymous AS c_anon,
         par.id AS par_id, par.text AS par_text, pa.username AS par_username, pa.name AS par_name, pa.avatar_seed AS par_seed, pa.kind AS par_kind, COALESCE(pcm.is_anonymous,0) AS par_anon,
         rp.id AS rp_id, rp.text AS rp_text, rpa.username AS rp_username, rpa.name AS rp_name, rpa.avatar_seed AS rp_seed, rpa.kind AS rp_kind, COALESCE(rpcm.is_anonymous,0) AS rp_anon,
         cl.text AS claim_text, cl.status AS claim_status,
         ni.outlet AS n_outlet, ni.category AS n_cat, ni.url AS n_url,
         (SELECT type FROM reactions r WHERE r.post_id = p.id AND r.char_id = @viewer) AS my_reaction,
         (SELECT GROUP_CONCAT(topic) FROM post_topics t WHERE t.post_id = p.id) AS topics
    FROM posts p
    JOIN characters a ON a.id = p.author_id
    LEFT JOIN communities cm ON cm.id = p.community_id
    LEFT JOIN posts par ON par.id = p.parent_id
    LEFT JOIN characters pa ON pa.id = par.author_id
    LEFT JOIN communities pcm ON pcm.id = par.community_id
    LEFT JOIN posts rp ON rp.id = p.repost_of_id
    LEFT JOIN characters rpa ON rpa.id = rp.author_id
    LEFT JOIN communities rpcm ON rpcm.id = rp.community_id
    LEFT JOIN claims cl ON cl.id = p.claim_id
    LEFT JOIN news_items ni ON ni.post_id = p.id`;

const ref = (u: any, n: any, s: any, k: any): PersonRef => ({ username: u, name: n, avatarSeed: s, isHuman: k === "human", isWire: k === "wire" });

function toPostView(r: Record<string, any>): PostView {
  const anon = !!r.c_anon;
  return {
    id: r.id, seq: r.seq, kind: r.kind, text: r.text, tone: r.tone, simTime: r.sim_time,
    author: anon ? null : ref(r.a_username, r.a_name, r.a_seed, r.a_kind),
    community: r.c_slug ? { slug: r.c_slug, name: r.c_name, anonymous: anon } : null,
    parent: r.par_id ? { id: r.par_id, text: r.par_text, author: r.par_anon ? null : ref(r.par_username, r.par_name, r.par_seed, r.par_kind) } : null,
    repostOf: r.rp_id ? { id: r.rp_id, text: r.rp_text, author: r.rp_anon ? null : ref(r.rp_username, r.rp_name, r.rp_seed, r.rp_kind) } : null,
    replyCount: r.reply_count, repostCount: r.repost_count, reactionCount: r.reaction_count, myReaction: r.my_reaction ?? null,
    topics: r.topics ? String(r.topics).split(",") : [],
    claim: r.claim_id ? { id: r.claim_id, text: r.claim_text, status: r.claim_status } : null,
    news: r.n_url ? { outlet: r.n_outlet, category: r.n_cat, url: r.n_url } : null,
  };
}

export interface FeedOpts {
  community?: string;
  topic?: string;
  authorUsername?: string;
  before?: number; // seq
  after?: number; // seq
  limit?: number;
  mode?: "latest" | "threads" | "following";
  viewerId?: string | null;
}

export function getFeed(db: DB, o: FeedOpts = {}): PostView[] {
  const where: string[] = ["1=1"];
  const params: Record<string, any> = { viewer: o.viewerId ?? "", limit: pageSize(o.limit, 30, 100) };
  if (o.community) { where.push("cm.slug = @community"); params.community = o.community; }
  if (o.topic) { where.push("p.id IN (SELECT post_id FROM post_topics WHERE topic = @topic)"); params.topic = o.topic.toLowerCase(); }
  if (o.authorUsername) { where.push("a.username = @author COLLATE NOCASE AND COALESCE(cm.is_anonymous,0) = 0"); params.author = o.authorUsername; }
  if (o.before) { where.push("p.seq < @before"); params.before = o.before; }
  if (o.after) { where.push("p.seq > @after"); params.after = o.after; }
  if (o.mode === "threads") where.push("p.kind <> 'reply'");
  if (o.mode === "following" && o.viewerId) { where.push("(p.author_id IN (SELECT followee_id FROM follows WHERE follower_id = @viewer) OR p.author_id = @viewer)"); }
  const rows = db.prepare(`${POST_SELECT} WHERE ${where.join(" AND ")} ORDER BY p.seq ${o.after ? "ASC" : "DESC"} LIMIT @limit`).all(params) as Record<string, any>[];
  const views = rows.map(toPostView);
  return o.after ? views.reverse() : views;
}

export function getPost(db: DB, id: string, viewerId?: string | null): PostView | null {
  const r = db.prepare(`${POST_SELECT} WHERE p.id = @id`).get({ id, viewer: viewerId ?? "" }) as Record<string, any> | undefined;
  return r ? toPostView(r) : null;
}

/** A whole conversation: ancestors to the root, the post itself, then all descendants with depth. */
export function getThread(db: DB, id: string, viewerId?: string | null): { root: PostView; items: (PostView & { depth: number })[] } | null {
  const p = db.prepare(`SELECT id, root_id FROM posts WHERE id = ?`).get(id) as { id: string; root_id: string | null } | undefined;
  if (!p) return null;
  const rootId = p.root_id ?? p.id;
  const rows = db.prepare(`${POST_SELECT} WHERE p.id = @root OR p.root_id = @root ORDER BY p.seq ASC`).all({ root: rootId, viewer: viewerId ?? "" }) as Record<string, any>[];
  const views = rows.map(toPostView);
  const byId = new Map(views.map((v) => [v.id, v]));
  const depth = (v: PostView): number => (v.parent && byId.has(v.parent.id) ? 1 + depth(byId.get(v.parent.id)!) : 0);
  const root = byId.get(rootId);
  if (!root) return null;
  // order: depth-first so replies sit under the thing they answer
  const children = new Map<string, PostView[]>();
  for (const v of views) if (v.parent && v.id !== rootId) (children.get(v.parent.id) ?? children.set(v.parent.id, []).get(v.parent.id)!).push(v);
  const out: (PostView & { depth: number })[] = [];
  const walk = (v: PostView) => {
    out.push({ ...v, depth: depth(v) });
    for (const c of children.get(v.id) ?? []) walk(c);
  };
  walk(root);
  return { root, items: out };
}

// ----- people ---------------------------------------------------------------------------------

export interface PersonCard {
  username: string;
  name: string;
  age: number;
  occupation: string;
  location: string;
  bio: string;
  personalitySummary: string;
  interests: string[];
  pronouns: string;
  hometown: string;
  avatarSeed: string;
  isHuman: boolean;
  postCount: number;
  followerCount: number;
  status: "online" | "away" | "asleep" | "offline";
  activity: number;
  communities: string[];
  /** what they're known for (public label + one-liner), or null for an ordinary resident */
  wild: { tag: string; headline: string } | null;
}

function cardFrom(db: DB, r: Record<string, any>, nowSim: number): PersonCard {
  const c = rowToCharacter(r);
  const av = availabilityAt(c, nowSim);
  const recent = (db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE author_id = ? AND sim_time >= ?`).get(r.id, nowSim - 24 * 3_600_000) as { n: number }).n;
  const hiatus = db.prepare(`SELECT hiatus_until_sim FROM character_state WHERE char_id = ?`).get(r.id) as { hiatus_until_sim: number | null } | undefined;
  return {
    username: c.username, name: c.name, age: c.age, occupation: c.occupation, location: c.location, bio: c.bio, personalitySummary: c.personalitySummary,
    interests: c.interests, pronouns: c.identity.pronouns, hometown: c.identity.hometown, avatarSeed: c.avatarSeed, isHuman: c.kind === "human",
    postCount: (db.prepare(`SELECT COUNT(*) AS n FROM posts p LEFT JOIN communities cm ON cm.id = p.community_id WHERE p.author_id = ? AND COALESCE(cm.is_anonymous,0) = 0`).get(r.id) as { n: number }).n,
    followerCount: (db.prepare(`SELECT COUNT(*) AS n FROM follows WHERE followee_id = ?`).get(r.id) as { n: number }).n,
    status: c.kind === "human" ? "online" : hiatus?.hiatus_until_sim && hiatus.hiatus_until_sim > nowSim ? "offline" : av === "asleep" ? "asleep" : av === "working" ? "away" : "online",
    activity: recent,
    wild: c.identity.wild ? { tag: c.identity.wild.tag, headline: c.identity.wild.headline } : null,
    communities: (db.prepare(`SELECT cm.slug FROM community_members m JOIN communities cm ON cm.id = m.community_id WHERE m.char_id = ? AND cm.is_anonymous = 0`).all(r.id) as { slug: string }[]).map((x) => x.slug),
  };
}

export interface PeopleFilter {
  q?: string;
  minAge?: number;
  maxAge?: number;
  community?: string;
  interest?: string;
  occupation?: string;
  /** only the residents with something wild about them */
  wild?: boolean;
  activity?: "high" | "quiet";
  sort?: "name" | "age" | "active" | "followed";
  limit?: number;
}

export function listPeople(db: DB, f: PeopleFilter = {}): PersonCard[] {
  const nowSim = simNow(db);
  const where: string[] = ["c.kind <> 'wire'"];
  const params: Record<string, any> = {};
  if (f.minAge) { where.push("c.age >= @minAge"); params.minAge = f.minAge; }
  if (f.maxAge) { where.push("c.age <= @maxAge"); params.maxAge = f.maxAge; }
  if (f.community) { where.push("c.id IN (SELECT m.char_id FROM community_members m JOIN communities cm ON cm.id = m.community_id WHERE cm.slug = @community AND cm.is_anonymous = 0)"); params.community = f.community; }
  if (f.interest) { where.push("lower(c.interests) LIKE @interest"); params.interest = `%${f.interest.toLowerCase()}%`; }
  if (f.occupation) { where.push("lower(c.occupation) LIKE @occ"); params.occ = `%${f.occupation.toLowerCase()}%`; }
  if (f.wild) where.push("json_extract(c.identity, '$.wild.tag') IS NOT NULL");
  if (f.q) {
    const q = ftsQuery(f.q);
    if (q) { where.push("c.seq IN (SELECT rowid FROM characters_fts WHERE characters_fts MATCH @fts)"); params.fts = q; }
  }
  const rows = db.prepare(`SELECT c.* FROM characters c WHERE ${where.join(" AND ")} ORDER BY c.seq LIMIT 400`).all(params) as Record<string, any>[];
  let cards = rows.map((r) => cardFrom(db, r, nowSim));
  if (f.activity === "high") cards = cards.filter((c) => c.activity >= 2);
  if (f.activity === "quiet") cards = cards.filter((c) => c.activity === 0);
  switch (f.sort) {
    case "age": cards.sort((a, b) => a.age - b.age); break;
    case "active": cards.sort((a, b) => b.activity - a.activity); break;
    case "followed": cards.sort((a, b) => b.followerCount - a.followerCount); break;
    default: cards.sort((a, b) => a.name.localeCompare(b.name));
  }
  return cards.slice(0, pageSize(f.limit, 200, 200));
}

export interface Profile extends PersonCard {
  joinedSim: number;
  following: number;
  publicGoals: { kind: string; text: string; progress: number; status: string }[];
  connections: { username: string; name: string; avatarSeed: string; status: string; label: string }[];
  isFollowing: boolean;
  /** the year they died, when they have; the profile then reads as a remembrance */
  diedYear: number | null;
}

export function getProfile(db: DB, username: string, viewerId?: string | null): Profile | null {
  const r = db.prepare(`SELECT * FROM characters WHERE username = ? COLLATE NOCASE`).get(username) as Record<string, any> | undefined;
  if (!r) return null;
  const nowSim = simNow(db);
  const card = cardFrom(db, r, nowSim);
  return {
    ...card,
    joinedSim: r.created_sim,
    following: (db.prepare(`SELECT COUNT(*) AS n FROM follows WHERE follower_id = ?`).get(r.id) as { n: number }).n,
    publicGoals: (db.prepare(`SELECT kind, text, progress, status FROM goals WHERE char_id = ? AND is_public = 1 AND status IN ('active','achieved') ORDER BY priority DESC LIMIT 5`).all(r.id) as any[]),
    // only openly-known ties; private feelings, rivalries and estrangements are never exposed
    connections: (db
      .prepare(
        `SELECT o.username, o.name, o.avatar_seed AS avatarSeed, rel.status, rel.label FROM relationships rel JOIN characters o ON o.id = rel.other_id
          WHERE rel.char_id = ? AND rel.is_public = 1 AND rel.status IN ('friend','close_friend','family','partner','colleague') ORDER BY rel.familiarity DESC LIMIT 12`
      )
      .all(r.id) as any[]),
    isFollowing: viewerId ? !!db.prepare(`SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?`).get(viewerId, r.id) : false,
    diedYear: r.died_sim && r.died_sim <= nowSim ? new Date(r.died_sim).getUTCFullYear() : null,
  };
}

// ----- communities ----------------------------------------------------------------------------

export interface CommunityCard {
  slug: string;
  name: string;
  description: string;
  norms: string;
  category: string;
  anonymous: boolean;
  members: number;
  posts24h: number;
  isMember: boolean;
}

export function listCommunities(db: DB, viewerId?: string | null): CommunityCard[] {
  const nowSim = simNow(db);
  const rows = db.prepare(`SELECT * FROM communities ORDER BY member_count DESC, name`).all() as Record<string, any>[];
  return rows.map((c) => ({
    slug: c.slug, name: c.name, description: c.description, norms: c.norms, category: c.category, anonymous: !!c.is_anonymous, members: c.member_count,
    posts24h: (db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE community_id = ? AND sim_time >= ?`).get(c.id, nowSim - 24 * 3_600_000) as { n: number }).n,
    isMember: viewerId ? !!db.prepare(`SELECT 1 FROM community_members WHERE community_id = ? AND char_id = ?`).get(c.id, viewerId) : false,
  }));
}

export function getCommunity(db: DB, slug: string, viewerId?: string | null) {
  const c = listCommunities(db, viewerId).find((x) => x.slug === slug);
  if (!c) return null;
  const id = (db.prepare(`SELECT id FROM communities WHERE slug = ?`).get(slug) as { id: string }).id;
  const members = c.anonymous
    ? []
    : (db.prepare(`SELECT ch.username, ch.name, ch.avatar_seed AS avatarSeed, ch.occupation, m.role FROM community_members m JOIN characters ch ON ch.id = m.char_id WHERE m.community_id = ? ORDER BY (m.role = 'founder') DESC, ch.name LIMIT 60`).all(id) as any[]);
  const events = db.prepare(`SELECT id, kind, summary, significance, sim_time FROM events WHERE community_id = ? AND is_public = 1 AND significance >= 3 ORDER BY seq DESC LIMIT 8`).all(id) as any[];
  return { ...c, memberList: members, events: events.map((e) => ({ id: e.id, kind: e.kind, summary: e.summary, significance: e.significance, simTime: e.sim_time })) };
}

// ----- search ---------------------------------------------------------------------------------

export function search(db: DB, qRaw: string, viewerId?: string | null) {
  const q = (qRaw ?? "").trim().slice(0, 80);
  const fts = ftsQuery(q);
  const like = `%${q.toLowerCase().replace(/[%_]/g, "")}%`;
  const people = q ? listPeople(db, { q, limit: 12 }) : [];
  const peopleLike = q.length >= 2 ? (db.prepare(`SELECT * FROM characters WHERE kind <> 'wire' AND (lower(username) LIKE ? OR lower(name) LIKE ? OR lower(occupation) LIKE ?) LIMIT 12`).all(like, like, like) as Record<string, any>[]).map((r) => cardFrom(db, r, simNow(db))) : [];
  const merged = [...people, ...peopleLike.filter((p) => !people.some((x) => x.username === p.username))].slice(0, 12);
  let posts: PostView[] = [];
  if (fts) {
    // anonymous authors are masked by toPostView, so anonymous posts are safe to include
    const rows = db.prepare(`${POST_SELECT} WHERE p.seq IN (SELECT rowid FROM posts_fts WHERE posts_fts MATCH @fts) ORDER BY p.seq DESC LIMIT 25`).all({ fts, viewer: viewerId ?? "" }) as Record<string, any>[];
    posts = rows.map(toPostView);
  }
  const communities = q ? listCommunities(db, viewerId).filter((c) => `${c.name} ${c.description} ${c.category}`.toLowerCase().includes(q.toLowerCase())) : [];
  const topics = q
    ? (db.prepare(`SELECT topic, COUNT(*) AS n FROM post_topics WHERE topic LIKE ? GROUP BY topic ORDER BY n DESC LIMIT 10`).all(`%${q.toLowerCase().replace(/^#/, "").replace(/[%_]/g, "")}%`) as { topic: string; n: number }[])
    : [];
  const events = fts
    ? (db.prepare(`SELECT e.id, e.kind, e.summary, e.significance, e.sim_time FROM events e WHERE e.is_public = 1 AND e.seq IN (SELECT rowid FROM events_fts WHERE events_fts MATCH ?) ORDER BY e.seq DESC LIMIT 12`).all(fts) as any[]).map((e) => ({ id: e.id, kind: e.kind, summary: e.summary, significance: e.significance, simTime: e.sim_time }))
    : [];
  return { q, people: merged, posts, communities, topics, events };
}

export function trendList(db: DB, limit = 8) {
  return computeTrends(db, simNow(db), limit);
}

export function viewerMemberships(db: DB, charId: string): string[] {
  return (db.prepare(`SELECT cm.slug FROM community_members m JOIN communities cm ON cm.id = m.community_id WHERE m.char_id = ?`).all(charId) as { slug: string }[]).map((r) => r.slug);
}

export { safeJson };
