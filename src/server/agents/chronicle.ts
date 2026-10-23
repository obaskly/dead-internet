import type { DB } from "../db";
import { tx } from "../db";
import { formatSim, simNow } from "../clock";
import { AiUnavailableError, type LlmGateway } from "../llm/gateway";
import type { Logger } from "../util/log";
import { ID } from "../util/ids";
import { oneLine, safeJson } from "../util/text";
import { completeJob, failJob, type Job } from "../sim/scheduler";
import { CHRONICLE_JSON_SCHEMA, ChronicleSchema } from "./schema";

/**
 * The chronicler is an *observer* of the public record, not a character: it only summarises what already
 * happened for the people reading the site, and never feeds anything back into any character's prompt.
 */
const CHRONICLE_RULES = `You write short, neutral, factual summaries of ongoing situations in an online community, for a public timeline. You only describe what the events provided actually show; never invent motives, outcomes or private facts. Plain prose, no hype, no markdown.
Give: title (keep the existing title unless it is just a hashtag, in which case propose a clear 2-6 word title), summary (2-4 sentences on where things stand), development (one sentence on the latest turn), status (brewing, active, escalating, cooling or resolved: only "resolved" if events clearly settle it), unresolved (up to 4 open questions people still seem to have).
Answer in the required structured format and nothing else.`;

export async function runChronicle(deps: { db: DB; gateway: LlmGateway; log: Logger }, job: Job): Promise<void> {
  const { db, gateway } = deps;
  const now = Date.now();
  const sid = String(job.payload.storylineId ?? "");
  const s = db.prepare(`SELECT * FROM storylines WHERE id = ?`).get(sid) as Record<string, any> | undefined;
  if (!s) return completeJob(db, job.id, now);
  const events = db
    .prepare(`SELECT summary, sim_time FROM events WHERE storyline_id = ? AND is_public = 1 ORDER BY seq DESC LIMIT 14`)
    .all(sid) as { summary: string; sim_time: number }[];
  events.reverse();
  if (events.length < 2) return completeJob(db, job.id, now);
  const simT = simNow(db, now);

  const user = [
    `SITUATION: ${s.title}`,
    s.description ? `BACKGROUND: ${oneLine(s.description, 300)}` : "",
    s.summary ? `PREVIOUS SUMMARY: ${oneLine(s.summary, 400)}` : "",
    `RECENT PUBLIC EVENTS (oldest first):\n${events.map((e) => `- ${formatSim(e.sim_time)}: ${oneLine(e.summary, 220)}`).join("\n")}`,
  ].filter(Boolean).join("\n\n");

  try {
    const r = await gateway.request({
      input: { system: [{ text: CHRONICLE_RULES, cache: true }], user, schema: CHRONICLE_JSON_SCHEMA as unknown as Record<string, unknown>, maxTokens: 700 },
      priority: job.priority,
      meta: { kind: "chronicle", jobId: job.id },
      maxAttempts: 2,
    });
    const parsed = ChronicleSchema.safeParse(safeJson(r.text, null));
    tx(db, () => {
      if (parsed.success) {
        const p = parsed.data;
        const retitle = s.origin === "emergent" && String(s.title).startsWith("#") && p.title ? p.title : s.title;
        db.prepare(`UPDATE storylines SET title = ?, summary = ?, unresolved = ?, status = ?, last_chronicle_sim = ?, chronicle_event_count = event_count WHERE id = ?`).run(
          retitle, p.summary, JSON.stringify(p.unresolved), p.status, simT, sid
        );
        if (p.development) db.prepare(`INSERT INTO storyline_updates (id, storyline_id, text, sim_time, created_real) VALUES (?,?,?,?,?)`).run(ID.action().replace("act_", "upd_"), sid, p.development, simT, now);
      }
      completeJob(db, job.id, now);
    });
  } catch (e) {
    if (e instanceof AiUnavailableError) return void failJob(db, job, e.message, Date.now(), { free: true, retryDelayMs: 60_000 });
    failJob(db, job, e instanceof Error ? e.message : String(e), Date.now());
  }
}
