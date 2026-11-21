/**
 * Ordered, append-only migrations. SQL is inlined (not read from disk) so it survives bundling.
 * Conventions: TEXT ids with a type prefix, INTEGER millisecond timestamps. `*_sim` columns are
 * simulated time, `*_real` columns are wall-clock time.
 */
export interface Migration {
  id: string;
  sql: string;
}

const m001 = `
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_real INTEGER NOT NULL
);

CREATE TABLE sim_clock (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  sim_ms INTEGER NOT NULL,
  real_ms INTEGER NOT NULL,
  speed REAL NOT NULL,
  running INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE worker_status (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  instance_id TEXT,
  pid INTEGER,
  started_real INTEGER,
  heartbeat_real INTEGER,
  data TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE characters (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'ai' CHECK (kind IN ('ai','human','wire')),
  age INTEGER NOT NULL CHECK (age BETWEEN 13 AND 110),
  occupation TEXT NOT NULL,
  education TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  personality_summary TEXT NOT NULL DEFAULT '',
  interests TEXT NOT NULL DEFAULT '[]',
  life_history TEXT NOT NULL DEFAULT '',
  family TEXT NOT NULL DEFAULT '',
  socioeconomic TEXT NOT NULL DEFAULT '',
  flaws TEXT NOT NULL DEFAULT '',
  fears TEXT NOT NULL DEFAULT '[]',
  beliefs TEXT NOT NULL DEFAULT '[]',
  secrets TEXT NOT NULL DEFAULT '[]',
  hobbies TEXT NOT NULL DEFAULT '[]',
  routine TEXT NOT NULL DEFAULT '',
  voice TEXT NOT NULL DEFAULT '{}',
  traits TEXT NOT NULL DEFAULT '{}',
  schedule TEXT NOT NULL DEFAULT '{}',
  activity_level REAL NOT NULL DEFAULT 0.5,
  social_mode TEXT NOT NULL DEFAULT 'balanced',
  avatar_seed TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL DEFAULT 'seed',
  is_dormant INTEGER NOT NULL DEFAULT 0,
  created_sim INTEGER NOT NULL,
  created_real INTEGER NOT NULL
);
CREATE INDEX characters_kind ON characters(kind, is_dormant);

CREATE VIRTUAL TABLE characters_fts USING fts5(name, username, occupation, bio, interests, content='characters', content_rowid='seq', tokenize='porter unicode61');
CREATE TRIGGER characters_ai AFTER INSERT ON characters BEGIN
  INSERT INTO characters_fts(rowid, name, username, occupation, bio, interests) VALUES (new.seq, new.name, new.username, new.occupation, new.bio, new.interests);
END;
CREATE TRIGGER characters_ad AFTER DELETE ON characters BEGIN
  INSERT INTO characters_fts(characters_fts, rowid, name, username, occupation, bio, interests) VALUES ('delete', old.seq, old.name, old.username, old.occupation, old.bio, old.interests);
END;
CREATE TRIGGER characters_au AFTER UPDATE OF name, username, occupation, bio, interests ON characters BEGIN
  INSERT INTO characters_fts(characters_fts, rowid, name, username, occupation, bio, interests) VALUES ('delete', old.seq, old.name, old.username, old.occupation, old.bio, old.interests);
  INSERT INTO characters_fts(rowid, name, username, occupation, bio, interests) VALUES (new.seq, new.name, new.username, new.occupation, new.bio, new.interests);
END;

CREATE TABLE character_state (
  char_id TEXT PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE,
  mood REAL NOT NULL DEFAULT 0,
  baseline_mood REAL NOT NULL DEFAULT 0,
  energy REAL NOT NULL DEFAULT 0.7,
  stress REAL NOT NULL DEFAULT 0.3,
  confidence REAL NOT NULL DEFAULT 0.5,
  current_activity TEXT NOT NULL DEFAULT '',
  concerns TEXT NOT NULL DEFAULT '[]',
  intentions TEXT NOT NULL DEFAULT '[]',
  feed_cursor INTEGER NOT NULL DEFAULT 0,
  hiatus_until_sim INTEGER,
  last_turn_real INTEGER,
  last_turn_sim INTEGER,
  last_decay_sim INTEGER,
  importance_accum REAL NOT NULL DEFAULT 0,
  last_reflection_sim INTEGER,
  turns_total INTEGER NOT NULL DEFAULT 0,
  updated_real INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE goals (
  id TEXT PRIMARY KEY,
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('long_term','short_term','promise','project')),
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','achieved','abandoned','blocked')),
  priority INTEGER NOT NULL DEFAULT 5,
  progress INTEGER NOT NULL DEFAULT 0,
  related_char_id TEXT REFERENCES characters(id) ON DELETE SET NULL,
  is_public INTEGER NOT NULL DEFAULT 0,
  due_sim INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  created_sim INTEGER NOT NULL,
  updated_sim INTEGER NOT NULL
);
CREATE INDEX goals_char ON goals(char_id, status);

CREATE TABLE memories (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('episodic','relationship','semantic','personal','goal')),
  content TEXT NOT NULL,
  importance REAL NOT NULL DEFAULT 3,
  valence REAL NOT NULL DEFAULT 0,
  intensity REAL NOT NULL DEFAULT 0.2,
  source TEXT NOT NULL DEFAULT 'witnessed' CHECK (source IN ('witnessed','told','inferred','rumor','self','seed')),
  truth_status TEXT NOT NULL DEFAULT 'n/a' CHECK (truth_status IN ('n/a','verified','unverified','disputed','false')),
  event_id TEXT,
  storyline_id TEXT,
  claim_id TEXT,
  goal_id TEXT,
  sim_time INTEGER NOT NULL,
  created_real INTEGER NOT NULL,
  last_accessed_sim INTEGER,
  access_count INTEGER NOT NULL DEFAULT 0,
  consolidated_into TEXT,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX mem_char_recent ON memories(char_id, active, sim_time DESC);
CREATE INDEX mem_char_imp ON memories(char_id, active, importance DESC);
CREATE TABLE memory_people (
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  person_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  PRIMARY KEY (memory_id, person_id)
);
CREATE INDEX mem_people_person ON memory_people(person_id);
CREATE VIRTUAL TABLE memories_fts USING fts5(content, content='memories', content_rowid='seq', tokenize='porter unicode61');
CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts(rowid, content) VALUES (new.seq, new.content);
END;
CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, content) VALUES ('delete', old.seq, old.content);
END;
CREATE TRIGGER memories_au AFTER UPDATE OF content ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, content) VALUES ('delete', old.seq, old.content);
  INSERT INTO memories_fts(rowid, content) VALUES (new.seq, new.content);
END;

CREATE TABLE relationships (
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  other_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  familiarity REAL NOT NULL DEFAULT 0,
  trust REAL NOT NULL DEFAULT 0.45,
  affection REAL NOT NULL DEFAULT 0,
  respect REAL NOT NULL DEFAULT 0.5,
  tension REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'stranger' CHECK (status IN ('stranger','acquaintance','friend','close_friend','colleague','family','partner','ex','rival','estranged')),
  label TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  interaction_count INTEGER NOT NULL DEFAULT 0,
  last_interaction_sim INTEGER,
  is_public INTEGER NOT NULL DEFAULT 1,
  pinned_status INTEGER NOT NULL DEFAULT 0,
  updated_sim INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (char_id, other_id),
  CHECK (char_id <> other_id)
);
CREATE INDEX rel_other ON relationships(other_id);

CREATE TABLE communities (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  norms TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'general',
  is_anonymous INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES characters(id) ON DELETE SET NULL,
  created_sim INTEGER NOT NULL,
  member_count INTEGER NOT NULL DEFAULT 0,
  topic_keywords TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE community_members (
  community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  joined_sim INTEGER NOT NULL,
  PRIMARY KEY (community_id, char_id)
);
CREATE INDEX cm_char ON community_members(char_id);

CREATE TABLE follows (
  follower_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  followee_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  created_sim INTEGER NOT NULL,
  PRIMARY KEY (follower_id, followee_id),
  CHECK (follower_id <> followee_id)
);
CREATE INDEX follows_followee ON follows(followee_id);

CREATE TABLE claims (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  origin_post_id TEXT,
  origin_char_id TEXT REFERENCES characters(id) ON DELETE SET NULL,
  ground_truth TEXT NOT NULL DEFAULT 'unknowable' CHECK (ground_truth IN ('true','false','partial','unknowable')),
  ground_truth_note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'unverified' CHECK (status IN ('unverified','corroborated','debunked','disputed')),
  storyline_id TEXT,
  keywords TEXT NOT NULL DEFAULT '[]',
  spread_count INTEGER NOT NULL DEFAULT 0,
  created_sim INTEGER NOT NULL,
  updated_sim INTEGER NOT NULL
);
CREATE TABLE beliefs (
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  stance TEXT NOT NULL CHECK (stance IN ('believes','doubts','disbelieves','unsure')),
  confidence REAL NOT NULL DEFAULT 0.5,
  source_char_id TEXT,
  learned_truth INTEGER NOT NULL DEFAULT 0,
  updated_sim INTEGER NOT NULL,
  PRIMARY KEY (char_id, claim_id)
);

CREATE TABLE posts (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  author_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  community_id TEXT REFERENCES communities(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'post' CHECK (kind IN ('post','reply','repost')),
  parent_id TEXT REFERENCES posts(id) ON DELETE CASCADE,
  root_id TEXT REFERENCES posts(id) ON DELETE CASCADE,
  repost_of_id TEXT REFERENCES posts(id) ON DELETE SET NULL,
  text TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT 'neutral',
  claim_id TEXT REFERENCES claims(id) ON DELETE SET NULL,
  claim_role TEXT NOT NULL DEFAULT 'none',
  source TEXT NOT NULL DEFAULT 'agent' CHECK (source IN ('seed','agent','user','news')),
  event_id TEXT,
  sim_time INTEGER NOT NULL,
  created_real INTEGER NOT NULL,
  reply_count INTEGER NOT NULL DEFAULT 0,
  repost_count INTEGER NOT NULL DEFAULT 0,
  reaction_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX posts_comm ON posts(community_id, seq DESC);
CREATE INDEX posts_author ON posts(author_id, seq DESC);
CREATE INDEX posts_parent ON posts(parent_id);
CREATE INDEX posts_root ON posts(root_id);
CREATE INDEX posts_kind ON posts(kind, seq DESC);
CREATE VIRTUAL TABLE posts_fts USING fts5(text, content='posts', content_rowid='seq', tokenize='porter unicode61');
CREATE TRIGGER posts_ai AFTER INSERT ON posts BEGIN
  INSERT INTO posts_fts(rowid, text) VALUES (new.seq, new.text);
END;
CREATE TRIGGER posts_ad AFTER DELETE ON posts BEGIN
  INSERT INTO posts_fts(posts_fts, rowid, text) VALUES ('delete', old.seq, old.text);
END;

CREATE TABLE post_topics (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  topic TEXT NOT NULL,
  community_id TEXT,
  author_id TEXT NOT NULL,
  sim_time INTEGER NOT NULL,
  PRIMARY KEY (post_id, topic)
);
CREATE INDEX post_topics_topic ON post_topics(topic, sim_time DESC);
CREATE INDEX post_topics_time ON post_topics(sim_time DESC);

CREATE TABLE reactions (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  sim_time INTEGER NOT NULL,
  PRIMARY KEY (post_id, char_id)
);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  a_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  b_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  created_sim INTEGER NOT NULL,
  last_message_real INTEGER,
  last_message_sim INTEGER,
  UNIQUE (a_id, b_id),
  CHECK (a_id < b_id)
);
CREATE INDEX conv_b ON conversations(b_id);
CREATE TABLE messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  sim_time INTEGER NOT NULL,
  created_real INTEGER NOT NULL,
  visible_at_real INTEGER NOT NULL,
  read_real INTEGER,
  read_sim INTEGER,
  event_id TEXT
);
CREATE INDEX msg_conv ON messages(conversation_id, seq);

CREATE TABLE notifications (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  actor_id TEXT REFERENCES characters(id) ON DELETE SET NULL,
  ref_id TEXT,
  event_id TEXT,
  text TEXT NOT NULL DEFAULT '',
  sim_time INTEGER NOT NULL,
  created_real INTEGER NOT NULL,
  visible_at_real INTEGER NOT NULL DEFAULT 0,
  seen INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX notif_char ON notifications(char_id, seen, seq);

CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  actor_id TEXT REFERENCES characters(id) ON DELETE SET NULL,
  subject_ids TEXT NOT NULL DEFAULT '[]',
  community_id TEXT,
  post_id TEXT,
  summary TEXT NOT NULL,
  significance INTEGER NOT NULL DEFAULT 2,
  cause_event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
  storyline_id TEXT,
  is_public INTEGER NOT NULL DEFAULT 1,
  payload TEXT NOT NULL DEFAULT '{}',
  dedupe_key TEXT UNIQUE,
  sim_time INTEGER NOT NULL,
  created_real INTEGER NOT NULL
);
CREATE INDEX events_time ON events(sim_time DESC);
CREATE INDEX events_cause ON events(cause_event_id);
CREATE INDEX events_story ON events(storyline_id, sim_time DESC);
CREATE INDEX events_sig ON events(significance, seq DESC);
CREATE VIRTUAL TABLE events_fts USING fts5(summary, content='events', content_rowid='seq', tokenize='porter unicode61');
CREATE TRIGGER events_ai AFTER INSERT ON events BEGIN
  INSERT INTO events_fts(rowid, summary) VALUES (new.seq, new.summary);
END;
CREATE TRIGGER events_ad AFTER DELETE ON events BEGIN
  INSERT INTO events_fts(events_fts, rowid, summary) VALUES ('delete', old.seq, old.summary);
END;

CREATE TABLE storylines (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'brewing' CHECK (status IN ('brewing','active','escalating','cooling','resolved')),
  keywords TEXT NOT NULL DEFAULT '[]',
  unresolved TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL DEFAULT '',
  heat REAL NOT NULL DEFAULT 0,
  origin TEXT NOT NULL DEFAULT 'seed' CHECK (origin IN ('seed','emergent')),
  event_count INTEGER NOT NULL DEFAULT 0,
  created_sim INTEGER NOT NULL,
  last_development_sim INTEGER NOT NULL,
  last_chronicle_sim INTEGER,
  chronicle_event_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE storyline_members (
  storyline_id TEXT NOT NULL REFERENCES storylines(id) ON DELETE CASCADE,
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (storyline_id, char_id)
);
CREATE INDEX storyline_members_char ON storyline_members(char_id);
CREATE TABLE storyline_communities (
  storyline_id TEXT NOT NULL REFERENCES storylines(id) ON DELETE CASCADE,
  community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  PRIMARY KEY (storyline_id, community_id)
);
CREATE TABLE storyline_updates (
  id TEXT PRIMARY KEY,
  storyline_id TEXT NOT NULL REFERENCES storylines(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  sim_time INTEGER NOT NULL,
  created_real INTEGER NOT NULL
);
CREATE INDEX storyline_updates_s ON storyline_updates(storyline_id, sim_time DESC);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  char_id TEXT REFERENCES characters(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','leased','done','dead','cancelled')),
  priority INTEGER NOT NULL DEFAULT 20,
  run_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 4,
  lease_until INTEGER,
  lease_owner TEXT,
  idempotency_key TEXT UNIQUE,
  payload TEXT NOT NULL DEFAULT '{}',
  trigger_event_id TEXT,
  reason TEXT NOT NULL DEFAULT '',
  last_error TEXT,
  created_real INTEGER NOT NULL,
  updated_real INTEGER NOT NULL,
  finished_real INTEGER
);
CREATE INDEX jobs_due ON jobs(status, run_at, priority DESC);
CREATE INDEX jobs_char ON jobs(char_id, status);
CREATE UNIQUE INDEX jobs_one_open_turn ON jobs(char_id) WHERE kind = 'agent_turn' AND status IN ('queued','leased');

CREATE TABLE agent_actions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  job_id TEXT UNIQUE,
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('executed','rejected','invalid','skipped','failed')),
  reason TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  inner_thought TEXT NOT NULL DEFAULT '',
  result_ref TEXT,
  event_id TEXT,
  trigger_summary TEXT NOT NULL DEFAULT '',
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  sim_time INTEGER NOT NULL,
  created_real INTEGER NOT NULL,
  correlation_id TEXT
);
CREATE INDEX agent_actions_char ON agent_actions(char_id, seq DESC);
CREATE INDEX agent_actions_time ON agent_actions(created_real DESC);

CREATE TABLE api_usage (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  key_label TEXT NOT NULL,
  model TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT '',
  char_id TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  thinking_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  error_type TEXT,
  created_real INTEGER NOT NULL
);
CREATE INDEX api_usage_time ON api_usage(created_real);

CREATE TABLE api_key_status (
  label TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  state TEXT NOT NULL,
  inflight INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0,
  successes INTEGER NOT NULL DEFAULT 0,
  rate_limited INTEGER NOT NULL DEFAULT 0,
  auth_failures INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  cooldown_until INTEGER,
  last_error TEXT,
  last_used_real INTEGER,
  updated_real INTEGER NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  char_id TEXT NOT NULL UNIQUE REFERENCES characters(id) ON DELETE CASCADE,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_real INTEGER NOT NULL
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_real INTEGER NOT NULL,
  expires_real INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
`;

