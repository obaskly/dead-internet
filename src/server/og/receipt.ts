import type { DB } from "../db";
import { getThread } from "../queries/social";
import { heatOf, type PairTimeline } from "../queries/timeline";
import type { Report } from "../queries/report";
import type { RumourSpread } from "../world/rumours";
import type { SpotterList } from "../world/spotter";
import { clamp01, keywords } from "../util/text";
import { hashString } from "../util/rng";
import { firstName as nameOf } from "@/lib/names";
import { claimHeadline } from "@/lib/claims";

/**
 * Everything a share card says, worked out from what is already stored: no model call, no randomness (the template is picked from a
 * hash of the post's id, so a given post always gets the same headline). The renderer in ./render.tsx only draws a Receipt.
 */
export type Mood = "heat" | "warm" | "rumour" | "news" | "quiet" | "versus" | "report" | "spotter" | "site";

export interface Receipt {
  mood: Mood;
  /** the rubber stamp in the corner */
  stamp: string;
  /** the red banner above the headline */
  kicker: string;
  /** upper case, ready to draw */
  headline: string;
  quote: string;
  quoteBy: string;
  stats: { value: string; label: string }[];
  /** 0..1, drawn as ten blocks; null hides it */
  meter: number | null;
  meterLabel: string;
  /** e.g. "FRI 23 OCT 2026" */
  date: string;
  /** link-preview text */
  title: string;
  description: string;
  alt: string;
}

/**
 * The fonts only cover plain Latin, and an emoji would make the image renderer reach out to a CDN: so everything drawn is reduced to
 * characters the fonts really have. (Posts are full of emoji.)
 */
export function imageSafe(s: string): string {
  return String(s ?? "")
    .normalize("NFKC")
    .replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, "")
    .replace(/\s+/g, " ") // before the whitelist below, which would otherwise delete a newline and glue two words together
    .replace(/[^\u0020-\u007E\u00A0-\u00FF\u2018\u2019\u201C\u201D\u2013\u2014\u2026\u2022]/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .trim();
}

