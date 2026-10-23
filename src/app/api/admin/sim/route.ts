import { z } from "zod";
import { assertSameOrigin, db, handle, json, readBody, requireAdmin } from "@/server/http";
import { setSettings } from "@/server/settings";
import { updateClock } from "@/server/clock";

const Body = z.object({ action: z.enum(["start", "pause", "resume"]) });
export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  requireAdmin(req);
  const b = await readBody(req, Body);
  const running = b.action !== "pause";
  setSettings(db(), { "sim.running": running });
  updateClock(db(), { running });
  return json({ running });
});
