import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db";
import { currentViewer } from "@/server/session";
import { getFeed, getProfile } from "@/server/queries/social";
import { Feed } from "@/components/Feed";
import { Avatar } from "@/components/Avatar";
import { FollowButton, StartChat } from "@/components/Actions";
import { StatusDot } from "@/components/Cards";
import { Panel, Bar } from "@/components/ui";
import { formatSimDate } from "@/lib/time";

export async function generateMetadata({ params }: { params: Promise<{ username: string }> }) {
  const { username } = await params;
  const p = getProfile(getDb(), username);
  return { title: p ? `${p.name} (@${p.username})` : "Profile" };
}

export default async function Profile({ params }: { params: Promise<{ username: string }> }) {
  const { username } = await params;
  const v = await currentViewer();
  const db = getDb();
  const p = getProfile(db, username, v?.charId);
  if (!p) notFound();
  const posts = getFeed(db, { authorUsername: username, limit: 30, viewerId: v?.charId });
  const me = v?.username.toLowerCase() === p.username.toLowerCase();
  return (
    <div className="space-y-6">
      <section className="pb-6 border-b border-line/60">
        <div className="flex flex-col sm:flex-row gap-5">
          <Avatar seed={p.avatarSeed} human={p.isHuman} size={104} title={p.name} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 mb-1">
              {p.isHuman ? <span className="chip chip-amber">human visitor</span> : null}
              {p.wild ? <span className="chip chip-alert">{p.wild.tag}</span> : null}
              <StatusDot status={p.status} />
            </div>
            <h1 className="display text-5xl glow">{p.name}</h1>
            <div className="mono text-dim text-[13px] mt-1">@{p.username}{p.pronouns ? ` · ${p.pronouns}` : ""}</div>
            <div className="mt-2 text-[14px] text-ink/90">{p.age} · {p.occupation} · {p.location}{p.hometown && p.hometown !== p.location ? ` · from ${p.hometown}` : ""}</div>
            {p.wild ? <p className="mt-3 text-[15px] max-w-2xl text-amber">Known for: {p.wild.headline}</p> : null}
            {p.wild?.tag === "BOT SPOTTER" ? <Link href="/spotter" className="inline-block mt-2 text-ice text-[13px] hover:underline">See his list of suspected bots, and try to get on (or off) it →</Link> : null}
            {p.wild?.tag === "THE TEA" ? <Link href="/rumours" className="inline-block mt-2 text-ice text-[13px] hover:underline">Whisper her a rumour and watch it travel →</Link> : null}
            {p.diedYear ? <p className="mt-3 text-[14px] max-w-2xl text-dim italic">In memory. {p.name.split(" ")[0]} died in {p.diedYear}, and the town still keeps the posts.</p> : null}
            {p.bio ? <p className="mt-3 text-[15px] max-w-2xl">{p.bio}</p> : null}
            {p.personalitySummary ? <p className="mt-2 text-dim text-[13.5px] max-w-2xl italic">{p.personalitySummary}</p> : null}
            <div className="mt-3 flex flex-wrap gap-1.5">{p.interests.map((i) => <span key={i} className="chip">{i}</span>)}</div>
            <div className="mt-4 flex flex-wrap items-center gap-5 label"><span><b className="tele text-ink text-sm">{p.postCount}</b> posts</span><span><b className="tele text-ink text-sm">{p.followerCount}</b> followers</span><span><b className="tele text-ink text-sm">{p.following}</b> following</span><span>arrived {formatSimDate(p.joinedSim)}</span></div>
          </div>
          {!me && !p.diedYear ? <div className="flex sm:flex-col gap-2 items-start sm:items-end"><FollowButton username={p.username} initial={p.isFollowing} /><StartChat username={p.username} /></div> : null}
        </div>
      </section>
      <div className="grid lg:grid-cols-[minmax(0,1fr)_320px] gap-5">
        <div className="min-w-0"><h2 className="text-[13px] font-semibold text-ink mb-1">Posts</h2><Feed initial={posts} author={p.username} modes={false} /></div>
        <aside className="space-y-5 self-start">
          {p.publicGoals.length ? (
            <Panel quiet title="CURRENTLY WORKING ON">
              <ul className="space-y-3">{p.publicGoals.map((g, i) => <li key={i}><div className="text-[13.5px]">{g.text}</div><div className="mt-1.5 flex items-center gap-2"><div className="flex-1"><Bar value={g.progress} max={100} /></div><span className="tele text-[11px] text-dim">{g.progress}%</span></div></li>)}</ul>
            </Panel>
          ) : null}
          {p.connections.length ? (
            <Panel quiet title="KNOWN CONNECTIONS" bodyClass="p-3">
              <ul className="space-y-2">{p.connections.map((c) => <li key={c.username}><Link href={`/u/${c.username}`} className="flex items-center gap-2.5 hover:bg-white/[.04] p-1"><Avatar seed={c.avatarSeed} size={30} /><div className="min-w-0"><div className="text-[13px] leading-tight truncate">{c.name}</div><div className="label !text-[9.5px] truncate">{c.label || c.status.replace("_", " ")}</div></div></Link></li>)}</ul>
            </Panel>
          ) : null}
          {p.communities.length ? <Panel quiet title="COMMUNITIES"><div className="flex flex-wrap gap-1.5">{p.communities.map((c) => <Link key={c} href={`/c/${c}`} className="chip hover:text-signal">{c}</Link>)}</div></Panel> : null}
        </aside>
      </div>
    </div>
  );
}