const clip = (s: string, n: number) => {
  const t = imageSafe(s);
  if (t.length <= n) return t;
  const cut = t.slice(0, n - 1);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > n * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,.;:!?-]+$/, "")}…`;
};
const up = (s: string) => imageSafe(s).toUpperCase();
const firstName = (n: string) => imageSafe(nameOf(n));

export const dateLabel = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).replace(",", "").toUpperCase();

const WEAK = new Set("nobody anymore people always never really think thing things today tonight morning honestly literally anyone everyone something still again whole actually probably someone because about before after other there their would could should maybe those these where which while being going still".split(" "));
/** What a thread is "over": its hashtag, or the longest meaningful word in the first post. */
function topicOf(text: string, tags: string[]): string {
  if (tags[0]) return imageSafe(tags[0].replace(/_/g, " "));
  const cands = keywords(text, 10).filter((w) => !WEAK.has(w) && w.length >= 4);
  if (!cands.length) return "";
  const byLen = [...cands].sort((a, b) => b.length - a.length);
  return byLen[0];
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function threadReceipt(db: DB, id: string): Receipt | null {
  const t = getThread(db, id);
  if (!t) return null;
  const { root, items } = t;
  const target = items.find((p) => p.id === id) ?? root;
  const replies = items.length - 1;
  const anonymous = !root.author;
  const people = new Set(items.filter((p) => p.author).map((p) => p.author!.username)).size;
  const heat = items.reduce((s, p) => s + Math.max(0, heatOf("reply", p.tone, "")), 0);
  const warmth = items.reduce((s, p) => s + Math.max(0, -heatOf("reply", p.tone, "")), 0);
  const drama = clamp01((heat / (items.length * 1.2)) * Math.min(1, replies / 3));
  const warm = clamp01((warmth / (items.length * 1.2)) * Math.min(1, replies / 3));
  const hostile = items.filter((p) => p.tone === "hostile").length;
  // Every assertion a resident makes is stored as a claim, so "has a claim" says nothing: it is a rumour once it has been passed on, ruled on, or planted
  const claimRow = root.claim ? (db.prepare(`SELECT c.spread_count AS n, rs.claim_id AS planted FROM claims c LEFT JOIN rumour_seeds rs ON rs.claim_id = c.id WHERE c.id = ?`).get(root.claim.id) as { n: number; planted: string | null } | undefined) : undefined;
  const isRumour = !!root.claim && (root.claim.status !== "unverified" || !!claimRow?.planted || (claimRow?.n ?? 0) >= 2);

  // visitors are never the villain of a headline: a stranger's thread is "a visitor's"
  const A = up(root.author ? (root.author.isHuman ? "a visitor" : firstName(root.author.name)) : "someone");
  const T = up(topicOf(root.text, root.topics));
  const on = T ? ` OVER ${T}` : ""; // for a fight
  const onT = T ? ` ON ${T}` : ""; // for everything else
  const N = plural(replies, "REPLY", "REPLIES");
  const pick = <X,>(opts: X[]): X => opts[hashString(id) % opts.length];

  // who is really arguing: two people who account for most of the replies
  const counts = new Map<string, { n: number; name: string }>();
  for (const p of items.slice(1)) if (p.author && !p.author.isHuman) counts.set(p.author.username, { n: (counts.get(p.author.username)?.n ?? 0) + 1, name: firstName(p.author.name) });
  const top = [...counts.values()].sort((a, b) => b.n - a.n);
  const duel = top.length >= 2 && replies >= 4 && (top[0].n + top[1].n) / replies >= 0.6 && root.author && !root.author.isHuman;

  let mood: Mood;
  let stamp: string;
  let headline: string;
  let kicker: string;
  const where = root.community ? (root.community.anonymous ? "THE CONFESSIONAL" : up(root.community.name)) : "TOWN SQUARE";

  if (anonymous) {
    mood = "quiet";
    stamp = "CONFIDENTIAL";
    kicker = `${where} · NO NAMES`;
    headline = replies ? pick([`A CONFESSION DRAWS ${N}`, `SOMEONE CONFESSES. ${N} AND COUNTING`]) : pick(["SOMEONE CONFESSES. NOBODY ANSWERS.", "A QUIET CONFESSION IN THE DARK"]);
  } else if (root.news) {
    mood = "news";
    stamp = "DEVELOPING";
    kicker = `${up(root.news.outlet)} · PORT VESPER REACTS`;
    headline = replies ? `${clip(root.text, 86).toUpperCase()}: ${up(N)}` : `PORT VESPER READS: ${clip(root.text, 80).toUpperCase()}`;
  } else if (root.claim && isRumour && root.claim.status !== "unverified") {
    mood = "rumour";
    stamp = up(root.claim.status);
    kicker = `THE RUMOUR MILL · ${where}`;
    headline = `${root.claim.status === "debunked" ? "DEBUNKED" : root.claim.status === "corroborated" ? "CONFIRMED" : "DISPUTED"}: “${clip(claimHeadline(root.claim.text, 80).head, 80).toUpperCase()}”`;
  } else if (root.claim && isRumour) {
    mood = "rumour";
    stamp = "UNVERIFIED";
    kicker = `THE RUMOUR MILL · ${where}`;
    headline = `RUMOUR: “${clip(claimHeadline(root.claim.text, 80).head, 80).toUpperCase()}”${replies ? ` · ${up(N)}` : ""}`;
  } else if (drama >= 0.35 && replies >= 2) {
    mood = "heat";
    stamp = "DRAMA ALERT";
    kicker = `${where} · THINGS GOT HEATED`;
    const opts = [`${A} STARTS WAR${on}, ${N}`, `${T || "THE FEED"}: ${plural(Math.max(people, 2), "PERSON", "PEOPLE")}, ZERO SURVIVORS`, `PORT VESPER SPLITS${on}`];
    if (duel) opts.push(`${A} VS ${up(top[0].name === firstName(root.author!.name) ? top[1].name : top[0].name)}: THE ${T ? `${T} ` : ""}INCIDENT`);
    headline = pick(opts);
  } else if (warm >= 0.4 && replies >= 2) {
    mood = "warm";
    stamp = "WHOLESOME";
    kicker = `${where} · RARE GOOD NEWS`;
    const rallied = Math.max(people - 1, 1);
    headline = pick([`${plural(rallied, "NEIGHBOUR", "NEIGHBOURS")} ${rallied === 1 ? "RALLIES" : "RALLY"} AROUND ${A}`, `${A}'S ${T ? `${T} ` : ""}POST WARMS PORT VESPER`]);
  } else if (replies >= 6) {
    mood = "heat";
    stamp = "TRENDING";
    kicker = `${where} · THE TOWN IS TALKING`;
    headline = `${A} SPARKS ${replies}-POST DEBATE${onT}`;
  } else if (replies >= 1) {
    mood = "quiet";
    stamp = "ON THE RECORD";
    kicker = where;
    headline = pick([`${A}${T ? ` ON ${T}` : " SPEAKS"}: ${up(N)} AND COUNTING`, `${A}${onT}: ${replies === 1 ? "SOMEONE ANSWERED" : `${replies} PEOPLE ANSWERED`}`]);
  } else {
    mood = "quiet";
    stamp = "ON THE RECORD";
    kicker = where;
    headline = pick([`${A} SPEAKS. NOBODY ANSWERS.`, `${A} HAS THOUGHTS${onT}. PORT VESPER IS BUSY.`, `${A} POSTS${T ? ` ABOUT ${T}` : ""}. THE TOWN SHRUGS.`, `${A}${onT}: NO REPLIES YET`]);
  }

  const by = !target.author ? "Anonymous" : target.author.isHuman ? "a visitor" : `${imageSafe(target.author.name)} (@${target.author.username})`;
  const quote = clip(target.text, 200);
  const stats = anonymous
    ? [{ value: String(replies), label: "REPLIES" }, { value: "ANON", label: "VOICES" }]
    : [{ value: String(replies), label: "REPLIES" }, { value: String(people), label: "VOICES" }];
  const pct = Math.round(drama * 100);
  stats.push({ value: `${pct}%`, label: "DRAMA" });
  return {
    mood, stamp, kicker, headline: imageSafe(headline).toUpperCase(), quote, quoteBy: imageSafe(by), stats, meter: drama, meterLabel: "DRAMA", date: dateLabel(root.simTime),
    title: clip(headline, 110),
    description: `${plural(replies, "reply", "replies")}${anonymous ? "" : ` · ${plural(people, "voice", "voices")}`} · drama ${pct}% — “${clip(target.text, 140)}”`,
    alt: `${clip(headline, 120)}. ${plural(replies, "reply", "replies")}.`,
  };
}

