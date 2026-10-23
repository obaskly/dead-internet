import { db, handle, json } from "@/server/http";
import { getStoryline } from "@/server/queries/world";

export const dynamic = "force-dynamic";
export const GET = handle(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const s = getStoryline(db(), id);
  return s ? json({ storyline: s }) : json({ error: "Not found" }, { status: 404 });
});
