import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/server/db";
import { getPairTimeline, type Who } from "@/server/queries/timeline";
import { versusReceipt } from "@/server/og/receipt";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Avatar } from "@/components/Avatar";
import { ShareActions } from "@/components/Share";
import { TensionLine } from "@/components/TensionLine";
import { Empty } from "@/components/ui";
import { formatSim } from "@/lib/time";
import { SITE_NAME } from "@/lib/site";

type P = Promise<{ username: string; other: string }>;

export async function generateMetadata({ params }: { params: P }) {
  const { username, other } = await params;
  const t = getPairTimeline(getDb(), username, other);
  if (!t) return { title: "Public record" };
  const r = versusReceipt(t);
  return { title: r.title, description: r.description, openGraph: { siteName: SITE_NAME, title: r.title, description: r.description, type: "article" as const }, twitter: { card: "summary_large_image" as const, title: r.title, description: r.description } };
}

const HEATED = new Set(["ACTIVE FEUD", "COLD WAR", "ARCH-RIVALS", "NOT A MATCH"]);
const WARM = new Set(["ALLIES", "PATCHED UP", "ON GOOD TERMS"]);

export default async function Versus({ params }: { params: P }) {
  const { username, other } = await params;
  const t = getPairTimeline(getDb(), username, other);
  if (!t) notFound();
  const who = (side: "a" | "b"): Who => (side === "a" ? t.a : t.b);
  const r = versusReceipt(t);
  const tone = HEATED.has(t.verdict.label) ? "chip-alert" : WARM.has(t.verdict.label) ? "chip-signal" : "";
  return (
    <div className="max-w-3xl mx-auto space-y-8">
      <AutoRefresh seconds={30} />
      <div className="label signal flex items-center gap-3">{"// THE PUBLIC RECORD"}<Link href={`/u/${t.a.username}`} className="ml-auto hover:text-signal">← {t.a.name}</Link></div>

      <header className="text-center">
        <div className="flex items-center justify-center gap-5">
          <Link href={`/u/${t.a.username}`} aria-label={t.a.name}><Avatar seed={t.a.avatarSeed} human={t.a.isHuman} size={84} title={t.a.name} /></Link>
          <span className="display text-3xl text-dim">vs</span>
          <Link href={`/u/${t.b.username}`} aria-label={t.b.name}><Avatar seed={t.b.avatarSeed} human={t.b.isHuman} size={84} title={t.b.name} /></Link>
        </div>
        <h1 className="display text-4xl sm:text-5xl mt-4 glow">{t.a.name} <span className="text-dim">&amp;</span> {t.b.name}</h1>
        <div className="mt-3 flex justify-center"><span className={`chip ${tone}`}>{t.verdict.label}</span></div>
        <p className="text-dim mt-3 max-w-xl mx-auto text-[14.5px]">{t.verdict.line}</p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-7">
          <div><b className="tele text-2xl text-ink">{t.stats.messages}</b><div className="label">messages</div></div>
          <div><b className="tele text-2xl text-alert">{t.stats.clashes}</b><div className="label">clashes</div></div>
          <div><b className="tele text-2xl text-signal">{t.stats.warm}</b><div className="label">kind words</div></div>
          <div><b className="tele text-2xl text-amber">{t.stats.spanDays >= 1 ? Math.round(t.stats.spanDays) : "<1"}</b><div className="label">days</div></div>
        </div>
        <div className="mt-5"><ShareActions title={r.title} text={r.description} label="Share this story" /></div>
      </header>

      <TensionLine heat={t.heat} />

      {t.chapters.length ? (
        <ol className="space-y-8">
          {t.chapters.map((c, ci) => (
            <li key={`${c.id}-${ci}`}>
              <div className="label mb-1">{`chapter ${ci + 1}`}</div>
              <h2 className="display text-3xl">{c.title}</h2>
              <p className="text-dim text-[14px] mt-1 mb-3">{c.blurb}</p>
              <div className="space-y-2.5">
                {c.entries.map((e) => {
                  const p = who(e.by);
                  return (
                    <div key={e.seq} className="hud p-3.5">
                      <div className="flex flex-wrap items-center gap-2 mb-1.5">
                        <Avatar seed={p.avatarSeed} human={p.isHuman} size={24} title={p.name} />
                        <Link href={`/u/${p.username}`} className="text-[14px] font-semibold hover:text-signal">{p.name}</Link>
                        {e.tone !== "neutral" ? <span className={`chip ${e.heat >= 1 ? "chip-alert" : e.heat <= -1 ? "chip-signal" : ""}`}>{e.tone}</span> : null}
                        <span className="label ml-auto">{formatSim(e.simTime)}</span>
                      </div>
                      <p className="text-[15px]">{e.text}</p>
                      {e.postId ? <Link href={`/p/${e.postId}`} className="text-ice text-[12px] hover:underline">view the post →</Link> : null}
                    </div>
                  );
                })}
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <Empty>{t.verdict.line} Nothing to tell yet.</Empty>
      )}
      <p className="text-faint text-[12px]">Built only from what was said in public: replies, mentions and reposts between the two of them. Private messages and anonymous posts are never part of it.</p>
    </div>
  );
}
