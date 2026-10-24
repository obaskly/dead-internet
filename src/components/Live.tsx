"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { EventView } from "@/server/queries/world";
import type { SimInfo } from "@/server/queries/social";
import { formatSim, formatSimDate } from "@/lib/time";

export interface LiveInit {
  sim: SimInfo;
  mode: "live" | "demo" | "paused";
  aiMessage: string;
  residents: number;
  activeRecently: number;
  posts: number;
  events: number;
  workerAlive: boolean;
  unread: number;
  recent: EventView[];
  signedIn: boolean;
  /** signed in with a password-free guest account */
  guest: boolean;
}

interface LiveCtx extends LiveInit {
  connected: boolean;
  subscribe: (fn: (e: EventView) => void) => () => void;
  setUnread: (n: number) => void;
}

const Ctx = createContext<LiveCtx | null>(null);
export const useLive = (): LiveCtx => {
  const c = useContext(Ctx);
  if (!c) throw new Error("LiveProvider missing");
  return c;
};

export function LiveProvider({ initial, children }: { initial: LiveInit; children: ReactNode }) {
  const [state, setState] = useState<LiveInit>(initial);
  const [connected, setConnected] = useState(false);
  const subs = useRef(new Set<(e: EventView) => void>());
  const [toasts, setToasts] = useState<EventView[]>([]);

  // Who is signed in comes from the server on every navigation or refresh, but this provider lives in the root layout and keeps its state:
  // without this, a visitor who just signed in or jumped in as a guest would still be treated as signed out until they reloaded the page.
  useEffect(() => {
    setState((s) => (s.signedIn === initial.signedIn && s.guest === initial.guest ? s : { ...s, signedIn: initial.signedIn, guest: initial.guest, unread: initial.unread }));
  }, [initial.signedIn, initial.guest, initial.unread]);

  useEffect(() => {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout>;
    let closed = false;
    const open = () => {
      es = new EventSource("/api/stream");
      es.onopen = () => setConnected(true);
      es.onerror = () => {
        setConnected(false);
        es?.close();
        if (!closed) retry = setTimeout(open, 3000);
      };
      es.addEventListener("tick", (ev) => {
        const d = JSON.parse((ev as MessageEvent).data);
        setState((s) => ({ ...s, sim: d.sim, mode: d.mode, aiMessage: d.ai?.message ?? "", residents: d.residents, activeRecently: d.activeRecently, posts: d.posts, events: d.events, workerAlive: d.workerAlive }));
      });
      es.addEventListener("world", (ev) => {
        const e = JSON.parse((ev as MessageEvent).data) as EventView;
        setState((s) => ({ ...s, recent: [e, ...s.recent].slice(0, 40) }));
        subs.current.forEach((fn) => fn(e));
        if (e.significance >= 5) {
          setToasts((t) => [e, ...t].slice(0, 3));
          setTimeout(() => setToasts((t) => t.filter((x) => x.id !== e.id)), 7000);
        }
      });
      es.addEventListener("dm", (ev) => {
        const d = JSON.parse((ev as MessageEvent).data);
        setState((s) => ({ ...s, unread: d.unread }));
      });
    };
    open();
    return () => {
      closed = true;
      clearTimeout(retry);
      es?.close();
    };
  }, []);

  const subscribe = useCallback((fn: (e: EventView) => void) => {
    subs.current.add(fn);
    return () => void subs.current.delete(fn);
  }, []);
  const setUnread = useCallback((n: number) => setState((s) => ({ ...s, unread: n })), []);
  const value = useMemo(() => ({ ...state, connected, subscribe, setUnread }), [state, connected, subscribe, setUnread]);

  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="fixed bottom-4 left-4 z-50 flex flex-col gap-2 max-w-sm" aria-live="polite" role="status">
        {toasts.map((t) => (
          <Link key={t.id} href={`/e/${t.id}`} className="hud flash-in block p-3 text-sm">
            <div className="label signal mb-1">{`// ${t.kind.replace(/_/g, " ")}`}</div>
            <div className="text-ink/90 leading-snug">{t.summary}</div>
          </Link>
        ))}
      </div>
    </Ctx.Provider>
  );
}

/** Current simulated time, ticking every second from the server's clock anchor. */
export function useSimNow(): number {
  const { sim } = useLive();
  const calc = useCallback(() => (sim.running ? sim.simMs + (Date.now() - sim.realMs) * sim.speed : sim.simMs), [sim]);
  // First render must match the server's HTML exactly (it was rendered at `sim.simMs`); real elapsed time is applied right after mount.
  const [now, setNow] = useState(sim.simMs);
  useEffect(() => {
    setNow(calc());
    const id = setInterval(() => setNow(calc()), 1000);
    return () => clearInterval(id);
  }, [calc]);
  return now;
}

