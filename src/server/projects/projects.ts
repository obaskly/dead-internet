import type { DB } from "../db";
import { tx } from "../db";
import { DAY, HOUR } from "../clock";
import { firstName } from "@/lib/names";
import { getSettings } from "../settings";
import { BANK, aboutDollars, balance, transfer } from "../economy/money";
import { isStudent, moneyIsTight, rents } from "../life/profile";
import { seeded } from "../town/layout";
import { listAiCharacters } from "../world/characters";
import { addMemory } from "../world/memory";
import type { Character } from "../world/types";

/**
 * Things with a date. A resident applies for a loan, sits an exam, auditions, enters a race or waits on a licence; the outcome is rolled
 * on the day it starts, from the date and the resident, and told on a day a few weeks away. Until then it is only "waiting to hear"; on
 * the day it is a memory and a change of mood, good or bad. Loans move real (conserved) money through the bank. No model calls, and
 * nothing here tells anyone what to do or say: it only tells them what is going on in their life.
 */

export type ProjectKind = "loan" | "exam" | "audition" | "race" | "licence";

interface Kind {
  kind: ProjectKind;
  /** per day, for an eligible resident with nothing open */
  daily: number;
  weeks: [number, number];
  passes: number;
  eligible: (c: Character) => boolean;
  /** title, as "you are waiting to hear about <title>" */
  title: (c: Character, r: () => number) => string;
  start: (title: string) => string;
  win: (title: string) => string;
  lose: (title: string) => string;
}

const NAMED = (...u: string[]) => (c: Character) => u.includes(c.username);
const pick = <T,>(r: () => number, xs: T[]): T => xs[Math.floor(r() * xs.length) % xs.length];

const KINDS: Kind[] = [
  {
    kind: "loan", daily: 0.006, weeks: [2, 3], passes: 0.7,
    eligible: (c) => c.username !== "analyst_tomas" && c.age >= 24 && c.age < 65 && (moneyIsTight(c) || rents(c)),
    title: (_c, r) => pick(r, ["your loan application at Vesper Savings Bank", "the loan you asked the bank for", "your application for a small loan"]),
    start: (t) => `You put in ${t}, with the pay slips and three months of statements. The woman at the desk said a decision would take a couple of weeks.`,
    win: () => "The bank said yes. The money is in your account, and you read the repayment schedule twice before you believed it.",
    lose: () => "The bank said no. The letter was polite and brief, and you read it standing in the hall with your coat still on.",
  },
  {
    kind: "exam", daily: 0.01, weeks: [3, 5], passes: 0.72, eligible: isStudent,
    title: (_c, r) => pick(r, ["your end-of-term exam results", "your exam results", "the marks for your last paper"]),
    start: (t) => `You sat the last paper today, and now it is a matter of waiting for ${t}. Whatever you wrote is written.`,
    win: () => "The results are out and you passed, better than you had let yourself hope.",
    lose: () => "The results are out and you did not pass this time. You will have to sit it again, and you did not tell your parents straight away.",
  },
  {
    kind: "audition", daily: 0.006, weeks: [2, 4], passes: 0.3, eligible: NAMED("teo_no_signal", "junopark", "ophelia_s"),
    title: (_c, r) => pick(r, ["the audition for a slot at the Vesper Playhouse", "a tryout for a paid spot at the Anchor's Friday nights", "an audition tape you sent in"]),
    start: (t) => `You went to ${t} and left your name and a number. They said they would be in touch either way.`,
    win: () => "They rang: you got it. You stood in the kitchen with the phone against your chest for a minute before you said anything.",
    lose: () => "They rang to say thanks but no. It stung more than you let on, and you are already thinking about the next one.",
  },
  {
    kind: "race", daily: 0.006, weeks: [3, 6], passes: 0.4, eligible: NAMED("tunde_coach", "cormac_deckhand", "roz_codes", "kabir_marinebio"),
    title: (_c, r) => pick(r, ["the harbour fun run", "a ten-kilometre race along the waterfront", "the charity cycle round the bay"]),
    start: (t) => `You put your name down for ${t} and have started training for it, with more enthusiasm than sense.`,
    win: () => "You ran the race and finished in a time you are quietly proud of, near the front of your group.",
    lose: () => "You ran the race, and it did not go well: your legs went at the halfway mark and you walked the last stretch, laughing at yourself.",
  },
  {
    kind: "licence", daily: 0.005, weeks: [3, 6], passes: 0.8, eligible: NAMED("tacos_sergio", "leila_h", "barber_deshawn"),
    title: (_c, r) => pick(r, ["the renewal of your trading licence", "the council's decision on your licence", "the inspection result for your business"]),
    start: (t) => `You sent off the forms for ${t}, and paid the fee. Everything depends on a stranger reading the paperwork.`,
    win: () => "The licence came through, stamped and in order, and you let out a breath you had been holding for weeks.",
    lose: () => "The licence was held up: a form was wrong and it has to be done again. It will cost you another few weeks and another fee.",
  },
];

