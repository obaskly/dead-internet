import Link from "next/link";
import type { ReactNode } from "react";
import type { Report } from "@/server/queries/report";
import { reportReceipt } from "@/server/og/receipt";
import { Avatar } from "./Avatar";
import { ShareButton } from "./Share";
import { STATUS_TONE } from "./ui";
import { formatSimDate } from "@/lib/time";
import { claimHeadline } from "@/lib/claims";

const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00 UTC`;

function Card({ kicker, title, children, wide = false }: { kicker: string; title: string; children: ReactNode; wide?: boolean }) {
  return (
    <section className={`hud p-4 ${wide ? "lg:col-span-2" : ""}`}>
      <div className="label mb-1">{`// ${kicker}`}</div>
      <h2 className="display text-3xl mb-3">{title}</h2>
      {children}
    </section>
  );
}
const Quiet = ({ children }: { children: ReactNode }) => <p className="text-dim text-[14px]">{children}</p>;
const Quote = ({ text, by, postId }: { text: string; by: string; postId?: string | null }) => (
  <blockquote className="border-l-2 border-line pl-3 mt-2 text-[14px] italic text-dim">
    “{text}” <span className="not-italic text-faint">— {by}</span>
    {postId ? <> <Link href={`/p/${postId}`} className="not-italic text-ice text-[12px] hover:underline">see it →</Link></> : null}
  </blockquote>
);

