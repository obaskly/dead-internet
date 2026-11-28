import type { DB } from "../db";
import { shutAt } from "./works";
import { tx } from "../db";
import { DAY, HOUR, MIN, dayOfWeek, hourOfDay } from "../clock";
import { firstName } from "@/lib/names";
import { getSettings } from "../settings";
import { activateCharacter } from "../sim/scheduler";
import { newId } from "../util/ids";
import { rng } from "../util/rng";
import { oneLine } from "../util/text";
import { availabilityAt, getCharacter } from "../world/characters";
import { recordInteraction } from "../world/ledger";
import { addMemory } from "../world/memory";
import { applyDelta, getRel, touchInteraction } from "../world/relationships";
import { RuleError, sendMessage } from "../world/social";
import type { Character } from "../world/types";
import { seeded } from "./layout";
import { CHECK_AFTER_MS, STAY_MS, attendance, loadStints } from "./stints";
import { ADULT_ONLY, LEISURE, bandAt, regularsOf, shiftNow, townContext, whereIs, type TownContext } from "./whereabouts";

/**
 * Plans: one resident asks another to meet somewhere at a time ("coffee at Grindhouse tomorrow at 10:00"). Everything about the
 * promise is checked by code before it exists (the place is open, both of them are awake and off shift then, they know each other,
 * nothing else is on), so a plan that gets made is one that could really happen. Once both have agreed, the map puts both of them at the
 * place (see stints.ts) and, a little after the start, the resolver below looks at who actually stood there: both = kept (or late),
 * one = stood up, none = it fell through. Each outcome becomes a memory for each person, a private ledger row and a small step in how
 * they feel about each other. Whether somebody forgets or runs late is a seeded roll per plan and person (`town.flakeChance`).
 *
 * Nothing here is public: a plan is a private arrangement, never on a page, in an API or on the map. No model calls; the model only
 * chooses to invite, accept or decline (three actions), and the resident's turn is told, in plain words, what is waiting for them.
 */

// ---------------------------------------------------------------------------------------------------------------------------------
// words for dates

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (ms: number) => `${pad(new Date(ms).getUTCHours())}:${pad(new Date(ms).getUTCMinutes())}`;

/** "Saturday 24 October at 10:00 UTC": the form kept in a memory, which has to still be true weeks later. */
export function whenAbs(ms: number): string {
  const d = new Date(ms);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} at ${hhmm(ms)} UTC`;
}

/** "today at 18:30 UTC", "tomorrow at 10:00 UTC", "Saturday at 11:00 UTC": how it is spoken of in the days around it. */
export function whenWords(startSim: number, nowSim: number): string {
  const dd = Math.floor(startSim / DAY) - Math.floor(nowSim / DAY);
  const t = `${hhmm(startSim)} UTC`;
  const d = new Date(startSim);
  if (dd === 0) return `today at ${t}`;
  if (dd === 1) return `tomorrow at ${t}`;
  if (dd === -1) return `yesterday at ${t}`;
  if (dd > 1 && dd < 7) return `${WEEKDAYS[d.getUTCDay()]} at ${t}`;
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)} at ${t}`;
}

