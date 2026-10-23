import { db, handle, json, requireViewer } from "@/server/http";
import { getConversation } from "@/server/queries/messages";

export const dynamic = "force-dynamic";
export const GET = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const v = requireViewer(req);
  const { id } = await ctx.params;
  const c = getConversation(db(), id, v.charId); // returns null unless the viewer is a participant
  return c ? json(c) : json({ error: "Not found" }, { status: 404 });
});
