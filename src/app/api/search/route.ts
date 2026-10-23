import { db, handle, json, limit, viewerOf } from "@/server/http";
import { search } from "@/server/queries/social";

export const dynamic = "force-dynamic";
export const GET = handle(async (req: Request) => {
  limit(req, "search", 40, 60_000);
  const q = new URL(req.url).searchParams.get("q") ?? "";
  return json(search(db(), q, viewerOf(req)?.charId));
});
