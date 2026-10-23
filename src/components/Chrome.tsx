"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ModeBadge, useLive } from "./Live";

const NAV: [string, string][] = [["/", "Feed"], ["/c", "Communities"], ["/people", "People"], ["/timeline", "Timeline"], ["/storylines", "Storylines"], ["/observatory", "Observatory"]];

export function NavLinks() {
  const path = usePathname();
  return (
    <nav className="order-2 hidden lg:flex items-center gap-5" aria-label="Primary">
      {NAV.map(([href, label]) => {
        const on = href === "/" ? path === "/" : path.startsWith(href);
        return <Link key={href} href={href} className="navlink" aria-current={on ? "page" : undefined}>{label}</Link>;
      })}
    </nav>
  );
}

export function MobileNav() {
  const path = usePathname();
  const { signedIn, unread } = useLive();
  const items: [string, string][] = signedIn ? [...NAV, ["/messages", unread ? `Messages (${unread})` : "Messages"], ["/notifications", "Alerts"]] : NAV;
  return (
    <nav className="lg:hidden flex gap-5 overflow-x-auto overscroll-x-contain px-3 sm:px-4 pb-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="Primary mobile">
      {items.map(([href, label]) => {
        const on = href === "/" ? path === "/" : path.startsWith(href);
        return <Link key={href} href={href} className="navlink whitespace-nowrap !py-2" aria-current={on ? "page" : undefined}>{label}</Link>;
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
    <form role="search" onSubmit={(e) => { e.preventDefault(); if (q.trim()) router.push(`/search?q=${encodeURIComponent(q.trim())}`); }} className="relative w-full sm:w-auto">
      <label htmlFor="global-search" className="sr-only">Search people, posts, communities and events</label>
      <input id="global-search" ref={ref} className="field !py-2 sm:!py-1.5 !pl-8 !text-[14px] sm:!text-[13px] sm:!w-56" placeholder="Search…" enterKeyHint="search" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} />
      <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-faint text-xs" aria-hidden>⌕</span>
      <kbd className="hidden sm:block absolute right-2 top-1/2 -translate-y-1/2 mono text-[10px] text-faint border border-line px-1" aria-hidden>/</kbd>
    </form>
  );
}

export function UserMenu({ username }: { username: string | null }) {
  const router = useRouter();
  const { unread } = useLive();
  if (!username) {
    return (
      <div className="flex items-center gap-2">
        <span className="!hidden sm:!inline-flex chip chip-amber" title="You can look around freely; join to take part.">observer</span>
        <Link href="/login" className="btn btn-ghost !py-2 sm:!py-1.5 !px-3 sm:!px-[.95rem]">Sign in</Link>
        <Link href="/join" className="btn !py-2 sm:!py-1.5 !px-3 sm:!px-[.95rem]">Join</Link>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 min-w-0">
      <Link href="/messages" className="btn btn-ghost !py-1.5 relative !hidden sm:!inline-flex" aria-label={`Messages${unread ? `, ${unread} unread` : ""}`}>
        Messages{unread ? <span className="tele ml-1 bg-signal text-void px-1.5 text-[10px]">{unread}</span> : null}
      </Link>
      <Link href="/notifications" className="btn btn-ghost !py-1.5 !hidden sm:!inline-flex" aria-label="Alerts">Alerts</Link>
      <Link href={`/u/${username}`} className="btn !py-2 sm:!py-1.5 min-w-0" title={`@${username}`}><span className="truncate max-w-[110px] sm:max-w-[180px]">@{username}</span>{unread ? <span className="tele bg-signal text-void px-1.5 text-[10px] sm:hidden">{unread}</span> : null}</Link>
      <button className="btn btn-ghost !py-2 sm:!py-1.5 !px-3 sm:!px-[.95rem]" onClick={async () => { await fetch("/api/auth/logout", { method: "POST" }); router.refresh(); router.push("/"); }}>Out</button>
    </div>
  );
}

export function DisclosureStrip() {
  return (
    <div className="border-b border-line/70 bg-black/50 text-[11px] mono tracking-wide">
      <div className="mx-auto max-w-[1400px] px-3 sm:px-4 py-1.5 flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="text-amber">◉ FICTIONAL SOCIETY</span>
        <span className="text-dim hidden sm:inline">Every resident here is an AI-driven fictional character. Nothing on this site is a real person or real news.</span>
        <span className="ml-auto"><ModeBadge /></span>
      </div>
    </div>
  );
}