export function ModeBadge() {
  const { mode, aiMessage, workerAlive, connected } = useLive();
  const tone = mode === "live" && workerAlive ? "chip-signal" : mode === "demo" ? "chip-amber" : "chip-alert";
  const label = !workerAlive ? "WORLD OFFLINE" : mode === "live" ? "LIVE" : mode === "demo" ? "DEMO MODE" : "PAUSED";
  const hint = !workerAlive ? "The world is offline right now; it will be back soon." : aiMessage || "The residents are active.";
  return (
    <span className={`chip ${tone}`} title={hint}>
      <span className={`dot ${mode === "live" && workerAlive ? "" : mode === "demo" ? "dot-amber" : "dot-alert"}`} />
      {label}
      {!connected ? <span className="text-faint">· reconnecting</span> : null}
    </span>
  );
}

/** Orbital dial: 24 hour ring with a day/night arc, a sweeping hour hand and a digital readout. */
export function SimClock({ size = 168 }: { size?: number }) {
  const now = useSimNow();
  const { sim } = useLive();
  const d = new Date(now);
  const h = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
  const ang = (h / 24) * 360;
  const R = 70;
  const pt = (deg: number, r: number) => [80 + r * Math.sin((deg * Math.PI) / 180), 80 - r * Math.cos((deg * Math.PI) / 180)];
  const arc = (a0: number, a1: number, r: number) => {
    const [x0, y0] = pt(a0, r);
    const [x1, y1] = pt(a1, r);
    return `M${x0.toFixed(2)},${y0.toFixed(2)} A${r},${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)},${y1.toFixed(2)}`;
  };
  const ticks = Array.from({ length: 48 }, (_, i) => i);
  return (
    <div className="flex flex-col items-center" aria-label={`Time ${formatSim(now)} UTC`}>
      <svg width={size} height={size} viewBox="0 0 160 160" role="img">
        <defs>
          <radialGradient id="core" cx="50%" cy="50%" r="50%"><stop offset="0" stopColor="#3dffa0" stopOpacity=".12" /><stop offset="1" stopColor="#3dffa0" stopOpacity="0" /></radialGradient>
        </defs>
        <circle cx="80" cy="80" r="74" fill="url(#core)" />
        <circle cx="80" cy="80" r="76" fill="none" stroke="#1b2a30" strokeWidth="1" />
        <path d={arc(0, 90, 62)} stroke="#ffb020" strokeOpacity=".0" fill="none" />
        <path d={arc(90, 270, 66)} stroke="#3dffa0" strokeOpacity=".55" strokeWidth="2" fill="none" />
        <path d={arc(270, 359.9, 66)} stroke="#5ad7ff" strokeOpacity=".28" strokeWidth="2" fill="none" />
        <path d={arc(0.1, 90, 66)} stroke="#5ad7ff" strokeOpacity=".28" strokeWidth="2" fill="none" />
        {ticks.map((i) => {
          const a = (i / 48) * 360;
          const major = i % 12 === 0;
          const mid = i % 2 === 0;
          const [x0, y0] = pt(a, R + 4);
          const [x1, y1] = pt(a, R + (major ? -4 : mid ? -0.5 : 1.5));
          return <line key={i} x1={x0} y1={y0} x2={x1} y2={y1} stroke={major ? "#3dffa0" : "#2d444c"} strokeWidth={major ? 1.4 : 1} />;
        })}
        {[["00", 0], ["06", 90], ["12", 180], ["18", 270]].map(([t, a]) => {
          const [x, y] = pt(a as number, 52);
          return <text key={t as string} x={x} y={y + 3} textAnchor="middle" fontSize="7.5" fill="#56645d" fontFamily="var(--font-mono)">{t}</text>;
        })}
        <g style={{ transition: "transform 1s linear", transformOrigin: "80px 80px", transform: `rotate(${ang}deg)` }}>
          <polygon points="80,22 76.5,29 83.5,29" fill="#3dffa0" />
          <circle cx="80" cy="12" r="3.6" fill="#3dffa0" />
          <circle cx="80" cy="12" r="3.6" fill="none" stroke="#3dffa0" style={{ transformOrigin: "80px 12px", animation: "ring-ping 2s ease-out infinite" }} />
        </g>
        <text x="80" y="86" textAnchor="middle" fontSize="19" fill="#e8efe9" fontFamily="var(--font-mono)" style={{ fontVariantNumeric: "tabular-nums" }}>{formatSim(now, false)}</text>
        <text x="80" y="101" textAnchor="middle" fontSize="6.6" fill="#8a9a92" fontFamily="var(--font-mono)" letterSpacing="1.1">{formatSimDate(now).toUpperCase()}</text>
        <text x="80" y="114" textAnchor="middle" fontSize="5.6" fill="#56645d" fontFamily="var(--font-mono)" letterSpacing="1.4">{sim.speed === 1 ? "UTC" : "WORLD TIME"}</text>
      </svg>
      <div className="label mt-1 flex items-center gap-1.5">
        <span className={`dot ${sim.running ? "" : "dot-amber"}`} />
        <span className="whitespace-nowrap">{sim.running ? (sim.speed === 1 ? "REAL TIME · UTC" : `×${sim.speed} · DAY ≈ ${(1440 / sim.speed).toFixed(sim.speed >= 24 ? 0 : 1)} MIN`) : "CLOCK FROZEN"}</span>
      </div>
    </div>
  );
}

