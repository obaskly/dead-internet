import { db, handle, json, requireOperatorWrite } from "@/server/http";
import { setFlag } from "@/server/settings";

/** Ask the worker to forget auth failures / cooldowns and try its keys again. */
export const POST = handle(async (req: Request) => {
  requireOperatorWrite(req);
  setFlag(db(), "keys.recheck", "1");
  return json({ requested: true });
});