/** The same moment in the form the invite action takes ("tomorrow 10:00"), for the line that suggests one. */
export function whenToken(startSim: number, nowSim: number): string {
  const dd = Math.floor(startSim / DAY) - Math.floor(nowSim / DAY);
  const d = new Date(startSim);
  if (dd === 0) return `today ${hhmm(startSim)}`;
  if (dd === 1) return `tomorrow ${hhmm(startSim)}`;
  if (dd > 1 && dd < 7) return `${WEEKDAYS[d.getUTCDay()].toLowerCase()} ${hhmm(startSim)}`;
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${hhmm(startSim)}`;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// reading what a resident wrote

export type When = { ok: true; ms: number } | { ok: false; why: string };

const NEEDS_DAY_AND_TIME = "give a day and a time, like 'tomorrow 10:00'";
const WEEKDAY_WORDS: [RegExp, number][] = [
  [/\bsun(day)?\b/, 0], [/\bmon(day)?\b/, 1], [/\btue(s|sday)?\b/, 2], [/\bwed(nesday)?\b/, 3], [/\bthu(r|rs|rsday)?\b/, 4], [/\bfri(day)?\b/, 5], [/\bsat(urday)?\b/, 6],
];

/**
 * "tomorrow 10:00", "saturday 11:00", "today 18:30", "tonight 8pm", "2026-10-31 19:00". UTC, quarter-hour precision, from half an hour
 * to a week ahead. Anything it cannot read is refused with a sentence the resident can act on.
 */
export function parseWhen(raw: string, nowSim: number): When {
  let s = String(raw ?? "").toLowerCase().replace(/\b(utc|gmt)\b/g, " ").replace(/[,]/g, " ").replace(/\b(at|on|this|next|around|about|the)\b/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return { ok: false, why: NEEDS_DAY_AND_TIME };

  let isoDay: number | null = null;
  const iso = s.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (iso) {
    isoDay = Date.UTC(+iso[1], +iso[2] - 1, +iso[3]);
    if (!Number.isFinite(isoDay)) return { ok: false, why: NEEDS_DAY_AND_TIME };
    s = s.replace(iso[0], " ").trim();
  }

  const part = /\btonight\b|\bnight\b/.test(s) ? "night" : /\bevening\b/.test(s) ? "evening" : /\bafternoon\b/.test(s) ? "afternoon" : /\bmorning\b/.test(s) ? "morning" : /\blunch(time)?\b/.test(s) ? "lunch" : null;
  const PART_DEFAULT: Record<string, number> = { morning: 10, afternoon: 15, evening: 19, night: 20, lunch: 12.5 };

  // the time of day, in milliseconds after midnight
  let tod: number | null = null;
  let m = s.match(/\b(\d{1,2})[:.](\d{2})\s*(am|pm)?\b/);
  if (m) {
    let h = +m[1];
    const min = +m[2];
    if (min > 59 || h > 24) return { ok: false, why: "that isn't a time of day" };
    if (m[3]) h = m[3] === "pm" ? (h % 12) + 12 : h % 12;
    else if (h >= 1 && h <= 11 && (part === "afternoon" || part === "evening" || part === "night")) h += 12;
    tod = h * HOUR + min * MIN;
    s = s.replace(m[0], " ");
  } else if ((m = s.match(/\b(\d{1,2})\s*(am|pm)\b/))) {
    const h = +m[1];
    if (h < 1 || h > 12) return { ok: false, why: "that isn't a time of day" };
    tod = (m[2] === "pm" ? (h % 12) + 12 : h % 12) * HOUR;
    s = s.replace(m[0], " ");
  } else if (/\b(noon|midday)\b/.test(s)) {
    tod = 12 * HOUR;
    s = s.replace(/\b(noon|midday)\b/, " ");
  } else if ((m = s.match(/\b(\d{1,2})\b/)) && (part || /\b(today|tomorrow|tonight|sun|mon|tue|wed|thu|fri|sat)/.test(s))) {
    let h = +m[1];
    if (h > 23) return { ok: false, why: "that isn't a time of day" };
    if (h >= 1 && h <= 11 && (part === "afternoon" || part === "evening" || part === "night")) h += 12;
    tod = h * HOUR;
    s = s.replace(m[0], " ");
  }

  // the day
  const today = Math.floor(nowSim / DAY) * DAY;
  let weekday: number | null = null;
  for (const [re, d] of WEEKDAY_WORDS) if (re.test(s)) { weekday = d; break; }
  const wantsToday = /\b(today|tonight)\b/.test(s);
  const wantsTomorrow = /\btomorrow\b/.test(s);
  const dayKnown = isoDay !== null || weekday !== null || wantsToday || wantsTomorrow;

  if (tod === null) {
    if (part && dayKnown) tod = PART_DEFAULT[part] * HOUR;
    else return { ok: false, why: dayKnown || part ? "give a time as well, like '10:00'" : NEEDS_DAY_AND_TIME };
  }

  const soonest = nowSim + 30 * MIN;
  let start: number;
  if (isoDay !== null) start = isoDay + tod;
  else if (wantsTomorrow) start = today + DAY + tod;
  else if (wantsToday) start = today + tod;
  else if (weekday !== null) {
    start = NaN;
    for (let d = 0; d <= 7; d++) {
      const t = today + d * DAY + tod;
      if (dayOfWeek(today + d * DAY) === weekday && t >= soonest) { start = t; break; }
    }
  } else if (part && !dayKnown) {
    start = today + tod;
    if (start < soonest) start += DAY;
  } else {
    start = today + tod;
    if (start < soonest) start += DAY;
  }
  if (!Number.isFinite(start)) return { ok: false, why: NEEDS_DAY_AND_TIME };
  start = Math.round(start / (15 * MIN)) * 15 * MIN;
  if (start < soonest) return { ok: false, why: "that's too soon: give it at least half an hour" };
  if (start > nowSim + 7 * DAY) return { ok: false, why: "that's too far off: keep it within the week" };
  return { ok: true, ms: start };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// places

/** Where two people can sensibly agree to meet. The practical ones (haircut, vet, hotel) are not meeting places. */
export const PLAN_PLACES = [...LEISURE.map((l) => l.id), "museum", "playhouse"];

const ALIASES: Record<string, string> = {
  coffee: "grindhouse", cafe: "grindhouse", "coffee shop": "grindhouse", coffeehouse: "grindhouse",
  pub: "anchor", bar: "anchor",
  barber: "fade", barbers: "fade", hairdresser: "fade",
  taco: "tacos",
  football: "pitch", soccer: "pitch",
  vet: "vets",
  shops: "market", shopping: "market",
};

const norm = (s: string) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(the|a|an|at|in|to)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export type PlaceMatch = { ok: true; id: string } | { ok: false; why: string };

/** Read a place the way a person says it: its name, a part of it, or a plain word for it ("coffee"). */
export function findPlace(ctx: TownContext, raw: string): PlaceMatch {
  const q = norm(raw);
  const names = PLAN_PLACES.map((id) => ctx.places.get(id)?.name).filter(Boolean).join(", ");
  if (!q) return { ok: false, why: `say where, for instance ${names}` };
  let id: string | null = null;
  if (ctx.places.has(q.replace(/ /g, ""))) id = q.replace(/ /g, "");
  if (!id && ALIASES[q]) id = ALIASES[q];
  if (!id) for (const p of ctx.places.values()) if (norm(p.name) === q) { id = p.id; break; }
  if (!id && q.length >= 3) {
    for (const p of ctx.places.values()) {
      const n = norm(p.name);
      if (n.includes(q) || (n.length >= 4 && q.includes(n))) { id = p.id; break; }
    }
  }
  if (!id || !ctx.places.has(id)) return { ok: false, why: `you don't know a place called that: try ${names}` };
  if (!PLAN_PLACES.includes(id)) return { ok: false, why: `${ctx.places.get(id)!.name} isn't somewhere to meet up` };
  return { ok: true, id };
}

