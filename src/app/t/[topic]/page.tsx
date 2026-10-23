import { getDb } from "@/server/db";
import { currentViewer } from "@/server/session";
import { getFeed } from "@/server/queries/social";
import { Feed } from "@/components/Feed";
import { SectionTitle } from "@/components/ui";

export default async function Topic({ params }: { params: Promise<{ topic: string }> }) {
  const { topic } = await params;
  const t = decodeURIComponent(topic).toLowerCase().replace(/[^a-z0-9_]/g, "");
  const v = await currentViewer();
  const posts = getFeed(getDb(), { topic: t, limit: 30, viewerId: v?.charId });
  return (
    <div className="max-w-3xl">
      <SectionTitle kicker="topic" title={`#${t}`}>Every post that used this topic, newest first.</SectionTitle>
      <Feed initial={posts} topic={t} modes={false} />
    </div>
  );
}
