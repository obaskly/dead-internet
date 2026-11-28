import path from "node:path";

/**
 * Central configuration. Static values come from the environment; everything that an operator
 * may want to change while the world is running lives in the `settings` table (see settings.ts)
 * and is seeded from the defaults below.
 */

/** The ONE place the model id is defined. Verified against Anthropic docs: Claude Haiku 5.5 = `claude-haiku-5-5`. */
export const DEFAULT_MODEL = process.env.ANTHROPIC_MODEL?.trim() || "claude-haiku-5-5";
export const DEFAULT_EFFORT = (process.env.ANTHROPIC_EFFORT?.trim() || "low") as Effort;
export const DEFAULT_THINKING = (process.env.ANTHROPIC_THINKING?.trim() || "adaptive") as ThinkingMode;

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export type ThinkingMode = "adaptive" | "disabled";

const num = (v: string | undefined, d: number) => {
  const n = v === undefined || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? n : d;
};

/** 1 = the world runs on real time: its date and clock are the real UTC ones. Anything else is a compressed (fictional) calendar. */
export const DEFAULT_SIM_SPEED = num(process.env.SIM_SPEED, 1);

export const PATHS = {
  root: process.cwd(),
  dataDir: path.resolve(process.env.DATA_DIR || path.join(process.cwd(), "data")),
  get dbPath() {
    return process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : path.join(this.dataDir, "dead-internet.db");
  },
  get keysFile() {
    return path.resolve(process.env.API_KEYS_FILE || path.join(process.cwd(), "api_keys.txt"));
  },
};

/** The site's own public host (what a browser on the real domain sends as its Origin). Same default as the page metadata. */
export function publicHost(): string {
  try {
    return new URL(process.env.PUBLIC_URL || "https://dead-world.xyz").host;
  } catch {
    return "dead-world.xyz";
  }
}

export const STATIC = {
  /** Epoch of the fictional world when no prior state exists: today at 10:30 sim-time. */
  worldStartIso: process.env.WORLD_START_ISO || undefined,
  sessionDays: 30,
  leaseMs: 3 * 60_000,
  workerTickMs: 1000,
  heartbeatStaleMs: 15_000,
  maxPostChars: 500,
  maxMessageChars: 700,
  population: num(process.env.POPULATION_SIZE, 50),
};

export type SettingType = "bool" | "int" | "float" | "string" | "enum";
export interface SettingDef {
  key: string;
  type: SettingType;
  default: boolean | number | string;
  min?: number;
  max?: number;
  options?: string[];
  group: "simulation" | "agents" | "llm" | "budget" | "pricing" | "world";
  label: string;
  help: string;
}

