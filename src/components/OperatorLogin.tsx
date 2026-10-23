"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/** Kept in its own module on purpose: a visitor who opens /control only downloads this, never the operator panel's code. */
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
      <p className="text-dim text-[14px]">This area is for whoever runs the server.</p>
      <label className="block"><span className="label">Operator token</span><input type="password" className="field mt-1" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" /></label>
      {err ? <p className="text-alert text-sm" role="alert">{err}</p> : null}
      <button className="btn">Unlock</button>
    </form>
  );
}