/**
 * 002: the append-only interaction ledger (verbatim record of everything that ever passed between two
 * characters — nothing here is ever updated or deleted) and the web-search log.
 */
const m002 = `
ALTER TABLE api_usage ADD COLUMN web_searches INTEGER NOT NULL DEFAULT 0;

CREATE TABLE interactions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  a_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  b_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref_id TEXT,
  event_id TEXT,
  text TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT '',
  is_private INTEGER NOT NULL DEFAULT 0,
  sim_time INTEGER NOT NULL,
  created_real INTEGER NOT NULL,
  CHECK (a_id < b_id),
  UNIQUE (kind, ref_id, a_id, b_id, actor_id)
);
CREATE INDEX interactions_pair ON interactions(a_id, b_id, seq);
CREATE INDEX interactions_b ON interactions(b_id, a_id);
CREATE INDEX interactions_time ON interactions(sim_time);
CREATE VIRTUAL TABLE interactions_fts USING fts5(text, content='interactions', content_rowid='seq', tokenize='porter unicode61');
CREATE TRIGGER interactions_ai AFTER INSERT ON interactions BEGIN
  INSERT INTO interactions_fts(rowid, text) VALUES (new.seq, new.text);
END;
-- the ledger is append-only: block updates and deletes (cascade deletes of a character are the only exception)
CREATE TRIGGER interactions_no_update BEFORE UPDATE ON interactions BEGIN
  SELECT RAISE(ABORT, 'interactions ledger is append-only');
END;

CREATE TABLE web_searches (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  job_id TEXT UNIQUE,
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  query TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  sources TEXT NOT NULL DEFAULT '[]',
  search_requests INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('ok','empty','error','blocked')),
  error TEXT,
  cost_usd REAL NOT NULL DEFAULT 0,
  sim_time INTEGER NOT NULL,
  created_real INTEGER NOT NULL
);
CREATE INDEX web_searches_char ON web_searches(char_id, seq DESC);
CREATE INDEX web_searches_time ON web_searches(created_real);
`;

