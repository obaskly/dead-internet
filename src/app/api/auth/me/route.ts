import { db, handle, json, viewerOf } from "@/server/http";
import { unreadTotal } from "@/server/queries/messages";

export const dynamic = "force-dynamic";
export const GET = handle(async (req: Request) => {
  const v = viewerOf(req);
  return json({ viewer: v, unreadMessages: v ? unreadTotal(db(), v.charId) : 0 });
});
