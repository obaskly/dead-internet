import { z } from "zod";
import { assertSameOrigin, db, handle, json, limit, readBody, requireViewer } from "@/server/http";
import { plantRumour, RUMOUR_MAX } from "@/server/world/rumours";

export const dynamic = "force-dynamic";

const Body = z.object({ text: z.string().min(1).max(400, `Keep it to ${RUMOUR_MAX} characters.`) });

/** A visitor whispers a rumour to the town gossip. Everything after that is the town's own doing. */
export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  const v = requireViewer(req);
  limit(req, "rumour", 8, 60 * 60_000, v);
  const b = await readBody(req, Body);
  const r = plantRumour(db(), { planterId: v.charId, text: b.text });
  return json({ id: r.claimId, whisperedTo: r.whisperedTo, conversationId: r.conversationId }, { status: 201 });
});
