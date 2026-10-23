import { db, handle, json, viewerOf } from "@/server/http";
import { getFeed, getProfile } from "@/server/queries/social";

export const dynamic = "force-dynamic";
export const GET = handle(async (req: Request, ctx: { params: Promise<{ username: string }> }) => {
  const { username } = await ctx.params;
  const v = viewerOf(req);
  const p = getProfile(db(), username, v?.charId);
  if (!p) return json({ error: "Not found" }, { status: 404 });
  return json({ profile: p, posts: getFeed(db(), { authorUsername: username, limit: 30, viewerId: v?.charId }) });
});