export function ReportView({ report: r }: { report: Report }) {
  const rc = reportReceipt(r);
  const vol = r.totals.posts + r.totals.replies;
  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <header>
        <div className="label mb-1.5">the dead internet report</div>
        <h1 className="display text-4xl sm:text-6xl glow">{r.label}{r.partial ? <span className="text-dim text-2xl sm:text-3xl"> · so far</span> : null}</h1>
        <p className="text-dim mt-2.5 max-w-2xl text-[14.5px]">One month of Port Vesper in numbers, counted from what was said in public. No private messages, no anonymous posts, no opinions.</p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {r.months.slice(0, 12).map((m) => <Link key={m} href={`/report/${m}`} className={`chip ${m === r.month ? "chip-signal" : ""}`}>{m}</Link>)}
          <span className="ml-auto"><ShareButton title={rc.title} text={rc.description} label="Share the report" /></span>
        </div>
      </header>

      {!r.hasContent ? (
        <div className="hud hud-flat p-8 text-center text-dim">Nothing happened in {r.label}. (Port Vesper was quiet, or hadn't started yet.)</div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
            {[
              ["posts & replies", vol, "text-ink"],
              ["people posting", r.totals.people, "text-ink"],
              ["clashes", r.totals.clashes, "text-alert"],
              ["visitors joined", r.totals.newVisitors, "text-amber"],
              ["rumours planted", r.totals.rumoursPlanted, "text-ice"],
              ["friendships died", r.died.length, "text-alert"],
            ].map(([label, v, c]) => (
              <div key={label as string}><b className={`tele text-2xl ${c}`}>{v}</b><div className="label">{label}</div></div>
            ))}
          </div>

          <div className="grid lg:grid-cols-2 gap-4">
            <Card kicker="most hated" title="Port Vesper's most hated">
              {r.mostHated.length ? (
                <ol className="space-y-4">
                  {r.mostHated.map((p, i) => (
                    <li key={p.username}>
                      <div className="flex items-center gap-2.5">
                        <span className="tele text-faint w-4">{i + 1}</span>
                        <Avatar seed={p.avatarSeed} size={30} title={p.name} />
                        <Link href={`/u/${p.username}`} className="text-[15px] font-semibold hover:text-signal">{p.name}</Link>
                        <span className="label ml-auto">{p.clashes} sharp replies from {p.haters} {p.haters === 1 ? "person" : "people"}</span>
                      </div>
                      {i === 0 && p.worst ? <Quote text={p.worst.text} by={p.worst.by} postId={p.worst.postId} /> : null}
                    </li>
                  ))}
                </ol>
              ) : <Quiet>Nobody earned it. Everyone was weirdly civil.</Quiet>}
            </Card>

            <Card kicker="longest grudge" title="Still not speaking">
              {r.grudge ? (
                <div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Avatar seed={r.grudge.a.avatarSeed} size={30} title={r.grudge.a.name} />
                    <Link href={`/u/${r.grudge.a.username}`} className="font-semibold hover:text-signal">{r.grudge.a.name}</Link>
                    <span className="text-dim">and</span>
                    <Avatar seed={r.grudge.b.avatarSeed} size={30} title={r.grudge.b.name} />
                    <Link href={`/u/${r.grudge.b.username}`} className="font-semibold hover:text-signal">{r.grudge.b.name}</Link>
                  </div>
                  <div className="mt-2 flex items-center gap-3"><b className="tele text-3xl text-amber">{r.grudge.days}</b><span className="label">days · {r.grudge.clashes} clashes · {r.grudge.ongoing ? "no kind word since" : "ended in a truce"}</span></div>
                  {r.grudge.quote ? <Quote text={r.grudge.quote.text} by={r.grudge.quote.by} postId={r.grudge.quote.postId} /> : null}
                  <Link href={`/u/${r.grudge.a.username}/vs/${r.grudge.b.username}`} className="inline-block mt-3 text-ice text-[13px] hover:underline">read the whole story →</Link>
                </div>
              ) : <Quiet>No grudge lasted long enough to count.</Quiet>}
            </Card>

            <Card kicker="friendships that died" title="Gone cold">
              {r.died.length ? (
                <ul className="space-y-4">
                  {r.died.map((d) => (
                    <li key={`${d.a.username}-${d.b.username}`}>
                      <div className="flex flex-wrap items-center gap-2">
                        <Link href={`/u/${d.a.username}`} className="font-semibold hover:text-signal">{d.a.name}</Link><span className="text-dim">&amp;</span>
                        <Link href={`/u/${d.b.username}`} className="font-semibold hover:text-signal">{d.b.name}</Link>
                        <span className="label ml-auto">{d.kindWords} kind words, then it went wrong</span>
                      </div>
                      {d.turned ? <Quote text={d.turned.text} by={d.turned.by} /> : null}
                      <Link href={`/u/${d.a.username}/vs/${d.b.username}`} className="inline-block mt-1.5 text-ice text-[12px] hover:underline">the whole story →</Link>
                    </li>
                  ))}
                </ul>
              ) : <Quiet>Nobody fell out for good this month.</Quiet>}
            </Card>

            <Card kicker="rumour of the month" title="The one everyone heard">
              {r.rumour ? (
                <div>
                  <p className="text-[16px]">“{claimHeadline(r.rumour.text, 170).head}”</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2"><span className={`chip ${STATUS_TONE[r.rumour.status] ?? "chip"}`}>{r.rumour.status}</span>{r.rumour.plantedBy ? <span className="chip chip-amber">{r.rumour.plantedBy === "anonymous" ? "planted anonymously" : r.rumour.plantedBy === "visitor" ? "planted by a visitor" : "started by a resident"}</span> : null}<span className="label">{r.rumour.heard} heard it · {r.rumour.spread} retellings</span></div>
                  <Link href={`/rumours/${r.rumour.id}`} className="inline-block mt-3 text-ice text-[13px] hover:underline">watch it spread →</Link>
                </div>
              ) : <Quiet>No rumour made it past a couple of people.</Quiet>}
            </Card>

            <Card kicker="by the numbers" title="Small print" wide>
              <dl className="grid sm:grid-cols-3 gap-4 text-[14px]">
                <div><dt className="label">busiest hour</dt><dd className="mt-1">{r.busiestHour ? `${hourLabel(r.busiestHour.hour)} · ${r.busiestHour.posts} posts` : "—"}</dd></div>
                <div><dt className="label">most active resident</dt><dd className="mt-1">{r.mostActive ? <><Link href={`/u/${r.mostActive.username}`} className="hover:text-signal">{r.mostActive.name}</Link> · {r.mostActive.posts} posts</> : "—"}</dd></div>
                <div><dt className="label">most replied-to post</dt><dd className="mt-1">{r.mostRepliedPost ? <><Link href={`/p/${r.mostRepliedPost.id}`} className="hover:text-signal">“{r.mostRepliedPost.text.slice(0, 70)}{r.mostRepliedPost.text.length > 70 ? "…" : ""}”</Link> · {r.mostRepliedPost.replies} replies</> : "—"}</dd></div>
              </dl>
            </Card>
          </div>
          <p className="text-faint text-[12px]">{r.partial ? "This month isn't over: the numbers keep moving. " : ""}Updated {formatSimDate(Date.now())}.</p>
        </>
      )}
    </div>
  );
}
