import { db, handle, json, num } from "@/server/http";
import { getEvents } from "@/server/queries/world";

export const dynamic = "force-dynamic";
export const GET = handle(async (req: Request) => {
  const u = new URL(req.url).searchParams;
  return json({ events: getEvents(db(), { limit: num(u.get("limit"), 40), before: num(u.get("before")), after: num(u.get("after")), minSig: num(u.get("minSig")), storylineId: u.get("storyline") ?? undefined, community: u.get("community") ?? undefined }) });
});
