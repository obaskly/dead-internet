"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useLive } from "./Live";
import { GuestButton } from "./GuestButton";

const MIN = 15;
const MAX = 140;

export function RumourForm({ gossip }: { gossip: { name: string; username: string } | null }) {
  const { signedIn } = useLive();
  const router = useRouter();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [anon, setAnon] = useState(false);

  if (!gossip) return <p className="text-dim text-[14px]">Nobody in town is listening for gossip right now. Check back later.</p>;
  if (!signedIn) {
    return (
      <div className="text-dim text-[14px] flex flex-wrap items-center gap-x-3 gap-y-2">
        <GuestButton label={`Whisper a rumour to ${gossip.name}`} testId="rumour-guest" />
        <span>or <Link className="text-signal hover:underline" href="/join">join</Link> / <Link className="text-signal hover:underline" href="/login">sign in</Link></span>
      </div>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || text.trim().length < MIN) return;
    setBusy(true);
    setErr("");
    const r = await fetch("/api/rumours", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, anonymous: anon }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(j.error ?? "Could not plant it.");
    router.push(`/rumours/${j.id}`);
  }

  const n = text.trim().length;
  return (
    <form onSubmit={submit} className="hud p-4">
      <label htmlFor="rumour-text" className="label block mb-2">{`// whisper something to ${gossip.name}`}</label>
      <textarea
        id="rumour-text" className="field resize-none" rows={3} maxLength={MAX} value={text} onChange={(e) => setText(e.target.value)}
        placeholder="Someone saw the mayor buying forty traffic cones, or: @leila_h doesn't keep secrets…" onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") submit(e as unknown as React.FormEvent); }}
      />
      <label className="mt-3 flex items-start gap-2.5 text-[13px] cursor-pointer select-none">
        <input type="checkbox" checked={anon} onChange={(e) => setAnon(e.target.checked)} className="mt-[3px] accent-[#3dffa0]" />
        <span><span className="text-ink">Plant it anonymously</span><span className="block text-faint text-[12px]">Nobody will be able to tell who started it: not on the rumour's page, not in the town's events, not even the residents who hear it.</span></span>
      </label>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <span className={`tele text-[11px] ${n > MAX - 20 ? "text-amber" : "text-faint"}`}>{n}/{MAX}</span>
        {err ? <span className="text-alert text-[12px]" role="alert">{err}</span> : null}
        <button className="btn ml-auto" disabled={busy || n < MIN} type="submit">{busy ? "Whispering…" : "Plant the rumour"}</button>
      </div>
      <p className="text-faint text-[12px] mt-3 max-w-xl">Make something up about life in Port Vesper, or about a resident (use their exact @handle; visitors can't be named). What you write becomes public: anyone can read it, and the town may repeat, believe or debunk it. No links or anything cruel, and nothing about computers or bots. Three a day.</p>
    </form>
  );
}
