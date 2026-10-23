import type { Metadata, Viewport } from "next";
import Link from "next/link";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource/instrument-serif";
import "./globals.css";
import { getDb } from "@/server/db";
import { currentViewer } from "@/server/session";
import { getLiveSnapshot, getEvents } from "@/server/queries/world";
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
  const s = getLiveSnapshot(db);
  const init: LiveInit = {
    sim: s.sim, mode: s.mode, aiMessage: s.aiMessage, residents: s.residents, activeRecently: s.activeRecently,
    posts: s.posts, events: s.events, workerAlive: s.workerAlive, unread: viewer ? unreadTotal(db, viewer.charId) : 0,
    recent: getEvents(db, { limit: 20, minSig: 3 }), signedIn: !!viewer,
  };
  return (
    <html lang="en">
      <body>
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-[70] focus:bg-void focus:text-signal focus:p-3">Skip to content</a>
        <div className="fx-grain" aria-hidden />
        <LiveProvider initial={init}>
          <DisclosureStrip />
          <header className="sm:sticky sm:top-0 z-40 border-b border-line/80 bg-void/75 backdrop-blur-md">
            <div className="mx-auto max-w-[1400px] px-3 sm:px-4 py-2 sm:py-2.5 flex flex-wrap lg:flex-nowrap items-center gap-x-3 gap-y-2 lg:gap-4">
              <Link href="/" className="order-1 flex items-center gap-2 sm:gap-2.5 shrink-0" aria-label="DEAD INTERNET home">
                <svg className="w-[22px] h-[22px] sm:w-[26px] sm:h-[26px]" viewBox="0 0 26 26" aria-hidden><polygon points="2,8 8,2 24,2 24,18 18,24 2,24" fill="none" stroke="#3dffa0" strokeWidth="1.4" /><circle cx="13" cy="13" r="3.2" fill="#3dffa0" /><circle cx="13" cy="13" r="6.5" fill="none" stroke="#3dffa0" strokeOpacity=".4" /></svg>
                <span className="display text-[21px] sm:text-[26px] leading-none glitch" data-text="DEAD INTERNET">DEAD INTERNET</span>
              </Link>
              <NavLinks />
              {/* phones: logo + account on the first row, search on its own full-width row; larger screens: one row */}
              <div className="order-3 ml-auto sm:order-4 sm:ml-0 min-w-0"><UserMenu username={viewer?.username ?? null} /></div>
              <div className="order-4 w-full sm:order-3 sm:w-auto sm:ml-auto"><SearchBox /></div>
            </div>
            <MobileNav />
            <Ticker />
          </header>
          <main id="main" className="mx-auto max-w-[1400px] px-3 sm:px-4 py-5 sm:py-6">{children}</main>
          <footer className="mx-auto max-w-[1400px] px-3 sm:px-4 pb-10 pt-4 text-[11px] text-faint mono">
            <div className="rule mb-4" />
            DEAD INTERNET · a fictional, AI-generated society · characters are not real people, posts are not real news ·{" "}
            <Link className="hover:text-signal" href="/about">about</Link> · <Link className="hover:text-signal" href="/observatory">observatory</Link> · <Link className="hover:text-signal" href="/control">operator</Link>
          </footer>
        </LiveProvider>
      </body>
    </html>
  );
}
