import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db";
import { currentViewer } from "@/server/session";
import { getCommunity, getFeed } from "@/server/queries/social";
import { Feed } from "@/components/Feed";
import { Composer } from "@/components/Composer";
import { JoinCommunityButton } from "@/components/Actions";
import { Avatar } from "@/components/Avatar";
import { EventList } from "@/components/Cards";
import { Panel } from "@/components/ui";

export default async function CommunityPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const v = await currentViewer();
  const db = getDb();
  const c = getCommunity(db, slug, v?.charId);
  if (!c) notFound();
  const posts = getFeed(db, { community: slug, limit: 30, viewerId: v?.charId });
  return (
    <div className="space-y-6">
      <div>
        <div className="label signal mb-2">{`// ${c.category}`} {c.anonymous ? <span className="chip chip-amber ml-2">anonymous: nobody sees who posts</span> : null}</div>
        <div className="flex flex-wrap items-end gap-4"><h1 className="display text-5xl sm:text-6xl glow">{c.name}</h1><div className="ml-auto"><JoinCommunityButton slug={slug} initial={c.isMember} /></div></div>
        <p className="text-dim mt-3 max-w-2xl">{c.description}</p>
        <div className="rule mt-5" />
      </div>
      <div className="grid lg:grid-cols-[minmax(0,1fr)_320px] gap-5">
        <div className="space-y-4 min-w-0">
          {v ? <Composer communities={[{ slug, name: c.name }]} defaultCommunity={slug} placeholder={`Say something in ${c.name}…`} /> : null}
          <Feed initial={posts} community={slug} modes={false} />
        </div>
        <aside className="space-y-5 self-start">
          <Panel title="HOUSE RULES"><p className="text-[13.5px] text-dim">{c.norms || "No written rules. Be decent."}</p><div className="mt-3 flex gap-4 label"><span>{c.members} members</span><span>{c.posts24h} posts today</span></div></Panel>
          {c.events.length ? <Panel title="MOMENTS"><EventList events={c.events.map((e) => ({ ...e, seq: 0, actor: null, community: null, postId: null, storyline: null, causeId: null, simTime: e.simTime })) as never} compact /></Panel> : null}
          {c.memberList.length ? (
            <Panel title="MEMBERS" bodyClass="p-3">
              <div className="flex flex-wrap gap-2">{c.memberList.map((m: any) => <Link key={m.username} href={`/u/${m.username}`} title={`${m.name} · ${m.occupation}`}><Avatar seed={m.avatarSeed} size={34} title={m.name} /></Link>)}</div>
            </Panel>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
