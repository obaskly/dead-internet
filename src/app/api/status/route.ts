import { db, handle, json } from "@/server/http";
import { getPublicStatus } from "@/server/queries/world";

export const dynamic = "force-dynamic";
// Public: the whitelist only. The full status (keys, spend, models, limits...) is /api/admin/overview, behind the operator login.
export const GET = handle(async (_req: Request) => json(getPublicStatus(db())));
