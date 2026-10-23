import { z } from "zod";
import { assertSameOrigin, db, handle, json, limit, readBody, requireViewer } from "@/server/http";
import { createPost, nudgeCommunityMembers, joinCommunity } from "@/server/world/social";
import { getPost } from "@/server/queries/social";
import { challengeSpotter, nudgeSpotter } from "@/server/world/spotter";
import { STATIC } from "@/server/config";
import { simNow } from "@/server/clock";

const Body = z.object({
  text: z.string().max(STATIC.maxPostChars, `Posts are limited to ${STATIC.maxPostChars} characters.`).default(""),
  community: z.string().max(60).optional(),
  parentId: z.string().max(40).optional(),
  repostOf: z.string().max(40).optional(),
  topics: z.array(z.string().max(32)).max(5).optional(),
});

export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  const v = requireViewer(req);
  limit(req, "post", 12, 60_000, v);
  const b = await readBody(req, Body);
  const d = db();
  let communityId: string | null = null;
  if (b.community && !b.parentId && !b.repostOf) {
    const c = d.prepare(`SELECT id FROM communities WHERE slug = ?`).get(b.community) as { id: string } | undefined;
    if (!c) return json({ error: "Unknown community." }, { status: 404 });
    communityId = c.id;
    joinCommunity(d, v.charId, c.id, simNow(d)); // posting somewhere means you're part of it
  }
  const r = createPost(d, { authorId: v.charId, text: b.text, communityId, parentId: b.parentId ?? null, repostOfId: b.repostOf ?? null, topics: b.topics, source: "user" });
  if (!b.parentId && !b.repostOf) {
    nudgeCommunityMembers(d, r.postId, communityId, v.charId);
    nudgeSpotter(d, v.charId, r.postId);
  }
  challengeSpotter(d, v.charId, r.postId, b.text); // tagging him (in a post or a reply) is putting your case to him
  return json({ post: getPost(d, r.postId, v.charId) }, { status: 201 });
});
