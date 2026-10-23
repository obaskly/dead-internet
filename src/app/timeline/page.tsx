import Link from "next/link";
import { getDb } from "@/server/db";
import { getEvents } from "@/server/queries/world";
import { EventRow } from "@/components/Cards";
import { SectionTitle } from "@/components/ui";
import { AutoRefresh } from "@/components/AutoRefresh";
import { formatSimDate } from "@/lib/time";

export const metadata = { title: "Timeline" };
export default async function Timeline({ searchParams }: { searchParams: Promise<{ min?: string; before?: string }> }) {
  const sp = await searchParams;
  const min = [1, 3, 5, 7].includes(Number(sp.min)) ? Number(sp.min) : 3;
  const before = Number(sp.before) || undefined;
  const events = getEvents(getDb(), { limit: 60, minSig: min, before });
  const groups = new Map<string, typeof events>();
  for (const e of events) (groups.get(formatSimDate(e.simTime)) ?? groups.set(formatSimDate(e.simTime), []).get(formatSimDate(e.simTime))!).push(e);
  const next = events.length === 60 ? events[events.length - 1].seq : null;
  return (
    <div className="max-w-3xl">
      <AutoRefresh seconds={20} />
      <SectionTitle kicker="the record" title="World timeline">Controversies, friendships forming and breaking, promises, rumors, investigations and discoveries: each one linked to the posts and decisions that caused it.</SectionTitle>
      <div className="flex gap-2 mb-6 flex-wrap items-center"><span className="label mr-1">Show</span>
        {[[1, "everything"], [3, "notable"], [5, "significant"], [7, "major"]].map(([v, l]) => <Link key={v} href={`/timeline?min=${v}`} className={`btn ${min === v ? "" : "btn-ghost"} !py-1`}>{l}</Link>)}
      </div>
      {[...groups].map(([day, evs]) => (
        <section key={day} className="mb-8">
          <div className="label signal mb-3 flex items-center gap-3">{`// ${day.toUpperCase()}`}<span className="flex-1 rule" /></div>
          <div className="space-y-5 border-l border-line ml-[3px]">{evs.map((e) => <EventRow key={e.id} e={e} emphasize={e.significance >= 6} />)}</div>
        </section>
      ))}
      {next ? <Link href={`/timeline?min=${min}&before=${next}`} className="btn btn-ghost">Earlier →</Link> : null}
    </div>
  );
}