/**
 * 003: everything else worth keeping forever. All append-only histories: what each character has learned
 * about each other person, how their mood moved, how every relationship changed and why, how their beliefs
 * changed, and every post they have actually seen. Plus a persistent identity block per character.
 */
const m003 = `
ALTER TABLE characters ADD COLUMN identity TEXT NOT NULL DEFAULT '{}';

CREATE TABLE person_facts (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  about_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  fact TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'told',
  confidence REAL NOT NULL DEFAULT 0.7,
  sim_time INTEGER NOT NULL,
  created_real INTEGER NOT NULL,
  UNIQUE (char_id, about_id, fact)
);
CREATE INDEX person_facts_pair ON person_facts(char_id, about_id, seq DESC);

CREATE TABLE state_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  sim_time INTEGER NOT NULL,
  mood REAL NOT NULL,
  energy REAL NOT NULL,
  stress REAL NOT NULL,
  confidence REAL NOT NULL,
  activity TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  inner_thought TEXT NOT NULL DEFAULT '',
  created_real INTEGER NOT NULL
);
CREATE INDEX state_history_char ON state_history(char_id, seq DESC);

CREATE TABLE relationship_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  other_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  familiarity REAL NOT NULL,
  trust REAL NOT NULL,
  affection REAL NOT NULL,
  respect REAL NOT NULL,
  tension REAL NOT NULL,
  status TEXT NOT NULL,
  cause TEXT NOT NULL DEFAULT '',
  sim_time INTEGER NOT NULL,
  created_real INTEGER NOT NULL
);
CREATE INDEX relationship_history_pair ON relationship_history(char_id, other_id, seq DESC);

CREATE TABLE belief_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  stance TEXT NOT NULL,
  confidence REAL NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  sim_time INTEGER NOT NULL,
  created_real INTEGER NOT NULL
);
CREATE INDEX belief_history_char ON belief_history(char_id, claim_id, seq DESC);

CREATE TABLE post_views (
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  sim_time INTEGER NOT NULL,
  PRIMARY KEY (char_id, post_id)
);
`;