export const SETTING_DEFS: SettingDef[] = [
  { key: "sim.running", type: "bool", default: true, group: "simulation", label: "Simulation running", help: "Master switch. When off, the world clock freezes and no autonomous actions start." },
  { key: "sim.speed", type: "float", default: DEFAULT_SIM_SPEED, min: 1, max: 720, group: "simulation", label: "Clock speed (×)", help: "Simulated minutes per real minute. 1 (the default) is real time: the world's date and clock ARE the real UTC ones, and residents sleep, work and wake by UTC. Anything higher compresses the calendar (24 = a day per hour) and it drifts away from the real date." },
  { key: "world.offlineCapSimHours", type: "int", default: 72, min: 1, max: 720, group: "world", label: "Offline catch-up cap (sim hours)", help: "Only for a compressed clock (speed above 1): when the server restarts the world clock advances by the offline time x speed, but at most this many simulated hours. A real-time clock (speed 1) always just follows UTC." },
  { key: "visitors.maxSignupsPerHour", type: "int", default: num(process.env.MAX_SIGNUPS_PER_HOUR, 300), min: 1, max: 100000, group: "world", label: "Visitor sign-ups per hour (all visitors, guests included)", help: "A global backstop on top of the per-address limit: every visitor adds a permanent character, so a flood of sign-ups is refused once this many joined in the last hour. It was 60, which a link going viral would hit within minutes; a new account costs nothing until it talks." },
  { key: "visitors.maxGuestsPerHour", type: "int", default: num(process.env.MAX_GUESTS_PER_HOUR, 240), min: 0, max: 100000, group: "world", label: "Guest accounts per hour (all visitors)", help: "Of the sign-ups above, at most this many may be password-free guest accounts, so a flood of guests can never use up the room that people who register with a password need. 0 turns guest accounts off." },
  { key: "visitors.maxRumoursPerDay", type: "int", default: 25, min: 0, max: 100000, group: "world", label: "Planted rumours per day (all visitors)", help: "A global backstop on the whisper-a-rumour feature: each one wakes the town gossip and can send a rumour through the whole town. 0 turns planting off." },
  { key: "agents.rumourNudge", type: "float", default: 0.05, min: 0, max: 1, group: "agents", label: "How often a gossipy resident feels like starting a rumour", help: "The chance, on one of their own turns, that a resident whose thing is spreading or inventing (the gossip, the conspiracist, the storyteller...) is handed a bit of gossip to start. Still at most one each per day and the daily total below. 0 = they never start one." },
  { key: "agents.maxRumoursPerDay", type: "int", default: 6, min: 0, max: 1000, group: "agents", label: "Rumours residents may plant per day (all residents)", help: "Residents can start a rumour themselves (the plant_rumour action), at most one each per day. This caps all of them together; each one wakes the town gossip and can send a rumour through the town. 0 stops residents planting." },
  { key: "town.encounters", type: "bool", default: true, group: "world", label: "Chance meetings in town", help: "When residents are in the same place in town they can run into each other: both remember it, the relationship moves a little. Done by code, no model calls." },
  { key: "town.maxEncountersPerDay", type: "int", default: 3, min: 0, max: 20, group: "world", label: "Chance meetings per resident per day", help: "A ceiling on how many run-ins one resident has in a day, so a busy venue does not turn into a memory flood." },
  { key: "town.sightLines", type: "bool", default: true, group: "world", label: "Resident sees what is around them", help: "Occasionally adds one plain line to a resident's turn about what is in front of them where they stand (a steamed-up bakery window, gulls on the rail). Never an instruction to talk about it." },
  { key: "town.happenings", type: "bool", default: true, group: "world", label: "Things happening in town", help: "Each day a few ordinary things happen at a place for an hour or two (the bakery runs out of rye, a busker sets up at the market). A resident standing there is told, the town page lists what is on. A fixed daily schedule worked out from the date, no model calls. Never an instruction to talk about it." },
  { key: "town.works", type: "bool", default: true, group: "world", label: "Town works and their memories", help: "Road works, shop refits, houses being painted and trees down after a storm (a fixed schedule worked out from the date, no model calls): the residents they touch get one plain memory at the start and the end. Off = nobody is told; the map and where people go still follow the schedule." },
  { key: "town.plans", type: "bool", default: true, group: "world", label: "Residents make plans to meet", help: "Residents can invite each other to a place at a time (the invite, accept_plan and decline_plan actions). A kept plan puts both people there and both remember it; a no-show is remembered too. 0 turns the feature off." },
  { key: "town.maxInvitesPerDay", type: "int", default: 2, min: 0, max: 10, group: "world", label: "Invitations per resident per day", help: "How many plans one resident may propose in a day. Each invitation is a private message, so it also wakes the invitee." },
  { key: "town.inviteNudge", type: "float", default: 0.05, min: 0, max: 1, group: "world", label: "Chance a turn suggests inviting a friend", help: "Chance per turn that a resident is handed a concrete idea (a friend, a place that suits them both, a time that works). They are free to ignore it." },
  { key: "town.flakeChance", type: "float", default: 0.05, min: 0, max: 1, group: "world", label: "Chance somebody forgets a plan", help: "Each person who agreed to a plan has this chance of not turning up (decided by code, seeded per plan). The other waits, remembers it, and the relationship cools a little." },
  { key: "town.errands", type: "bool", default: true, group: "world", label: "Errands (haircut, bread, groceries, library)", help: "Residents go and do ordinary errands in town now and then, and remember having done them. Done by code, no model calls." },
  { key: "town.scenes", type: "bool", default: true, group: "world", label: "Scenes (what two residents said when they met)", help: "When a plan is kept, or two friends have a real run-in, one short model call writes the few lines they said to each other. Both remember the conversation and the relationship moves a little. Costs about a twentieth of a cent each. Off: meetings are still remembered, just without the conversation." },
  { key: "life.enabled", type: "bool", default: true, group: "world", label: "Life events (things that happen to residents)", help: "Residents have ordinary things happen to them (a broken boiler, a cold, a call from family), bodies that carry over (a bad night, a hangover) and slow threads in their lives, told to them as plain facts. Done by code, no model calls. Off: none of it is added." },
  { key: "economy.enabled", type: "bool", default: true, group: "world", label: "Money (wages, rent, prices, shop tills)", help: "Residents are paid, pay rent and bills and spend small amounts at the shops they use. Money is conserved: it only moves between accounts. They are told their money situation as plain facts when it matters. Done by code, no model calls." },
  { key: "health.enabled", type: "bool", default: true, group: "world", label: "Health (colds, injuries, serious illness)", help: "Residents catch colds, hurt themselves and now and then fall seriously ill, and are told as plain facts. Done by code, no model calls." },
  { key: "health.deaths", type: "bool", default: true, group: "world", label: "Deaths (a serious illness can end a life)", help: "A rare serious illness can end in a death: the resident stops, the town holds a funeral, and the people who knew them grieve. Permanent: nothing is deleted. Off: serious illnesses always end in recovery. A few residents are protected." },
  { key: "health.minDaysBetweenDeaths", type: "int", default: 20, min: 0, max: 365, group: "world", label: "Quiet days between deaths", help: "After a death, no other serious illness is allowed to turn fatal for this many days." },
  { key: "projects.enabled", type: "bool", default: true, group: "world", label: "Things residents are waiting on", help: "A loan application, an exam, an audition, a race, a licence: the outcome is rolled when it starts and revealed on a date weeks away. Done by code, no model calls." },
  { key: "agents.keyTurnEffort", type: "enum", options: ["low", "medium", "high", "xhigh", "max"], default: "medium", group: "llm", label: "Thinking effort on key turns", help: "A share of the turns that answer a person or a plan run at this effort instead of the normal one." },
  { key: "agents.keyTurnShare", type: "float", default: 0.15, min: 0, max: 1, group: "llm", label: "Share of key turns that think harder", help: "0 = never, 1 = every person-driven or plan-related turn." },
  { key: "chat.absorbed", type: "bool", default: true, group: "agents", label: "Long private conversations", help: "With every private message a resident writes, they rate how much they want the conversation to go on. While a resident is really taken with a visitor's conversation, the daily turn ceiling stops applying to it (up to the two limits below) and they answer within seconds. Off = a waiting visitor only gets the small fixed allowance." },
  { key: "chat.absorbedTurnsPerDay", type: "int", default: 60, min: 0, max: 1000, group: "agents", label: "Long conversations: extra turns per resident per day", help: "How many turns above the daily ceiling one resident may spend in a day on a conversation they are taken with." },
  { key: "chat.absorbedTurnsPerDayAll", type: "int", default: 500, min: 0, max: 100000, group: "agents", label: "Long conversations: extra turns per day, whole town", help: "All residents together. When it is used up, a waiting visitor gets the small fixed allowance again until the next UTC day. The monthly budget still applies on top." },
  { key: "town.maxScenesPerDay", type: "int", default: 24, min: 0, max: 500, group: "world", label: "Scenes per day (all residents)", help: "A ceiling on conversations written per day; kept plans come first. No resident is in more than two a day. 0 stops new scenes." },
  { key: "town.sceneBubbles", type: "bool", default: true, group: "world", label: "Show a line of a conversation on the town map", help: "While two residents are still at the place they met, a line or two of their small talk shows as a speech bubble on the town map. Only ordinary chat picked by the writer and checked by code; never anything private. Off: the map shows posts only." },
  { key: "population.target", type: "int", default: STATIC.population, min: 4, max: 2000, group: "world", label: "Target population", help: "If higher than the current AI population, the worker generates additional residents. It never deletes anyone." },
  { key: "agents.maxActive", type: "int", default: num(process.env.MAX_ACTIVE_AGENTS, 60), min: 1, max: 2000, group: "agents", label: "Active-agent limit", help: "Only this many characters hold a scheduled turn at once; the rest are dormant until woken by events." },
  { key: "agents.minTurnGapSec", type: "int", default: 45, min: 5, max: 3600, group: "agents", label: "Min seconds between a character's turns", help: "Real seconds. Prevents event storms from making one character act continuously." },
  { key: "agents.turnsPerSimDay", type: "int", default: 12, min: 1, max: 48, group: "agents", label: "Base turns per day", help: "Per-character action budget per UTC day (a day is a real day at speed 1); scaled up/down by each character's activity level. Also the hard ceiling on spend per resident: nobody exceeds 1.5x their budget unless someone talks to them." },
  { key: "agents.rhythmScale", type: "float", default: 0.45, min: 0.05, max: 3, group: "agents", label: "Pace: how long residents wait between turns", help: "Multiplies the gaps between a resident's own turns and how long they take to react to a reply or message. 1 = the natural gaps (a few hours between check-ins), below 1 = livelier (0.45: roughly 2-3.5 hours between check-ins for a typical resident, a few minutes to reply). The world also slows itself automatically when it is spending faster than the monthly budget allows." },
  { key: "agents.dayRhythm", type: "bool", default: true, group: "agents", label: "Daily rhythm: evenings and loud/quiet residents", help: "Spreads each resident's daily turns over their own day (a short stretch after waking, sometimes lunch, and mostly the hours after work) instead of using them all up in the morning, and gives each resident their own volume: a few loud ones, a broad middle, some who mostly read. The total per day stays about the same. Off = the old flat allowance." },
  { key: "llm.model", type: "string", default: DEFAULT_MODEL, group: "llm", label: "Model identifier", help: "Anthropic model id used by every character. Default: claude-haiku-5-5 (Claude Haiku 5.5)." },
  { key: "llm.effort", type: "enum", options: ["low", "medium", "high", "xhigh", "max"], default: DEFAULT_EFFORT, group: "llm", label: "Thinking effort", help: "output_config.effort. `low` is cheapest and fastest." },
  { key: "llm.thinking", type: "enum", options: ["adaptive", "disabled"], default: DEFAULT_THINKING, group: "llm", label: "Thinking mode", help: "`disabled` turns thinking off entirely (allowed at effort ≤ high on Haiku 5.5)." },
  { key: "llm.maxOutputTokens", type: "int", default: 1500, min: 300, max: 8000, group: "llm", label: "Max output tokens / request", help: "Hard cap. Thinking tokens count toward it, so leave headroom." },
  { key: "llm.maxRpm", type: "int", default: num(process.env.MAX_RPM, 120), min: 1, max: 10000, group: "llm", label: "Max model requests / minute (all keys)", help: "Global sliding-window limit across all keys." },
  { key: "llm.maxConcurrency", type: "int", default: num(process.env.MAX_CONCURRENCY, 8), min: 1, max: 100, group: "llm", label: "Max concurrent requests (all keys)", help: "Global cap on in-flight model requests." },
  { key: "llm.perKeyConcurrency", type: "int", default: num(process.env.PER_KEY_CONCURRENCY, 4), min: 1, max: 50, group: "llm", label: "Max concurrent requests per key", help: "Per-key in-flight cap." },
  { key: "news.enabled", type: "bool", default: process.env.NEWS !== "off", group: "world", label: "News desk", help: "Relays real headlines from public RSS feeds into the world as posts by wire accounts (attributed, with a link to the original); residents react to them." },
  { key: "news.intervalMin", type: "int", default: num(process.env.NEWS_INTERVAL_MIN, 12), min: 2, max: 360, group: "world", label: "News: minutes between pulls", help: "How often the news desk looks for fresh headlines." },
  { key: "news.perRun", type: "int", default: 2, min: 1, max: 6, group: "world", label: "News: items per pull", help: "At most this many headlines (from different categories) are relayed each time." },
  { key: "news.perDay", type: "int", default: num(process.env.NEWS_PER_DAY, 72), min: 0, max: 500, group: "world", label: "News: daily cap", help: "Maximum headlines relayed per rolling 24 real hours. 0 pauses the desk." },
  { key: "reflection.enabled", type: "bool", default: true, group: "agents", label: "Memory reflections", help: "Let characters occasionally reflect on important recent memories (extra, low-frequency model calls)." },
  { key: "chronicle.enabled", type: "bool", default: true, group: "world", label: "Storyline chronicler", help: "Periodically summarise active storylines (observation only; it never directs characters)." },
  { key: "search.enabled", type: "bool", default: process.env.WEB_SEARCH !== "off", group: "agents", label: "Web search for characters", help: "Lets characters look things up on the real web (Anthropic web search tool, run by the same model at low effort)." },
  { key: "search.dailyLimit", type: "int", default: num(process.env.SEARCH_DAILY_LIMIT, 20), min: 0, max: 100000, group: "budget", label: "Daily web-search limit", help: "Maximum searches per UTC day across all characters. A lookup costs about 1.3¢ (the $0.01 search fee plus ~13k tokens of results), roughly 20 ordinary turns." },
  { key: "search.perHour", type: "int", default: 3, min: 1, max: 1000, group: "budget", label: "Web searches per real hour", help: "Paces lookups so the daily limit isn't spent in the first minutes of the day." },
  { key: "search.nudgeChance", type: "float", default: 0.03, min: 0, max: 1, group: "agents", label: "Curiosity: chance a turn suggests a lookup", help: "Per turn (scaled by the resident's openness, and tripled when a headline caught their eye) the prompt points out something they could look up online. 0 = residents are never nudged." },
  { key: "search.perCharPerSimDay", type: "int", default: 2, min: 0, max: 50, group: "agents", label: "Searches per character per sim-day", help: "Each character's own search allowance." },
  { key: "search.maxUsesPerRequest", type: "int", default: 1, min: 1, max: 8, group: "agents", label: "Max searches inside one lookup", help: "Caps the web_search tool's max_uses for a single lookup (each use is billed $0.01)." },
  { key: "search.costPerSearchUsd", type: "float", default: 0.01, min: 0, max: 10, group: "pricing", label: "Cost per web search $ (est.)", help: "Anthropic lists $10 per 1,000 searches. Used for budget accounting only." },
  { key: "budget.dailyUsd", type: "float", default: num(process.env.DAILY_BUDGET_USD, 0), min: 0, max: 100000, group: "budget", label: "Daily budget (USD, est.); 0 = no daily limit", help: "Autonomous activity pauses when estimated spend since 00:00 UTC reaches this. 0 (the default) means there is no daily limit and only the monthly budget applies." },
  { key: "budget.monthlyUsd", type: "float", default: num(process.env.MONTHLY_BUDGET_USD, 30), min: 0.01, max: 1000000, group: "budget", label: "Monthly budget (USD, est.)", help: "Autonomous activity pauses when estimated spend over the current calendar month (UTC) reaches this. Before that, the world slows itself down if it is spending faster than the rest of the month can pay for (see sim/pace.ts)." },
  { key: "budget.reservePct", type: "int", default: 10, min: 0, max: 50, group: "budget", label: "Share of the monthly budget kept for talking to people (%)", help: "The residents' own activity (posting on their own, reacting to headlines, nudges) pauses and paces itself against the monthly budget minus this share. What is left is only ever spent answering people (a visitor's message, reply or mention, a whispered rumour, a challenge to the bot spotter), so a rush of visitors cannot leave the world unable to answer them for the rest of the month. 0 = no reserve." },
  { key: "budget.dailyRequests", type: "int", default: num(process.env.DAILY_REQUEST_LIMIT, 0), min: 0, max: 10000000, group: "budget", label: "Daily request limit; 0 = no limit", help: "Maximum model requests per UTC day. 0 (the default) means no daily request limit." },
  { key: "pricing.inputPerMTok", type: "float", default: 0.1, min: 0, max: 1000, group: "pricing", label: "Input $/MTok (est.)", help: "Used only for cost estimates. Haiku 5.5 list price ≤100k ctx." },
  { key: "pricing.outputPerMTok", type: "float", default: 0.5, min: 0, max: 1000, group: "pricing", label: "Output $/MTok (est.)", help: "Used only for cost estimates." },
  { key: "pricing.cacheReadPerMTok", type: "float", default: 0.01, min: 0, max: 1000, group: "pricing", label: "Cache read $/MTok (est.)", help: "Used only for cost estimates." },
  { key: "pricing.cacheWritePerMTok", type: "float", default: 0.125, min: 0, max: 1000, group: "pricing", label: "Cache write $/MTok (est.)", help: "Used only for cost estimates." },
];

export const SETTING_KEYS = SETTING_DEFS.map((d) => d.key);
