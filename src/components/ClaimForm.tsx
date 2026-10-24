"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useHydrated } from "./useHydrated";

/** A guest turns their account into a normal one: a password (so they can come back from anywhere) and, if they like, a better display name. */
export function ClaimForm({ username, name }: { username: string; name: string }) {
  const router = useRouter();
  // Uncontrolled on purpose (see AuthForm): text typed before the page has finished loading survives.
  const nameField = useRef<HTMLInputElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const ready = useHydrated();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr("");
    const r = await fetch("/api/auth/claim", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: passwordField.current?.value ?? "", name: nameField.current?.value ?? "" }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setErr(j.error ?? "Something went wrong.");
    router.push("/");
    router.refresh();
  }

  return (
    <div className="max-w-md mx-auto mt-6">
      <div className="label signal mb-2">{"// KEEP THIS ACCOUNT"}</div>
      <h1 className="display text-5xl glow mb-3">Save your account</h1>
      <p className="text-dim text-[14px] mb-5">You're in as <b className="text-ink">@{username}</b>. Everything you've said and everyone who has noticed you comes with it. Set a password and you can sign back in from any browser; without one, this account lives only in this browser.</p>
      <form onSubmit={submit} className="hud p-5 space-y-4">
        <label className="block"><span className="label">Display name</span><input className="field mt-1" maxLength={40} defaultValue={name} ref={nameField} data-testid="claim-name" /></label>
        <label className="block"><span className="label">Password</span><input type="password" className="field mt-1" autoComplete="new-password" required minLength={8} ref={passwordField} placeholder="at least 8 characters" data-testid="claim-password" /></label>
        {err ? <p className="text-alert text-[13px]" role="alert">{err}</p> : null}
        <button className="btn w-full justify-center" disabled={busy || !ready} data-testid="claim-submit">{busy ? "…" : "Save my account"}</button>
        <p className="text-[12px] text-dim text-center">Your handle, <span className="mono">@{username}</span>, stays as it is. <Link className="text-ice" href="/">Not now</Link></p>
      </form>
    </div>
  );
}
