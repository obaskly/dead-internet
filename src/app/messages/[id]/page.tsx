import { notFound, redirect } from "next/navigation";
import { getDb } from "@/server/db";
import { currentViewer } from "@/server/session";
import { getConversation, listConversations } from "@/server/queries/messages";
import { Thread } from "@/components/Thread";
import { ConversationList } from "@/components/ConversationList";

export const metadata = { title: "Messages" };
export default async function Conversation({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const v = await currentViewer();
  if (!v) redirect("/login");
  const db = getDb();
  const c = getConversation(db, id, v.charId);
  if (!c) notFound(); // also what anyone else gets: you cannot even tell the conversation exists
  return (
    <div className="max-w-5xl grid md:grid-cols-[320px_minmax(0,1fr)] gap-5">
      <div className="hidden md:block"><ConversationList convs={listConversations(db, v.charId)} active={id} /></div>
      <Thread initial={c} />
    </div>
  );
}
