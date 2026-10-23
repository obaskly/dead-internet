import { db, handle, json, viewerOf } from "@/server/http";
import { getCommunity } from "@/server/queries/social";

export const dynamic = "force-dynamic";
export const GET = handle(async (req: Request, ctx: { params: Promise<{ slug: string }> }) => {
  const { slug } = await ctx.params;
  const c = getCommunity(db(), slug, viewerOf(req)?.charId);
  return c ? json({ community: c }) : json({ error: "Not found" }, { status: 404 });
});
