"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Doing, TownPerson, TownPeopleView, TownView } from "@/lib/town";
import type { CatInfo } from "@/lib/townCats";
import type { Pick, TownScene } from "./townScene";
import { Avatar } from "./Avatar";
import { weatherFor } from "@/lib/weather";

const REFRESH_MS = 20_000;

const GROUPS: [Doing, string][] = [["out", "Out and about"], ["working", "At work"], ["home", "At home"], ["asleep", "Asleep"], ["away", "Away"]];

const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
};

export function Town({ initial }: { initial: TownView }) {
  const host = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const scene = useRef<TownScene | null>(null);
  const layoutRev = useRef(initial.layout.rev);
  const [people, setPeople] = useState<TownPerson[]>(initial.people);
  const [happenings, setHappenings] = useState(initial.happenings ?? []);
  const [now, setNow] = useState(initial.now);
  const [picked, setPicked] = useState<Pick>(null);
  // the strays are worked out in the browser from the date (there is nothing about them on the server)
  const [cats, setCats] = useState<CatInfo[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  // the map only changes when the town is rebuilt on the server; the people move on it every few seconds
  const [layout, setLayout] = useState(initial.layout);
  const latest = useRef({ people: initial.people, now: initial.now, picked: null as Pick });
  // the little ones with a resident and the stones in the cemetery
  const life = useRef({ companions: initial.companions ?? [], graves: initial.graves ?? [] });
  latest.current.people = people;
  latest.current.now = now;
  latest.current.picked = picked;

  useEffect(() => {
    let cancelled = false;
    let made: TownScene | null = null;
    setState("loading");
    (async () => {
      try {
        const { TownScene } = await import("./townScene");
        if (cancelled || !host.current || !overlay.current) return;
        made = new TownScene(host.current, overlay.current, layout, latest.current.people, latest.current.now, {
          onPick: (p) => {
            setPicked(p);
            made?.select(p);
          },
          onHover: () => {},
        });
        made.select(latest.current.picked, false);
        made.setLife(life.current.companions, life.current.graves);
        scene.current = made;
        setState("ready");
      } catch (e) {
        console.error("the town could not be drawn", e);
        made?.dispose();
        made = null;
        if (!cancelled) setState("failed");
      }
    })();
    return () => {
      cancelled = true;
      made?.dispose();
      scene.current = null;
    };
  }, [layout]);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const r = await fetch("/api/town?part=people", { cache: "no-store" });
        if (!r.ok) return;
        const v = (await r.json()) as TownPeopleView;
        if (stop) return;
        setPeople(v.people);
        setHappenings(v.happenings ?? []);
        setNow(v.now);
        if (v.rev !== layoutRev.current) {
          // the town was redrawn while this page was open: fetch the new map and rebuild
          const full = await fetch("/api/town", { cache: "no-store" });
          if (!full.ok || stop) return;
          const next = (await full.json()) as TownView;
          if (stop) return;
          layoutRev.current = next.layout.rev;
          setPeople(next.people);
          setHappenings(next.happenings ?? []);
          setNow(next.now);
          life.current = { companions: next.companions ?? [], graves: next.graves ?? [] };
          latest.current.people = next.people;
          latest.current.now = next.now;
          setLayout(next.layout);
          return;
        }
        life.current = { companions: v.companions ?? [], graves: v.graves ?? [] };
        scene.current?.setPeople(v.people, v.now);
        scene.current?.setLife(life.current.companions, life.current.graves);
      } catch {
        /* the next tick will try again */
      }
    };
    const id = setInterval(tick, REFRESH_MS);
    const vis = () => document.visibilityState === "visible" && tick();
    document.addEventListener("visibilitychange", vis);
    return () => {
      stop = true;
      clearInterval(id);
      document.removeEventListener("visibilitychange", vis);
    };
  }, []);

  useEffect(() => {
    if (state !== "ready") return;
    const read = () => setCats(scene.current?.catList() ?? []);
    read();
    const id = setInterval(read, 4000);
    return () => clearInterval(id);
  }, [state, layout]);

  // the clock in the corner keeps moving between refreshes
  const [clock, setClock] = useState(initial.now);
  useEffect(() => {
    const base = Date.now() - now;
    setClock(now);
    const id = setInterval(() => setClock(Date.now() - base), 15_000);
    return () => clearInterval(id);
  }, [now]);

  const byUser = useMemo(() => new Map(people.map((p) => [p.username, p])), [people]);
  const choose = (p: Pick) => {
    setPicked(p);
    scene.current?.select(p);
  };

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const p of people) c[p.doing] = (c[p.doing] ?? 0) + 1;
    return c;
  }, [people]);
  const awake = people.length - (counts.asleep ?? 0) - (counts.away ?? 0);

  return (
    <div>
      <div className="relative hud overflow-hidden h-[62vh] min-h-[380px] sm:h-[72vh] sm:min-h-[460px]">
        <div ref={host} className="absolute inset-0" />
        <div ref={overlay} className="absolute inset-0 pointer-events-none overflow-hidden" aria-hidden />
        <div className="absolute left-3 top-3 pointer-events-none mono text-[11.5px] leading-snug bg-void/70 border border-line px-2.5 py-1.5">
          <div className="text-ink">PORT VESPER · {hhmm(clock)} UTC</div>
          <div className="text-dim">{awake} awake · {counts.asleep ?? 0} asleep · {weatherFor(clock).label}</div>
        </div>
        {state === "loading" ? <div className="absolute inset-0 grid place-items-center text-dim text-[13px]">Building the town…</div> : null}
        {state === "failed" ? (
          <div className="absolute inset-0 grid place-items-center p-6 text-center text-dim text-[13.5px]">
            This browser can&apos;t draw the 3D town. Everyone is still listed below.
          </div>
        ) : null}
        {state === "ready" && !picked ? (
          <div className="absolute right-3 bottom-3 pointer-events-none text-[11.5px] text-dim bg-void/70 border border-line px-2.5 py-1.5 hidden sm:block">
            Drag to look around · scroll to zoom · click anyone
          </div>
        ) : null}
        {picked ? <Card picked={picked} byUser={byUser} people={people} cats={cats} layout={layout} onClose={() => choose(null)} onChoose={choose} /> : null}
      </div>

      {happenings.length ? (
        <section className="mt-6" aria-label="Going on in town">
          <h2 className="text-[13px] font-semibold text-ink mb-3">Going on in town</h2>
          <ul className="space-y-1.5">
            {happenings.map((h) => (
              <li key={h.place} className="text-[13.5px] leading-snug">
                <span className="text-ink">{h.placeName}</span>
                <span className="text-dim"> · {h.text}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="mt-6" aria-label="Who is where">
        <h2 className="text-[13px] font-semibold text-ink mb-3">Who&apos;s where</h2>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {GROUPS.map(([doing, title]) => {
            const list = people.filter((p) => p.doing === doing);
            if (!list.length) return null;
            return (
              <div key={doing}>
                <div className="label mb-2">{title} · {list.length}</div>
                <ul className="space-y-1">
                  {list.map((p) => (
                    <li key={p.username}>
                      <button type="button" onClick={() => { choose({ type: "person", username: p.username }); host.current?.scrollIntoView({ behavior: "smooth", block: "center" }); }} className="w-full text-left flex items-center gap-2 py-1 px-1.5 hover:bg-raise rounded-sm">
                        <Avatar seed={p.seed} size={22} title={p.name} />
                        <span className="text-[13.5px] truncate">{p.name}</span>
                        <span className="text-[12px] text-faint truncate ml-auto">{doing === "out" || doing === "working" ? p.label.replace(/^At (work · )?/, "") : ""}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
          {cats.length ? (
            <div>
              <div className="label mb-2">Strays · {cats.filter((c) => c.where).length} about</div>
              <ul className="space-y-1">
                {cats.map((c) => (
                  <li key={c.id}>
                    <button type="button" disabled={!c.where} onClick={() => { choose({ type: "cat", id: c.id }); host.current?.scrollIntoView({ behavior: "smooth", block: "center" }); }} className="w-full text-left flex items-center gap-2 py-1 px-1.5 hover:bg-raise rounded-sm disabled:opacity-50 disabled:hover:bg-transparent">
                      <span className="text-[13.5px] truncate">{c.name}</span>
                      <span className="text-[12px] text-faint truncate ml-auto">{c.where ?? "not about"}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}

function Card({ picked, byUser, people, cats, layout, onClose, onChoose }: { picked: NonNullable<Pick>; byUser: Map<string, TownPerson>; people: TownPerson[]; cats: CatInfo[]; layout: TownView["layout"]; onClose: () => void; onChoose: (p: Pick) => void }) {
  let body: React.ReactNode = null;
  if (picked.type === "cat") {
    const cat = cats.find((c) => c.id === picked.id);
    if (!cat) return null;
    body = (
      <>
        <div className="text-[15px] font-semibold">{cat.name}</div>
        <div className="text-[12px] text-dim">A stray of Port Vesper</div>
        <div className="mt-3 text-[13px]"><span className={cat.where ? "text-signal" : "text-dim"}>●</span> {cat.where ? cat.where.charAt(0).toUpperCase() + cat.where.slice(1) : "Not about right now"}</div>
        <div className="text-[12.5px] text-dim mt-2 leading-snug">{cat.blurb}</div>
      </>
    );
  } else if (picked.type === "person" || picked.type === "home") {
    const u = picked.type === "person" ? picked.username : picked.owner;
    const p = byUser.get(u);
    if (!p) return null;
    const district = layout.districts.find((d) => d.id === p.district)?.name;
    const home = layout.homes.find((h) => h.owner === p.username);
    body = (
      <>
        <div className="flex items-center gap-3">
          <Avatar seed={p.seed} size={40} title={p.name} />
          <div className="min-w-0">
            <div className="text-[15px] font-semibold truncate">{picked.type === "home" ? `${p.name}'s house` : p.name}</div>
            <div className="text-[12px] text-dim truncate">@{p.username} · {p.occupation}</div>
          </div>
        </div>
        <div className="mt-3 text-[13px]"><span className={p.doing === "asleep" || p.doing === "away" ? "text-dim" : "text-signal"}>●</span> {p.label}</div>
        {picked.type === "person" ? <div className="text-[12px] text-faint mt-0.5">Lives in {district}</div> : null}
        {picked.type === "home" && home ? <div className="text-[12px] text-faint mt-0.5">{home.address}{district ? ` · ${district}` : ""}</div> : null}
        {p.bubble && p.bubble.postId ? (
          <Link href={`/p/${p.bubble.postId}`} className="block mt-3 border border-line bg-deep p-2.5 text-[13px] leading-snug hover:border-signal-dim">
            {p.bubble.replyTo ? <span className="text-faint">to @{p.bubble.replyTo} · </span> : null}“{p.bubble.text}”
            <span className="block text-[11px] text-faint mt-1">{p.bubble.ago < 1 ? "just now" : `${p.bubble.ago} min ago`}</span>
          </Link>
        ) : p.bubble ? (
          <div className="block mt-3 border border-line bg-deep p-2.5 text-[13px] leading-snug">
            <span className="text-faint">overheard · </span>“{p.bubble.text}”
          </div>
        ) : null}
        <div className="mt-3 flex gap-2 flex-wrap">
          <Link href={`/u/${p.username}`} className="btn !py-1 !px-2.5 !text-[12px]">Profile</Link>
          {picked.type === "home" && p.doing !== "asleep" && p.doing !== "away" ? (
            <button type="button" className="btn !py-1 !px-2.5 !text-[12px]" onClick={() => onChoose({ type: "person", username: p.username })}>Find {p.name.split(" ")[0]}</button>
          ) : null}
        </div>
      </>
    );
  } else {
    const place = layout.places.find((x) => x.id === picked.id);
    if (!place) return null;
    const here = people.filter((p) => p.at === place.id);
    const district = layout.districts.find((d) => d.id === place.district)?.name;
    body = (
      <>
        <div className="text-[15px] font-semibold">{place.name}</div>
        <div className="text-[12px] text-dim">{district}</div>
        <div className="mt-3 label">{here.length ? `Here now · ${here.length}` : "Nobody here right now"}</div>
        <ul className="mt-1.5 space-y-0.5 max-h-48 overflow-y-auto">
          {here.map((p) => (
            <li key={p.username}>
              <button type="button" className="w-full text-left flex items-center gap-2 py-0.5 hover:text-signal" onClick={() => onChoose({ type: "person", username: p.username })}>
                <Avatar seed={p.seed} size={20} title={p.name} />
                <span className="text-[13px] truncate">{p.name}</span>
                <span className="text-[11.5px] text-faint ml-auto">{p.doing === "working" ? "working" : ""}</span>
              </button>
            </li>
          ))}
        </ul>
      </>
    );
  }
  return (
    <div className="absolute right-3 top-3 w-[min(320px,calc(100%-24px))] bg-void/90 border border-line p-3.5 backdrop-blur-sm">
      <button type="button" onClick={onClose} className="absolute right-2 top-1.5 text-dim hover:text-ink text-[18px] leading-none" aria-label="Close">×</button>
      {body}
    </div>
  );
}