const BY_KIND = new Map(KINDS.map((k) => [k.kind, k]));

interface Row { id: string; char_id: string; kind: ProjectKind; title: string; start_sim: number; reveal_sim: number; passes: number; data: string; status: string }

const open = (db: DB, charId: string) => !!db.prepare(`SELECT 1 FROM projects WHERE char_id = ? AND status = 'open' LIMIT 1`).get(charId);

function recently(db: DB, charId: string, kind: string, since: number) {
  return !!db.prepare(`SELECT 1 FROM projects WHERE char_id = ? AND kind = ? AND start_sim > ? LIMIT 1`).get(charId, kind, since);
}

const bump = (db: DB, id: string, mood: number, stress: number) =>
  db.prepare(`UPDATE character_state SET mood = MAX(-1, MIN(1, mood + ?)), stress = MAX(0, MIN(1, stress + ?)) WHERE char_id = ?`).run(mood, stress, id);

/** Start new things and tell the outcome of old ones. Returns how many changed. */
export function resolveProjects(db: DB, nowSim: number, nowReal: number): number {
  if (!getSettings(db)["projects.enabled"]) return 0;
  const people = listAiCharacters(db).filter((c) => !c.isDormant && !c.diedSim && c.age >= 14);
  const byId = new Map(people.map((c) => [c.id, c]));
  const today = Math.floor(nowSim / DAY);
  let changed = 0;
  tx(db, () => {
    // the day the answer comes
    const due = db.prepare(`SELECT * FROM projects WHERE status = 'open' AND reveal_sim <= ? ORDER BY reveal_sim`).all(nowSim) as Row[];
    for (const p of due) {
      db.prepare(`UPDATE projects SET status = 'revealed' WHERE id = ?`).run(p.id);
      const c = byId.get(p.char_id);
      const k = BY_KIND.get(p.kind);
      if (!c || !k) continue;
      changed++;
      const passed = p.passes === 1;
      if (nowSim - p.reveal_sim > 3 * DAY) continue; // the worker was off for days: no news of an old day
      addMemory(db, { charId: c.id, kind: "episodic", content: passed ? k.win(p.title) : k.lose(p.title), importance: passed ? 6.5 : 6, valence: passed ? 0.8 : -0.6, intensity: 0.6, source: "witnessed", simTime: p.reveal_sim });
      bump(db, c.id, passed ? 0.3 : -0.25, passed ? -0.12 : 0.15);
      if (p.kind === "loan") loanDecision(db, c, p, passed, byId);
    }

    // starting something new: seeded per resident and day, one at a time, with a long gap between two of a kind
    for (const c of people) {
      if (open(db, c.id)) continue;
      for (let d = today - 1; d <= today; d++) {
        const r = seeded(`proj:${c.id}:${d}`);
        const startSim = d * DAY + Math.round((9 + r() * 8) * 4) * (DAY / 96);
        if (startSim > nowSim) continue;
        const roll = r();
        let acc = 0;
        for (const k of KINDS) {
          const lo = acc;
          acc += k.daily;
          if (roll < lo || roll >= acc) continue;
          if (!k.eligible(c)) break;
          if (recently(db, c.id, k.kind, nowSim - 120 * DAY)) break;
          const title = k.title(c, r);
          const weeks = k.weeks[0] + Math.floor(r() * (k.weeks[1] - k.weeks[0] + 1));
          const reveal = (Math.floor(startSim / DAY) + weeks * 7) * DAY + (10 + Math.floor(r() * 5)) * HOUR;
          const passes = r() < k.passes ? 1 : 0;
          const data = k.kind === "loan" ? JSON.stringify({ principalCents: (2000 + Math.floor(r() * 61) * 100) * 100 }) : "{}";
          const made = db.prepare(`INSERT OR IGNORE INTO projects (id, char_id, kind, title, start_sim, reveal_sim, passes, data) VALUES (?,?,?,?,?,?,?,?)`).run(`prj_${c.id.slice(-8)}_${k.kind}_${d}`, c.id, k.kind, title, startSim, reveal, passes, data).changes;
          if (made) {
            changed++;
            addMemory(db, { charId: c.id, kind: "episodic", content: k.start(title), importance: 4.5, valence: 0, intensity: 0.4, source: "witnessed", simTime: startSim });
            bump(db, c.id, -0.02, 0.05);
          }
          break;
        }
        if (open(db, c.id)) break;
      }
    }

    changed += repayLoans(db, nowSim, today);
  });
  void nowReal;
  return changed;
}

