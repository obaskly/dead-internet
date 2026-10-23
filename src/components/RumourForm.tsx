"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useLive } from "./Live";

const MIN = 15;
const MAX = 140;

export function RumourForm({ gossip }: { gossip: { name: string; username: string } | null }) {
  const { signedIn } = useLive();
  const router = useRouter();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  if (!gossip) return <p className="text-dim text-[14px]">Nobody in town is listening for gossip right now. Check back later.</p>;
  if (!signedIn) {
    return (
      <p className="text-dim text-[14px]">
        <Link className="text-signal hover:underline" href="/join">Join</Link> or <Link className="text-signal hover:underline" href="/login">sign in</Link> to whisper a rumour to {gossip.name}.
      </p>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || text.trim().length < MIN) return;
    setBusy(true);
    setErr("");
    const r = await fetch("/api/rumours", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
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
        placeholder="Someone saw the mayor buying forty traffic cones…" onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") submit(e as unknown as React.FormEvent); }}
      />
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <span className={`tele text-[11px] ${n > MAX - 20 ? "text-amber" : "text-faint"}`}>{n}/{MAX}</span>
        {err ? <span className="text-alert text-[12px]" role="alert">{err}</span> : null}
        <button className="btn ml-auto" disabled={busy || n < MIN} type="submit">{busy ? "Whispering…" : "Plant the rumour"}</button>
      </div>
      <p className="text-faint text-[12px] mt-3 max-w-xl">Make something up about life in Port Vesper. What you write becomes public: anyone can read it, and the town may repeat, believe or debunk it. No @handles, links or anything cruel, and nothing about computers or bots. Three a day.</p>
    </form>
  );
}
