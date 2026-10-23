import type { DB } from "../db";
import { DAY } from "../clock";
import { oneLine } from "../util/text";
import { pair } from "../world/ledger";
import { firstName as first } from "@/lib/names";

/**
 * The story of two people, told only from what happened in public: replies, mentions, reposts, reactions and follows between them,
 * straight from the append-only interaction ledger. It deliberately does NOT read anyone's private feelings (the relationship scores,
 * rivalries or estrangements a resident keeps to themselves), private messages, or anything said in an anonymous community. A "fight"
 * here is a run of public messages that came out hostile; a "make-up" is the first kind word after it.
 */
export interface Who {
  username: string;
  name: string;
  avatarSeed: string;
  isHuman: boolean;
}

export type Side = "a" | "b";
export interface TimelineEntry {
  seq: number;
  postId: string | null;
  simTime: number;
  by: Side;
  kind: "reply" | "mention" | "repost" | "reaction" | "follow";
  tone: string;
  /** +2 hostile … -2 apologetic: how much conflict (positive) or warmth (negative) this carried */
  heat: number;
  text: string;
}
export interface Chapter {
  id: "first" | "turn" | "fight" | "makeup" | "truce" | "grudge" | "high" | "now";
  title: string;
  blurb: string;
  entries: TimelineEntry[];
}
export interface PairTimeline {
  a: Who;
  b: Who;
  stats: { exchanges: number; messages: number; aSaid: number; bSaid: number; clashes: number; warm: number; firstSim: number | null; lastSim: number | null; spanDays: number };
  verdict: { label: string; line: string };
  /** every entry's heat in order, for the tension line */
  heat: number[];
  chapters: Chapter[];
}

const TONE_HEAT: Record<string, number> = { hostile: 2, dismissive: 1, disagree: 1, neutral: 0, curious: 0, playful: -1, supportive: -1, flirty: -1, apologetic: -2 };
const REACTION_HEAT: Record<string, number> = { angry: 1, sad: 0, like: -0.5, love: -1, laugh: -0.5, insightful: -0.5 };

export const heatOf = (kind: string, tone: string, text: string): number => (kind === "reaction" ? REACTION_HEAT[text] ?? 0 : kind === "follow" ? -0.5 : TONE_HEAT[tone] ?? 0);


