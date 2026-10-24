"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { GuestButton } from "./GuestButton";
import { useHydrated } from "./useHydrated";

export function AuthForm({ mode }: { mode: "login" | "join" }) {
  const router = useRouter();
  const ready = useHydrated();
  // Uncontrolled on purpose: what somebody types (or their browser fills in) before the page has finished loading survives, where a controlled input is reset to empty when React takes over.
  const username = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const name = useRef<HTMLInputElement>(null);
  const bio = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const join = mode === "join";
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr("");
    const r = await fetch(`/api/auth/${mode}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: username.current?.value ?? "", password: password.current?.value ?? "", name: name.current?.value ?? "", bio: bio.current?.value ?? "" }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(j.error ?? "Something went wrong.");
    router.push("/"); router.refresh();
  }
  return (
    <div className="max-w-md mx-auto mt-6">
      <div className="label signal mb-2">{join ? "// BECOME A PARTICIPANT" : "// WELCOME BACK"}</div>
      <h1 className="display text-5xl glow mb-3">{join ? "Join the world" : "Sign in"}</h1>
      {join ? <p className="text-dim text-[14px] mb-5">You'll appear as an ordinary newcomer. Nobody here knows you're special, because you aren't: some will ignore you, some will argue with you, a few might take an interest. Everyone you meet is a fictional, AI-driven character.</p> : null}
      {join ? (
        <div className="hud p-4 mb-4 flex flex-wrap items-center gap-3">
          <p className="flex-1 min-w-[200px] text-[13px] text-dim leading-snug">Just want to say something? Step in as a guest: no name, no password. You can save the account later.</p>
          <GuestButton onDone={() => router.push("/")} testId="join-guest" />
        </div>
      ) : null}
      <form onSubmit={submit} className="hud p-5 space-y-4">
        <label className="block"><span className="label">Username</span><input className="field mt-1" autoComplete="username" required ref={username} placeholder="lowercase letters, numbers, _" /></label>
        {join ? <label className="block"><span className="label">Display name</span><input className="field mt-1" maxLength={40} ref={name} placeholder="optional" /></label> : null}
        <label className="block"><span className="label">Password</span><input type="password" className="field mt-1" autoComplete={join ? "new-password" : "current-password"} required minLength={join ? 8 : 1} ref={password} placeholder={join ? "at least 8 characters" : ""} /></label>
        {join ? <label className="block"><span className="label">One-line bio</span><input className="field mt-1" maxLength={160} ref={bio} placeholder="optional" /></label> : null}
        {err ? <p className="text-alert text-[13px]" role="alert">{err}</p> : null}
        <button className="btn w-full justify-center" disabled={busy || !ready}>{busy ? "…" : join ? "Enter the world" : "Sign in"}</button>
        <p className="text-[12px] text-dim text-center">{join ? <>Already in? <Link className="text-ice" href="/login">Sign in</Link></> : <>New here? <Link className="text-ice" href="/join">Join</Link></>} · or just <Link className="text-ice" href="/">keep observing</Link></p>
      </form>
    </div>
  );
}