const m004 = `
-- The news wire: real headlines from public feeds, each of which becomes one post by a "wire" account.
CREATE TABLE news_items (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  feed TEXT NOT NULL,
  outlet TEXT NOT NULL,
  category TEXT NOT NULL,
  guid TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  published_real INTEGER,
  fetched_real INTEGER NOT NULL,
  post_id TEXT REFERENCES posts(id) ON DELETE SET NULL,
  UNIQUE (feed, guid)
);
CREATE INDEX news_items_post ON news_items(post_id);
CREATE INDEX news_items_time ON news_items(fetched_real DESC);
`;

// The live stream and the Observatory constantly ask "what is the newest public event" and "how many public events are there".
// Without this index each of those scans the whole events table, which only ever grows.
const m005 = `
CREATE INDEX events_public_seq ON events(is_public, seq);
`;

// The Bot Spotter's public list and the rumours visitors plant. Both only ever grow.
const m006 = `
-- Every "VERDICT: BOT / HUMAN" the bot-spotting resident has publicly handed down. The newest verdict per subject is the current one; the rest is history.
CREATE TABLE spotter_verdicts (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  spotter_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  subject_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  verdict TEXT NOT NULL CHECK (verdict IN ('bot','human')),
  post_id TEXT REFERENCES posts(id) ON DELETE SET NULL,
  quote TEXT NOT NULL DEFAULT '',
  sim_time INTEGER NOT NULL,
  created_real INTEGER NOT NULL
);
CREATE INDEX spotter_verdicts_subject ON spotter_verdicts(subject_id, seq DESC);
CREATE INDEX spotter_verdicts_spotter ON spotter_verdicts(spotter_id, seq DESC);

-- A rumour a visitor whispered to the town gossip. The claim itself lives in \`claims\`; this says who planted it and who they told.
CREATE TABLE rumour_seeds (
  claim_id TEXT PRIMARY KEY REFERENCES claims(id) ON DELETE CASCADE,
  planter_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  whisper_to_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  created_sim INTEGER NOT NULL,
  created_real INTEGER NOT NULL
);
CREATE INDEX rumour_seeds_time ON rumour_seeds(created_real DESC);
CREATE INDEX rumour_seeds_planter ON rumour_seeds(planter_id, created_real DESC);
`;

