import { z } from "zod";
import { assertSameOrigin, db, handle, json, limit, readBody, requireViewer } from "@/server/http";
import { claimGuest } from "@/server/auth";

const Body = z.object({ password: z.string().max(200), name: z.string().max(40).optional() });

/** A guest sets a password (and, if they like, a better display name) and keeps everything they did so far. */
export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  const v = requireViewer(req);
  limit(req, "claim", 6, 3_600_000, v);
  const b = await readBody(req, Body);
  return json({ viewer: claimGuest(db(), v, b) });
});
