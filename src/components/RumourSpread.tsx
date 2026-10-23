"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RumourSpread as Spread, SpreadNode, SpreadStep } from "@/server/world/rumours";
import { firstName as first } from "@/lib/names";

const W = 920;
const H = 520;
const COLOR: Record<string, string> = { believes: "#ffb020", doubts: "#5ad7ff", disbelieves: "#ff4d5e", unsure: "#8a9a92" };
const WORD: Record<string, string> = { believes: "believes it", doubts: "has doubts", disbelieves: "doesn't buy it", unsure: "isn't sure" };

interface Placed { u: string; x: number; y: number; depth: number; parent: string | null; ang: number }

/** A deterministic radial tree: the person it started with in the middle, each retelling one ring further out. Nothing moves once placed. */
function layout(nodes: SpreadNode[], rootName: string | null): Placed[] {
  if (!nodes.length) return [];
  const byName = new Map(nodes.map((n) => [n.username, n]));
  const root = rootName && byName.has(rootName) ? rootName : [...nodes].sort((a, b) => a.heardSim - b.heardSim)[0].username;
  const kids = new Map<string, string[]>();
  for (const n of [...nodes].sort((a, b) => a.heardSim - b.heardSim)) {
    if (n.username === root) continue;
    const p = n.from && n.from !== n.username && byName.has(n.from) ? n.from : root;
    (kids.get(p) ?? kids.set(p, []).get(p)!).push(n.username);
  }
  const seen = new Set<string>();
  const weight = new Map<string, number>();
  const calc = (u: string): number => {
    if (seen.has(u)) return 1;
    seen.add(u);
    const k = kids.get(u) ?? [];
    const w = k.length ? Math.max(1, k.reduce((s, c) => s + calc(c), 0)) : 1;
    weight.set(u, w);
    return w;
  };
  calc(root);
  let maxDepth = 0;
  const out: Placed[] = [];
  const placed = new Set<string>();
  const place = (u: string, a0: number, a1: number, depth: number, parent: string | null) => {
    if (placed.has(u)) return;
    placed.add(u);
    maxDepth = Math.max(maxDepth, depth);
    out.push({ u, x: 0, y: 0, depth, parent, ang: (a0 + a1) / 2 }); // each node sits in the middle of the arc its own retellers share
    const k = (kids.get(u) ?? []).filter((c) => !placed.has(c));
    const total = k.reduce((s, c) => s + (weight.get(c) ?? 1), 0) || 1;
    let a = a0;
    for (const c of k) {
      const span = ((a1 - a0) * (weight.get(c) ?? 1)) / total;
      place(c, a, a + span, depth + 1, u);
      a += span;
    }
  };
  place(root, -Math.PI / 2, (3 * Math.PI) / 2, 0, null);
  const depthMax = Math.max(1, maxDepth);
  const rx = (W / 2 - 70) / depthMax;
  const ry = (H / 2 - 56) / depthMax;
  for (const o of out) {
    if (o.depth === 0) { o.x = W / 2; o.y = H / 2; continue; }
    o.x = W / 2 + Math.cos(o.ang) * rx * o.depth;
    o.y = H / 2 + Math.sin(o.ang) * ry * o.depth;
  }
  return out;
}

function describe(s: SpreadStep, by: Map<string, SpreadNode>): { line: string; quote?: string } {
  const nm = (u?: string) => (u ? first(by.get(u)?.name ?? u) : "someone");
  switch (s.kind) {
    case "planted": return { line: `${nm(s.who)} whispers it to ${nm(s.from)}`, quote: s.text };
    case "heard": return { line: s.from ? `${nm(s.who)} hears it from ${nm(s.from)} and ${WORD[s.stance ?? "unsure"]}` : `${nm(s.who)} comes across it and ${WORD[s.stance ?? "unsure"]}` };
    case "posted": return { line: `${nm(s.who)} tells it their own way`, quote: s.text };
    case "changed": return { line: `${nm(s.who)} changes their mind: ${WORD[s.prev ?? "unsure"]} → ${WORD[s.stance ?? "unsure"]}` };
    case "ruling": return { line: s.ruling === "debunked" ? `${nm(s.who)} sets the record straight: it's false` : `${nm(s.who)} backs it up` };
  }
}