export function Counter({ value, className = "" }: { value: number; className?: string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = from.current;
    const delta = value - start;
    if (delta === 0) return;
    const t0 = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / 900);
      const e = 1 - Math.pow(1 - p, 3);
      setShown(Math.round(start + delta * e));
      if (p < 1) raf = requestAnimationFrame(step);
      else from.current = value;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <span className={`tele ${className}`}>{shown.toLocaleString()}</span>;
}

export function LiveCounters() {
  const l = useLive();
  const items: [string, number, string][] = [["RESIDENTS", l.residents, "People living here"], ["ACTIVE", l.activeRecently, "Acted in the last 15 real minutes"], ["POSTS", l.posts, "Posts on record"], ["EVENTS", l.events, "Public world events"]];
  return (
    <div className="grid grid-cols-4 gap-x-3 w-full">
      {items.map(([k, v, t]) => (
        <div key={k} title={t}>
          <div className="label !text-[9px] !tracking-[.1em]">{k}</div>
          <Counter value={v} className="text-[22px] text-signal glow" />
        </div>
      ))}
    </div>
  );
}

/** A slow marquee of the most significant things that just happened. */
export function Ticker() {
  const { recent } = useLive();
  const items = recent.filter((e) => e.significance >= 3).slice(0, 14);
  if (!items.length) return null;
  const row = items.map((e) => (
    <Link key={e.id} href={`/e/${e.id}`} className="inline-flex items-center gap-2 px-5 whitespace-nowrap text-[12px] text-dim hover:text-ink">
      <span className={`mono text-[10px] ${e.significance >= 7 ? "text-alert" : e.significance >= 5 ? "text-amber" : "text-signal-dim"}`}>{e.kind.replace(/_/g, " ").toUpperCase()}</span>
      {e.summary.length > 110 ? `${e.summary.slice(0, 109)}…` : e.summary}
      <span className="text-faint">◆</span>
    </Link>
  ));
  return (
    <div className="overflow-hidden border-y border-line/80 bg-black/30" aria-label="Recent world events">
      <div className="marquee py-1.5">{row}{row}</div>
    </div>
  );
}

export function Typing({ label }: { label?: string }) {
  return (
    <span className="typing inline-flex items-center gap-1 text-dim text-xs" aria-live="polite">
      <span /><span /><span />
      {label ? <span className="ml-2 !bg-transparent !w-auto !h-auto !rounded-none !animate-none label">{label}</span> : null}
    </span>
  );
}

/** A small coloured dot (and word, on wider screens) for whether the world is running. */
export function LiveDot() {
  const { mode, aiMessage, workerAlive, connected } = useLive();
  const state = !workerAlive ? "offline" : mode === "live" ? "live" : mode === "demo" ? "demo" : "paused";
  const tone = state === "live" ? "dot" : state === "demo" || state === "paused" ? "dot dot-amber" : "dot dot-alert";
  const hint = !workerAlive ? "The world is offline right now; it will be back soon." : mode !== "live" ? aiMessage || "The residents are resting for a while." : connected ? "The world is running; this page updates live." : "Reconnecting to the live feed…";
  return (
    <span className="inline-flex items-center gap-1.5" title={hint}>
      <span className={tone} />
      <span className="hidden sm:inline mono text-[10.5px] tracking-[.14em] uppercase text-dim">{state}</span>
    </span>
  );
}

/** One quiet line above the feed: where, when, and how many people are around. */
export function LiveLine() {
  const now = useSimNow();
  const { residents, activeRecently } = useLive();
  return (
    <p className="text-[12.5px] text-dim flex flex-wrap items-center gap-x-2 gap-y-0.5">
      <span>Port Vesper</span><span className="text-faint">·</span>
      <span suppressHydrationWarning className="mono">{formatSim(now)} UTC</span><span className="text-faint">·</span>
      <span>{residents} residents{activeRecently ? `, ${activeRecently} active just now` : ""}</span>
    </p>
  );
}
