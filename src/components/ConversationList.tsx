import Link from "next/link";
import type { ConversationSummary } from "@/server/queries/messages";
import { Avatar } from "./Avatar";

export function ConversationList({ convs, active }: { convs: ConversationSummary[]; active?: string }) {
  return (
    <nav className="hud self-start" aria-label="Conversations">
      <div className="hud-head"><span className="label">{"// CONVERSATIONS"}</span></div>
      {convs.length === 0 ? <p className="p-4 text-dim text-sm">No conversations yet.</p> : null}
      <ul>
        {convs.map((c) => (
          <li key={c.id}>
            <Link href={`/messages/${c.id}`} className={`flex items-center gap-3 px-3.5 py-3 border-b border-line/60 hover:bg-white/[.04] ${active === c.id ? "bg-signal/[.06]" : ""}`} aria-current={active === c.id ? "page" : undefined}>
              <Avatar seed={c.other.avatarSeed} size={36} human={c.other.isHuman} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2"><span className="text-[14px] font-medium truncate">{c.other.name}</span>{c.unread ? <span className="tele ml-auto bg-signal text-void px-1.5 text-[10px]">{c.unread}</span> : null}</div>
                <div className="text-[12.5px] text-dim truncate">{c.typing ? <span className="signal">typing…</span> : <>{c.lastFromMe ? "you: " : ""}{c.lastText}</>}</div>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
