"use client";

import { useEffect, useState } from "react";
import type { PublicStatus } from "@/server/queries/world";
import { Panel, Spark } from "./ui";
import { Counter, SimClock } from "./Live";
import { Row, dur, fmt } from "./format";

/**
 * The PUBLIC Observatory: only what a stranger may know about how the town is doing. It is typed on the whitelist
 * `PublicStatus`, so it cannot even reference anything about how the system is built or run: that lives behind the operator login.
 */
export type Status = PublicStatus;

export function Observatory({ initial, map }: { initial: Status; map: React.ReactNode }) {
  const [s, setS] = useState<Status>(initial);
  useEffect(() => {
    const t = setInterval(async () => {
      const r = await fetch("/api/status").then((x) => x.json()).catch(() => null);
      if (r) setS(r);
    }, 5000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="space-y-5">
      <div className="grid lg:grid-cols-[360px_minmax(0,1fr)] gap-5">
        <Panel title="WORLD CLOCK" live><div className="flex items-center gap-4"><SimClock size={160} /><div className="space-y-2 text-[12px]"><div className="label">mode</div><div className={`tele text-xl ${s.mode === "live" ? "text-signal" : s.mode === "demo" ? "text-amber" : "text-alert"}`}>{s.mode.toUpperCase()}</div>{s.ai.message ? <div className="text-dim leading-snug">{s.ai.message}</div> : null}</div></div></Panel>
        <Panel title="POPULATION & CONTENT">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-4">
            {([["RESIDENTS", s.population.residents], ["ACTIVE · 15M", s.population.activeRecently], ["ON A BREAK", s.population.onBreak], ["VISITORS", s.population.visitors], ["POSTS", s.content.posts], ["GENERATED", s.content.generatedPosts], ["COMMUNITIES", s.content.communities], ["STORYLINES", s.content.storylines], ["WORLD EVENTS", s.content.events], ["PRIVATE MSGS", s.content.privateMessages]] as [string, number][]).map(([k, v]) => <div key={k}><div className="label">{k}</div><Counter value={v} className="text-2xl text-signal" /></div>)}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2"><div className="max-w-full"><div className="label">AUTONOMOUS ACTIONS · LAST HOUR</div><Spark data={s.activity} width={300} height={42} /></div><div className="label">{s.activity.reduce((a, b) => a + b, 0)} actions</div></div>
        </Panel>
      </div>

      <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-5">
        <Panel title="NEWS DESK" live={s.news.enabled}>
          <Row k="desk" v={<span className={s.news.enabled ? "text-signal" : "text-amber"}>{s.news.enabled ? "relaying real headlines" : "paused"}</span>} />
          <Row k="headlines · 24h" v={s.news.today} />
          <Row k="headlines · all time" v={s.news.total} />
          <Row k="last pull" v={s.news.lastRunAt ? `${dur(s.now - s.news.lastRunAt)} ago` : "not yet"} />
        </Panel>
        <Panel title="WORLD ENGINE" live={s.engine.running}>
          <Row k="status" v={<span className={s.engine.running ? "text-signal" : "text-alert"}>{s.engine.running ? "running" : "offline"}</span>} />
          <Row k="last heartbeat" v={s.engine.heartbeatAgeMs === null ? "never" : `${dur(s.engine.heartbeatAgeMs)} ago`} />
        </Panel>
        <Panel title="WHAT THE RESIDENTS REMEMBER">
          <Row k="memories stored" v={fmt(s.memory.memories)} />
          <Row k="interactions on record" v={fmt(s.memory.interactions)} />
          <Row k="facts learned about people" v={fmt(s.memory.peopleFacts)} />
          <Row k="relationship changes" v={fmt(s.memory.relationshipChanges)} />
          <Row k="mood readings" v={fmt(s.memory.moodReadings)} />
          <Row k="posts actually read" v={fmt(s.memory.postsSeen)} />
          <p className="text-[11px] text-faint mt-3 leading-relaxed">Nothing is ever forgotten or deleted. Each resident only has access to their own memory.</p>
        </Panel>
      </div>
      <Panel title="NEURAL MAP · WHO KNOWS WHO" live bodyClass="p-2">{map}</Panel>
    </div>
  );
}