export function RumourSpread({ spread, followLive = true }: { spread: Spread; followLive?: boolean }) {
  const { nodes, steps, root } = spread;
  const by = useMemo(() => new Map(nodes.map((n) => [n.username, n])), [nodes]);
  const placed = useMemo(() => layout(nodes, root), [nodes, root]);
  const pos = useMemo(() => new Map(placed.map((p) => [p.u, p])), [placed]);

  // when does each person enter the picture, and what do they think at each step
  const appear = useMemo(() => {
    const m = new Map<string, number>();
    steps.forEach((s, i) => { if (!m.has(s.who)) m.set(s.who, i); });
    return m;
  }, [steps]);
  const stances = useMemo(() => {
    const m = new Map<string, [number, string][]>();
    steps.forEach((s, i) => { if ((s.kind === "heard" || s.kind === "changed") && s.stance) (m.get(s.who) ?? m.set(s.who, []).get(s.who)!).push([i, s.stance]); });
    return m;
  }, [steps]);

  const [t, setT] = useState(steps.length);
  const [playing, setPlaying] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const atEnd = useRef(true);
  const prevLen = useRef(steps.length);
  atEnd.current = t >= prevLen.current;

  // new steps arriving while someone is watching at the end: keep up with them
  useEffect(() => {
    if (steps.length !== prevLen.current) {
      if (followLive && atEnd.current) setT(steps.length);
      prevLen.current = steps.length;
    }
  }, [steps.length, followLive]);

  // play it back once when the page opens (unless the visitor asked for less motion)
  useEffect(() => {
    if (steps.length < 3 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    try {
      const k = `rumour-played:${spread.claim.id}`;
      if (sessionStorage.getItem(k)) return;
      sessionStorage.setItem(k, "1");
    } catch { /* storage blocked: just play */ }
    setT(1);
    setPlaying(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!playing) return;
    const every = Math.max(260, Math.min(900, 14000 / Math.max(1, steps.length)));
    const id = setInterval(() => {
      setT((x) => {
        if (x >= steps.length) { setPlaying(false); return x; }
        return x + 1;
      });
    }, every);
    return () => clearInterval(id);
  }, [playing, steps.length]);

  const visible = (u: string) => (appear.get(u) ?? 0) < t;
  const stanceOf = (u: string): string | null => {
    const list = stances.get(u);
    if (!list) return by.get(u)?.stance ?? null;
    let cur: string | null = null;
    for (const [i, s] of list) if (i < t) cur = s;
    return cur;
  };
  const debunkedBy = steps.slice(0, t).filter((s) => s.kind === "ruling").map((s) => s.who);
  const retold = new Set(steps.slice(0, t).filter((s) => s.kind === "posted").map((s) => s.who));
  const current = t > 0 ? steps[t - 1] : null;
  const cap = current ? describe(current, by) : null;
  const showNames = nodes.length <= 34;
  const fn = focus ? by.get(focus) : null;

  if (!nodes.length) return <p className="text-dim">Nothing has happened to this rumour yet.</p>;
  return (
    <div>
      <div className="hud hud-flat overflow-hidden">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block" role="img" aria-label={`How the rumour spread through ${nodes.length} people`}>
          <rect width={W} height={H} fill="#05090c" />
          {[0.3, 0.6, 0.9].map((r) => <ellipse key={r} cx={W / 2} cy={H / 2} rx={(W / 2 - 40) * r} ry={(H / 2 - 30) * r} fill="none" stroke="#3dffa0" strokeOpacity=".05" strokeDasharray="2 6" />)}
          {placed.map((p) => {
            const par = p.parent ? pos.get(p.parent) : null;
            if (!par || !visible(p.u)) return null;
            return <line key={`e-${p.u}`} className="fade-in" x1={par.x} y1={par.y} x2={p.x} y2={p.y} stroke={COLOR[stanceOf(p.u) ?? "unsure"]} strokeOpacity=".4" strokeWidth="1.4" />;
          })}
          {placed.map((p) => {
            if (!visible(p.u)) return null;
            const n = by.get(p.u)!;
            const st = stanceOf(p.u);
            const c = st ? COLOR[st] : "#3dffa0";
            const isRoot = p.depth === 0;
            const r = isRoot ? 12 : 8.5;
            const newest = current?.who === p.u;
            return (
              <g key={p.u} transform={`translate(${p.x.toFixed(1)},${p.y.toFixed(1)})`} style={{ cursor: "pointer" }} tabIndex={0} role="button" aria-label={`${n.name}${st ? `, ${WORD[st]}` : ""}`}
                onMouseEnter={() => setFocus(p.u)} onFocus={() => setFocus(p.u)} onClick={() => setFocus(p.u)} onMouseLeave={() => setFocus(null)} onBlur={() => setFocus(null)}>
                <g className="node-pop" key={`${p.u}-${appear.get(p.u)}`}>
                  {newest ? <circle r={r + 9} fill={c} opacity=".16" /> : null}
                  {debunkedBy.includes(p.u) ? <circle r={r + 5} fill="none" stroke="#ffffff" strokeWidth="1.5" strokeDasharray="3 3" /> : null}
                  <circle r={r} fill="#05090c" stroke={n.isHuman ? "#ffb020" : c} strokeWidth={isRoot ? 2.4 : 1.6} strokeDasharray={n.anonymous ? "3 3" : undefined} />
                  <circle r={r * 0.46} fill={isRoot ? "#3dffa0" : c} />
                  {retold.has(p.u) ? <rect x={r * 0.55} y={-r - 3} width="7" height="7" fill="#e8efe9" /> : null}
                  {showNames || focus === p.u || newest ? <text y={r + 14} textAnchor="middle" fontSize="11" fill="#c9d6cf" fontFamily="var(--font-sans)">{first(n.name)}</text> : null}
                </g>
              </g>
            );
          })}
        </svg>
        <div className="border-t border-line/70 px-3 py-2.5 min-h-[64px]" aria-live="polite">
          {cap ? (
            <div key={t} className="fade-in">
              <div className="text-[14px] text-ink">{cap.line}</div>
              {cap.quote ? <div className="text-[13px] text-dim italic mt-0.5">“{cap.quote}”</div> : null}
            </div>
          ) : <div className="text-dim text-[13px]">Press play to watch it travel.</div>}
        </div>
        <div className="border-t border-line/70 px-3 py-2.5 flex items-center gap-3">
          <button type="button" className="btn btn-ghost !py-1.5" onClick={() => { if (t >= steps.length) setT(1); setPlaying((p) => !p); }}>{playing ? "Pause" : t >= steps.length ? "Replay" : "Play"}</button>
          <input type="range" min={0} max={steps.length} value={t} onChange={(e) => { setPlaying(false); setT(Number(e.target.value)); }} className="flex-1 accent-[#3dffa0]" aria-label="Scrub through the rumour's history" />
          <span className="tele text-[11px] text-faint whitespace-nowrap">{t}/{steps.length}</span>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-dim">
        {(["believes", "doubts", "disbelieves", "unsure"] as const).map((k) => <span key={k} className="inline-flex items-center gap-1.5"><i className="inline-block w-2.5 h-2.5 rounded-full" style={{ background: COLOR[k] }} />{WORD[k]}</span>)}
        <span className="inline-flex items-center gap-1.5"><i className="inline-block w-2.5 h-2.5 border border-dashed border-white rounded-full" />set the record straight</span>
        <span className="inline-flex items-center gap-1.5"><i className="inline-block w-2 h-2 bg-ink" />retold it</span>
      </div>

      {fn ? (
        <div className="mt-3 hud p-3 text-[13px]">
          <div>{fn.anonymous ? <span className="text-signal">{fn.name}</span> : <Link className="text-signal hover:underline" href={`/u/${fn.username}`}>{fn.name}</Link>} <span className="text-dim">{stanceOf(fn.username) ? WORD[stanceOf(fn.username)!] : ""}{fn.changedMind ? ` · changed their mind ${fn.changedMind} time${fn.changedMind > 1 ? "s" : ""}` : ""}</span></div>
          {fn.versions.slice(0, 2).map((v) => <div key={v.postId} className="italic text-dim mt-1">“{v.text}”</div>)}
        </div>
      ) : null}
    </div>
  );
}
