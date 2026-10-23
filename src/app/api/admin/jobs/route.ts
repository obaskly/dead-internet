import { z } from "zod";
import { assertSameOrigin, db, handle, json, readBody, requireAdmin } from "@/server/http";

const Body = z.object({ id: z.string().max(40).optional(), all: z.boolean().optional() });
export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  requireAdmin(req);
  const b = await readBody(req, Body);
  const d = db();
  const dead = (b.all ? d.prepare(`SELECT id, kind, char_id FROM jobs WHERE status = 'dead'`).all() : d.prepare(`SELECT id, kind, char_id FROM jobs WHERE status = 'dead' AND id = ?`).all(b.id ?? "")) as { id: string; kind: string; char_id: string | null }[];
  let retried = 0;
  const now = Date.now();
  for (const j of dead) {
    const open = j.kind === "agent_turn" && j.char_id ? d.prepare(`SELECT 1 FROM jobs WHERE char_id = ? AND kind = 'agent_turn' AND status IN ('queued','leased')`).get(j.char_id) : null;
    if (open) d.prepare(`UPDATE jobs SET status = 'cancelled', updated_real = ? WHERE id = ?`).run(now, j.id); // that character already has a pending turn
    else {
      d.prepare(`UPDATE jobs SET status = 'queued', attempts = 0, run_at = ?, last_error = NULL, updated_real = ? WHERE id = ?`).run(now, now, j.id);
      retried++;
    }
  }
  return json({ retried });
});
