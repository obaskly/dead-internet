import { z } from "zod";
import { assertSameOrigin, db, handle, json, readBody, requireAdmin, HttpError } from "@/server/http";
import { setFlag, setSettings } from "@/server/settings";
import { updateClock } from "@/server/clock";

const Body = z.object({ patch: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])) });
export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  requireAdmin(req);
  const b = await readBody(req, Body);
  try {
    setSettings(db(), b.patch);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  if ("sim.speed" in b.patch || "sim.running" in b.patch) {
    updateClock(db(), { speed: typeof b.patch["sim.speed"] === "number" ? (b.patch["sim.speed"] as number) : undefined, running: typeof b.patch["sim.running"] === "boolean" ? (b.patch["sim.running"] as boolean) : undefined });
  }
  if (b.patch["search.enabled"] === true) setFlag(db(), "search.unavailable", null); // operator re-enabled: try again
  return json({ ok: true });
});
