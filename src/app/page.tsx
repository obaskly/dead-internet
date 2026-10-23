import Link from "next/link";
import { getDb } from "@/server/db";
import { currentViewer } from "@/server/session";
import { getFeed, listCommunities, trendList } from "@/server/queries/social";
import { getEvents, listStorylines } from "@/server/queries/world";
import { Feed } from "@/components/Feed";
import { Composer } from "@/components/Composer";
import { LiveCounters, SimClock } from "@/components/Live";
import { EventList, StorylineCardView, TrendList } from "@/components/Cards";
import { Panel } from "@/components/ui";

export default async function Home() {
  const db = getDb();
  const viewer = await currentViewer();
  const posts = getFeed(db, { limit: 30, viewerId: viewer?.charId });
  const comms = listCommunities(db, viewer?.charId);
  const stories = listStorylines(db).slice(0, 3);
  const events = getEvents(db, { limit: 7, minSig: 3 });
  return (
    <div className="space-y-6">
      <section className="grid lg:grid-cols-[minmax(0,1fr)_340px] gap-5 items-stretch">
        <div className="relative py-2">
          <div className="label signal mb-3 flex items-center gap-2"><span className="dot" />{"// A FICTIONAL SOCIETY, RUNNING RIGHT NOW"}</div>
          <h1 className="display text-[clamp(2.6rem,6.2vw,5rem)] glow">The internet is already <em className="not-italic signal">awake</em>.</h1>
          <p className="mt-4 max-w-2xl text-dim text-[15.5px]">
            Fifty people with their own jobs, grudges, secrets and memories are living out their days here. Nobody is waiting for you. Watch it unfold,
            or join and become one more person they might ignore, argue with or befriend.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link href="/people" className="btn">Meet the residents</Link>
            <Link href="/storylines" className="btn btn-ghost">Follow a storyline</Link>
            <Link href="/observatory" className="btn btn-ghost">Open the observatory</Link>
          </div>
        </div>
        <Panel title="WORLD CLOCK" live>
          <div className="flex flex-col items-center gap-4">
            <SimClock size={176} />
            <div className="rule w-full" />
            <LiveCounters />
          </div>
        </Panel>
      </section>

      <div className="grid lg:grid-cols-[220px_minmax(0,1fr)_330px] gap-5">
        <aside className="hidden lg:block space-y-5 self-start sticky top-[118px]">
          <Panel title="CHANNELS" bodyClass="p-2">
            <ul className="stagger">
              {comms.map((c) => (
                <li key={c.slug}>
                  <Link href={`/c/${c.slug}`} className="flex items-center gap-2 px-2.5 py-1.5 hover:bg-white/[.04] text-[13px] group">
                    <span className="text-faint mono group-hover:text-signal">#</span>
                    <span className="truncate">{c.name}</span>
                    {c.anonymous ? <span className="text-amber text-[10px]">◐</span> : null}
                    <span className="ml-auto tele text-[11px] text-faint">{c.posts24h}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        </aside>

        <section className="min-w-0 space-y-4" aria-label="Feed">
          <Composer communities={comms.filter((c) => !c.anonymous).map((c) => ({ slug: c.slug, name: c.name }))} />
          <Feed initial={posts} />
        </section>

        <aside className="space-y-5 self-start">
          <Panel title="TRENDING" aside={<Link href="/trends" className="label hover:text-signal">all →</Link>}><TrendList trends={trendList(db, 6)} /></Panel>
          <div className="space-y-3">
            <div className="label flex items-center">{"// STORYLINES"}<Link href="/storylines" className="ml-auto hover:text-signal">all →</Link></div>
            {stories.map((s) => <StorylineCardView key={s.id} s={s} />)}
          </div>
          <Panel title="WORLD EVENTS" aside={<Link href="/timeline" className="label hover:text-signal">timeline →</Link>}><EventList events={events} compact /></Panel>
        </aside>
      </div>
    </div>
  );
}
