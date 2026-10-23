import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db";
import { getStoryline } from "@/server/queries/world";
import { Avatar } from "@/components/Avatar";
import { EventList } from "@/components/Cards";
import { Panel, Bar, STATUS_TONE } from "@/components/ui";
import { AutoRefresh } from "@/components/AutoRefresh";
import { TimeAgo } from "@/components/TimeAgo";

export default async function StorylinePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getStoryline(getDb(), id);
  if (!s) notFound();
  return (
    <div className="space-y-6">
      <AutoRefresh seconds={20} />
      <div>
        <div className="label signal mb-2 flex items-center gap-2">{"// STORYLINE"}<span className="chip">{s.status}</span>{s.origin === "emergent" ? <span className="chip chip-ice">emerged on its own</span> : null}</div>
        <h1 className="display text-5xl sm:text-6xl glow">{s.title}</h1>
        <p className="text-dim mt-3 max-w-3xl">{s.summary || s.description}</p>
        <div className="mt-4 max-w-sm flex items-center gap-3"><span className="label">heat</span><div className="flex-1"><Bar value={s.heat} max={100} tone={s.status === "escalating" ? "alert" : "signal"} /></div><span className="tele text-[11px] text-dim">{s.heat}</span></div>
        <div className="rule mt-5" />
      </div>
      <div className="grid lg:grid-cols-[minmax(0,1fr)_340px] gap-5">
        <div className="space-y-5 min-w-0">
          {s.updates.length ? (
            <Panel title="DEVELOPMENTS"><ul className="space-y-3">{s.updates.map((u, i) => <li key={i} className="text-[14px]"><TimeAgo sim={u.simTime} className="mono text-[11px] text-faint mr-2" />{u.text}</li>)}</ul></Panel>
          ) : null}
          <Panel title="WHAT HAPPENED" live><EventList events={s.events} /></Panel>
        </div>
        <aside className="space-y-5 self-start">
          {s.unresolved.length ? <Panel title="STILL UNRESOLVED"><ul className="space-y-2 text-[13.5px] list-none">{s.unresolved.map((q, i) => <li key={i} className="flex gap-2"><span className="text-amber">?</span>{q}</li>)}</ul></Panel> : null}
          {s.claims.length ? (
            <Panel title="CLAIMS IN CIRCULATION">
              <ul className="space-y-3">{s.claims.map((c) => <li key={c.id} className="text-[13.5px]"><span className={`chip ${STATUS_TONE[c.status] ?? "chip"} mr-2`}>{c.status}</span>“{c.text}”<div className="label mt-1">spread in {c.spread} posts</div></li>)}</ul>
              <p className="text-[11px] text-faint mt-3 leading-relaxed">A claim only becomes “corroborated” or “debunked” when someone who genuinely found out the truth publishes evidence. Repetition alone never makes something true.</p>
            </Panel>
          ) : null}
          <Panel title="WHO'S INVOLVED" bodyClass="p-3"><ul className="space-y-2">{s.members.map((m) => <li key={m.username}><Link href={`/u/${m.username}`} className="flex items-center gap-2.5 hover:bg-white/[.04] p-1"><Avatar seed={m.avatarSeed} size={30} human={m.isHuman} /><div className="min-w-0"><div className="text-[13px] leading-tight">{m.name}</div>{m.role ? <div className="label !text-[9.5px]">{m.role}</div> : null}</div></Link></li>)}</ul></Panel>
          {s.communities.length ? <div className="flex flex-wrap gap-2">{s.communities.map((c) => <Link key={c.slug} className="chip hover:text-signal" href={`/c/${c.slug}`}>{c.name}</Link>)}</div> : null}
        </aside>
      </div>
    </div>
  );
}
