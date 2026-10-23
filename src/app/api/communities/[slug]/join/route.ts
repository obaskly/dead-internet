import { z } from "zod";
import { assertSameOrigin, db, handle, json, limit, readBody, requireViewer } from "@/server/http";
import { joinCommunity, leaveCommunity } from "@/server/world/social";

const Body = z.object({ join: z.boolean() });
export const POST = handle(async (req: Request, ctx: { params: Promise<{ slug: string }> }) => {
  assertSameOrigin(req);
  const v = requireViewer(req);
  limit(req, "join", 30, 60_000, v);
  const { slug } = await ctx.params;
  const b = await readBody(req, Body);
  const c = db().prepare(`SELECT id FROM communities WHERE slug = ?`).get(slug) as { id: string } | undefined;
  if (!c) return json({ error: "Not found" }, { status: 404 });
  if (b.join) joinCommunity(db(), v.charId, c.id);
  else leaveCommunity(db(), v.charId, c.id);
  return json({ member: b.join });
});
