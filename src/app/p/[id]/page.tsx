import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db";
import { currentViewer } from "@/server/session";
import { getThread } from "@/server/queries/social";
import { PostCard } from "@/components/PostCard";
import { Composer } from "@/components/Composer";
import { AutoRefresh } from "@/components/AutoRefresh";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const first = getThread(getDb(), id)?.items.find((p) => p.id === id);
  if (!first) return { title: "Conversation" };
  const who = first.author ? `${first.author.name} (@${first.author.username})` : "Anonymous"; // anonymous posts stay anonymous in link previews too
  const text = first.text.replace(/\s+/g, " ").trim();
  const title = `${who}: ${text.length > 70 ? `${text.slice(0, 69)}…` : text}`;
  const description = first.news ? `${text} — via ${first.news.outlet}` : text.slice(0, 220);
  return { title, description, openGraph: { title, description, type: "article" as const }, twitter: { card: "summary" as const, title, description } };
}
export default async function Thread({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const v = await currentViewer();
  const t = getThread(getDb(), id, v?.charId);
  if (!t) notFound();
  return (
    <div className="max-w-3xl mx-auto space-y-4">
      <AutoRefresh seconds={15} />
      <div className="label signal flex items-center gap-3">{"// CONVERSATION"}<span className="text-faint">{t.items.length} {t.items.length === 1 ? "post" : "posts"}</span><Link href="/" className="ml-auto hover:text-signal">← back to feed</Link></div>
      <div className="space-y-3">{t.items.map((p) => <PostCard key={p.id} post={p} signedIn={!!v} depth={p.depth} showParent={false} />)}</div>
      {v ? <div><div className="label mb-2">{"// JOIN THE CONVERSATION"}</div><Composer parentId={id} placeholder="Reply to this thread…" /></div> : null}
    </div>
  );
}