function openReason(ctx: TownContext, place: string, start: number): string | null {
  const name = ctx.places.get(place)?.name ?? place;
  const end = start + 45 * MIN;
  const l = LEISURE.find((x) => x.id === place);
  const shut = `${name} isn't a place to be at that hour`;
  const works = shutAt(ctx.works, place, start) ?? shutAt(ctx.works, place, end);
  if (works) return works.kind === "refit" ? `${name} is shut for a refit then` : `${name} is shut then`;
  if (l) return l[bandAt(start)] > 0 && l[bandAt(end)] > 0 ? null : shut;
  const h0 = hourOfDay(start);
  const h1 = hourOfDay(end);
  if (place === "museum") return h0 >= 10 && h1 < 17 && h1 >= h0 ? null : shut;
  if (place === "playhouse") return h0 >= 14 && h1 < 22 && h1 >= h0 ? null : shut;
  return shut;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// can this actually happen?

interface PlanRow {
  seq: number;
  id: string;
  proposer_id: string;
  invitee_id: string;
  place: string;
  start_sim: number;
  status: string;
  created_sim: number;
}

const OPEN = `('proposed','confirmed')`;
const who = (c: Character, actorId: string) => (c.id === actorId ? "you" : `@${c.username}`);
const hasVerb = (c: Character, actorId: string) => (c.id === actorId ? "have" : "has");

/**
 * Why this meeting could not happen, worded for the person asking (the first reason found), or null if it could. Checks the place, the
 * hours, whether each of them will be awake, off shift and in town for the whole stay, and that nothing else is arranged around then.
 */
export function checkSlot(db: DB, ctx: TownContext, a: Character, b: Character, place: string, start: number, actorId: string, excludePlanId = ""): string | null {
  const shut = openReason(ctx, place, start);
  if (shut) return shut;
  if (ADULT_ONLY.has(place)) {
    const young = [a, b].find((c) => c.age < 18);
    if (young) return `${who(young, actorId)} ${young.id === actorId ? "aren't" : "isn't"} old enough to go to ${ctx.places.get(place)?.name ?? "there"}`;
  }
  for (const c of [a, b]) {
    for (let t = start; t <= start + STAY_MS; t += 15 * MIN) {
      if ((ctx.hiatus.get(c.id) ?? 0) > t) return `${who(c, actorId)} will be away then`;
      if (availabilityAt(c, t) === "asleep") return `${who(c, actorId)} will be asleep then`;
      if (shiftNow(c, t)) return `${who(c, actorId)} will be at work then`;
    }
  }
  const clash = db
    .prepare(`SELECT proposer_id, invitee_id FROM plans WHERE status IN ${OPEN} AND id <> ? AND start_sim BETWEEN ? AND ? AND (proposer_id IN (?,?) OR invitee_id IN (?,?)) LIMIT 4`)
    .all(excludePlanId, start - 2 * HOUR, start + 2 * HOUR, a.id, b.id, a.id, b.id) as { proposer_id: string; invitee_id: string }[];
  if (clash.length) {
    const busy = new Set(clash.flatMap((r) => [r.proposer_id, r.invitee_id]));
    const c = [a, b].find((x) => busy.has(x.id))!;
    return `${who(c, actorId)} already ${hasVerb(c, actorId)} something arranged around then`;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// inviting, accepting, declining

export interface ProposeInput {
  proposer: Character;
  /** the person asked, or null if the resident named nobody who exists */
  invitee: Character | null;
  place: string;
  when: string;
  text: string;
  nowSim: number;
}

function openPlansOf(db: DB, charId: string, nowSim: number): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM plans WHERE status IN ${OPEN} AND start_sim > ? AND (proposer_id = ? OR invitee_id = ?)`).get(nowSim - HOUR, charId, charId) as { n: number }).n;
}

export function invitesToday(db: DB, charId: string, nowSim: number): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM plans WHERE proposer_id = ? AND created_sim > ?`).get(charId, nowSim - DAY) as { n: number }).n;
}

