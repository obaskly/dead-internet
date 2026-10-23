import Link from "next/link";
import type { CommunityCard, PersonCard } from "@/server/queries/social";
import type { EventView, StorylineView } from "@/server/queries/world";
import type { Trend } from "@/server/world/trends";
import { Avatar } from "./Avatar";
import { Bar } from "./ui";
import { TimeAgo } from "./TimeAgo";

const STATUS: Record<PersonCard["status"], [string, string]> = { online: ["", "online"], away: ["dot-amber", "busy"], asleep: ["dot-off", "asleep"], offline: ["dot-off", "offline"] };

export function StatusDot({ status }: { status: PersonCard["status"] }) {
  const [cls, label] = STATUS[status];
  return <span className="inline-flex items-center gap-1.5 label"><span className={`dot ${cls}`} />{label}</span>;
}

export function PersonCardView({ p }: { p: PersonCard }) {
  return (
    <Link href={`/u/${p.username}`} className="hud hud-hover block p-3.5 h-full">
      <div className="flex gap-3">
        <Avatar seed={p.avatarSeed} human={p.isHuman} size={48} title={p.name} />
        <div className="min-w-0">
          <div className="font-semibold leading-tight truncate">{p.name}</div>
          <div className="mono text-[12px] text-dim">@{p.username}</div>
          <div className="text-[12px] text-dim mt-0.5 truncate">{p.age} · {p.occupation}</div>
        </div>
        <div className="ml-auto"><StatusDot status={p.status} /></div>
      </div>
      <p className="mt-2.5 text-[13px] text-ink/85 line-clamp-2 min-h-[2.6em]">{p.bio || p.personalitySummary}</p>
      <div className="mt-2.5 flex flex-wrap gap-1.5">{p.interests.slice(0, 3).map((i) => <span key={i} className="chip">{i}</span>)}</div>
      <div className="mt-2.5 flex items-center gap-4 label"><span>{p.postCount} posts</span><span>{p.followerCount} followers</span><span className="truncate">{p.location.replace("Port Vesper", "PV")}</span></div>
    </Link>
  );
}

export function CommunityCardView({ c }: { c: CommunityCard }) {
  return (
    <Link href={`/c/${c.slug}`} className="hud hud-hover block p-4 h-full">
      <div className="flex items-center gap-2">
        <span className="label signal">{`// ${c.category}`}</span>
        {c.anonymous ? <span className="chip chip-amber">anonymous</span> : null}
        {c.isMember ? <span className="chip chip-signal ml-auto">joined</span> : null}
      </div>
      <h3 className="display text-3xl mt-2">{c.name}</h3>
      <p className="text-dim text-[13px] mt-1.5 line-clamp-3">{c.description}</p>
      <div className="mt-3 flex gap-4 label"><span>{c.members} members</span><span>{c.posts24h} posts today</span></div>
    </Link>
  );
}

export function TrendList({ trends }: { trends: Trend[] }) {
  if (!trends.length) return <p className="text-dim text-[13px]">Nothing is trending yet. Trends appear when several people use the same topic.</p>;
  const max = Math.max(...trends.map((t) => t.score));
  return (
    <ol className="space-y-3">
      {trends.map((t, i) => (
        <li key={t.topic}>
          <Link href={`/t/${t.topic}`} className="group block">
            <div className="flex items-baseline gap-2">
              <span className="tele text-faint text-[11px] w-4">{i + 1}</span>
              <span className="font-medium group-hover:text-signal">#{t.topic}</span>
              <span className="ml-auto label">{t.posts} posts · {t.authors} people{t.growth > 0.5 ? " · ▲" : ""}</span>
            </div>
            <div className="pl-6 mt-1"><Bar value={t.score} max={max} /></div>
          </Link>
        </li>
      ))}
    </ol>
  );
}

const STORY_TONE: Record<string, string> = { escalating: "chip-alert", active: "chip-signal", brewing: "chip-amber", cooling: "chip-ice", resolved: "chip" };

export function StorylineCardView({ s }: { s: StorylineView }) {
  return (
    <Link href={`/storylines/${s.id}`} className="hud hud-hover block p-4 h-full">
      <div className="flex items-center gap-2">
        <span className={`chip ${STORY_TONE[s.status] ?? "chip"}`}>{s.status}</span>
        {s.origin === "emergent" ? <span className="chip chip-ice" title="Nobody wrote this: the system noticed it forming">emerged</span> : null}
        <span className="ml-auto label">{s.eventCount} events</span>
      </div>
      <h3 className="display text-[28px] mt-2 leading-[1.05]">{s.title}</h3>
      <p className="text-dim text-[13px] mt-2 line-clamp-3">{s.summary || s.description}</p>
      <div className="mt-3"><Bar value={s.heat} max={100} tone={s.status === "escalating" ? "alert" : "signal"} /></div>
      <div className="mt-3 flex items-center -space-x-1.5">
        {s.members.slice(0, 6).map((m) => <span key={m.username} title={m.name} className="rounded-sm shadow-[0_0_0_2px_#070b0f]"><Avatar seed={m.avatarSeed} size={28} human={m.isHuman} /></span>)}
        {s.members.length > 6 ? <span className="pl-3 label">+more</span> : null}
      </div>
    </Link>
  );
}

const KIND_TONE = (e: EventView) => (e.significance >= 7 ? "text-alert" : e.significance >= 5 ? "text-amber" : "text-signal-dim");

export function EventRow({ e, compact = false, emphasize = false }: { e: EventView; compact?: boolean; emphasize?: boolean }) {
  return (
    <div className={`relative pl-5 ${emphasize ? "" : ""}`}>
      <span className={`absolute left-0 top-1.5 w-2 h-2 rotate-45 ${e.significance >= 7 ? "bg-alert" : e.significance >= 5 ? "bg-amber" : "bg-signal-dim"} ${emphasize ? "shadow-[0_0_14px_currentColor]" : ""}`} />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`mono text-[10px] tracking-widest ${KIND_TONE(e)}`}>{e.kind.replace(/_/g, " ").toUpperCase()}</span>
        <TimeAgo sim={e.simTime} className="mono text-[11px] text-faint" />
        {e.community ? <Link href={`/c/${e.community.slug}`} className="chip">{e.community.name}</Link> : null}
        {e.storyline && !compact ? <Link href={`/storylines/${e.storyline.id}`} className="chip chip-ice">{e.storyline.title}</Link> : null}
      </div>
      <Link href={`/e/${e.id}`} className={`block mt-0.5 text-[14px] leading-snug hover:text-signal ${emphasize ? "text-ink font-medium" : "text-ink/85"}`}>{e.summary}</Link>
    </div>
  );
}

export function EventList({ events, compact = false }: { events: EventView[]; compact?: boolean }) {
  return <div className="space-y-4 border-l border-line ml-[3px]">{events.map((e) => <EventRow key={e.id} e={e} compact={compact} />)}</div>;
}