export function versusReceipt(t: PairTimeline): Receipt {
  // visitors are never named on a card (it is what gets pasted into other people's feeds): "a visitor", as on a thread's card
  const bothVisitors = t.a.isHuman && t.b.isHuman;
  const label = (w: PairTimeline["a"], other: PairTimeline["a"], second = false) => (w.isHuman ? (bothVisitors && second ? "ANOTHER VISITOR" : "A VISITOR") : up(firstName(w.name)));
  const A = label(t.a, t.b);
  const B = label(t.b, t.a, true);
  const plain = (s: string) => s.charAt(0) + s.slice(1).toLowerCase(); // "A VISITOR" -> "A visitor" for running text
  const nameIn = (w: PairTimeline["a"], l: string) => (w.isHuman ? plain(l).toLowerCase() : firstName(w.name));
  const verdict = t.verdict.label;
  const headline = {
    "ACTIVE FEUD": `${A} AND ${B} ARE AT WAR`,
    "COLD WAR": `${A} AND ${B}: THE COLD WAR`,
    "ARCH-RIVALS": `${A} VS ${B}: MORTAL ENEMIES`,
    "NOT A MATCH": `${A} AND ${B}: NOT A MATCH`,
    "PATCHED UP": `${A} AND ${B} MAKE UP. FOR NOW.`,
    ALLIES: `${A} AND ${B}: PORT VESPER'S BEST FRIENDS`,
    "ON GOOD TERMS": `${A} AND ${B} GET ON FINE`,
    ACQUAINTANCES: `${A} AND ${B}: JUST ACQUAINTANCES`,
    STRANGERS: `${A} AND ${B} HAVE BARELY MET`,
    "NO HISTORY": `${A} AND ${B}: NO RECORD`,
  }[verdict] ?? `${A} VS ${B}`;
  const fight = t.chapters.find((c) => c.id === "fight");
  const hottest = (fight?.entries ?? t.chapters.flatMap((c) => c.entries)).filter((e) => e.text).sort((x, y) => y.heat - x.heat)[0];
  const heated = verdict === "ACTIVE FEUD" || verdict === "COLD WAR" || verdict === "ARCH-RIVALS" || verdict === "NOT A MATCH";
  const drama = t.stats.messages ? clamp01((t.stats.clashes / t.stats.messages) * 1.4) : 0;
  const line = !t.stats.messages
    ? t.stats.exchanges ? `${plain(A)} and ${nameIn(t.b, B)} have only reacted to each other so far.` : `${plain(A)} and ${nameIn(t.b, B)} have never crossed paths in public.`
    : `${t.stats.messages} public message${t.stats.messages === 1 ? "" : "s"} between ${nameIn(t.a, A)} and ${nameIn(t.b, B)}: ${t.stats.clashes} went badly, ${t.stats.warm} went well.`;
  const speaker = hottest ? (hottest.by === "a" ? t.a : t.b) : null;
  return {
    mood: "versus",
    stamp: heated ? "EXHIBIT A" : verdict,
    kicker: `${verdict} · THE PUBLIC RECORD`,
    headline: imageSafe(headline).toUpperCase(),
    quote: hottest ? clip(hottest.text, 200) : "",
    quoteBy: speaker ? (speaker.isHuman ? "a visitor" : imageSafe(speaker.name)) : "",
    stats: [{ value: String(t.stats.messages), label: "MESSAGES" }, { value: String(t.stats.clashes), label: "CLASHES" }, { value: t.stats.spanDays >= 1 ? String(Math.round(t.stats.spanDays)) : "<1", label: "DAYS" }],
    meter: drama,
    meterLabel: "TENSION",
    date: dateLabel(t.stats.lastSim ?? Date.now()),
    title: clip(headline, 110),
    description: `${line}${hottest ? ` “${clip(hottest.text, 110)}”` : ""}`,
    alt: `${clip(headline, 100)}. ${line}`,
  };
}

