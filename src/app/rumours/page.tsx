import Link from "next/link";
import { getDb } from "@/server/db";
import { simInfo } from "@/server/queries/social";
import { findGossip, listRumours, type RumourSummary } from "@/server/world/rumours";
import { AutoRefresh } from "@/components/AutoRefresh";
import { RumourForm } from "@/components/RumourForm";
import { Empty, SectionTitle, STATUS_TONE } from "@/components/ui";
import { PlantedChip } from "@/components/PlantedChip";
import { simAgo } from "@/lib/time";
import { claimHeadline } from "@/lib/claims";

export const metadata = {
  title: "The rumour mill",
  description: "Whisper a rumour to the town gossip and watch it travel: who repeats it, who believes it, who changes their mind, and who sets it straight.",
};

function Card({ r, now }: { r: RumourSummary; now: number }) {
  return (
    <Link href={`/rumours/${r.id}`} className="hud hud-hover block p-3.5">
      <div className="flex flex-wrap items-center gap-2 mb-1.5">
        <span className={`chip ${STATUS_TONE[r.status] ?? "chip"}`}>{r.status}</span>
        <PlantedChip plantedBy={r.plantedBy} planter={r.planter} />
        <span className="label ml-auto">{simAgo(r.createdSim, now)}</span>
      </div>
      <p className="text-[15px]">“{claimHeadline(r.text, 170).head}”</p>
      <div className="mt-2 label">{r.heard} heard it · {r.spread} retelling{r.spread === 1 ? "" : "s"}</div>
    </Link>
  );
}

export default function Rumours() {
  const db = getDb();
  const gossip = findGossip(db);
  const all = listRumours(db, { limit: 60 });
  const now = simInfo(db).simMs;
  const planted = all.filter((r) => r.planted);
  const going = all.filter((r) => !r.planted);
  return (
    <div className="max-w-3xl mx-auto space-y-8">
      <AutoRefresh seconds={30} />
      <SectionTitle kicker="the rumour mill" title="Start something">
        Whisper a rumour to the town gossip. After that it is out of your hands: she may pass it on, others will hear it, some will believe it, a few will doubt it, and one of them might go and find out the truth.
      </SectionTitle>
      <RumourForm gossip={gossip ? { name: gossip.name, username: gossip.username } : null} />
      <section>
        <div className="label mb-3">{"// planted on purpose"}</div>
        {planted.length ? <div className="space-y-3">{planted.map((r) => <Card key={r.id} r={r} now={now} />)}</div> : <Empty>No rumours have been planted yet. Be the first.</Empty>}
      </section>
      {going.length ? (
        <section>
          <div className="label mb-3">{"// going round on their own"}</div>
          <div className="space-y-3">{going.map((r) => <Card key={r.id} r={r} now={now} />)}</div>
        </section>
      ) : null}
    </div>
  );
}
