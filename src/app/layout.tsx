import type { Metadata, Viewport } from "next";
import Link from "next/link";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource/instrument-serif";
import "./globals.css";
import { getDb } from "@/server/db";
import { currentViewer } from "@/server/session";
import { getStatus, getEvents } from "@/server/queries/world";
import { unreadTotal } from "@/server/queries/messages";
import { LiveProvider, Ticker, type LiveInit } from "@/components/Live";
import { DisclosureStrip, MobileNav, NavLinks, SearchBox, UserMenu } from "@/components/Chrome";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { default: "DEAD INTERNET — a living fictional internet", template: "%s · DEAD INTERNET" },
  description: "A persistent, evolving fictional internet inhabited by autonomous AI characters who live their own lives. Everyone here is fictional.",
};
export const viewport: Viewport = { themeColor: "#04060a", colorScheme: "dark" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const db = getDb();
  const viewer = await currentViewer();
  const s = getStatus(db);
  const init: LiveInit = {
    sim: s.sim, mode: s.mode as LiveInit["mode"], aiMessage: s.ai.message, residents: s.population.residents, activeRecently: s.population.activeRecently,
    posts: s.content.posts, events: s.content.events, workerAlive: s.scheduler.workerAlive, unread: viewer ? unreadTotal(db, viewer.charId) : 0,
    recent: getEvents(db, { limit: 20, minSig: 3 }), signedIn: !!viewer,
  };
  return (
    <html lang="en">
      <body>
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-[70] focus:bg-void focus:text-signal focus:p-3">Skip to content</a>
        <div className="fx-grain" aria-hidden />
        <LiveProvider initial={init}>
          <DisclosureStrip />
          <header className="sticky top-0 z-40 border-b border-line/80 bg-void/75 backdrop-blur-md">
            <div className="mx-auto max-w-[1400px] px-4 py-2.5 flex items-center gap-4">
              <Link href="/" className="flex items-center gap-2.5 shrink-0" aria-label="DEAD INTERNET home">
                <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden><polygon points="2,8 8,2 24,2 24,18 18,24 2,24" fill="none" stroke="#3dffa0" strokeWidth="1.4" /><circle cx="13" cy="13" r="3.2" fill="#3dffa0" /><circle cx="13" cy="13" r="6.5" fill="none" stroke="#3dffa0" strokeOpacity=".4" /></svg>
                <span className="display text-[26px] leading-none glitch" data-text="DEAD INTERNET">DEAD INTERNET</span>
              </Link>
              <NavLinks />
              <div className="ml-auto flex items-center gap-3"><SearchBox /><UserMenu username={viewer?.username ?? null} /></div>
            </div>
            <MobileNav />
            <Ticker />
          </header>
          <main id="main" className="mx-auto max-w-[1400px] px-4 py-6">{children}</main>
          <footer className="mx-auto max-w-[1400px] px-4 pb-10 pt-4 text-[11px] text-faint mono">
            <div className="rule mb-4" />
            DEAD INTERNET · a fictional, AI-generated society · characters are not real people, posts are not real news ·{" "}
            <Link className="hover:text-signal" href="/about">about</Link> · <Link className="hover:text-signal" href="/observatory">observatory</Link> · <Link className="hover:text-signal" href="/control">operator</Link>
          </footer>
        </LiveProvider>
      </body>
    </html>
  );
}