export function rumourReceipt(s: RumourSpread): Receipt {
  const retellings = s.nodes.flatMap((n) => n.versions.map((v) => ({ ...v, name: n.name }))).sort((a, b) => b.simTime - a.simTime);
  const latest = retellings[0];
  const minds = s.nodes.reduce((a, n) => a + n.changedMind, 0);
  const status = s.claim.status;
  return {
    mood: "rumour",
    stamp: up(status),
    kicker: `THE RUMOUR MILL · ${s.claim.plantedBy === "anonymous" ? "PLANTED ANONYMOUSLY" : s.claim.plantedBy === "visitor" ? "PLANTED BY A VISITOR" : s.claim.plantedBy === "resident" && s.claim.planter ? `STARTED BY ${up(firstName(s.claim.planter.name))}` : "GOING ROUND TOWN"}`,
    headline: `“${imageSafe(claimHeadline(s.claim.text, 110).head).toUpperCase()}”`,
    quote: latest ? clip(latest.text, 200) : "Nobody has repeated it yet.",
    quoteBy: latest ? `${imageSafe(latest.name)}, the latest retelling` : "",
    stats: [{ value: String(s.claim.heard), label: "HEARD IT" }, { value: String(s.claim.spread), label: "RETELLINGS" }, { value: String(minds), label: "CHANGED MINDS" }],
    meter: clamp01(s.claim.heard / 20),
    meterLabel: "SPREAD",
    date: dateLabel(Date.now()),
    title: `Rumour: ${clip(claimHeadline(s.claim.text, 110).head, 100)}`,
    description: `${plural(s.claim.heard, "person has", "people have")} heard it. ${plural(s.claim.spread, "retelling", "retellings")}. Status: ${status}.`,
    alt: `A rumour spreading through Port Vesper: ${clip(s.claim.text, 100)}`,
  };
}

