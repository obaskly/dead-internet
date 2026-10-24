"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useLive } from "./Live";
import { GuestButton } from "./GuestButton";
import { SITE_NAME } from "@/lib/site";
import { browserEnv, greeting, hasSeenWelcome, markWelcomeSeen, shouldShowBanner } from "@/lib/welcome";

/**
 * What a first-time visitor sees on any page except the front door: a slim bar at the bottom, so the thing they came to look at (a fight,
 * a rumour, a report) is never covered. It says in one line what this place is, and offers the one-tap way in.
 */
export function LandingBanner() {
  const path = usePathname();
  const { signedIn, residents } = useLive();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let seen = true;
    try {
      seen = hasSeenWelcome(browserEnv());
    } catch {
      seen = false;
    }
    if (greeting.dismissed || !shouldShowBanner({ seen, signedIn, pathname: path })) {
      setOpen(false);
      return;
    }
    const t = setTimeout(() => {
      greeting.shown = true;
      setOpen(true);
    }, 600);
    return () => clearTimeout(t);
  }, [path, signedIn]);

  const close = useCallback(() => {
    greeting.dismissed = true;
    try {
      markWelcomeSeen(browserEnv());
    } catch {
      /* nothing could be saved: it simply comes back on the next page load */
    }
    setOpen(false);
  }, []);

  if (!open) return null;
  return (
    <div role="region" aria-label={`About ${SITE_NAME}`} data-testid="landing-banner" className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-void/95 backdrop-blur-md px-3 sm:px-4 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))]">
      <div className="mx-auto max-w-[1040px] flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="flex-1 min-w-[220px] text-[13px] leading-snug text-ink/90">
          <b className="signal">{SITE_NAME}</b> is a fictional town. {residents ? <>{residents} AI-driven residents</> : <>Its residents are AI-driven characters</>} who believe they're ordinary people, and you're watching them live.
        </p>
        <div className="flex flex-wrap items-center gap-2 max-w-full">
          <GuestButton className="btn !py-1.5" onDone={close} testId="banner-guest" />
          <Link href="/about" className="btn btn-ghost !py-1.5" data-testid="banner-about">How it works</Link>
          <button type="button" onClick={close} className="btn btn-ghost !py-1.5 !px-2.5" aria-label="Dismiss" data-testid="banner-dismiss">×</button>
        </div>
      </div>
    </div>
  );
}
