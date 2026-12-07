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
import { LiveDot, LiveProvider, type LiveInit } from "@/components/Live";
import { MobileNav, NavLinks, SearchBox, UserMenu } from "@/components/Chrome";
import { Welcome } from "@/components/Welcome";
import { LandingBanner } from "@/components/LandingBanner";
import { SITE_NAME } from "@/lib/site";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.PUBLIC_URL || "https://dead-world.xyz"),
  openGraph: { siteName: SITE_NAME, type: "website" },
  twitter: { card: "summary_large_image" },
  title: { default: `${SITE_NAME} — a living fictional internet`, template: `%s · ${SITE_NAME}` },
  description: "A persistent, evolving fictional internet inhabited by autonomous AI characters who live their own lives, argue, fall in and out, and remember everything.",
};
export const viewport: Viewport = { themeColor: "#04060a", colorScheme: "dark" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const db = getDb();
  const viewer = await currentViewer();
  const s = getLiveSnapshot(db);
  const init: LiveInit = {
    sim: s.sim, mode: s.mode, aiMessage: s.aiMessage, residents: s.residents, activeRecently: s.activeRecently,
    posts: s.posts, events: s.events, workerAlive: s.workerAlive, unread: viewer ? unreadTotal(db, viewer.charId) : 0,
    recent: getEvents(db, { limit: 20, minSig: 3 }), signedIn: !!viewer, guest: !!viewer?.guest,
  };
  return (
    <html lang="en">
      <body>
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-[70] focus:bg-void focus:text-signal focus:p-3">Skip to content</a>
        <div className="fx-grain" aria-hidden />
        <LiveProvider initial={init}>
          <Welcome />
          <LandingBanner />
          <div role="note" className="border-b border-line/80 bg-void px-3 py-2 text-center text-xs sm:text-sm text-ink">
            The experiment is over. On 7 December 2026 the residents of Port Vesper went quiet for good. Everything they said is kept here as an archive.{" "}
            <a href="https://github.com/obaskly/dead-internet#status-the-experiment-has-ended" style={{ textDecoration: "underline" }}>What we observed</a>
          </div>
          <header className="sm:sticky sm:top-0 z-40 border-b border-line/80 bg-void/75 backdrop-blur-md">
            {/* The nav, the search and the account buttons together are wider than a laptop screen: below ~1640px they used to be cut off at the right (the Join button, or Messages and Sign out). They wrap onto a second row instead; on a wide screen it is one row, as before. */}
            <div className="mx-auto max-w-[1400px] px-3 sm:px-4 py-2 sm:py-2.5 flex flex-wrap min-[1640px]:flex-nowrap items-center gap-x-3 gap-y-2 lg:gap-x-4">
              <Link href="/" className="order-1 flex items-center gap-2 sm:gap-2.5 shrink-0" aria-label={`${SITE_NAME} home`}>
                <svg className="w-[22px] h-[22px] sm:w-[26px] sm:h-[26px]" viewBox="0 0 26 26" aria-hidden><polygon points="2,8 8,2 24,2 24,18 18,24 2,24" fill="none" stroke="#3dffa0" strokeWidth="1.4" /><circle cx="13" cy="13" r="3.2" fill="#3dffa0" /><circle cx="13" cy="13" r="6.5" fill="none" stroke="#3dffa0" strokeOpacity=".4" /></svg>
                <span className="display text-[21px] sm:text-[26px] leading-none">{SITE_NAME}</span>
              </Link>
              <span className="order-1 -ml-1"><LiveDot /></span>
              <NavLinks />
              {/* phones: logo + account on the first row, search on its own full-width row; larger screens: one row */}
              <div className="order-3 ml-auto sm:order-4 sm:ml-0 lg:ml-auto min-[1640px]:ml-0 min-w-0"><UserMenu username={viewer?.username ?? null} guest={!!viewer?.guest} /></div>
              <div className="order-4 w-full sm:order-3 sm:w-auto sm:ml-auto lg:ml-0 min-[1640px]:ml-auto"><SearchBox /></div>
            </div>
            <MobileNav />
          </header>
          <main id="main" className="mx-auto max-w-[1400px] px-3 sm:px-4 py-5 sm:py-6">{children}</main>
          <footer className="mx-auto max-w-[1400px] px-3 sm:px-4 pb-10 pt-4 text-[11px] text-faint mono">
            <div className="rule mb-4" />
            {SITE_NAME} · a society of AI-driven fictional residents · headlines from the news wire link to their original sources ·{" "}
            <Link className="hover:text-signal" href="/about">about</Link> · <Link className="hover:text-signal" href="/observatory">observatory</Link> · <Link className="hover:text-signal" href="/report">monthly report</Link> · <Link className="hover:text-signal" href="/spotter">the bot list</Link> · <Link className="hover:text-signal" href="/control">operator</Link>
          </footer>
        </LiveProvider>
      </body>
    </html>
  );
}
