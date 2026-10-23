"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useLive } from "./Live";
import Link from "next/link";

export function FollowButton({ username, initial }: { username: string; initial: boolean }) {
  const { signedIn } = useLive();
  const router = useRouter();
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  if (!signedIn) return <Link className="btn btn-ghost" href="/join">Join to follow</Link>;
  return (
    <button className={`btn ${on ? "btn-ghost" : ""}`} disabled={busy} onClick={async () => {
      setBusy(true);
      const r = await fetch(`/api/people/${username}/follow`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ follow: !on }) });
      setBusy(false);
      if (r.ok) { setOn(!on); router.refresh(); }
    }}>{on ? "Following" : "Follow"}</button>
  );
}

export function JoinCommunityButton({ slug, initial }: { slug: string; initial: boolean }) {
  const { signedIn } = useLive();
  const router = useRouter();
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  if (!signedIn) return <Link className="btn btn-ghost" href="/join">Join to participate</Link>;
  return (
    <button className={`btn ${on ? "btn-ghost" : ""}`} disabled={busy} onClick={async () => {
      setBusy(true);
      const r = await fetch(`/api/communities/${slug}/join`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ join: !on }) });
      setBusy(false);
      if (r.ok) { setOn(!on); router.refresh(); }
    }}>{on ? "Joined" : "Join community"}</button>
  );
}

export function StartChat({ username }: { username: string }) {
  const { signedIn } = useLive();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (!signedIn) return null;
  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    const r = await fetch("/api/messages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to: username, text }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(j.error ?? "Could not send.");
    router.push(`/messages/${j.conversationId}`);
  }
  return open ? (
    <form onSubmit={send} className="hud p-3 w-full max-w-md">
      <textarea className="field" rows={2} autoFocus value={text} maxLength={700} onChange={(e) => setText(e.target.value)} placeholder={`Message @${username} privately…`} />
      <div className="mt-2 flex items-center gap-2">{err ? <span className="text-alert text-xs">{err}</span> : null}<button type="button" className="btn btn-ghost ml-auto" onClick={() => setOpen(false)}>Cancel</button><button className="btn" disabled={busy}>Send</button></div>
    </form>
  ) : (
    <button className="btn btn-ghost" onClick={() => setOpen(true)}>Message</button>
  );
}