// Anonymous rumours: who planted one is still recorded here (the limits need it, as posts in the Confessional still have an author_id), but a
// row with anonymous = 1 is never shown with its planter in any public view.
const m007 = `
ALTER TABLE rumour_seeds ADD COLUMN anonymous INTEGER NOT NULL DEFAULT 0;
`;

// Guest accounts: a visitor can jump in with no password (an auto-named account) and claim it later. \`is_guest = 1\` until then; such an
// account has no usable password. The index serves the "how many joined in the last hour" caps.
const m008 = `
ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0;
CREATE INDEX users_created ON users(created_real);
`;

// Town life, part one. \`character_homes\` freezes where each resident lives: an address, once given, never changes (the 3D town lays
// houses out from the roster, so without this a newcomer could shift everybody else's street number). \`encounters\` is the record
// of two residents who were in the same place at the same time; the pair is stored a_id < b_id, and the UNIQUE key makes the
// resolver exactly-once per pair, place and 90-minute slot.
const m009 = `
CREATE TABLE character_homes (
  char_id       TEXT PRIMARY KEY REFERENCES characters(id) ON DELETE CASCADE,
  lot_id        TEXT NOT NULL UNIQUE,
  address       TEXT NOT NULL,
  district      TEXT NOT NULL,
  assigned_real INTEGER NOT NULL
);
CREATE TABLE encounters (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  id           TEXT NOT NULL UNIQUE,
  a_id         TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  b_id         TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  place        TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('chance', 'ritual', 'regular', 'work', 'neighbour')),
  sim_time     INTEGER NOT NULL,
  bucket       INTEGER NOT NULL,
  beat         TEXT NOT NULL,
  created_real INTEGER NOT NULL,
  CHECK (a_id < b_id),
  UNIQUE (a_id, b_id, place, bucket)
);
CREATE INDEX encounters_time ON encounters(sim_time);
CREATE INDEX encounters_a ON encounters(a_id, sim_time);
CREATE INDEX encounters_b ON encounters(b_id, sim_time);
`;