export function getPairTimeline(db: DB, usernameA: string, usernameB: string): PairTimeline | null {
  const find = (u: string) => db.prepare(`SELECT id, username, name, avatar_seed, kind FROM characters WHERE username = ? COLLATE NOCASE AND kind <> 'wire'`).get(u) as Record<string, any> | undefined;
  const ra = find(usernameA);
  const rb = find(usernameB);
  if (!ra || !rb || ra.id === rb.id) return null;
  const who = (r: Record<string, any>): Who => ({ username: r.username, name: r.name, avatarSeed: r.avatar_seed, isHuman: r.kind === "human" });
  const A = who(ra);
  const B = who(rb);
  const [x, y] = pair(ra.id, rb.id);

  const rows = db
    .prepare(
      `SELECT i.seq, i.actor_id, i.kind, i.ref_id, i.text, i.tone, i.sim_time
         FROM interactions i LEFT JOIN posts p ON p.id = i.ref_id LEFT JOIN communities c ON c.id = p.community_id
        WHERE i.a_id = ? AND i.b_id = ? AND i.is_private = 0 AND i.kind IN ('reply','mention','repost','reaction','follow') AND COALESCE(c.is_anonymous, 0) = 0
        ORDER BY i.seq LIMIT 600`
    )
    .all(x, y) as Record<string, any>[];

  const entries: TimelineEntry[] = rows.map((r) => ({
    seq: r.seq,
    postId: r.kind === "reply" || r.kind === "mention" || r.kind === "repost" || r.kind === "reaction" ? r.ref_id ?? null : null,
    simTime: r.sim_time,
    by: r.actor_id === ra.id ? "a" : "b",
    kind: r.kind,
    tone: r.tone || "neutral",
    heat: heatOf(r.kind, r.tone, r.text),
    text: r.kind === "reaction" || r.kind === "follow" ? "" : oneLine(r.text, 260),
  }));
  const said = entries.filter((e) => e.text && (e.kind === "reply" || e.kind === "mention" || e.kind === "repost"));
  const clashes = said.filter((e) => e.heat >= 1);
  const warm = said.filter((e) => e.heat <= -1);
  const firstSim = entries.length ? entries[0].simTime : null;
  const lastSim = entries.length ? entries[entries.length - 1].simTime : null;
  const stats = {
    exchanges: entries.length,
    messages: said.length,
    aSaid: said.filter((e) => e.by === "a").length,
    bSaid: said.filter((e) => e.by === "b").length,
    clashes: clashes.length,
    warm: warm.length,
    firstSim,
    lastSim,
    spanDays: firstSim !== null && lastSim !== null ? Math.max(0, Math.round(((lastSim - firstSim) / DAY) * 10) / 10) : 0,
  };

  const name = (side: Side) => first(side === "a" ? A.name : B.name);
  const chapters: Chapter[] = [];
  const shown = new Set<number>();
  /** Adds a chapter, leaving out any message an earlier chapter already quoted; a chapter with nothing new to show is dropped unless it can stand on its blurb. */
  const add = (c: Chapter, standsAlone = false) => {
    const fresh = c.entries.filter((e) => !shown.has(e.seq));
    if (!fresh.length && !standsAlone) return;
    for (const e of fresh) shown.add(e.seq);
    chapters.push({ ...c, entries: fresh });
  };
  if (!said.length) {
    if (entries.length) add({ id: "first", title: "First contact", blurb: "Nothing said out loud yet, just a glance across the feed.", entries: entries.slice(0, 3) });
  } else {
    const opener = said[0];
    const openerClash = opener.heat >= 1;
    add({
      id: "first",
      title: "First contact",
      blurb: `${name(opener.by)} ${opener.kind === "reply" ? "replied to" : opener.kind === "repost" ? "reposted" : "mentioned"} ${name(opener.by === "a" ? "b" : "a")}${openerClash ? ", and it did not go well." : "."}`,
      entries: [opener],
    });

    if (clashes.length) {
      const turn = clashes[0];
      if (turn.seq !== opener.seq) {
        const before = said.filter((e) => e.seq < turn.seq).slice(-1);
        add({ id: "turn", title: "The turn", blurb: `Things were fine until ${name(turn.by)} got sharp with ${name(turn.by === "a" ? "b" : "a")}.`, entries: [...before, turn] });
      }
      // the fight: the hottest run of three public messages
      let bestI = 0;
      let best = -Infinity;
      for (let i = 0; i < said.length; i++) {
        const score = said.slice(i, i + 3).reduce((s, e) => s + e.heat, 0);
        if (score > best) { best = score; bestI = i; }
      }
      const fightEntries = said.slice(bestI, bestI + 3);
      const fightEnd = fightEntries[fightEntries.length - 1];
      if (best >= 2) {
        // name the person behind a message that will actually be shown (earlier chapters may already have quoted the others)
        const fresh = fightEntries.filter((e) => !shown.has(e.seq));
        const pool = fresh.length ? fresh : fightEntries;
        const instigator = pool.reduce((m, e) => (e.heat > m.heat ? e : m), pool[0]);
        const verb = fresh.length < fightEntries.length ? "escalated it" : "brought the heat";
        add({ id: "fight", title: "The fight", blurb: `${name(instigator.by)} ${verb}${fightEntries.length > 1 ? `, over ${fightEntries.length} public messages` : ""}.`, entries: fightEntries });
        const after = said.filter((e) => e.seq > fightEnd.seq);
        const thaw = after.find((e) => e.heat <= -1);
        if (thaw) {
          const laterClash = after.some((e) => e.seq > thaw.seq && e.heat >= 1);
          const apology = thaw.tone === "apologetic";
          add({
            id: laterClash ? "truce" : "makeup",
            title: laterClash ? "A brief truce" : apology ? "The olive branch" : "The thaw",
            blurb: `${name(thaw.by)} ${apology ? "apologised" : "softened"}${laterClash ? ", though it didn't last." : ", and that was that."}`,
            entries: [thaw],
          });
          if (laterClash) add({ id: "grudge", title: "The grudge", blurb: "It flared up again.", entries: after.filter((e) => e.seq > thaw.seq && e.heat >= 1).slice(0, 3) }, true);
        } else if (after.length) {
          const days = Math.max(0, Math.round(((after[after.length - 1].simTime - fightEnd.simTime) / DAY) * 10) / 10);
          add({ id: "grudge", title: "The grudge", blurb: days >= 0.1 ? `No kind word since: ${days} day${days === 1 ? "" : "s"} and counting.` : "No kind word since.", entries: after.filter((e) => e.heat >= 0).slice(0, 3) }, true);
        } else add({ id: "grudge", title: "The grudge", blurb: "Neither has spoken to the other since.", entries: [] }, true);
      }
    } else if (warm.length) {
      const best = warm.reduce((m, e) => (e.heat < m.heat ? e : m), warm[0]);
      add({ id: "high", title: "The high point", blurb: `${name(best.by)} was at their kindest here.`, entries: [best] });
    }
    const last = said[said.length - 1];
    add({ id: "now", title: "Where it stands", blurb: `The latest thing either of them said to the other.`, entries: [last] });
  }

  // how it stands now, judged on the most recent public messages
  const recent = said.slice(-3);
  const recentHeat = recent.reduce((s, e) => s + e.heat, 0);
  let label: string;
  if (!said.length) label = entries.length ? "STRANGERS" : "NO HISTORY";
  else if (!clashes.length) label = warm.length >= 3 ? "ALLIES" : warm.length ? "ON GOOD TERMS" : "ACQUAINTANCES";
  else if (!warm.length) label = clashes.length >= 3 ? "ARCH-RIVALS" : "NOT A MATCH";
  else if (recentHeat <= -1) label = "PATCHED UP";
  else if (recentHeat >= 2) label = "ACTIVE FEUD";
  else label = "COLD WAR";
  const line = !said.length
    ? entries.length ? `${A.name} and ${B.name} have only reacted to each other so far.` : `${A.name} and ${B.name} have never crossed paths in public.`
    : `${stats.messages} public message${stats.messages === 1 ? "" : "s"} between ${first(A.name)} and ${first(B.name)}: ${clashes.length} went badly, ${warm.length} went well.`;

  return { a: A, b: B, stats, verdict: { label, line }, heat: entries.map((e) => e.heat), chapters };
}
