import { z } from "zod";
import { assertSameOrigin, db, handle, json, limit, readBody, requireViewer } from "@/server/http";
import { listConversations } from "@/server/queries/messages";
import { getCharacterByUsername } from "@/server/world/characters";
import { sendMessage } from "@/server/world/social";

export const dynamic = "force-dynamic";
export const GET = handle(async (req: Request) => json({ conversations: listConversations(db(), requireViewer(req).charId) }));

const Body = z.object({ to: z.string().min(1).max(40), text: z.string().min(1).max(700, "Messages are limited to 700 characters.") });
export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  const v = requireViewer(req);
  limit(req, "dm", 20, 60_000, v);
  const b = await readBody(req, Body);
  const to = getCharacterByUsername(db(), b.to);
  if (!to || to.id === v.charId) return json({ error: "No such person." }, { status: 404 });
  const r = sendMessage(db(), { fromId: v.charId, toId: to.id, text: b.text, delayMs: 0 });
  return json({ conversationId: r.conversationId, messageId: r.messageId }, { status: 201 });
});