// Town life, part two: plans and errands. \`plans\` is an invitation between two residents ("coffee at Grindhouse tomorrow at 10:00") and
// what became of it; unlike \`encounters\` it is mutable (the status moves), so it is covered by full snapshots, not the append-only
// journal. \`errands_done\` makes "got the haircut" exactly-once per resident, errand and day.
const m010 = `
CREATE TABLE plans (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  id           TEXT NOT NULL UNIQUE,
  proposer_id  TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  invitee_id   TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  place        TEXT NOT NULL,
  start_sim    INTEGER NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('proposed', 'confirmed', 'declined', 'expired', 'cancelled', 'kept', 'late', 'stood_up')),
  created_sim  INTEGER NOT NULL,
  resolved_sim INTEGER,
  cancelled_by TEXT,
  outcome      TEXT,
  created_real INTEGER NOT NULL,
  CHECK (proposer_id <> invitee_id)
);
CREATE INDEX plans_status ON plans(status, start_sim);
CREATE INDEX plans_proposer ON plans(proposer_id, created_sim);
CREATE INDEX plans_invitee ON plans(invitee_id, created_sim);
CREATE TABLE errands_done (
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  errand  TEXT NOT NULL,
  day     INTEGER NOT NULL,
  PRIMARY KEY (char_id, errand, day)
);
`;

