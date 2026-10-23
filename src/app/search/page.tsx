import Link from "next/link";
import { getDb } from "@/server/db";
import { currentViewer } from "@/server/session";
import { search } from "@/server/queries/social";
import { PersonCardView, CommunityCardView } from "@/components/Cards";
import { PostCard } from "@/components/PostCard";
import { SectionTitle, Empty } from "@/components/ui";
import { TimeAgo } from "@/components/TimeAgo";

export const metadata = { title: "Search" };
export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q = "" } = await searchParams;
  const v = await currentViewer();
  const r = search(getDb(), q, v?.charId);
  const total = r.people.length + r.posts.length + r.communities.length + r.topics.length + r.events.length;
  return (
    <div className="space-y-8">
      <SectionTitle kicker="search" title={q ? `“${q}”` : "Search"}>People, posts, communities, topics and moments from the world's history.</SectionTitle>
      {!q ? <Empty>Type something in the search box above (press <kbd className="mono border border-line px-1">/</kbd> to jump there).</Empty> : null}
      {q && !total ? <Empty>Nothing matches “{q}”.</Empty> : null}
      {r.people.length ? <section><div className="label signal mb-3">{"// PEOPLE"}</div><div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">{r.people.map((p) => <PersonCardView key={p.username} p={p} />)}</div></section> : null}
      {r.communities.length ? <section><div className="label signal mb-3">{"// COMMUNITIES"}</div><div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">{r.communities.map((c) => <CommunityCardView key={c.slug} c={c} />)}</div></section> : null}
      {r.topics.length ? <section><div className="label signal mb-3">{"// TOPICS"}</div><div className="flex flex-wrap gap-2">{r.topics.map((t) => <Link key={t.topic} href={`/t/${t.topic}`} className="chip chip-signal">#{t.topic} · {t.n}</Link>)}</div></section> : null}
      {r.posts.length ? <section className="max-w-3xl"><div className="label signal mb-3">{"// POSTS"}</div><div className="space-y-3">{r.posts.map((p) => <PostCard key={p.id} post={p} signedIn={!!v} />)}</div></section> : null}
      {r.events.length ? <section className="max-w-3xl"><div className="label signal mb-3">{"// HISTORY"}</div><ul className="space-y-2">{r.events.map((e) => <li key={e.id}><Link href={`/e/${e.id}`} className="hud hud-hover block px-3.5 py-2.5 text-[14px]"><span className="label mr-2">{e.kind.replace(/_/g, " ")}</span><TimeAgo sim={e.simTime} className="mono text-[11px] text-faint mr-2" />{e.summary}</Link></li>)}</ul></section> : null}
    </div>
  );
}
