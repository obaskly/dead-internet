"use client";

import type { getStatus } from "@/server/queries/world";
import { Bar, Panel } from "./ui";
import { Row, dur, fmt, usd } from "./format";

/**
 * Everything here describes how the system is built and run (keys, spend, limits, how the writing is steered), so it only ever
 * renders for the signed-in operator, from the operator-only /api/admin/overview. None of it may appear on a public page.
 */
export type AdminStatus = ReturnType<typeof getStatus>;

export function KeyTable({ keys, admin = false }: { keys: AdminStatus["keys"]; admin?: boolean }) {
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

export function UsagePanel({ s }: { s: AdminStatus }) {
  const u = s.usage;
  // 0 means "no limit": today then has no cap to measure against, only the month does
  const windows = [["TODAY", u.today, u.budget.dailyUsd], ["THIS MONTH", u.month, u.budget.monthlyUsd]] as const;
  return (
    <Panel title="SPEND">
      <div className="space-y-3">
        {windows.map(([lbl, w, cap]) => (
          <div key={lbl}>
            <div className="flex items-baseline justify-between"><span className="label">{lbl} (UTC)</span><span className="tele text-[13px]"><span className="text-amber" title="estimated">≈{usd(w.costUsd)}</span>{cap > 0 ? <span className="text-faint"> / {usd(cap)}</span> : null}</span></div>
            {cap > 0 ? <Bar value={w.costUsd} max={cap} tone={w.costUsd / cap > 0.85 ? "alert" : w.costUsd / cap > 0.6 ? "amber" : "signal"} /> : null}
            <div className="tele text-[11px] text-dim mt-1">{fmt(w.requests)} requests · {fmt(w.inputTokens)} in · {fmt(w.outputTokens)} out{w.webSearches ? ` · ${w.webSearches} web searches` : ""}</div>
          </div>
        ))}
        {u.budget.dailyRequests > 0 ? <Row k="daily request cap" v={`${fmt(u.today.requests)} / ${fmt(u.budget.dailyRequests)}`} /> : null}
        <Row k="all time" v={`${fmt(u.allTime.requests)} req · ≈${usd(u.allTime.costUsd)}`} />
        <Row k="avg latency (1h)" v={`${u.avgLatencyMs} ms`} />
      </div>
      <p className="text-[11px] text-faint mt-3 leading-relaxed"><b className="text-dim">Exact:</b> request and token counts. <b className="text-amber/80">Estimated (≈):</b> costs.</p>
    </Panel>
  );
}

export function RealismPanel({ s }: { s: AdminStatus }) {
  return (
    <Panel title="REALISM METERS" aside={<span className="label">{s.realism.enough ? `last ${s.realism.windowHours} hours · ${s.realism.posts} posts` : "warming up…"}</span>}>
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
  );
}

export function TownLifePanel({ s }: { s: AdminStatus }) {
  const t = s.town;
  return (
    <Panel title="TOWN LIFE" aside={<span className="label">{t.homes} addresses on file</span>}>
      <div className="grid grid-cols-3 gap-x-6 gap-y-4">
        {([
          ["RUN-INS, 24 H", `${t.last24h}`, "meetings written up as shared memories in the last day"],
          ["RESIDENTS INVOLVED", `${t.people}`, "different residents who had at least one run-in in the last day"],
          ["ALL TIME", `${t.total}`, "run-ins on record"],
        ] as const).map(([k, v, hint]) => <div key={k} title={hint}><div className="label">{k}</div><div className="tele text-2xl text-signal">{v}</div></div>)}
      </div>
      {Object.keys(t.byKind).length ? <p className="text-[12px] text-dim mt-3">{Object.entries(t.byKind).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(" · ")}</p> : null}
      <div className="grid grid-cols-3 gap-x-6 gap-y-4 mt-4">
        {([
          ["PLANS OPEN", `${t.plans.open}`, "invitations waiting or agreed, not yet played out"],
          ["PLANS KEPT, 24 H", `${(t.plans.last24h.kept ?? 0) + (t.plans.last24h.late ?? 0)}`, "meet-ups where both really turned up (late counted)"],
          ["ERRANDS, 2 DAYS", `${Object.values(t.errands.recent).reduce((a, n) => a + n, 0)}`, "haircuts, bread, shopping and books done over the last two days"],
        ] as const).map(([k, v, hint]) => <div key={k} title={hint}><div className="label">{k}</div><div className="tele text-2xl text-signal">{v}</div></div>)}
      </div>
      {Object.keys(t.plans.last24h).length ? <p className="text-[12px] text-dim mt-3">{Object.entries(t.plans.last24h).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k.replace("_", " ")} ${n}`).join(" · ")}</p> : null}
      <div className="grid grid-cols-3 gap-x-6 gap-y-4 mt-4">
        {([
          ["SCENES WRITTEN, 24 H", `${t.scenes.last24h.done ?? 0}`, "short conversations written for kept plans and warm run-ins in the last day"],
          ["SCENES DROPPED, 24 H", `${(t.scenes.last24h.filtered ?? 0) + (t.scenes.last24h.failed ?? 0)}`, "written but refused by the word checks, or unreadable"],
          ["SCENES ALL TIME", `${t.scenes.total}`, "conversations on record"],
          ["HAPPENING NOW", `${t.happenings.now}`, "ordinary events on at a place in town at this moment"],
          ["HAPPENINGS TODAY", `${t.happenings.today}`, "events on the town's schedule for today (a fixed daily list worked out from the date)"],
        ] as const).map(([k, v, hint]) => <div key={k} title={hint}><div className="label">{k}</div><div className="tele text-2xl text-signal">{v}</div></div>)}
      </div>
    </Panel>
  );
}