/** Ask somebody to meet. Throws a `RuleError` worded for the resident when it cannot be done. Sends the invitation as a private message. */
export function proposePlan(db: DB, i: ProposeInput): { planId: string; place: string; start: number } {
  const s = getSettings(db);
  const { proposer, invitee, nowSim } = i;
  return tx(db, () => {
    if (!s["town.plans"] || s["town.maxInvitesPerDay"] <= 0) throw new RuleError("you can't arrange to meet people right now");
    if (!invitee) throw new RuleError("say who you are asking: their @username");
    if (invitee.id === proposer.id) throw new RuleError("you can't make plans with yourself");
    if (invitee.kind !== "ai") throw new RuleError("that's not someone you can pin down a time with");
    if (invitee.isDormant) throw new RuleError("they aren't around right now");
    const rel = getRel(db, proposer.id, invitee.id);
    if (!rel || (rel.familiarity < 0.1 && rel.interactionCount === 0)) throw new RuleError("you don't know them well enough to ask them to meet up");
    if (rel.tension > 0.6) throw new RuleError("things are too tense between you to ask");
    if (rel.affection <= -0.3) throw new RuleError("you'd rather not spend time with them");
    const text = oneLine(i.text, 500);
    if (!text) throw new RuleError("write what you'd say to them in text");

    const ctx = townContext(db);
    const p = findPlace(ctx, i.place);
    if (!p.ok) throw new RuleError(p.why);
    const w = parseWhen(i.when, nowSim);
    if (!w.ok) throw new RuleError(w.why);

    if (invitesToday(db, proposer.id, nowSim) >= s["town.maxInvitesPerDay"]) throw new RuleError("you've already asked enough people to things today");
    if (openPlansOf(db, proposer.id, nowSim) >= 3) throw new RuleError("you've got enough arranged already");
    if (openPlansOf(db, invitee.id, nowSim) >= 3) throw new RuleError("they've got plenty on already");
    const pair = db.prepare(`SELECT 1 FROM plans WHERE status IN ${OPEN} AND start_sim > ? AND ((proposer_id = ? AND invitee_id = ?) OR (proposer_id = ? AND invitee_id = ?)) LIMIT 1`).get(nowSim - HOUR, proposer.id, invitee.id, invitee.id, proposer.id);
    if (pair) throw new RuleError("you already have something arranged with them");

    const why = checkSlot(db, ctx, proposer, invitee, p.id, w.ms, proposer.id);
    if (why) throw new RuleError(why);

    sendMessage(db, { fromId: proposer.id, toId: invitee.id, text, simTime: nowSim }); // may refuse (too many unanswered): nothing has been written yet
    const id = newId("pln");
    db.prepare(`INSERT INTO plans (id, proposer_id, invitee_id, place, start_sim, status, created_sim, created_real) VALUES (?,?,?,?,?,?,?,?)`).run(id, proposer.id, invitee.id, p.id, w.ms, "proposed", nowSim, Date.now());
    addMemory(db, {
      charId: proposer.id,
      kind: "episodic",
      content: `You asked ${invitee.name} (@${invitee.username}) to meet at ${ctx.places.get(p.id)!.name} on ${whenAbs(w.ms)}. They hadn't answered yet.`,
      importance: 4,
      valence: 0.15,
      intensity: 0.3,
      source: "witnessed",
      people: [invitee.id],
      simTime: nowSim,
    });
    return { planId: id, place: p.id, start: w.ms };
  });
}

/** Find the plan a resident means: by its ref, by the other person's @username, or the only one it could be. */
function findPlanFor(db: DB, actor: Character, ref: string, statuses: string[], nowSim: number): PlanRow {
  const list = statuses.map((x) => `'${x}'`).join(",");
  const base = `SELECT seq, id, proposer_id, invitee_id, place, start_sim, status, created_sim FROM plans WHERE status IN (${list}) AND start_sim > ? AND (proposer_id = ? OR invitee_id = ?)`;
  const r = String(ref ?? "").trim();
  if (/^pln_[a-z0-9]+$/i.test(r)) {
    const p = db.prepare(`SELECT seq, id, proposer_id, invitee_id, place, start_sim, status, created_sim FROM plans WHERE id = ?`).get(r.toLowerCase()) as PlanRow | undefined;
    if (!p || (p.proposer_id !== actor.id && p.invitee_id !== actor.id)) throw new RuleError("you don't have a plan with that ref");
    return p;
  }
  const rows = db.prepare(`${base} ORDER BY start_sim ASC`).all(nowSim - STAY_MS, actor.id, actor.id) as PlanRow[];
  const handle = r.replace(/^@/, "").toLowerCase();
  const pool = handle ? rows.filter((p) => getCharacter(db, p.proposer_id === actor.id ? p.invitee_id : p.proposer_id)?.username.toLowerCase() === handle) : rows;
  if (pool.length === 1) return pool[0];
  if (!pool.length) throw new RuleError("there's nothing like that waiting on you");
  throw new RuleError("which one? put the ref of the plan in target");
}

export interface PlanAnswer {
  planId: string;
  place: string;
  start: number;
  other: Character;
}

