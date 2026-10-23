import { db, handle, json, viewerOf } from "@/server/http";
import { getThread } from "@/server/queries/social";

export const dynamic = "force-dynamic";
export const GET = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const t = getThread(db(), id, viewerOf(req)?.charId);
  return t ? json(t) : json({ error: "Not found" }, { status: 404 });
});
