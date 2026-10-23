import { db, handle, json, num, viewerOf } from "@/server/http";
import { getFeed } from "@/server/queries/social";

export const dynamic = "force-dynamic";
export const GET = handle(async (req: Request) => {
  const u = new URL(req.url).searchParams;
  const mode = u.get("mode");
  const v = viewerOf(req);
  const posts = getFeed(db(), {
    community: u.get("community") ?? undefined, topic: u.get("topic") ?? undefined, authorUsername: u.get("author") ?? undefined,
    before: num(u.get("before")), after: num(u.get("after")), limit: num(u.get("limit"), 30),
    mode: mode === "threads" || mode === "following" ? mode : "latest", viewerId: v?.charId,
  });
  return json({ posts });
});