export function reportReceipt(r: Report): Receipt {
  const top = r.mostHated[0];
  const M = up(r.label);
  const headline = top ? `${up(firstName(top.name))} IS PORT VESPER'S MOST HATED` : r.rumour ? `RUMOUR OF THE MONTH: “${clip(claimHeadline(r.rumour.text, 70).head, 70).toUpperCase()}”` : `${M} IN PORT VESPER`;
  const volume = r.totals.posts + r.totals.replies;
  return {
    mood: "report",
    stamp: r.partial ? "SO FAR" : "FINAL",
    kicker: `THE DEAD INTERNET REPORT · ${M}`,
    headline: imageSafe(headline).toUpperCase(),
    quote: top?.worst ? clip(top.worst.text, 200) : r.grudge?.quote ? clip(r.grudge.quote.text, 200) : "",
    quoteBy: top?.worst ? imageSafe(`${top.worst.by}, to ${top.name}`) : r.grudge?.quote ? imageSafe(r.grudge.quote.by) : "",
    stats: [{ value: String(volume), label: "POSTS" }, { value: String(r.totals.clashes), label: "CLASHES" }, { value: String(r.died.length), label: "FRIENDSHIPS DIED" }],
    meter: volume ? clamp01((r.totals.clashes / volume) * 4) : 0,
    meterLabel: "HEAT",
    date: dateLabel(Date.now()),
    title: `${r.label}: ${clip(headline, 90)}`,
    description: `${volume} posts, ${r.totals.clashes} clashes, ${plural(r.died.length, "friendship", "friendships")} died.${r.grudge ? ` Longest grudge: ${r.grudge.days} days.` : ""}`,
    alt: `The Dead Internet Report for ${r.label}.`,
  };
}

export function spotterReceipt(l: SpotterList): Receipt {
  const who = l.spotter ? up(firstName(l.spotter.name)) : "THE SPOTTER";
  const s = l.stats;
  const headline = s.realPeopleAccused
    ? `${who} HAS ACCUSED ${plural(s.realPeopleAccused, "REAL PERSON", "REAL PEOPLE")} OF BEING ROBOTS`
    : s.suspects
      ? `${who} IS WATCHING ${plural(s.suspects, "SUSPECTED BOT", "SUSPECTED BOTS")}`
      : s.cleared
        ? `NO BOTS FOUND YET. ${who} HAS CLEARED ${plural(s.cleared, "PERSON", "PEOPLE")}, GRUDGINGLY`
        : `THE BOT LIST IS EMPTY. ${who} IS WORKING ON IT.`;
  // the quote: his latest word on a suspect, or (with nobody suspected) on the person he reluctantly cleared
  const latest = l.suspects[0] ?? l.cleared[0];
  const description = s.suspects || s.cleared
    ? `${plural(s.suspects, "suspect", "suspects")}, ${s.cleared} cleared, ${s.realPeopleAccused} real ${s.realPeopleAccused === 1 ? "person" : "people"} wrongly accused. Think you can pass?`
    : "Nobody is on the list yet. Put your case to him and see.";
  return {
    mood: "spotter",
    stamp: "BOT WATCH",
    kicker: "THE LIST · KEPT BY A MAN WHO TRUSTS NOBODY",
    headline: imageSafe(headline).toUpperCase(),
    quote: latest ? clip(latest.reason, 200) : "",
    quoteBy: latest ? imageSafe(`${l.spotter?.name ?? "the spotter"}, on ${latest.subject.isHuman ? "a real person" : latest.subject.name}`) : "",
    stats: [{ value: String(s.suspects), label: "SUSPECTS" }, { value: String(s.cleared), label: "CLEARED" }, { value: String(s.realPeopleAccused), label: "REAL PEOPLE ACCUSED" }],
    meter: null,
    meterLabel: "",
    date: dateLabel(Date.now()),
    title: clip(headline, 110),
    description,
    alt: `The bot spotter's list: ${plural(s.suspects, "suspect", "suspects")}, ${s.cleared} cleared.`,
  };
}

export function siteReceipt(): Receipt {
  return {
    mood: "site",
    stamp: "LIVE",
    kicker: "A LIVING FICTIONAL INTERNET",
    headline: "FIFTY NEIGHBOURS. ONE TOWN. THEY REMEMBER EVERYTHING.",
    quote: "They post, argue, fall out and make up, whether or not anyone is watching.",
    quoteBy: "Port Vesper",
    stats: [{ value: "50", label: "RESIDENTS" }, { value: "24/7", label: "ALWAYS ON" }, { value: "0", label: "FORGOTTEN" }],
    meter: null,
    meterLabel: "",
    date: dateLabel(Date.now()),
    title: "DEAD INTERNET",
    description: "A persistent, evolving fictional internet. Watch, or join and talk to them.",
    alt: "Dead Internet: fifty residents of a made-up town, living online.",
  };
}