function dm(db: DB, fromId: string, toId: string, text: string, nowSim: number): void {
  const t = oneLine(text, 500);
  if (!t) return;
  try {
    sendMessage(db, { fromId, toId, text: t, simTime: nowSim });
  } catch (e) {
    if (!(e instanceof RuleError)) throw e; // a refused reply is not a failed answer: the answer itself stands
  }
}

/** Say yes to an invitation. */
export function acceptPlan(db: DB, i: { invitee: Character; ref: string; text?: string; nowSim: number }): PlanAnswer {
  const { invitee, nowSim } = i;
  return tx(db, () => {
    if (!getSettings(db)["town.plans"]) throw new RuleError("you can't arrange to meet people right now");
    const p = findPlanFor(db, invitee, i.ref, ["proposed", "confirmed"], nowSim);
    if (p.invitee_id !== invitee.id) throw new RuleError("that invitation isn't yours to answer");
    if (p.status === "confirmed") throw new RuleError("you've already said yes to that one");
    if (p.status !== "proposed") throw new RuleError("that invitation is no longer open");
    if (p.start_sim < nowSim + 10 * MIN) throw new RuleError("it's too late to say yes to that one now");
    const proposer = getCharacter(db, p.proposer_id);
    if (!proposer) throw new RuleError("you can't find them any more");
    const ctx = townContext(db);
    const why = checkSlot(db, ctx, proposer, invitee, p.place, p.start_sim, invitee.id, p.id);
    if (why) throw new RuleError(why);

    db.prepare(`UPDATE plans SET status = 'confirmed', resolved_sim = ? WHERE id = ?`).run(nowSim, p.id);
    const place = ctx.places.get(p.place)?.name ?? p.place;
    addMemory(db, {
      charId: invitee.id,
      kind: "episodic",
      content: `You said yes to meeting ${proposer.name} (@${proposer.username}) at ${place} on ${whenAbs(p.start_sim)}.`,
      importance: 4.5,
      valence: 0.3,
      intensity: 0.35,
      source: "witnessed",
      people: [proposer.id],
      simTime: nowSim,
    });
    addMemory(db, {
      charId: proposer.id,
      kind: "episodic",
      content: `${invitee.name} (@${invitee.username}) said yes: you're meeting at ${place} on ${whenAbs(p.start_sim)}.`,
      importance: 4.5,
      valence: 0.35,
      intensity: 0.35,
      source: "witnessed",
      people: [invitee.id],
      simTime: nowSim,
    });
    if (i.text) dm(db, invitee.id, proposer.id, i.text, nowSim);
    return { planId: p.id, place: p.place, start: p.start_sim, other: proposer };
  });
}

