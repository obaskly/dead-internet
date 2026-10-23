import type { ReactNode } from "react";

export const fmt = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 10_000 ? `${(n / 1000).toFixed(1)}k` : n.toLocaleString());
export const usd = (n: number) => `$${n < 0.1 ? n.toFixed(4) : n.toFixed(2)}`;
export const dur = (ms: number | null) => (ms === null ? "—" : ms < 60_000 ? `${Math.round(ms / 1000)}s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)}m` : `${(ms / 3_600_000).toFixed(1)}h`);

export function Row({ k, v, tone }: { k: string; v: ReactNode; tone?: string }) {
  return <div className="flex items-baseline justify-between gap-3 py-1 border-b border-line/40 last:border-0"><span className="label">{k}</span><span className={`tele text-[13px] ${tone ?? ""}`}>{v}</span></div>;
}
