import { db, handle, json } from "@/server/http";
import { trendList } from "@/server/queries/social";

export const dynamic = "force-dynamic";
export const GET = handle(async (_req: Request) => json({ trends: trendList(db(), 12) }));
