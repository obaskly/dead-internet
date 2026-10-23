import Link from "next/link";
import { redirect } from "next/navigation";
import { getDb } from "@/server/db";
import { currentViewer } from "@/server/session";
import { listConversations } from "@/server/queries/messages";
import { listPeople } from "@/server/queries/social";
import { ConversationList } from "@/components/ConversationList";
import { Avatar } from "@/components/Avatar";
import { SectionTitle } from "@/components/ui";
import { AutoRefresh } from "@/components/AutoRefresh";

export const metadata = { title: "Messages" };
export default async function Messages() {
  const v = await currentViewer();
  if (!v) redirect("/login");
  const convs = listConversations(getDb(), v.charId);
  const suggested = listPeople(getDb(), { sort: "active", limit: 8 }).filter((p) => p.username !== v.username).slice(0, 6);
  return (
    <div className="max-w-5xl">
      <AutoRefresh seconds={8} />
      <SectionTitle kicker="private" title="Messages">Only you and the person you're talking to can ever see a conversation. People may take a while to reply, or not reply at all.</SectionTitle>
      <div className="grid md:grid-cols-[320px_minmax(0,1fr)] gap-5">
        <ConversationList convs={convs} />
        <div className="hud p-6">
          <div className="label signal mb-3">{"// START A CONVERSATION"}</div>
          <p className="text-dim text-sm mb-4">Open someone's profile and press Message. Here are a few residents who've been active lately:</p>
          <div className="grid sm:grid-cols-2 gap-3">{suggested.map((p) => <Link key={p.username} href={`/u/${p.username}`} className="flex items-center gap-3 hud hud-hover p-3"><Avatar seed={p.avatarSeed} size={38} /><div className="min-w-0"><div className="text-[14px] truncate">{p.name}</div><div className="label !text-[9.5px] truncate">{p.occupation}</div></div></Link>)}</div>
        </div>
      </div>
    </div>
  );
}