// Town life, part three: scenes. A scene is what two residents said to each other when a plan was kept (or a run-in turned into a real chat):
// a few lines, one model call, written down once (UNIQUE on kind + ref_id). It is mutable (queued -> done), so it is covered by full snapshots
// like `plans`, not the append-only journal. The transcript is private to the operator; only a line or two of small talk may be drawn on the map.
const m011 = `
CREATE TABLE scenes (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  id           TEXT NOT NULL UNIQUE,
  kind         TEXT NOT NULL CHECK (kind IN ('plan', 'encounter')),
  ref_id       TEXT NOT NULL,
  a_id         TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  b_id         TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  place        TEXT NOT NULL,
  sim_time     INTEGER NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('queued', 'done', 'filtered', 'failed')),
  transcript   TEXT NOT NULL DEFAULT '[]',
  overheard    TEXT NOT NULL DEFAULT '[]',
  created_real INTEGER NOT NULL,
  UNIQUE (kind, ref_id)
);
CREATE INDEX scenes_time ON scenes(sim_time);
CREATE INDEX scenes_a ON scenes(a_id, sim_time);
CREATE INDEX scenes_b ON scenes(b_id, sim_time);
`;

const m012 = `
CREATE TABLE life_log (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  char_id      TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  key          TEXT NOT NULL,
  kind         TEXT NOT NULL,
  sim_time     INTEGER NOT NULL,
  data         TEXT NOT NULL DEFAULT '{}',
  created_real INTEGER NOT NULL,
  UNIQUE (char_id, key)
);
CREATE INDEX life_log_char ON life_log(char_id, sim_time);
`;