/** Say no to an invitation, call off one that was agreed, or withdraw one you made. */
export function declinePlan(db: DB, i: { actor: Character; ref: string; text?: string; nowSim: number }): PlanAnswer & { kind: "declined" | "cancelled" } {
  const { actor, nowSim } = i;
  return tx(db, () => {
    const p = findPlanFor(db, actor, i.ref, ["proposed", "confirmed"], nowSim);
    const otherId = p.proposer_id === actor.id ? p.invitee_id : p.proposer_id;
    const other = getCharacter(db, otherId);
    if (!other) throw new RuleError("you can't find them any more");
    const place = townContext(db).places.get(p.place)?.name ?? p.place;
    const when = whenAbs(p.start_sim);
    let kind: "declined" | "cancelled";

    if (p.status === "proposed" && p.invitee_id === actor.id) {
      kind = "declined";
      db.prepare(`UPDATE plans SET status = 'declined', resolved_sim = ? WHERE id = ?`).run(nowSim, p.id);
      addMemory(db, { charId: other.id, kind: "episodic", content: `${actor.name} (@${actor.username}) turned down your invitation to ${place} on ${when}.`, importance: 3.5, valence: -0.2, intensity: 0.3, source: "witnessed", people: [actor.id], simTime: nowSim });
      addMemory(db, { charId: actor.id, kind: "episodic", content: `You said no to ${other.name} (@${other.username}) about meeting at ${place} on ${when}.`, importance: 2.5, valence: 0, intensity: 0.2, source: "witnessed", people: [other.id], simTime: nowSim });
    } else {
      if (nowSim >= p.start_sim) throw new RuleError("it's already time for that one: it's too late to call it off");
      kind = "cancelled";
      db.prepare(`UPDATE plans SET status = 'cancelled', resolved_sim = ?, cancelled_by = ? WHERE id = ?`).run(nowSim, actor.id, p.id);
      const withdrew = p.status === "proposed";
      addMemory(db, {
        charId: other.id,
        kind: "episodic",
        content: withdrew ? `${actor.name} (@${actor.username}) took back their invitation to ${place} on ${when}.` : `${actor.name} (@${actor.username}) called off meeting at ${place} on ${when}.`,
        importance: 3.5,
        valence: -0.2,
        intensity: 0.3,
        source: "witnessed",
        people: [actor.id],
        simTime: nowSim,
      });
      addMemory(db, { charId: actor.id, kind: "episodic", content: `You called off meeting ${other.name} (@${other.username}) at ${place} on ${when}.`, importance: 3, valence: -0.05, intensity: 0.25, source: "witnessed", people: [other.id], simTime: nowSim });
    }
    if (i.text) dm(db, actor.id, other.id, i.text, nowSim);
    else activateCharacter(db, other.id, { reason: kind === "declined" ? `@${actor.username} answered your invitation` : "plans changed", priority: 33 });
    return { planId: p.id, place: p.place, start: p.start_sim, other, kind };
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the day itself

export interface PlanOutcome {
  planId: string;
  status: "kept" | "late" | "stood_up" | "expired";
  proposerId: string;
  inviteeId: string;
  place: string;
  startSim: number;
  /** when the outcome happened (the check moment), sim ms */
  atSim: number;
  /** for a stood-up plan, the one who waited */
  waiterId: string | null;
}

const lastRun = new WeakMap<DB, number>();

function pickLine(planId: string, salt: string, lines: string[]): string {
  return lines[Math.floor(seeded(`plan-words:${planId}:${salt}`)() * lines.length)];
}

/**
 * Settle the plans whose time has come. Cheap and idempotent: a plan changes status once. Called from the worker's slow tick.
 * `every` is the least real time between runs (tests pass 0).
 */
export function resolvePlans(db: DB, nowSim: number, nowReal: number, o: { every?: number } = {}): PlanOutcome[] {
  const s = getSettings(db);
  if (!s["town.plans"]) return [];
  const last = lastRun.get(db);
  if ((o.every ?? 45_000) > 0 && last !== undefined && nowReal - last < (o.every ?? 45_000)) return [];
  lastRun.set(db, nowReal);

  const due = db
    .prepare(`SELECT seq, id, proposer_id, invitee_id, place, start_sim, status, created_sim FROM plans WHERE (status = 'proposed' AND start_sim - ? <= ?) OR (status = 'confirmed' AND start_sim + ? <= ?) ORDER BY start_sim ASC LIMIT 60`)
    .all(15 * MIN, nowSim, CHECK_AFTER_MS, nowSim) as PlanRow[];
  if (!due.length) return [];

  const flake = s["town.flakeChance"];
  const out: PlanOutcome[] = [];
  tx(db, () => {
    // the map as it stands for these plans (their own stints, wherever "now" is)
    const ctx: TownContext = { ...townContext(db, nowSim), plans: loadStints(db, nowSim, flake) };
    for (const p of due) {
      const a = getCharacter(db, p.proposer_id);
      const b = getCharacter(db, p.invitee_id);
      if (!a || !b) {
        db.prepare(`UPDATE plans SET status = 'expired', resolved_sim = ? WHERE id = ?`).run(nowSim, p.id);
        continue;
      }
      const place = ctx.places.get(p.place)?.name ?? p.place;
      const at = p.start_sim + CHECK_AFTER_MS;

      if (p.status === "proposed") {
        db.prepare(`UPDATE plans SET status = 'expired', resolved_sim = ?, outcome = 'unanswered' WHERE id = ?`).run(nowSim, p.id);
        addMemory(db, { charId: a.id, kind: "episodic", content: `${b.name} (@${b.username}) never got back to you about meeting at ${place} on ${whenAbs(p.start_sim)}.`, importance: 3.5, valence: -0.15, intensity: 0.25, source: "witnessed", people: [b.id], simTime: nowSim });
        out.push({ planId: p.id, status: "expired", proposerId: a.id, inviteeId: b.id, place: p.place, startSim: p.start_sim, atSim: nowSim, waiterId: null });
        continue;
      }

      if (nowSim > p.start_sim + 30 * HOUR) {
        db.prepare(`UPDATE plans SET status = 'expired', resolved_sim = ?, outcome = 'lapsed' WHERE id = ?`).run(nowSim, p.id);
        out.push({ planId: p.id, status: "expired", proposerId: a.id, inviteeId: b.id, place: p.place, startSim: p.start_sim, atSim: nowSim, waiterId: null });
        continue;
      }

      const here = (c: Character) => {
        const w = whereIs(c, at, ctx);
        return w.doing === "out" && w.at === p.place && w.plan?.id === p.id;
      };
      const ha = here(a);
      const hb = here(b);
      const lateA = attendance(p.id, a.id, flake).lateMs;
      const lateB = attendance(p.id, b.id, flake).lateMs;

      if (ha && hb) {
        const late = Math.max(ha ? lateA : 0, hb ? lateB : 0);
        const status = late > 0 ? "late" : "kept";
        db.prepare(`UPDATE plans SET status = ?, resolved_sim = ?, outcome = ? WHERE id = ?`).run(status, nowSim, late > 0 ? `${Math.round(late / MIN)} min late` : "met", p.id);
        const mins = Math.round(late / MIN);
        for (const [me, them, myLate] of [[a, b, lateA], [b, a, lateB]] as const) {
          const n = firstName(them.name);
          let line: string;
          if (late === 0) {
            line = pickLine(p.id, me.id, [
              `You and ${n} (@${them.username}) met at ${place} as you'd arranged, and sat a while.`,
              `Spent a while at ${place} with ${n} (@${them.username}), the way you'd planned.`,
              `Met ${n} (@${them.username}) at ${place}, like you'd said you would.`,
            ]);
          } else if (myLate > 0) {
            line = `You got to ${place} about ${mins} minutes late to meet ${n} (@${them.username}); they'd been waiting, but you still had your time together.`;
          } else {
            line = `${n} (@${them.username}) turned up about ${mins} minutes late at ${place}, but you still had your time together.`;
          }
          addMemory(db, { charId: me.id, kind: "episodic", content: line, importance: 5, valence: late === 0 ? 0.4 : myLate > 0 ? 0.2 : 0.25, intensity: 0.4, source: "witnessed", people: [them.id], simTime: at });
        }
        recordInteraction(db, { actorId: a.id, otherId: b.id, kind: "meeting", refId: p.id, text: place, isPrivate: true, simTime: at });
        touchInteraction(db, a.id, b.id, at, 1.5);
        applyDelta(db, a.id, b.id, { trust: 0.012, affection: late > 0 ? 0.015 : 0.025 }, at, "met up as arranged");
        applyDelta(db, b.id, a.id, { trust: 0.012, affection: late > 0 ? 0.015 : 0.025 }, at, "met up as arranged");
        out.push({ planId: p.id, status, proposerId: a.id, inviteeId: b.id, place: p.place, startSim: p.start_sim, atSim: at, waiterId: null });
        continue;
      }

      if (ha || hb) {
        const [waiter, absent] = ha ? [a, b] : [b, a];
        db.prepare(`UPDATE plans SET status = 'stood_up', resolved_sim = ?, outcome = ? WHERE id = ?`).run(nowSim, `${waiter.username} waited`, p.id);
        addMemory(db, { charId: waiter.id, kind: "episodic", content: `You waited at ${place} for ${firstName(absent.name)} (@${absent.username}) and they never showed.`, importance: 5.5, valence: -0.4, intensity: 0.5, source: "witnessed", people: [absent.id], simTime: at });
        addMemory(db, { charId: absent.id, kind: "episodic", content: `You forgot about meeting ${firstName(waiter.name)} (@${waiter.username}) at ${place}. They'll have been waiting, and you let them down.`, importance: 4.5, valence: -0.3, intensity: 0.4, source: "witnessed", people: [waiter.id], simTime: at });
        applyDelta(db, waiter.id, absent.id, { tension: 0.04, affection: -0.02, trust: -0.02 }, at, "stood up");
        // being stood up stings: the one who waited is lower and a little more wound up
        db.prepare(`UPDATE character_state SET mood = MAX(-1, mood - 0.15), stress = MIN(1, stress + 0.08) WHERE char_id = ?`).run(waiter.id);
        if (nowSim - at < 3 * HOUR) activateCharacter(db, waiter.id, { reason: "the person you were meeting never turned up", priority: 35 });
        out.push({ planId: p.id, status: "stood_up", proposerId: a.id, inviteeId: b.id, place: p.place, startSim: p.start_sim, atSim: at, waiterId: waiter.id });
        continue;
      }

      db.prepare(`UPDATE plans SET status = 'expired', resolved_sim = ?, outcome = 'nobody came' WHERE id = ?`).run(nowSim, p.id);
      out.push({ planId: p.id, status: "expired", proposerId: a.id, inviteeId: b.id, place: p.place, startSim: p.start_sim, atSim: at, waiterId: null });
    }
  });
  return out;
}

/** For the operator's overview: how plans have gone lately. */
export function planStats(db: DB, nowSim: number): { last24h: Record<string, number>; open: number; total: number } {
  const rows = db.prepare(`SELECT status, COUNT(*) AS n FROM plans WHERE created_sim >= ? GROUP BY status`).all(nowSim - DAY) as { status: string; n: number }[];
  const last24h: Record<string, number> = {};
  for (const r of rows) last24h[r.status] = r.n;
  const open = (db.prepare(`SELECT COUNT(*) AS n FROM plans WHERE status IN ${OPEN} AND start_sim > ?`).get(nowSim - HOUR) as { n: number }).n;
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM plans`).get() as { n: number }).n;
  return { last24h, open, total };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// what a resident is told

/** The "PLANS" block of a resident's turn: invitations waiting, ones they are waiting on, and what they have arranged. Empty if nothing. */
export function plansSection(db: DB, char: Character, nowSim: number): string {
  if (!getSettings(db)["town.plans"]) return "";
  const rows = db
    .prepare(
      `SELECT seq, id, proposer_id, invitee_id, place, start_sim, status, created_sim FROM plans
        WHERE (proposer_id = ? OR invitee_id = ?) AND start_sim > ? AND start_sim < ?
          AND ((status = 'proposed' AND start_sim > ?) OR status = 'confirmed')
        ORDER BY start_sim ASC LIMIT 6`
    )
    .all(char.id, char.id, nowSim - STAY_MS, nowSim + 48 * HOUR, nowSim + 10 * MIN) as PlanRow[];
  if (!rows.length) return "";
  const ctx = townContext(db);
  const lines: string[] = [];
  let incoming = false;
  let agreed = false;
  for (const p of rows) {
    const other = getCharacter(db, p.proposer_id === char.id ? p.invitee_id : p.proposer_id);
    if (!other) continue;
    const place = ctx.places.get(p.place)?.name ?? p.place;
    const when = whenWords(p.start_sim, nowSim);
    const who_ = `${firstName(other.name)} (@${other.username})`;
    if (p.status === "proposed" && p.invitee_id === char.id) {
      incoming = true;
      lines.push(`- ${who_} invited you to ${place}, ${when} (ref ${p.id}).`);
    } else if (p.status === "proposed") {
      lines.push(`- You asked ${who_} to meet at ${place}, ${when}. No answer yet.`);
    } else {
      agreed = true;
      lines.push(`- You are meeting ${who_} at ${place}, ${when} (ref ${p.id}).`);
    }
  }
  if (!lines.length) return "";
  const tail: string[] = [];
  if (incoming) tail.push(`To answer an invitation: accept_plan for yes, decline_plan for no, with target = the ref and text = what you'd say back (optional).`);
  if (agreed) tail.push(`If something comes up, decline_plan with that ref calls it off.`);
  return ["PLANS:", ...lines, ...tail].join("\n");
}

/**
 * Now and then a resident is handed one concrete idea for a plan: a friend, a place that suits them both and a time when both of them are
 * free (every part of it already checked). A line, never an instruction: they may well ignore it. Empty most of the time.
 */
export function planImpulse(db: DB, char: Character, nowSim: number): string {
  const s = getSettings(db);
  if (!s["town.plans"] || s["town.maxInvitesPerDay"] <= 0 || s["town.inviteNudge"] <= 0) return "";
  if (!rng.chance(s["town.inviteNudge"])) return "";
  if (invitesToday(db, char.id, nowSim) >= s["town.maxInvitesPerDay"] || openPlansOf(db, char.id, nowSim) >= 3) return "";

  const friends = db
    .prepare(
      `SELECT r.other_id, r.familiarity, r.affection FROM relationships r JOIN characters c ON c.id = r.other_id
        WHERE r.char_id = ? AND c.kind = 'ai' AND c.is_dormant = 0 AND r.familiarity >= 0.3 AND r.tension < 0.4 AND r.affection > 0
          AND r.other_id NOT IN (SELECT CASE WHEN proposer_id = ? THEN invitee_id ELSE proposer_id END FROM plans WHERE (proposer_id = ? OR invitee_id = ?) AND (status IN ${OPEN} OR created_sim > ?))`
    )
    .all(char.id, char.id, char.id, char.id, nowSim - 2 * DAY) as { other_id: string; familiarity: number; affection: number }[];
  if (!friends.length) return "";
  const total = friends.reduce((t, f) => t + f.affection + f.familiarity, 0);
  let roll = rng.next() * total;
  let friend = friends[friends.length - 1];
  for (const f of friends) {
    roll -= f.affection + f.familiarity;
    if (roll <= 0) { friend = f; break; }
  }
  const other = getCharacter(db, friend.other_id);
  if (!other) return "";

  const ctx = townContext(db);
  const taste = (c: Character) => [...c.interests, ...c.hobbies].join(" ");
  const mine = regularsOf(char, ctx);
  const theirs = regularsOf(other, ctx);
  const scored = PLAN_PLACES.filter((id) => ctx.places.has(id)).map((id) => {
    const l = LEISURE.find((x) => x.id === id);
    const both = l && l.likes.test(taste(char)) && l.likes.test(taste(other));
    return { id, both: !!both, w: 1 + (both ? 3 : 0) + (mine.includes(id) ? 2 : 0) + (theirs.includes(id) ? 2 : 0) };
  });
  const today = Math.floor(nowSim / DAY) * DAY;
  for (let tries = 0; tries < 4 && scored.length; tries++) {
    const sum = scored.reduce((t, x) => t + x.w, 0);
    let r = rng.next() * sum;
    let k = scored.length - 1;
    for (let j = 0; j < scored.length; j++) { r -= scored[j].w; if (r <= 0) { k = j; break; } }
    const [pl] = scored.splice(k, 1);
    const slots: number[] = [];
    for (let d = 0; d <= 3; d++) for (let h = 9; h <= 21.5; h += 0.5) slots.push(today + d * DAY + h * HOUR);
    for (const start of rng.shuffle(slots).slice(0, 25)) {
      if (start < nowSim + 90 * MIN) continue;
      if (checkSlot(db, ctx, char, other, pl.id, start, char.id)) continue;
      const name = ctx.places.get(pl.id)!.name;
      const first = firstName(other.name);
      return `YOU'VE BEEN MEANING TO SEE ${first.toUpperCase()} (@${other.username}) IN PERSON: messaging each other isn't the same. ${name} ${pl.both ? "is somewhere you'd both like to be" : "is a place you could both get to"}, and ${whenWords(start, nowSim)} suits you both. Ask ${first} now rather than leaving it: set action invite, target = @${other.username}, place = "${name}", when = "${whenToken(start, nowSim)}", text = what you'd really say (one short line, your own voice).`;
    }
  }
  return "";
}
