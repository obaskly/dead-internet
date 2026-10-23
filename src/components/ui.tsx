import Link from "next/link";
import type { ReactNode } from "react";

export function Panel({ title, aside, children, className = "", bodyClass = "hud-body", live = false }: { title?: string; aside?: ReactNode; children: ReactNode; className?: string; bodyClass?: string; live?: boolean }) {
  return (
    <section className={`hud ${className}`}>
      {title ? (
        <header className="hud-head">
          {live ? <span className="dot" /> : null}
          <span className="label">{`// ${title}`}</span>
          <span className="ml-auto flex items-center gap-2">{aside}</span>
        </header>
      ) : null}
      <div className={bodyClass}>{children}</div>
    </section>
  );
}

export function Stat({ label, value, sub, tone = "signal" }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "signal" | "amber" | "ice" | "alert" }) {
  const color = { signal: "text-signal", amber: "text-amber", ice: "text-ice", alert: "text-alert" }[tone];
  return (
    <div>
      <div className="label">{label}</div>
      <div className={`tele text-2xl ${color} leading-tight`}>{value}</div>
      {sub ? <div className="text-[11px] text-dim mt-0.5">{sub}</div> : null}
    </div>
  );
}

export function Bar({ value, max = 1, tone = "signal" }: { value: number; max?: number; tone?: "signal" | "amber" | "alert" }) {
  const pct = Math.max(0, Math.min(100, (value / (max || 1)) * 100));
  return (
    <div className={`bar ${tone === "amber" ? "bar-amber" : tone === "alert" ? "bar-alert" : ""}`} role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
      <i style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Spark({ data, width = 180, height = 36, color = "#3dffa0" }: { data: number[]; width?: number; height?: number; color?: string }) {
  const max = Math.max(1, ...data);
  const step = width / Math.max(1, data.length - 1);
  const pts = data.map((v, i) => `${(i * step).toFixed(1)},${(height - 3 - (v / max) * (height - 8)).toFixed(1)}`);
  const area = `M0,${height} L${pts.join(" L")} L${width},${height} Z`;
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block max-w-full h-auto" role="img" aria-label="activity over the last hour">
      <defs>
        <linearGradient id="sg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={color} stopOpacity=".35" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient>
      </defs>
      <path d={area} fill="url(#sg)" />
      <polyline points={pts.join(" ")} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
      {data.length ? <circle cx={(data.length - 1) * step} cy={height - 3 - (data[data.length - 1] / max) * (height - 8)} r="2.5" fill={color} /> : null}
    </svg>
  );
}

export function SectionTitle({ kicker, title, children }: { kicker: string; title: string; children?: ReactNode }) {
  return (
    <div className="mb-5 page-in">
      <div className="label signal mb-2">{`// ${kicker}`}</div>
      <h1 className="display text-4xl sm:text-5xl glow">{title}</h1>
      {children ? <p className="text-dim mt-3 max-w-2xl">{children}</p> : null}
      <div className="rule mt-5" />
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="hud hud-flat p-8 text-center text-dim">{children}</div>;
}

export function TextLink({ href, children, className = "" }: { href: string; children: ReactNode; className?: string }) {
  return <Link href={href} className={`text-ice hover:underline underline-offset-4 ${className}`}>{children}</Link>;
}

export const STATUS_TONE: Record<string, string> = { unverified: "chip", corroborated: "chip-signal", debunked: "chip-alert", disputed: "chip-amber" };
