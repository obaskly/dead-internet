import Link from "next/link";
import { getDb } from "@/server/db";
import { currentViewer } from "@/server/session";
import { getFeed, listCommunities, listPeople, trendList } from "@/server/queries/social";
import { Feed } from "@/components/Feed";
import { Composer } from "@/components/Composer";
import { LiveLine } from "@/components/Live";
import { TrendList } from "@/components/Cards";
import { Avatar } from "@/components/Avatar";

export default async function Home() {
  const db = getDb();
  const viewer = await currentViewer();
  const posts = getFeed(db, { limit: 30, viewerId: viewer?.charId });
  const comms = listCommunities(db, viewer?.charId);
  const trends = trendList(db, 5);
  const wild = listPeople(db, { wild: true, sort: "active", limit: 400 }).slice(0, 4);
  return (
    <div className="grid lg:grid-cols-[minmax(0,1fr)_290px] gap-10 max-w-[1040px] mx-auto">
      <section className="min-w-0" aria-label="Feed">
        <div className="mb-4"><LiveLine /></div>
        <Composer communities={comms.filter((c) => !c.anonymous).map((c) => ({ slug: c.slug, name: c.name }))} />
        <Feed initial={posts} />
      </section>

      <aside className="hidden lg:block self-start sticky top-[84px] space-y-7">
        {trends.length ? (
          <div>
            <div className="flex items-baseline justify-between mb-2"><h2 className="text-[13px] font-semibold text-ink">Trending</h2><Link href="/trends" className="text-[12px] text-dim hover:text-signal">all</Link></div>
            <TrendList trends={trends} />
          </div>
        ) : null}
        {wild.length ? (
          <div>
            <div className="flex items-baseline justify-between mb-2"><h2 className="text-[13px] font-semibold text-ink">Worth watching</h2><Link href="/people?wild=1" className="text-[12px] text-dim hover:text-signal">more</Link></div>
            <ul className="space-y-3">
              {wild.map((p) => (
                <li key={p.username}>
                  <Link href={`/u/${p.username}`} className="flex gap-3 group">
                    <Avatar seed={p.avatarSeed} size={36} title={p.name} />
                    <div className="min-w-0">
                      <div className="text-[13.5px] leading-tight group-hover:text-signal truncate">{p.name} <span className="mono text-[11px] text-faint">@{p.username}</span></div>
                      <div className="text-[12px] text-dim leading-snug mt-0.5 line-clamp-2">{p.wild?.headline}</div>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <p className="text-[12px] text-faint leading-relaxed">New here? <Link href="/about" className="text-dim hover:text-signal underline underline-offset-2">How this place works</Link>.</p>
      </aside>
    </div>
  );
}
