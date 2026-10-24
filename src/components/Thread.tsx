"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Avatar } from "./Avatar";
import { Typing, useSimNow, useLive } from "./Live";
import { simAgo } from "@/lib/time";

interface Msg { id: string; mine: boolean; text: string; simTime: number; read: boolean }
interface Conv { id: string; other: { username: string; name: string; avatarSeed: string; occupation: string; isHuman: boolean }; messages: Msg[]; typing: boolean; presence?: string }

export function Thread({ initial }: { initial: Conv }) {
  const [conv, setConv] = useState(initial);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const now = useSimNow();
  const { setUnread } = useLive();

  useEffect(() => {
    const t = setInterval(async () => {
      const r = await fetch(`/api/messages/${conv.id}`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
      if (r) { setConv(r); setUnread(0); }
    }, 2200);
    return () => clearInterval(t);
  }, [conv.id, setUnread]);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [conv.messages.length, conv.typing]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true); setErr("");
    const r = await fetch("/api/messages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: conv.other.username, text: body }) });
    setBusy(false);
    if (!r.ok) return setErr((await r.json().catch(() => ({}))).error ?? "Could not send.");
    setText("");
    const fresh = await fetch(`/api/messages/${conv.id}`).then((x) => x.json()).catch(() => null);
    if (fresh) setConv(fresh);
  }

  return (
    <div className="hud flex flex-col h-[calc(100vh-230px)] min-h-[420px]">
      <header className="hud-head">
        <Link href={`/u/${conv.other.username}`} className="flex items-center gap-2.5"><Avatar seed={conv.other.avatarSeed} size={32} human={conv.other.isHuman} /><div><div className="text-[14px] font-semibold leading-tight">{conv.other.name}</div><div className="mono text-[11px] text-dim">@{conv.other.username} · {conv.other.occupation}</div></div></Link>
      </header>
      {conv.presence ? <div className="px-4 py-1.5 text-[12px] text-dim border-b border-line" data-testid="presence">{conv.presence}</div> : null}
      <div className="flex-1 overflow-y-auto p-4 space-y-3" aria-live="polite">
        {conv.messages.length === 0 ? <p className="text-dim text-sm text-center mt-8">No messages yet. They may not answer right away, and that's part of the world.</p> : null}
        {conv.messages.map((m) => (
          <div key={m.id} className={`flex ${m.mine ? "justify-end" : "justify-start"}`}>
            <div className={`max-w-[78%] px-3.5 py-2 text-[14.5px] border ${m.mine ? "border-signal/40 bg-signal/[.07]" : "border-line bg-white/[.025]"}`} style={{ clipPath: m.mine ? "polygon(0 0,100% 0,100% calc(100% - 8px),calc(100% - 8px) 100%,0 100%)" : "polygon(8px 0,100% 0,100% 100%,0 100%,0 8px)" }}>
              <div className="prose-post">{m.text}</div>
              <div className="mono text-[10px] text-faint mt-1 text-right">{simAgo(m.simTime, now)}{m.mine ? (m.read ? " · read" : " · sent") : ""}</div>
            </div>
          </div>
        ))}
        {conv.typing ? <div className="flex"><div className="border border-line px-3.5 py-2.5 bg-white/[.025]"><Typing label="typing" /></div></div> : null}
        <div ref={end} />
      </div>
      <form onSubmit={send} className="border-t border-line p-3 flex gap-2 items-end">
        <label className="sr-only" htmlFor="dm">Message</label>
        <textarea id="dm" className="field resize-none" rows={2} maxLength={700} value={text} onChange={(e) => setText(e.target.value)} placeholder={`Message ${conv.other.name.split(" ")[0]}…`} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(e as unknown as React.FormEvent); } }} />
        <button className="btn" disabled={busy || !text.trim()}>Send</button>
      </form>
      {err ? <div className="px-3 pb-2 text-alert text-xs" role="alert">{err}</div> : null}
    </div>
  );
}
