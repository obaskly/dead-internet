import { assertSameOrigin, db, handle, json, requireViewer } from "@/server/http";
import { notificationsFor } from "@/server/queries/messages";

export const dynamic = "force-dynamic";
export const GET = handle(async (req: Request) => json({ notifications: notificationsFor(db(), requireViewer(req).charId) }));
export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  const v = requireViewer(req);
  db().prepare(`UPDATE notifications SET seen = 1 WHERE char_id = ? AND kind <> 'dm'`).run(v.charId);
  return json({ ok: true });
});
