import { db, handle, json, viewerOf } from "@/server/http";
import { listCommunities } from "@/server/queries/social";

export const dynamic = "force-dynamic";
export const GET = handle(async (req: Request) => json({ communities: listCommunities(db(), viewerOf(req)?.charId) }));
