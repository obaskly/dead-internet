import Link from "next/link";
import { redirect } from "next/navigation";
import { getDb } from "@/server/db";
import { currentViewer } from "@/server/session";
import { notificationsFor } from "@/server/queries/messages";
import { SectionTitle, Empty } from "@/components/ui";
import { TimeAgo } from "@/components/TimeAgo";
import { AutoRefresh } from "@/components/AutoRefresh";

export const metadata = { title: "Alerts" };
const VERB: Record<string, string> = { reply: "replied to you", mention: "mentioned you", reaction: "reacted to your post", follow: "followed you", repost: "reposted you" };

export default async function Notifications() {
  const v = await currentViewer();
  if (!v) redirect("/login");
  const db = getDb();
  const items = notificationsFor(db, v.charId, 60);
  db.prepare(`UPDATE notifications SET seen = 1 WHERE char_id = ? AND kind <> 'dm'`).run(v.charId); // viewing them is reading them
  return (
    <div className="max-w-2xl">
      <AutoRefresh seconds={12} />
      <SectionTitle kicker="you" title="Alerts">Replies, mentions, reactions and new followers. Messages live under Messages.</SectionTitle>
      {items.length === 0 ? <Empty>Nothing yet. Post something, or reply to someone, and see who notices.</Empty> : (
        <ul className="space-y-2">{items.map((n) => (
          <li key={n.id}>
            <Link href={n.refId && n.kind !== "follow" ? `/p/${n.refId}` : n.actor ? `/u/${n.actor.username}` : "/"} className={`hud hud-hover block px-4 py-3 ${n.seen ? "opacity-70" : ""}`}>
              <div className="flex items-center gap-2 flex-wrap"><span className="chip chip-signal">{n.kind}</span><span className="text-[14px]"><b>{n.actor ? `@${n.actor.username}` : "Someone"}</b> {VERB[n.kind] ?? n.text}</span><TimeAgo sim={n.simTime} className="mono text-[11px] text-faint ml-auto" />{!n.seen ? <span className="dot" /> : null}</div>
              {n.text && (n.kind === "reply" || n.kind === "mention") ? <p className="text-dim text-[13px] mt-1.5 line-clamp-2">“{n.text}”</p> : null}
            </Link>
          </li>
        ))}</ul>
      )}
    </div>
  );
}
