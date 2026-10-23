import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db";
import { currentViewer } from "@/server/session";
import { getEventDetail } from "@/server/queries/world";
import { EventRow } from "@/components/Cards";
import { PostCard } from "@/components/PostCard";
import { Panel } from "@/components/ui";
import { formatSim } from "@/lib/time";

export const metadata = { title: "Event" };
export default async function EventPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const v = await currentViewer();
  const d = getEventDetail(getDb(), id, v?.charId);
  if (!d) notFound();
  const { event: e, causes, effects, post } = d;
  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <div className="label signal mb-2">{`// ${e.kind.replace(/_/g, " ").toUpperCase()} · ${formatSim(e.simTime)}`}</div>
        <h1 className="display text-4xl sm:text-5xl leading-[1.05]">{e.summary}</h1>
        <div className="mt-3 flex flex-wrap gap-2">
          {e.storyline ? <Link className="chip chip-ice" href={`/storylines/${e.storyline.id}`}>{e.storyline.title}</Link> : null}
          {e.community ? <Link className="chip" href={`/c/${e.community.slug}`}>{e.community.name}</Link> : null}
          {e.actor ? <Link className="chip" href={`/u/${e.actor.username}`}>@{e.actor.username}</Link> : null}
          <span className="chip">significance {e.significance}/10</span>
        </div>
      </div>
      {post ? <PostCard post={post} signedIn={!!v} canReply={false} /> : null}
      <Panel title={causes.length ? "WHAT LED TO THIS" : "ROOT CAUSE"} live>
        {causes.length ? <div className="space-y-4 border-l border-line ml-[3px]">{causes.map((c) => <EventRow key={c.id} e={c} />)}</div> : <p className="text-dim text-[14px]">Nothing earlier in the record caused this. It started here.</p>}
      </Panel>
      <Panel title="WHAT IT LED TO">
        {effects.length ? <div className="space-y-4 border-l border-line ml-[3px]">{effects.map((c) => <EventRow key={c.id} e={c} />)}</div> : <p className="text-dim text-[14px]">No later events trace back to this yet.</p>}
      </Panel>
      <p className="text-[11px] text-faint mono">Private events (such as direct messages) are part of the causal graph internally but are never shown here.</p>
    </div>
  );
}
