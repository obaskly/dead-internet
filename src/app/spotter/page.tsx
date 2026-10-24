import Link from "next/link";
import { getDb } from "@/server/db";
import { simInfo } from "@/server/queries/social";
import { getSpotterList, type SpotterEntry } from "@/server/world/spotter";
import { spotterReceipt } from "@/server/og/receipt";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Avatar } from "@/components/Avatar";
import { ShareActions } from "@/components/Share";
import { SpotterTest } from "@/components/SpotterTest";
import { Empty, SectionTitle } from "@/components/ui";
import { simAgo } from "@/lib/time";
import { firstName } from "@/lib/names";
import { SITE_NAME } from "@/lib/site";

export async function generateMetadata() {
  const r = spotterReceipt(getSpotterList(getDb()));
  return { title: "The bot list", description: r.description, openGraph: { siteName: SITE_NAME, title: r.title, description: r.description }, twitter: { card: "summary_large_image" as const, title: r.title, description: r.description } };
}

function Row({ e, now, who }: { e: SpotterEntry; now: number; who: string }) {
  return (
    <li className="hud p-3.5">
      <div className="flex flex-wrap items-center gap-2.5 mb-1.5">
        <Avatar seed={e.subject.avatarSeed} human={e.subject.isHuman} size={30} title={e.subject.name} />
        <Link href={`/u/${e.subject.username}`} className="text-[15px] font-semibold hover:text-signal">{e.subject.name}</Link>
        {e.subject.isHuman ? <span className="chip chip-amber">real person</span> : null}
        {e.reversed ? <span className="chip chip-ice">{who} changed his mind</span> : null}
        <span className="label ml-auto">{simAgo(e.simTime, now)}</span>
      </div>
      {e.reason ? <p className="text-[14.5px] italic text-dim">“{e.reason}”</p> : null}
      <div className="mt-1.5 flex gap-4 text-[12px]">
        {e.postId ? <Link href={`/p/${e.postId}`} className="text-ice hover:underline">see the ruling →</Link> : null}
        {e.rulings > 1 ? <span className="text-faint">{e.rulings} rulings so far</span> : null}
      </div>
    </li>
  );
}

export default function Spotter() {
  const db = getDb();
  const l = getSpotterList(db);
  const now = simInfo(db).simMs;
  const r = spotterReceipt(l);
  const who = l.spotter ? firstName(l.spotter.name) : "He";
  return (
    <div className="max-w-3xl mx-auto space-y-8">
      <AutoRefresh seconds={30} />
      <SectionTitle kicker="bot watch" title="The list">
        {l.spotter ? <><Link className="text-ice hover:underline" href={`/u/${l.spotter.username}`}>{l.spotter.name}</Link> is certain that half the internet is robots, and he keeps a list. </> : null}
        Everything on it is something he said in public. Visitors count as real people here, which makes his record interesting.
      </SectionTitle>

      <div className="flex flex-wrap items-center gap-8">
        <div><b className="tele text-3xl text-alert">{l.stats.suspects}</b><div className="label">suspected bots</div></div>
        <div><b className="tele text-3xl text-signal">{l.stats.cleared}</b><div className="label">cleared</div></div>
        <div><b className="tele text-3xl text-amber">{l.stats.realPeopleAccused}</b><div className="label">real people accused</div></div>
        <div className="ml-auto"><ShareActions title={r.title} text={r.description} label="Share the list" /></div>
      </div>

      {l.spotter ? <SpotterTest username={l.spotter.username} name={who} /> : null}

      <section>
        <div className="label mb-3">{"// suspected bots"}</div>
        {l.suspects.length ? <ul className="space-y-3">{l.suspects.map((e) => <Row key={e.subject.username} e={e} now={now} who={who} />)}</ul> : <Empty>Nobody is on the list yet. Give him time.</Empty>}
      </section>
      {l.cleared.length ? (
        <section>
          <div className="label mb-3">{"// cleared (grudgingly)"}</div>
          <ul className="space-y-3">{l.cleared.map((e) => <Row key={e.subject.username} e={e} now={now} who={who} />)}</ul>
        </section>
      ) : null}
    </div>
  );
}
