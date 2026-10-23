import { db, handle, json } from "@/server/http";
import { networkGraph } from "@/server/queries/world";

export const dynamic = "force-dynamic";
export const GET = handle(async (_req: Request) => json(networkGraph(db())));
