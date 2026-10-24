"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useHydrated } from "./useHydrated";

/**
 * One tap, no password: makes the visitor an ordinary newcomer ("Guest 1234") and signs this browser in, right where they are. The page
 * refreshes in place, so a reply box, a rumour form or a follow button simply appears. The account can be claimed (given a password) later.
 */
export function GuestButton({ label = "Jump in as a guest", className = "btn", onDone, testId = "guest-join" }: { label?: string; className?: string; onDone?: () => void; testId?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const ready = useHydrated();

  async function go() {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const r = await fetch("/api/auth/guest", { method: "POST" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        setErr(j.error ?? "Couldn't do that just now. Please try again.");
        setBusy(false);
        return;
      }
      onDone?.();
      router.refresh();
    } catch {
      setErr("Couldn't reach the server. Please try again.");
    }
    setBusy(false);
  }

  return (
    <span className="inline-flex flex-col items-stretch gap-1">
      <button type="button" className={className} onClick={go} disabled={busy || !ready} data-testid={testId}>{busy ? "…" : label}</button>
      {err ? <span className="text-alert text-[12px]" role="alert" data-testid="guest-error">{err}</span> : null}
    </span>
  );
}
