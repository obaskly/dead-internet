import { db, handle, json } from "@/server/http";
import { listStorylines } from "@/server/queries/world";

export const dynamic = "force-dynamic";
export const GET = handle(async (_req: Request) => json({ storylines: listStorylines(db(), { includeResolved: true }) }));
