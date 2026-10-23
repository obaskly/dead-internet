import { z } from "zod";
import { assertSameOrigin, db, handle, json, limit, readBody, requireViewer } from "@/server/http";
import { reactToPost } from "@/server/world/social";

const Body = z.object({ type: z.enum(["like", "love", "laugh", "insightful", "sad", "angry"]) });
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  assertSameOrigin(req);
  const v = requireViewer(req);
  limit(req, "react", 60, 60_000, v);
  const { id } = await ctx.params;
  const b = await readBody(req, Body);
  return reactToPost(db(), v.charId, id, b.type) ? json({ ok: true }) : json({ error: "Not found" }, { status: 404 });
});