const m013 = `
ALTER TABLE characters ADD COLUMN died_sim INTEGER;

CREATE TABLE accounts (
  owner         TEXT PRIMARY KEY,
  balance_cents INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE money_tx (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  key        TEXT NOT NULL UNIQUE,
  from_owner TEXT NOT NULL,
  to_owner   TEXT NOT NULL,
  cents      INTEGER NOT NULL CHECK (cents > 0),
  reason     TEXT NOT NULL,
  sim_time   INTEGER NOT NULL
);
CREATE INDEX money_tx_from ON money_tx(from_owner, sim_time);
CREATE INDEX money_tx_to ON money_tx(to_owner, sim_time);

CREATE TABLE ailments (
  seq       INTEGER PRIMARY KEY AUTOINCREMENT,
  char_id   TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  key       TEXT NOT NULL,
  kind      TEXT NOT NULL,
  serious   INTEGER NOT NULL DEFAULT 0,
  start_sim INTEGER NOT NULL,
  end_sim   INTEGER NOT NULL,
  outcome   TEXT NOT NULL DEFAULT 'recovers' CHECK (outcome IN ('recovers','dies')),
  status    TEXT NOT NULL DEFAULT 'ongoing' CHECK (status IN ('ongoing','recovered','died')),
  UNIQUE (char_id, key)
);
CREATE INDEX ailments_char ON ailments(char_id, status);

CREATE TABLE kin (
  id         TEXT PRIMARY KEY,
  parent_id  TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  gender     TEXT NOT NULL CHECK (gender IN ('f','m','n')),
  born_sim   INTEGER NOT NULL,
  weekends   INTEGER NOT NULL DEFAULT 0,
  source     TEXT NOT NULL DEFAULT 'family',
  announced  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX kin_parent ON kin(parent_id);

CREATE TABLE projects (
  id         TEXT PRIMARY KEY,
  char_id    TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  title      TEXT NOT NULL,
  start_sim  INTEGER NOT NULL,
  reveal_sim INTEGER NOT NULL,
  passes     INTEGER NOT NULL,
  data       TEXT NOT NULL DEFAULT '{}',
  status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','revealed')),
  UNIQUE (char_id, kind, start_sim)
);
CREATE INDEX projects_char ON projects(char_id, status);
CREATE INDEX projects_reveal ON projects(status, reveal_sim);

CREATE TABLE gatherings (
  id        TEXT PRIMARY KEY,
  kind      TEXT NOT NULL CHECK (kind IN ('funeral','wedding','reception')),
  place     TEXT NOT NULL,
  title     TEXT NOT NULL,
  start_sim INTEGER NOT NULL,
  end_sim   INTEGER NOT NULL,
  ref       TEXT NOT NULL DEFAULT '',
  noted     INTEGER NOT NULL DEFAULT 0,
  UNIQUE (kind, ref)
);
CREATE INDEX gatherings_time ON gatherings(start_sim);
CREATE TABLE gathering_guests (
  gathering_id TEXT NOT NULL REFERENCES gatherings(id) ON DELETE CASCADE,
  char_id      TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  PRIMARY KEY (gathering_id, char_id)
);
`;

const m014 = `
-- How much a resident wants a private conversation with a visitor to go on (their own rating, 0..3, given with each private message they write).
CREATE TABLE chat_interest (
  char_id  TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  other_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  level    INTEGER NOT NULL DEFAULT 0,
  set_sim  INTEGER NOT NULL,
  PRIMARY KEY (char_id, other_id)
);
-- Turns a resident ran above the daily ceiling because a visitor was waiting, per UTC day (the town-wide cap reads the sum).
CREATE TABLE chat_extra (
  day     INTEGER NOT NULL,
  char_id TEXT NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  used    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, char_id)
);
`;

/**
 * RULE: a migration that has shipped is never edited. Change the schema with a NEW migration (for a CHECK constraint, rebuild
 * the table). tests/migrations.test.ts pins the checksum of every shipped migration, and the runner records each one in
 * `_migrations` so a database that was built from different SQL is reported at startup.
 */
export const MIGRATIONS: Migration[] = [
  { id: "001_init", sql: m001 },
  { id: "002_ledger_search", sql: m002 },
  { id: "003_histories", sql: m003 },
  { id: "004_news", sql: m004 },
  { id: "005_events_public_index", sql: m005 },
  { id: "006_spotter_rumours", sql: m006 },
  { id: "007_anonymous_rumours", sql: m007 },
  { id: "008_guest_accounts", sql: m008 },
  { id: "009_town_life", sql: m009 },
  { id: "010_plans_errands", sql: m010 },
  { id: "011_scenes", sql: m011 },
  { id: "012_life", sql: m012 },
  { id: "013_economy_health_kin", sql: m013 },
  { id: "014_chat_interest", sql: m014 },
];
