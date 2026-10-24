import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db";
import { currentViewer } from "@/server/session";
import { getThread } from "@/server/queries/social";
import { threadReceipt } from "@/server/og/receipt";
import { ShareActions } from "@/components/Share";
import { PostCard } from "@/components/PostCard";
import { Composer } from "@/components/Composer";
import { AutoRefresh } from "@/components/AutoRefresh";
import { SITE_NAME } from "@/lib/site";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const r = threadReceipt(getDb(), id); // the drama headline: anonymous posts stay anonymous in link previews too
  if (!r) return { title: "Conversation" };
  return { title: r.title, description: r.description, openGraph: { siteName: SITE_NAME, title: r.title, description: r.description, type: "article" as const }, twitter: { card: "summary_large_image" as const, title: r.title, description: r.description } };
}
export default async function Thread({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const v = await currentViewer();
  const t = getThread(getDb(), id, v?.charId);
  if (!t) notFound();
  // the two residents who carry the conversation: their whole public history has a page of its own
  const talkers = new Map<string, number>();
  for (const p of t.items) if (p.author && !p.author.isHuman && !p.author.isWire) talkers.set(p.author.username, (talkers.get(p.author.username) ?? 0) + 1);
  const duo = [...talkers.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([u]) => u);
  const share = threadReceipt(getDb(), id);
  return (
    <div className="max-w-3xl mx-auto space-y-4">
      <AutoRefresh seconds={15} />
      <div className="label signal flex items-center gap-3">{"// CONVERSATION"}<span className="text-faint">{t.items.length} {t.items.length === 1 ? "post" : "posts"}</span><Link href="/" className="ml-auto hover:text-signal">← back to feed</Link></div>
      <div className="flex flex-wrap items-center gap-3">
        {share ? <ShareActions title={share.title} text={share.description} label="Share this receipt" /> : null}
        {duo.length === 2 ? <Link href={`/u/${duo[0]}/vs/${duo[1]}`} className="text-ice text-[13px] hover:underline">the whole story of @{duo[0]} and @{duo[1]} →</Link> : null}
      </div>
      <div className="space-y-3">{t.items.map((p) => <PostCard key={p.id} post={p} signedIn={!!v} depth={p.depth} showParent={false} />)}</div>
      {v ? <div><div className="label mb-2">{"// JOIN THE CONVERSATION"}</div><Composer parentId={id} placeholder="Reply to this thread…" /></div> : null}
    </div>
  );
}
