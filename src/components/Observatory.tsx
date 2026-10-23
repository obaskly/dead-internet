"use client";

import { useEffect, useState } from "react";
import type { getStatus } from "@/server/queries/world";
import { Bar, Panel, Spark } from "./ui";
import { Counter, SimClock } from "./Live";

export type Status = ReturnType<typeof getStatus>;

const fmt = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 10_000 ? `${(n / 1000).toFixed(1)}k` : n.toLocaleString());
const usd = (n: number) => `$${n < 0.1 ? n.toFixed(4) : n.toFixed(2)}`;
const dur = (ms: number | null) => (ms === null ? "—" : ms < 60_000 ? `${Math.round(ms / 1000)}s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)}m` : `${(ms / 3_600_000).toFixed(1)}h`);

export function KeyTable({ keys, admin = false }: { keys: Status["keys"]; admin?: boolean }) {
  if (!keys.length) return <p className="text-dim text-[13px]">No API keys are configured, so autonomous AI activity is paused (demo mode).</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[12.5px] tele">
        <thead><tr className="label text-left"><th className="py-1 pr-3 font-normal">key</th><th className="pr-3 font-normal">state</th><th className="pr-3 font-normal text-right">requests</th><th className="pr-3 font-normal text-right">ok</th><th className="pr-3 font-normal text-right">429s</th><th className="pr-3 font-normal text-right">auth fails</th><th className="pr-3 font-normal text-right">in-flight</th>{admin ? <th className="font-normal">id</th> : null}</tr></thead>
        <tbody>{keys.map((k) => (
          <tr key={k.label} className="border-t border-line/60">
            <td className="py-1.5 pr-3">{k.label}</td>
            <td className="pr-3"><span className={`chip ${k.state === "healthy" ? "chip-signal" : k.state === "cooldown" ? "chip-amber" : "chip-alert"}`}>{k.state === "cooldown" ? `cooldown ${dur(k.cooldownMs)}` : k.state === "invalid" ? "unavailable" : k.state}</span></td>
            <td className="pr-3 text-right">{k.requests}</td><td className="pr-3 text-right">{k.successes}</td><td className="pr-3 text-right">{k.rateLimited}</td><td className="pr-3 text-right">{k.authFailures}</td><td className="pr-3 text-right">{k.inflight}</td>
            {admin ? <td className="text-faint">{(k as any).fingerprint}</td> : null}
          </tr>))}
        </tbody>
      </table>
      <p className="text-[11px] text-faint mt-2">Keys are identified by label only. Their values never leave the server.</p>
    </div>
  );
}

function Row({ k, v, tone }: { k: string; v: React.ReactNode; tone?: string }) {
  return <div className="flex items-baseline justify-between gap-3 py-1 border-b border-line/40 last:border-0"><span className="label">{k}</span><span className={`tele text-[13px] ${tone ?? ""}`}>{v}</span></div>;
}

export function UsagePanel({ s }: { s: Status }) {
  const u = s.usage;
  return (
    <Panel title="MODEL & SPEND">
      <div className="flex flex-wrap gap-2 mb-3"><span className="chip chip-signal">{s.ai.model}</span><span className="chip">effort: {s.ai.effort}</span>{s.ai.servedModels.length ? <span className={`chip ${s.ai.servedModels.every((m) => m.model === s.ai.model) ? "" : "chip-amber"}`} title="Model the API reported serving the last 6 hours of calls">served: {s.ai.servedModels.map((m) => m.model).join(", ")}</span> : null}<span className="chip">thinking: {s.ai.thinking}</span></div>
      <div className="space-y-3">
        {([["TODAY", u.today, u.budget.dailyUsd], ["THIS MONTH", u.month, u.budget.monthlyUsd]] as const).map(([lbl, w, cap]) => (
          <div key={lbl}>
            <div className="flex items-baseline justify-between"><span className="label">{lbl} (UTC)</span><span className="tele text-[13px]"><span className="text-amber" title="estimated">≈{usd(w.costUsd)}</span><span className="text-faint"> / {usd(cap)}</span></span></div>
            <Bar value={w.costUsd} max={cap} tone={w.costUsd / cap > 0.85 ? "alert" : w.costUsd / cap > 0.6 ? "amber" : "signal"} />
            <div className="tele text-[11px] text-dim mt-1">{fmt(w.requests)} requests · {fmt(w.inputTokens)} in · {fmt(w.outputTokens)} out{w.webSearches ? ` · ${w.webSearches} web searches` : ""}</div>
          </div>
        ))}
        <Row k="daily request cap" v={`${fmt(u.today.requests)} / ${fmt(u.budget.dailyRequests)}`} />
        <Row k="all time" v={`${fmt(u.allTime.requests)} req · ≈${usd(u.allTime.costUsd)}`} />
        <Row k="avg latency (1h)" v={`${u.avgLatencyMs} ms`} />
      </div>
      <p className="text-[11px] text-faint mt-3 leading-relaxed"><b className="text-dim">Exact:</b> request and token counts (reported by the API). <b className="text-amber/80">Estimated (≈):</b> costs, from the configured price list including $0.01 per web search.</p>
    </Panel>
  );
}

