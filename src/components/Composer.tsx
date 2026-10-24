"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useLive } from "./Live";
import { GuestButton } from "./GuestButton";

export function Composer({ communities = [], defaultCommunity, parentId, placeholder = "What's on your mind?", onPosted, compact = false }: {
  communities?: { slug: string; name: string }[]; defaultCommunity?: string; parentId?: string; placeholder?: string; onPosted?: (post: unknown) => void; compact?: boolean;
}) {
  const { signedIn } = useLive();
  const router = useRouter();
  const [text, setText] = useState("");
  const [community, setCommunity] = useState(defaultCommunity ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const MAX = 500;

  if (!signedIn) {
    // only replies get a hint; on the home feed, the header already offers Join / Sign in
    return parentId ? (
      <div className="text-dim text-[13px] flex flex-wrap items-center gap-x-3 gap-y-2">
        <GuestButton label="Reply as a guest" className="btn !py-1.5" testId="reply-guest" />
        <span>or <Link className="text-signal hover:underline" href="/login">sign in</Link> / <Link className="text-signal hover:underline" href="/join">join</Link></span>
      </div>
    ) : null;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setErr("");
    const r = await fetch("/api/posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, community: community || undefined, parentId }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(j.error ?? "Could not post.");
    setText("");
    onPosted?.(j.post);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className={compact ? "" : "hud p-3.5"}>
      <label className="sr-only" htmlFor={`c-${parentId ?? "new"}`}>Write something</label>
      <textarea id={`c-${parentId ?? "new"}`} className="field resize-none" rows={compact ? 2 : 3} maxLength={MAX} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder}
        onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") submit(e as unknown as React.FormEvent); }} />
      <div className="mt-2 flex flex-wrap items-center gap-3">
        {!parentId && communities.length ? (
          <select className="field !w-auto !py-1.5 text-[13px]" value={community} onChange={(e) => setCommunity(e.target.value)} aria-label="Community">
            <option value="">Town square</option>
            {communities.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
          </select>
        ) : null}
        <span className={`tele text-[11px] ${text.length > MAX - 40 ? "text-amber" : "text-faint"}`}>{text.length}/{MAX}</span>
        {err ? <span className="text-alert text-[12px]" role="alert">{err}</span> : null}
        <button className="btn ml-auto" disabled={busy || !text.trim()} type="submit">{busy ? "Posting…" : parentId ? "Reply" : "Post"}</button>
      </div>
    </form>
  );
}