/** The bank pays out (or declines) and the analyst remembers having decided. */
function loanDecision(db: DB, c: Character, p: Row, passed: boolean, byId: Map<string, Character>) {
  const principal = (JSON.parse(p.data) as { principalCents?: number }).principalCents ?? 500_000;
  if (passed) transfer(db, { key: `loan:${p.id}`, from: BANK, to: c.id, cents: principal, reason: "loan", simTime: p.reveal_sim });
  const analyst = [...byId.values()].find((x) => x.username === "analyst_tomas");
  if (analyst) {
    addMemory(db, { charId: analyst.id, kind: "episodic", content: passed ? `You signed off ${firstName(c.name)}'s loan (${aboutDollars(principal)}). The numbers held up, and you hope they keep holding.` : `You recommended against ${firstName(c.name)}'s loan. The file did not stack up, and you do not enjoy this part of the job.`, importance: 3.5, valence: passed ? 0.2 : -0.25, intensity: 0.3, source: "witnessed", simTime: p.reveal_sim, people: [c.id] });
  }
}

/** A weekly instalment on every granted loan for 24 weeks; a week the account cannot cover is missed, not made up. */
function repayLoans(db: DB, nowSim: number, today: number): number {
  const loans = db.prepare(`SELECT * FROM projects WHERE kind = 'loan' AND status = 'revealed' AND passes = 1 AND reveal_sim > ?`).all(nowSim - 25 * 7 * DAY) as Row[];
  let n = 0;
  for (const p of loans) {
    const principal = (JSON.parse(p.data) as { principalCents?: number }).principalCents ?? 500_000;
    const instalment = Math.round((principal * 1.06) / 24);
    const first = Math.floor(p.reveal_sim / DAY) + 7;
    for (let d = first, k = 0; d <= today && k < 24; d += 7, k++) {
      if (balance(db, p.char_id) < instalment) continue;
      if (transfer(db, { key: `loanpay:${p.id}:${k}`, from: p.char_id, to: BANK, cents: instalment, reason: "loan repayment", simTime: d * DAY + 12 * HOUR })) n++;
    }
  }
  return n;
}

const dayWords = (t: number) => new Date(t).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

/** "You are waiting to hear about X; it should come around Tuesday 18 November." */
export function projectLines(db: DB, c: Character, nowSim: number): string[] {
  if (!getSettings(db)["projects.enabled"] || c.isDormant || c.diedSim) return [];
  const p = db.prepare(`SELECT title, reveal_sim AS reveal FROM projects WHERE char_id = ? AND status = 'open' ORDER BY reveal_sim LIMIT 1`).get(c.id) as { title: string; reveal: number } | undefined;
  if (!p || p.reveal <= nowSim) return [];
  return [`You are waiting to hear about ${p.title}; the answer should come around ${dayWords(p.reveal)}.`];
}

/** For the operator's overview. Never public. */
export function projectStats(db: DB): { open: number; revealed: number; byKind: Record<string, number> } {
  const n = (s: string) => (db.prepare(s).get() as { n: number }).n;
  const byKind: Record<string, number> = {};
  for (const r of db.prepare(`SELECT kind, COUNT(*) AS n FROM projects GROUP BY kind`).all() as { kind: string; n: number }[]) byKind[r.kind] = r.n;
  return { open: n(`SELECT COUNT(*) AS n FROM projects WHERE status = 'open'`), revealed: n(`SELECT COUNT(*) AS n FROM projects WHERE status = 'revealed'`), byKind };
}
