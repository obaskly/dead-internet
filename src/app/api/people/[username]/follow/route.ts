import { z } from "zod";
import { assertSameOrigin, db, handle, json, limit, readBody, requireViewer } from "@/server/http";
import { getCharacterByUsername } from "@/server/world/characters";
import { follow, unfollow } from "@/server/world/social";

const Body = z.object({ follow: z.boolean() });
export const POST = handle(async (req: Request, ctx: { params: Promise<{ username: string }> }) => {
  assertSameOrigin(req);
  const v = requireViewer(req);
  limit(req, "follow", 40, 60_000, v);
  const { username } = await ctx.params;
  const b = await readBody(req, Body);
  const target = getCharacterByUsername(db(), username);
  if (!target || target.id === v.charId) return json({ error: "Not found" }, { status: 404 });
  if (b.follow) follow(db(), v.charId, target.id);
  else unfollow(db(), v.charId, target.id);
  return json({ following: b.follow });
});
