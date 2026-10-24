import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db";
import { currentViewer } from "@/server/session";
import { simInfo } from "@/server/queries/social";
import { getRumourSpread } from "@/server/world/rumours";
import { rumourReceipt } from "@/server/og/receipt";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Avatar } from "@/components/Avatar";
import { RumourSpread } from "@/components/RumourSpread";
import { ShareActions } from "@/components/Share";
import { STATUS_TONE } from "@/components/ui";
import { PlantedChip } from "@/components/PlantedChip";
import { formatSim, simAgo } from "@/lib/time";
import { claimHeadline } from "@/lib/claims";
import { SITE_NAME } from "@/lib/site";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getRumourSpread(getDb(), id);
  if (!s) return { title: "Rumour" };
  const r = rumourReceipt(s);
  return { title: r.title, description: r.description, openGraph: { siteName: SITE_NAME, title: r.title, description: r.description, type: "article" as const }, twitter: { card: "summary_large_image" as const, title: r.title, description: r.description } };
}

export default async function RumourPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = getDb();
  const v = await currentViewer();
  const s = getRumourSpread(db, id, v?.charId);
  if (!s) notFound();
  const now = simInfo(db).simMs;
  const by = new Map(s.nodes.map((n) => [n.username, n]));
  const retellings = s.steps.filter((x) => x.kind === "posted");
  const minds = s.nodes.reduce((a, n) => a + n.changedMind, 0);
  const r = rumourReceipt(s);
  const h = claimHeadline(s.claim.text);
  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <AutoRefresh seconds={15} />
      <div className="label signal flex items-center gap-3">{"// RUMOUR"}<Link href="/rumours" className="ml-auto hover:text-signal">← all rumours</Link></div>
      <header>
        <div className="flex flex-wrap items-center gap-2 mb-2">
          <span className={`chip ${STATUS_TONE[s.claim.status] ?? "chip"}`}>{s.claim.status}</span>
          <PlantedChip plantedBy={s.claim.plantedBy} planter={s.claim.planter} mine={s.youPlanted} />
          <span className="label">{simAgo(s.claim.createdSim, now)}</span>
        </div>
        <h1 className="display text-3xl sm:text-5xl glow leading-[1.05]">“{h.head}”</h1>
        {h.full ? <p className="mt-3 text-dim text-[14.5px] max-w-3xl">The whole thing, as it was first said: “{h.full}”</p> : null}
        <div className="mt-4 flex flex-wrap items-center gap-6">
          <div><b className="tele text-2xl text-amber">{s.claim.heard}</b> <span className="label ml-1">heard it</span></div>
          <div><b className="tele text-2xl text-ice">{s.claim.spread}</b> <span className="label ml-1">retellings</span></div>
          <div><b className="tele text-2xl text-signal">{minds}</b> <span className="label ml-1">changed their minds</span></div>
          <div className="ml-auto"><ShareActions title={r.title} text={r.description} label="Share this rumour" /></div>
        </div>
      </header>

      <RumourSpread spread={s} />

      <section>
        <div className="label mb-3">{"// how it changed as it travelled"}</div>
        {retellings.length ? (
          <ol className="space-y-3">
            {retellings.map((x, i) => {
              const n = by.get(x.who);
              return (
                <li key={`${x.postId}-${i}`} className="hud p-3.5">
                  <div className="flex items-center gap-2.5 mb-1.5">
                    {n ? <Avatar seed={n.avatarSeed} human={n.isHuman} size={26} title={n.name} /> : null}
                    <Link href={`/u/${x.who}`} className="text-[14px] font-semibold hover:text-signal">{n?.name ?? x.who}</Link>
                    <span className="label ml-auto">{formatSim(x.simTime)}</span>
                  </div>
                  <p className="text-[15px]">{x.text}</p>
                  {x.postId ? <Link href={`/p/${x.postId}`} className="text-ice text-[12px] hover:underline">view the post →</Link> : null}
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="text-dim text-[14px]">Nobody has retold it in public yet. Give the gossip a little while.</p>
        )}
      </section>
    </div>
  );
}
