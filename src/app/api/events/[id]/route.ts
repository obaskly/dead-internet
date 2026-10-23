import { db, handle, json, viewerOf } from "@/server/http";
import { getEventDetail } from "@/server/queries/world";

export const dynamic = "force-dynamic";
export const GET = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const d = getEventDetail(db(), id, viewerOf(req)?.charId);
  return d ? json(d) : json({ error: "Not found" }, { status: 404 });
});