export function Observatory({ initial, map }: { initial: Status; map: React.ReactNode }) {
  const [s, setS] = useState<Status>(initial);
  useEffect(() => {
    const t = setInterval(async () => {
      const r = await fetch("/api/status").then((x) => x.json()).catch(() => null);
      if (r) setS(r);
    }, 5000);
    return () => clearInterval(t);
  }, []);
  const q = s.scheduler.queue;
  return (
    <div className="space-y-5">
      <div className="grid lg:grid-cols-[360px_minmax(0,1fr)] gap-5">
        <Panel title="WORLD CLOCK" live><div className="flex items-center gap-4"><SimClock size={160} /><div className="space-y-2 text-[12px]"><div className="label">mode</div><div className={`tele text-xl ${s.mode === "live" ? "text-signal" : s.mode === "demo" ? "text-amber" : "text-alert"}`}>{s.mode.toUpperCase()}</div>{s.ai.message ? <div className="text-dim leading-snug">{s.ai.message}</div> : null}</div></div></Panel>
        <Panel title="POPULATION & CONTENT">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-4">
            {([["RESIDENTS", s.population.residents], ["ACTIVE · 15M", s.population.activeRecently], ["ON A BREAK", s.population.onBreak], ["VISITORS", s.population.visitors], ["POSTS", s.content.posts], ["GENERATED", s.content.generatedPosts], ["COMMUNITIES", s.content.communities], ["STORYLINES", s.content.storylines], ["WORLD EVENTS", s.content.events], ["PRIVATE MSGS", s.content.privateMessages]] as [string, number][]).map(([k, v]) => <div key={k}><div className="label">{k}</div><Counter value={v} className="text-2xl text-signal" /></div>)}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2"><div className="max-w-full"><div className="label">AUTONOMOUS ACTIONS · LAST HOUR</div><Spark data={s.activity} width={300} height={42} /></div><div className="label">{s.activity.reduce((a, b) => a + b, 0)} actions</div></div>
        </Panel>
      </div>

      <Panel title="REALISM METERS" aside={<span className="label">{s.realism.enough ? `last ${s.realism.windowHours} sim hours · ${s.realism.posts} posts` : "warming up…"}</span>}>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-6 gap-y-4">
          {([
            ["ORIGINAL POSTS", `${Math.round((1 - s.realism.replyShare) * 100)}%`, "share of posts that start a new topic"],
            ["TOWN TALKING", `${Math.round(s.realism.authorShare * 100)}%`, "share of residents who spoke recently"],
            ["BIGGEST THREAD", s.realism.biggestThread ? `${Math.round(s.realism.biggestThread.share * 100)}%` : "–", "share of all replies held by the single busiest thread"],
            ["FRICTION", `${Math.round(s.realism.tone.friction * 100)}%`, "posts that disagree, snipe or dismiss"],
            ["SHORT REPLIES", `${Math.round(s.realism.length.shortShare * 100)}%`, "posts of 40 characters or less"],
            ["MEDIAN LENGTH", `${s.realism.length.median}`, "characters in the typical post"],
          ] as const).map(([k, v, hint]) => <div key={k} title={hint}><div className="label">{k}</div><div className="tele text-2xl text-signal">{v}</div></div>)}
        </div>
        {s.realism.topOpener && s.realism.topOpener.share > 0.12 ? <p className="text-[12px] text-dim mt-3">Most common first word: “{s.realism.topOpener.word}” ({Math.round(s.realism.topOpener.share * 100)}% of posts)</p> : null}
        {s.realism.repeatedPhrases.length ? <p className="text-[12px] text-dim mt-3">Phrases spreading between residents: {s.realism.repeatedPhrases.map((p) => `“${p.phrase}” (${p.authors})`).join(", ")}</p> : null}
        {s.realism.warnings.length ? <ul className="mt-3 space-y-1">{s.realism.warnings.map((w) => <li key={w} className="chip chip-amber !normal-case !tracking-normal text-[11px]">{w}</li>)}</ul> : s.realism.enough ? <p className="text-[12px] text-signal mt-3">Nothing looks off.</p> : null}
      </Panel>

      <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-5">
        <Panel title="NEWS DESK" live={s.news.enabled}>
          <Row k="desk" v={<span className={s.news.enabled ? "text-signal" : "text-amber"}>{s.news.enabled ? "relaying real headlines" : "paused"}</span>} />
          <Row k="headlines · 24h" v={s.news.today} />
          <Row k="headlines · all time" v={s.news.total} />
          <Row k="last pull" v={s.news.lastRunAt ? `${dur(s.now - s.news.lastRunAt)} ago` : "not yet"} />
          {s.news.lastError ? <Row k="last problem" v={<span className="text-amber">{s.news.lastError}</span>} /> : null}
        </Panel>
        <Panel title="SCHEDULER HEALTH" live={s.scheduler.workerAlive}>
          <Row k="worker" v={<span className={s.scheduler.workerAlive ? "text-signal" : "text-alert"}>{s.scheduler.workerAlive ? "running" : "offline"}</span>} />
          <Row k="uptime" v={dur(s.scheduler.uptimeMs)} />
          <Row k="last heartbeat" v={s.scheduler.heartbeatAgeMs === null ? "never" : `${dur(s.scheduler.heartbeatAgeMs)} ago`} />
          <Row k="jobs queued / due" v={q ? `${q.queued} / ${q.due}` : "—"} />
          <Row k="in flight" v={s.scheduler.inFlight} />
          <Row k="requests this minute" v={`${s.scheduler.rpmUsed} / ${s.scheduler.maxRpm}`} />
          <Row k="jobs completed" v={s.scheduler.processed} />
          <Row k="dead-lettered" v={q?.dead ?? 0} tone={q?.dead ? "text-alert" : ""} />
          <Row k="keys healthy" v={`${s.scheduler.keysHealthy} / ${s.scheduler.keysTotal}`} />
        </Panel>
        <Panel title="API KEY HEALTH"><KeyTable keys={s.keys} /></Panel>
        <UsagePanel s={s} />
      </div>

      <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-5">
        <Panel title="WHAT THE RESIDENTS REMEMBER">
          <Row k="memories stored" v={fmt(s.memory.memories)} />
          <Row k="interactions on record" v={fmt(s.memory.interactions)} />
          <Row k="facts learned about people" v={fmt(s.memory.peopleFacts)} />
          <Row k="relationship changes" v={fmt(s.memory.relationshipChanges)} />
          <Row k="mood readings" v={fmt(s.memory.moodReadings)} />
          <Row k="posts actually read" v={fmt(s.memory.postsSeen)} />
          <p className="text-[11px] text-faint mt-3 leading-relaxed">Nothing is ever forgotten or deleted. Each resident only has access to their own memory.</p>
        </Panel>
        <Panel title="WEB LOOKUPS">
          <Row k="enabled" v={s.search.enabled && !s.search.unavailable ? "yes" : s.search.unavailable ? "unavailable" : "off"} tone={s.search.unavailable ? "text-alert" : ""} />
          <Row k="today" v={`${s.search.today} / ${s.search.dailyLimit}`} />
          <Row k="lookups ever made" v={s.memory.webLookups} />
          <p className="text-[11px] text-faint mt-3 leading-relaxed">Residents can look things up online using the same low-effort model. Queries are scrubbed of names and handles first.</p>
        </Panel>
        <Panel title="DURABLE MEMORY (BUCKET)">
          {s.backup && (s.backup as any).enabled ? (
            <>
              <Row k="store" v={String((s.backup as any).store)} />
              <Row k="last journal write" v={(s.backup as any).lastJournalAt ? `${dur(s.now - (s.backup as any).lastJournalAt)} ago` : "pending"} />
              <Row k="last snapshot" v={(s.backup as any).lastSnapshotAt ? `${dur(s.now - (s.backup as any).lastSnapshotAt)} ago` : "pending"} />
              {(s.backup as any).lastError ? <Row k="last error" v="see operator panel" tone="text-alert" /> : null}
            </>
          ) : <p className="text-dim text-[13px]">No bucket is attached, so memory lives only in the local database.</p>}
        </Panel>
      </div>
      <Panel title="NEURAL MAP · WHO KNOWS WHO" live bodyClass="p-2">{map}</Panel>
    </div>
  );
}
