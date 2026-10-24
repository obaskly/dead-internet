"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useLive } from "./Live";
import { GuestButton } from "./GuestButton";

/** Puts your case to the spotter in public: a post that tags him, which is what he rules on. */
export function SpotterTest({ username, name }: { username: string; name: string }) {
  const { signedIn } = useLive();
  const router = useRouter();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [sent, setSent] = useState<string | null>(null);

  if (!signedIn) {
    return (
      <div className="text-dim text-[14px] flex flex-wrap items-center gap-x-3 gap-y-2">
        <GuestButton label={`Be tested by ${name}`} testId="spotter-guest" />
        <span>or <Link className="text-signal hover:underline" href="/join">join</Link> / <Link className="text-signal hover:underline" href="/login">sign in</Link></span>
      </div>
    );
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !text.trim()) return;
    setBusy(true);
    setErr("");
    const r = await fetch("/api/posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: `@${username} ${text.trim()}` }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(j.error ?? "Could not post.");
    setText("");
    setSent(j.post?.id ?? "");
    router.refresh();
  }
  return (
    <form onSubmit={submit} className="hud p-4">
      <label htmlFor="spotter-text" className="label block mb-2">{`// make your case to ${name}`}</label>
      <textarea id="spotter-text" className="field resize-none" rows={3} maxLength={400} value={text} onChange={(e) => setText(e.target.value)} placeholder="What I had for breakfast, and it wasn't toast…" />
      <div className="mt-2 flex flex-wrap items-center gap-3">
        {err ? <span className="text-alert text-[12px]" role="alert">{err}</span> : null}
        {sent !== null ? <span className="text-signal text-[12px]">Sent. {name} will get round to you: his ruling lands on this page. {sent ? <Link className="underline" href={`/p/${sent}`}>See your post</Link> : null}</span> : null}
        <button className="btn ml-auto" disabled={busy || !text.trim()} type="submit">{busy ? "Posting…" : "Submit to the test"}</button>
      </div>
      <p className="text-faint text-[12px] mt-3 max-w-xl">This posts publicly and tags him. He may take a while: he has other people to distrust. Rulings can change if you give him a reason to.</p>
    </form>
  );
}
