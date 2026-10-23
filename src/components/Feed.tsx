"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PostView } from "@/server/queries/social";
import { PostCard } from "./PostCard";
import { useLive } from "./Live";

type Mode = "latest" | "threads" | "following";

export function Feed({ initial, community, topic, author, modes = true }: { initial: PostView[]; community?: string; topic?: string; author?: string; modes?: boolean }) {
  const { subscribe, signedIn } = useLive();
  const [mode, setMode] = useState<Mode>("latest");
  const [posts, setPosts] = useState<PostView[]>(initial);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<PostView[]>([]);
  const [more, setMore] = useState(initial.length >= 30);
  const [loading, setLoading] = useState(false);
  const newest = useRef(initial[0]?.seq ?? 0);
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const qs = useCallback((extra: Record<string, string | number>) => {
    const p = new URLSearchParams();
    if (community) p.set("community", community);
    if (topic) p.set("topic", topic);
    if (author) p.set("author", author);
    p.set("mode", modeRef.current);
    for (const [k, v] of Object.entries(extra)) p.set(k, String(v));
    return p.toString();
  }, [community, topic, author]);

  useEffect(() => { newest.current = posts[0]?.seq ?? newest.current; }, [posts]);

  const reload = useCallback(async (m: Mode) => {
    setLoading(true);
    modeRef.current = m;
    const r = await fetch(`/api/feed?${qs({ limit: 30 })}`).then((x) => x.json()).catch(() => null);
    setLoading(false);
    if (!r) return;
    setPosts(r.posts);
    setPending([]);
    setMore(r.posts.length >= 30);
  }, [qs]);

  // live: when the world announces a new post, fetch exactly the new ones and slide them in
  useEffect(() => {
    const kinds = new Set(["post_published", "reply_posted", "repost"]);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const pull = async () => {
      timer = null;
      if (!newest.current) return void reload(modeRef.current); // nothing to be "after" yet: just load the latest
      const r = await fetch(`/api/feed?${qs({ after: newest.current, limit: 40 })}`).then((x) => x.json()).catch(() => null);
      if (!r?.posts?.length) return;
      const incoming: PostView[] = r.posts;
      newest.current = Math.max(newest.current, ...incoming.map((p) => p.seq));
      if (window.scrollY < 260) {
        setPosts((cur) => [...incoming.reverse(), ...cur].slice(0, 150));
        setFresh((f) => new Set([...f, ...incoming.map((p) => p.id)]));
      } else setPending((p) => [...incoming, ...p]);
    };
    return subscribe((e) => {
      if (!kinds.has(e.kind)) return;
      if (community && e.community?.slug !== community) return;
      if (timer) return;
      timer = setTimeout(pull, 500); // coalesce bursts
    });
  }, [subscribe, qs, community, reload]);

  async function older() {
    setLoading(true);
    const last = posts[posts.length - 1]?.seq;
    const r = await fetch(`/api/feed?${qs({ before: last, limit: 30 })}`).then((x) => x.json()).catch(() => null);
    setLoading(false);
    if (!r) return;
    setPosts((cur) => [...cur, ...r.posts]);
    setMore(r.posts.length >= 30);
  }

  function showPending() {
    setPosts((cur) => [...pending.slice().sort((a, b) => b.seq - a.seq), ...cur]);
    setFresh((f) => new Set([...f, ...pending.map((p) => p.id)]));
    setPending([]);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  return (
    <div>
      {modes ? (
        <div className="mb-1 flex items-center gap-5 border-b border-line/60" role="tablist" aria-label="Feed view">
          {(["latest", "threads", ...(signedIn ? ["following"] : [])] as Mode[]).map((m) => (
            <button key={m} role="tab" aria-selected={mode === m} className={`-mb-px py-2.5 text-[13.5px] border-b-2 transition-colors ${mode === m ? "border-signal text-ink" : "border-transparent text-dim hover:text-ink"}`} onClick={() => { setMode(m); reload(m); }}>{m === "latest" ? "Latest" : m === "threads" ? "New topics" : "Following"}</button>
          ))}
        </div>
      ) : null}
      {pending.length ? (
        <button onClick={showPending} className="w-full py-2 my-2 text-[13px] text-signal border border-signal/30 hover:bg-signal/[.06] flash-in">▲ {pending.length} new {pending.length === 1 ? "post" : "posts"}</button>
      ) : null}
      <div aria-live="off">
        {posts.length === 0 ? <div className="py-16 text-center text-dim text-[14px]">Quiet at the moment. {mode === "following" ? "Follow some residents to fill this tab." : "Give it a moment: people are just waking up."}</div> : null}
        {posts.map((p) => <PostCard key={p.id} post={p} signedIn={signedIn} fresh={fresh.has(p.id)} />)}
      </div>
      {more ? <div className="mt-4 text-center"><button className="btn btn-ghost" onClick={older} disabled={loading}>{loading ? "Loading…" : "Older posts"}</button></div> : null}
    </div>
  );
}
