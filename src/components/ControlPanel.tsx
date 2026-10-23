"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Panel } from "./ui";
import { KeyTable, UsagePanel, type Status } from "./Observatory";
import { Counter } from "./Live";

interface Def { key: string; type: string; value: unknown; group: string; label: string; help: string; options?: string[]; min?: number; max?: number }
interface Overview {
  status: Status;
  actions: { id: string; username: string; name: string; action: string; status: string; reason: string; target: string; text: string; innerThought: string; trigger: string; tokensIn: number; tokensOut: number; latencyMs: number; createdReal: number }[];
  failedJobs: { id: string; kind: string; attempts: number; maxAttempts: number; error: string; username: string | null }[];
  settings: Def[];
  searches: { query: string; status: string; costUsd: number; createdReal: number; username: string }[];
}

export function OperatorLogin() {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [err, setErr] = useState("");
  return (
    <form className="hud p-5 max-w-md space-y-4" onSubmit={async (e) => {
      e.preventDefault(); setErr("");
      const r = await fetch("/api/admin/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
      if (r.ok) router.refresh(); else setErr((await r.json().catch(() => ({}))).error ?? "Denied.");
    }}>
      <p className="text-dim text-[14px]">This area is for whoever runs the server. Enter the operator token (set via <code className="mono text-signal">ADMIN_TOKEN</code>, or found in <code className="mono text-signal">data/admin_token</code> on first run).</p>
      <label className="block"><span className="label">Operator token</span><input type="password" className="field mt-1" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" /></label>
      {err ? <p className="text-alert text-sm" role="alert">{err}</p> : null}
      <button className="btn">Unlock</button>
    </form>
  );
}

const GROUPS: [string, string][] = [["simulation", "SIMULATION"], ["agents", "AGENTS"], ["llm", "MODEL & THROUGHPUT"], ["budget", "BUDGET & LIMITS"], ["pricing", "COST ESTIMATION"], ["world", "WORLD"]];

export function ControlPanel() {
  const router = useRouter();
  const [o, setO] = useState<Overview | null>(null);
  const [draft, setDraft] = useState<Record<string, string | boolean>>({});
  const [msg, setMsg] = useState("");
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/admin/overview");
    if (r.status === 401) return router.refresh();
    if (r.ok) setO(await r.json());
  }, [router]);
  useEffect(() => { load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [load]);

  const post = useCallback(async (url: string, body: unknown, ok = "Done.") => {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? ok : j.error ?? "Failed.");
    setTimeout(() => setMsg(""), 4000);
    await load();
    return r.ok;
  }, [load]);

  const byGroup = useMemo(() => { const m = new Map<string, Def[]>(); for (const d of o?.settings ?? []) (m.get(d.group) ?? m.set(d.group, []).get(d.group)!).push(d); return m; }, [o]);
  if (!o) return <p className="text-dim">Loading…</p>;
  const s = o.status;
  const running = s.settings.running;
  const val = (d: Def) => (draft[d.key] !== undefined ? draft[d.key] : (d.value as string | boolean));
  const dirty = (g: string) => (byGroup.get(g) ?? []).filter((d) => draft[d.key] !== undefined);

  return (
    <div className="space-y-5">
      {msg ? <div className="hud p-3 text-sm flash-in signal fixed top-24 right-4 z-50" role="status">{msg}</div> : null}
      <div className="grid lg:grid-cols-3 gap-5">
        <Panel title="SIMULATION" live={running}>
          <div className="flex items-center gap-3 mb-4"><span className={`dot ${running ? "" : "dot-amber"}`} /><span className="tele text-lg">{running ? "RUNNING" : "PAUSED"}</span><span className="label ml-auto">worker: {s.scheduler.workerAlive ? "alive" : "offline"}</span></div>
          <div className="flex flex-wrap gap-2">
            <button className="btn" disabled={running} onClick={() => post("/api/admin/sim", { action: "resume" }, "Resumed.")}>Start / resume</button>
            <button className="btn btn-warn" disabled={!running} onClick={() => post("/api/admin/sim", { action: "pause" }, "Paused: no new autonomous actions will start.")}>Pause</button>
          </div>
          <div className="mt-5"><div className="label mb-1">Clock speed · ×{String(val(o.settings.find((d) => d.key === "sim.speed")!))}</div>
            <input type="range" min={1} max={240} className="w-full accent-[#3dffa0]" value={Number(val(o.settings.find((d) => d.key === "sim.speed")!))} onChange={(e) => setDraft({ ...draft, "sim.speed": e.target.value })} />
            <div className="flex justify-between items-center"><span className="label">{Number(val(o.settings.find((d) => d.key === "sim.speed")!) || 1) === 1 ? "real time (UTC)" : `1 sim day ≈ ${(1440 / Number(val(o.settings.find((d) => d.key === "sim.speed")!) || 1)).toFixed(0)} real min`}</span><button className="btn !py-1" disabled={draft["sim.speed"] === undefined} onClick={async () => { if (await post("/api/admin/settings", { patch: { "sim.speed": Number(draft["sim.speed"]) } }, "Speed updated.")) setDraft(({ "sim.speed": _x, ...r }) => r); }}>Apply</button></div>
          </div>
        </Panel>
        <Panel title="WORKER & QUEUE">
          <div className="grid grid-cols-2 gap-4">
            {([["QUEUED", s.scheduler.queue?.queued ?? 0], ["DUE NOW", s.scheduler.queue?.due ?? 0], ["IN FLIGHT", s.scheduler.inFlight], ["DEAD-LETTERED", s.scheduler.queue?.dead ?? 0]] as [string, number][]).map(([k, v]) => <div key={k}><div className="label">{k}</div><Counter value={v} className={`text-2xl ${k === "DEAD-LETTERED" && v ? "text-alert" : "text-signal"}`} /></div>)}
          </div>
          <div className="mt-3 text-[12px] text-dim">requests this minute: <b className="tele text-ink">{s.scheduler.rpmUsed}/{s.scheduler.maxRpm}</b> · tick {s.scheduler.tickMs ?? "—"}ms</div>
          {s.scheduler.lastError ? <div className="mt-2 text-[12px] text-alert break-words">last error: {s.scheduler.lastError}</div> : null}
          {s.ai.state !== "ok" ? <div className="mt-2 chip chip-amber">AI state: {s.ai.state}</div> : null}
          {s.ai.model ? <div className="mt-3 flex flex-wrap gap-2"><span className="chip chip-signal">{s.ai.model}</span><span className="chip">effort: {s.ai.effort}</span><span className="chip">thinking: {s.ai.thinking}</span>{s.ai.servedModels?.length ? <span className={`chip ${s.ai.servedModels.every((m) => m.model === s.ai.model) ? "" : "chip-amber"}`} title="Model the API reported serving the last 6 hours of calls">served: {s.ai.servedModels.map((m) => m.model).join(", ")}</span> : null}</div> : null}
          <div className="mt-3 label">maintenance: {Object.entries(s.scheduler.maintenance ?? {}).map(([k, v]) => `${k}=${v}`).join(" · ") || "—"}</div>
        </Panel>
        <Panel title="API KEYS" aside={<button className="btn btn-ghost !py-0.5 !text-[10px]" onClick={() => post("/api/admin/keys", {}, "Asked the worker to re-check all keys.")}>re-check</button>}><KeyTable keys={s.keys} admin /></Panel>
      </div>

      <div className="grid xl:grid-cols-[minmax(0,1fr)_380px] gap-5">
        <div className="space-y-5 min-w-0">
          {GROUPS.map(([g, title]) => (byGroup.get(g)?.length ? (
            <Panel key={g} title={title} aside={dirty(g).length ? <button className="btn !py-0.5 !text-[10px]" onClick={async () => {
              const patch: Record<string, unknown> = {};
              for (const d of dirty(g)) patch[d.key] = d.type === "bool" ? draft[d.key] : d.type === "int" || d.type === "float" ? Number(draft[d.key]) : draft[d.key];
              if (await post("/api/admin/settings", { patch }, "Saved.")) setDraft((cur) => { const c = { ...cur }; for (const k of Object.keys(patch)) delete c[k]; return c; });
            }}>Save {dirty(g).length}</button> : null}>
              <div className="grid sm:grid-cols-2 gap-x-6 gap-y-4">
                {byGroup.get(g)!.map((d) => (
                  <label key={d.key} className="block" title={d.help}>
                    <span className="label">{d.label}</span>
                    {d.type === "bool" ? (
                      <div className="mt-1"><button type="button" role="switch" aria-checked={!!val(d)} className={`btn ${val(d) ? "" : "btn-ghost"} !py-1`} onClick={() => setDraft({ ...draft, [d.key]: !val(d) })}>{val(d) ? "On" : "Off"}</button></div>
                    ) : d.type === "enum" ? (
                      <select className="field mt-1" value={String(val(d))} onChange={(e) => setDraft({ ...draft, [d.key]: e.target.value })}>{d.options!.map((x) => <option key={x}>{x}</option>)}</select>
                    ) : (
                      <input className="field mt-1" type={d.type === "string" ? "text" : "number"} step={d.type === "float" ? "any" : 1} min={d.min} max={d.max} value={String(val(d))} onChange={(e) => setDraft({ ...draft, [d.key]: e.target.value })} />
                    )}
                    <span className="block text-[11px] text-faint mt-1 leading-snug">{d.help}</span>
                  </label>
                ))}
              </div>
            </Panel>
          ) : null))}
        </div>
        <div className="space-y-5 min-w-0">
          <UsagePanel s={s} />
          <Panel title="FAILED JOBS" aside={o.failedJobs.length ? <button className="btn btn-warn !py-0.5 !text-[10px]" onClick={() => post("/api/admin/jobs", { all: true }, "Retrying eligible jobs.")}>retry all</button> : null}>
            {o.failedJobs.length === 0 ? <p className="text-dim text-[13px]">No dead-lettered jobs.</p> : (
              <ul className="space-y-3">{o.failedJobs.map((j) => <li key={j.id} className="text-[12.5px]"><div className="flex items-center gap-2"><span className="chip chip-alert">{j.kind}</span><span className="mono text-dim">{j.username ? `@${j.username}` : ""}</span><button className="btn btn-ghost !py-0.5 !text-[10px] ml-auto" onClick={() => post("/api/admin/jobs", { id: j.id }, "Retrying.")}>retry</button></div><div className="text-faint mt-1 break-words">{j.attempts}/{j.maxAttempts} · {j.error}</div></li>)}</ul>
            )}
          </Panel>
          <Panel title="RECENT WEB LOOKUPS">
            {o.searches.length === 0 ? <p className="text-dim text-[13px]">None yet.</p> : <ul className="space-y-2 text-[12.5px]">{o.searches.map((x, i) => <li key={i}><span className="mono text-dim">@{x.username}</span> <span className={`chip ${x.status === "ok" ? "chip-signal" : x.status === "blocked" ? "chip-amber" : ""}`}>{x.status}</span> “{x.query}”</li>)}</ul>}
          </Panel>
          <Panel title="BUCKET / DURABLE MEMORY">
            {s.backup && (s.backup as any).enabled ? <pre className="text-[11px] text-dim whitespace-pre-wrap break-words mono">{JSON.stringify(s.backup, null, 1)}</pre> : <p className="text-dim text-[13px]">No bucket attached. Set the <code className="mono">BUCKET_*</code> variables to keep every character's memory outside the local disk.</p>}
          </Panel>
          <Panel title="DANGER ZONE"><p className="text-[12.5px] text-dim leading-relaxed">To wipe the local world and every memory, stop the worker and run <code className="mono text-alert">npm run db:reset -- --yes</code> on the server. It is deliberately not a button.</p>
            <button className="btn btn-ghost mt-3" onClick={async () => { await fetch("/api/admin/login", { method: "DELETE" }); router.refresh(); }}>Lock operator panel</button></Panel>
        </div>
      </div>

      <Panel title="RECENT AUTONOMOUS ACTIONS" aside={<span className="label">click a row for the reasoning</span>} bodyClass="p-0">
        <div className="overflow-x-auto"><table className="w-full text-[12.5px]">
          <thead><tr className="label text-left"><th className="p-2.5 font-normal">resident</th><th className="font-normal">action</th><th className="font-normal">status</th><th className="font-normal">what</th><th className="font-normal text-right pr-3">tokens</th></tr></thead>
          <tbody>{o.actions.map((a) => (
            <>
              <tr key={a.id} className="border-t border-line/60 hover:bg-white/[.03] cursor-pointer" onClick={() => setOpen(open === a.id ? null : a.id)}>
                <td className="p-2.5 mono whitespace-nowrap">@{a.username}</td><td className="whitespace-nowrap">{a.action}</td>
                <td><span className={`chip ${a.status === "executed" ? "chip-signal" : a.status === "skipped" ? "" : "chip-amber"}`}>{a.status}</span></td>
                <td className="text-dim max-w-[420px] truncate">{a.text || a.reason || a.trigger}</td><td className="tele text-right pr-3 text-faint">{a.tokensIn}/{a.tokensOut}</td>
              </tr>
              {open === a.id ? <tr key={`${a.id}-d`} className="bg-black/30"><td colSpan={5} className="p-3 text-[12.5px] space-y-1"><div><span className="label mr-2">why now</span>{a.trigger || "—"}</div><div><span className="label mr-2">inner thought</span><i className="text-dim">{a.innerThought || "—"}</i></div>{a.reason ? <div><span className="label mr-2">note</span>{a.reason}</div> : null}<div className="text-faint tele">{a.latencyMs}ms · target {a.target || "—"}</div></td></tr> : null}
            </>
          ))}</tbody>
        </table></div>
      </Panel>
    </div>
  );
}
