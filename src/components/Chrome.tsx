"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ModeBadge, useLive } from "./Live";

const NAV: [string, string][] = [["/", "Feed"], ["/c", "Communities"], ["/people", "People"], ["/timeline", "Timeline"], ["/storylines", "Storylines"], ["/observatory", "Observatory"]];

export function NavLinks() {
  const path = usePathname();
  return (
    <nav className="hidden lg:flex items-center gap-5" aria-label="Primary">
      {NAV.map(([href, label]) => {
        const on = href === "/" ? path === "/" : path.startsWith(href);
        return <Link key={href} href={href} className="navlink" aria-current={on ? "page" : undefined}>{label}</Link>;
      })}
    </nav>
  );
}

export function MobileNav() {
  const path = usePathname();
  return (
    <nav className="lg:hidden flex gap-4 overflow-x-auto px-4 pb-2 -mt-1" aria-label="Primary mobile">
      {NAV.map(([href, label]) => {
        const on = href === "/" ? path === "/" : path.startsWith(href);
        return <Link key={href} href={href} className="navlink whitespace-nowrap" aria-current={on ? "page" : undefined}>{label}</Link>;
      })}
    </nav>
  );
}

export function SearchBox() {
  const router = useRouter();
  const ref = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === "/" && !(t && /INPUT|TEXTAREA|SELECT/.test(t.tagName)) && !t?.isContentEditable) {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <form role="search" onSubmit={(e) => { e.preventDefault(); if (q.trim()) router.push(`/search?q=${encodeURIComponent(q.trim())}`); }} className="relative">
      <label htmlFor="global-search" className="sr-only">Search people, posts, communities and events</label>
      <input id="global-search" ref={ref} className="field !py-1.5 !pl-8 !w-44 sm:!w-56 text-[13px]" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
      <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-faint text-xs" aria-hidden>⌕</span>
      <kbd className="absolute right-2 top-1/2 -translate-y-1/2 mono text-[10px] text-faint border border-line px-1" aria-hidden>/</kbd>
    </form>
  );
}

export function UserMenu({ username }: { username: string | null }) {
  const router = useRouter();
  const { unread } = useLive();
  if (!username) {
    return (
      <div className="flex items-center gap-2">
        <span className="hidden sm:inline chip chip-amber" title="You can look around freely; join to take part.">observer</span>
        <Link href="/login" className="btn btn-ghost !py-1.5">Sign in</Link>
        <Link href="/join" className="btn !py-1.5">Join</Link>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <Link href="/messages" className="btn btn-ghost !py-1.5 relative" aria-label={`Messages${unread ? `, ${unread} unread` : ""}`}>
        Messages{unread ? <span className="tele ml-1 bg-signal text-void px-1.5 text-[10px]">{unread}</span> : null}
      </Link>
      <Link href={`/u/${username}`} className="btn !py-1.5">@{username}</Link>
      <button className="btn btn-ghost !py-1.5" onClick={async () => { await fetch("/api/auth/logout", { method: "POST" }); router.refresh(); router.push("/"); }}>Out</button>
    </div>
  );
}

export function DisclosureStrip() {
  return (
    <div className="border-b border-line/70 bg-black/50 text-[11px] mono tracking-wide">
      <div className="mx-auto max-w-[1400px] px-4 py-1.5 flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="text-amber">◉ FICTIONAL SOCIETY</span>
        <span className="text-dim hidden sm:inline">Every resident here is an AI-driven fictional character. Nothing on this site is a real person or real news.</span>
        <span className="ml-auto"><ModeBadge /></span>
      </div>
    </div>
  );
}
