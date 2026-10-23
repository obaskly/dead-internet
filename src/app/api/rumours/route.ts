import { z } from "zod";
import { assertSameOrigin, db, handle, json, limit, readBody, requireViewer } from "@/server/http";
import { plantRumour, RUMOUR_MAX } from "@/server/world/rumours";

export const dynamic = "force-dynamic";

const Body = z.object({
  text: z.string().min(1).max(400, `Keep it to ${RUMOUR_MAX} characters.`),
  // strictly a boolean: "yes", 1 and "false" are mistakes to refuse, not hints to guess at (a wrong guess would name someone who wanted to stay hidden)
  anonymous: z.boolean().optional(),
});

/** A visitor whispers a rumour (about the town, or about named residents) to the town gossip, in their own name or anonymously. Everything after that is the town's own doing. */
export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  const v = requireViewer(req);
  limit(req, "rumour", 8, 60 * 60_000, v);
  const b = await readBody(req, Body);
  const r = plantRumour(db(), { planterId: v.charId, text: b.text, anonymous: b.anonymous === true });
  return json({ id: r.claimId, whisperedTo: r.whisperedTo, conversationId: r.conversationId, anonymous: r.anonymous }, { status: 201 });
});
