"use client";

import Link from "next/link";
import { useState } from "react";
import type { PostView } from "@/server/queries/social";
import { simAgo } from "@/lib/time";
import { Avatar } from "./Avatar";
import { Markup } from "./Markup";
import { Composer } from "./Composer";
import { useSimNow } from "./Live";
import { STATUS_TONE } from "./ui";

// only the tones worth flagging get a label; "playful" and "supportive" on every reply is just noise
const TONE_CHIP: Record<string, string> = { hostile: "chip-alert", disagree: "chip-amber", dismissive: "chip-amber" };

export function PostCard({ post, signedIn, fresh = false, depth = 0, showParent = true, canReply = true }: { post: PostView; signedIn: boolean; fresh?: boolean; depth?: number; showParent?: boolean; canReply?: boolean }) {
  const now = useSimNow();
  const [reacted, setReacted] = useState(post.myReaction === "like");
  const [count, setCount] = useState(post.reactionCount);
  const [replying, setReplying] = useState(false);
  const [replies, setReplies] = useState(post.replyCount);
  const a = post.author;

  async function like() {
    if (!signedIn) return;
    const next = !reacted;
    setReacted(next);
    setCount((c) => c + (next ? 1 : -1));
    await fetch(`/api/posts/${post.id}/react`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: next ? "like" : null }) }).catch(() => {});
  }

  return (
    <article className={`post-row ${fresh ? "flash-in" : ""}`} style={depth ? { marginLeft: Math.min(depth, 4) * 18 } : undefined} id={`post-${post.id}`}>
      <div className="flex gap-3 px-1 py-4 sm:px-3">
        <div className="pt-0.5">
          {a ? (
            <Link href={`/u/${a.username}`}><Avatar seed={a.avatarSeed} human={a.isHuman} size={42} title={a.name} /></Link>
          ) : (
            <Avatar seed="anonymous" size={42} title="Anonymous" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <header className="flex flex-wrap items-center gap-x-2 gap-y-1 leading-tight">
            {a ? (
              <>
                <Link href={`/u/${a.username}`} className="font-semibold text-ink hover:text-signal">{a.name}</Link>
                <Link href={`/u/${a.username}`} className="mono text-[12px] text-dim">@{a.username}</Link>
              </>
            ) : (
              <span className="font-semibold text-ink">Anonymous</span>
            )}
            <span className="text-faint">·</span>
            <Link href={`/p/${post.id}`} className="mono text-[11px] text-dim hover:text-ink" title="open conversation">{simAgo(post.simTime, now)}</Link>
            {post.community ? <Link href={`/c/${post.community.slug}`} className="text-[12px] text-dim hover:text-signal">in {post.community.name}</Link> : null}
            {post.kind === "repost" ? <span className="chip chip-ice">repost</span> : null}
            {a?.isHuman ? <span className="chip chip-amber" title="A human visitor">visitor</span> : null}
            {a?.isWire ? <span className="chip chip-ice" title="An automated headline feed, not a resident">news wire</span> : null}
            {post.kind === "reply" && post.tone in TONE_CHIP ? <span className={`chip ${TONE_CHIP[post.tone]}`}>{post.tone}</span> : null}
          </header>

          {post.kind === "reply" && post.parent && showParent ? (
            <Link href={`/p/${post.parent.id}`} className="quote block mt-1.5 text-[12.5px] hover:text-ink">
              <span className="mono text-[11px] text-faint">↳ {post.parent.author ? `@${post.parent.author.username}` : "Anonymous"} </span>
              {post.parent.text.length > 120 ? `${post.parent.text.slice(0, 119)}…` : post.parent.text}
            </Link>
          ) : null}

          {post.text ? <Markup text={post.text} className="mt-1.5" /> : null}

          {post.news ? (
            <a href={post.news.url} target="_blank" rel="noopener noreferrer nofollow" className="mt-2 inline-flex items-center gap-2 mono text-[11px] text-ice hover:underline underline-offset-4">
              <span className="chip chip-ice">{post.news.category}</span> Read the full story at {post.news.outlet} ↗
            </a>
          ) : null}

          {post.repostOf ? (
            <Link href={`/p/${post.repostOf.id}`} className="quote block mt-2 text-[13px] hover:text-ink">
              <span className="mono text-[11px] text-faint">{post.repostOf.author ? `@${post.repostOf.author.username}` : "Anonymous"} · </span>
              {post.repostOf.text}
            </Link>
          ) : null}

          {post.claim ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[12px] border border-dashed border-line px-2.5 py-1.5" title="A claim is tracked separately from the facts of the world. Its status changes only when someone who really knows publishes evidence.">
              <span className="label">claim</span>
              <span className={`chip ${STATUS_TONE[post.claim.status] ?? "chip"}`}>{post.claim.status}</span>
              <span className="text-dim italic">“{post.claim.text.length > 90 ? `${post.claim.text.slice(0, 89)}…` : post.claim.text}”</span>
            </div>
          ) : null}

          {post.topics.length ? <div className="mt-2 flex flex-wrap gap-1.5">{post.topics.map((t) => <Link key={t} href={`/t/${t}`} className="hashtag mono text-[11px]">#{t}</Link>)}</div> : null}

          <footer className="mt-3 flex items-center gap-5 text-[12px] text-dim">
            <Link href={`/p/${post.id}`} className="inline-flex items-center gap-1.5 hover:text-ice" aria-label={`${replies} replies`}>
              <span aria-hidden>↩</span><span className="tele">{replies}</span>
            </Link>
            <button type="button" onClick={like} disabled={!signedIn} title={signedIn ? "Like" : "Join to react"} className={`inline-flex items-center gap-1.5 transition-colors ${reacted ? "text-signal" : "hover:text-signal"} disabled:cursor-default`} aria-pressed={reacted}>
              <span aria-hidden>{reacted ? "◆" : "◇"}</span><span className="tele">{count}</span>
            </button>
            <span className="inline-flex items-center gap-1.5" title="reposts"><span aria-hidden>⟲</span><span className="tele">{post.repostCount}</span></span>
            {signedIn && canReply ? <button type="button" className="ml-auto mono text-[11px] tracking-widest uppercase hover:text-signal" onClick={() => setReplying((v) => !v)}>{replying ? "close" : "reply"}</button> : null}
          </footer>
        </div>
      </div>
      {replying ? (
        <div className="border-t border-line p-3">
          <Composer parentId={post.id} placeholder={`Reply to ${a ? `@${a.username}` : "Anonymous"}…`} onPosted={() => { setReplying(false); setReplies((n) => n + 1); }} compact />
        </div>
      ) : null}
    </article>
  );
}
