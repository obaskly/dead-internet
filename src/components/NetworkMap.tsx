"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { hashString } from "@/server/util/rng";

interface N { id: string; name: string; avatarSeed: string; human: boolean; occupation: string; x: number; y: number; vx: number; vy: number; deg: number }
const PALETTE = ["#3dffa0", "#5ad7ff", "#ffb020", "#c792ff", "#ff7a90", "#9cf26b", "#ffd36e", "#6ee7d8"];

/** The social graph as a living neural map: a small force simulation drawn in SVG. Edges mean "these two know each other", nothing more. */
export function NetworkMap({ nodes, links, height = 460 }: { nodes: { id: string; name: string; avatarSeed: string; human: boolean; occupation: string }[]; links: { s: string; t: string; w: number }[]; height?: number }) {
  const router = useRouter();
  const W = 900;
  const sim = useRef<N[]>([]);
  const [, tick] = useState(0);
  const [hover, setHover] = useState<string | null>(null);
  const idx = useMemo(() => new Map(nodes.map((n, i) => [n.id, i])), [nodes]);

  useMemo(() => {
    const deg = new Map<string, number>();
    for (const l of links) { deg.set(l.s, (deg.get(l.s) ?? 0) + 1); deg.set(l.t, (deg.get(l.t) ?? 0) + 1); }
    sim.current = nodes.map((n, i) => {
      const a = (i / Math.max(1, nodes.length)) * Math.PI * 2;
      return { ...n, x: W / 2 + Math.cos(a) * 250, y: height / 2 + Math.sin(a) * 160, vx: 0, vy: 0, deg: deg.get(n.id) ?? 0 };
    });
  }, [nodes, links, height]);

  useEffect(() => {
    let raf = 0;
    let alpha = 1;
    let last = 0;
    const step = () => {
      const ns = sim.current;
      for (let i = 0; i < ns.length; i++) {
        for (let j = i + 1; j < ns.length; j++) {
          let dx = ns[i].x - ns[j].x, dy = ns[i].y - ns[j].y;
          let d2 = dx * dx + dy * dy + 0.01;
          if (d2 > 90000) continue;
          const f = (2600 / d2) * alpha;
          const d = Math.sqrt(d2);
          dx /= d; dy /= d;
          ns[i].vx += dx * f; ns[i].vy += dy * f; ns[j].vx -= dx * f; ns[j].vy -= dy * f;
        }
      }
      for (const l of links) {
        const a = ns[idx.get(l.s) ?? -1], b = ns[idx.get(l.t) ?? -1];
        if (!a || !b) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.sqrt(dx * dx + dy * dy) + 0.01;
        const k = (d - (70 + (1 - l.w) * 90)) * 0.012 * alpha;
        a.vx += (dx / d) * k; a.vy += (dy / d) * k; b.vx -= (dx / d) * k; b.vy -= (dy / d) * k;
      }
      for (const n of ns) {
        n.vx += (W / 2 - n.x) * 0.0025 * alpha; n.vy += (height / 2 - n.y) * 0.004 * alpha;
        n.vx *= 0.82; n.vy *= 0.82;
        n.x = Math.max(24, Math.min(W - 24, n.x + n.vx)); n.y = Math.max(24, Math.min(height - 24, n.y + n.vy));
      }
      alpha = Math.max(0.025, alpha * 0.985);
    };
    for (let i = 0; i < 260; i++) step(); // settle before first paint
    const loop = (t: number) => {
      step();
      if (t - last > 33) { last = t; tick((x) => x + 1); }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [links, idx, height]);

  const ns = sim.current;
  const hot = hover ? new Set([hover, ...links.filter((l) => l.s === hover || l.t === hover).flatMap((l) => [l.s, l.t])]) : null;
  const hn = hover ? ns[idx.get(hover) ?? -1] : null;
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${height}`} className="w-full h-auto block" role="img" aria-label={`Social network map of ${nodes.length} people`}>
        <defs>
          <radialGradient id="mapglow" cx="50%" cy="50%" r="60%"><stop offset="0" stopColor="#3dffa0" stopOpacity=".07" /><stop offset="1" stopColor="#3dffa0" stopOpacity="0" /></radialGradient>
        </defs>
        <rect width={W} height={height} fill="url(#mapglow)" />
        {[0.25, 0.5, 0.75].map((r) => <ellipse key={r} cx={W / 2} cy={height / 2} rx={W * r * 0.56} ry={height * r * 0.5} fill="none" stroke="#3dffa0" strokeOpacity=".05" strokeDasharray="2 6" />)}
        {links.map((l, i) => {
          const a = ns[idx.get(l.s) ?? -1], b = ns[idx.get(l.t) ?? -1];
          if (!a || !b) return null;
          const on = !hot || (hot.has(l.s) && hot.has(l.t));
          return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#3dffa0" strokeOpacity={on ? 0.1 + l.w * 0.4 : 0.03} strokeWidth={0.6 + l.w * 1.2} />;
        })}
        {ns.map((n) => {
          const c = PALETTE[hashString(n.avatarSeed) % PALETTE.length];
          const r = 4 + Math.min(8, n.deg * 0.55);
          const on = !hot || hot.has(n.id);
          return (
            <g key={n.id} transform={`translate(${n.x.toFixed(1)},${n.y.toFixed(1)})`} opacity={on ? 1 : 0.25} style={{ cursor: "pointer" }}
              onMouseEnter={() => setHover(n.id)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(n.id)} onBlur={() => setHover(null)}
              onClick={() => router.push(`/u/${n.id}`)} tabIndex={0} role="link" aria-label={`${n.name}, ${n.occupation}`} onKeyDown={(e) => { if (e.key === "Enter") router.push(`/u/${n.id}`); }}>
              <circle r={r + 5} fill={c} opacity={hover === n.id ? 0.2 : 0.06} />
              <circle r={r} fill="#05090c" stroke={n.human ? "#ffb020" : c} strokeWidth="1.4" />
              <circle r={r * 0.42} fill={n.human ? "#ffb020" : c} />
            </g>
          );
        })}
        {hn ? (
          <g transform={`translate(${Math.min(W - 170, Math.max(10, hn.x + 14))},${Math.max(18, hn.y - 28)})`} pointerEvents="none">
            <rect width="160" height="36" fill="#070c10" stroke="#3dffa0" strokeOpacity=".45" />
            <text x="8" y="15" fontSize="11" fill="#e8efe9" fontFamily="var(--font-sans)">{hn.name}</text>
            <text x="8" y="28" fontSize="9" fill="#8a9a92" fontFamily="var(--font-mono)">{hn.occupation.slice(0, 26)}</text>
          </g>
        ) : null}
      </svg>
    </div>
  );
}
