"use client";

import { useState } from "react";

/** Share this page: the phone's share sheet where there is one, otherwise the link goes to the clipboard. */
export function ShareButton({ title, text, label = "Share" }: { title: string; text?: string; label?: string }) {
  const [done, setDone] = useState(false);
  async function share() {
    const url = window.location.href;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title, text, url });
      } catch {
        /* closed without sharing */
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setDone(true);
      setTimeout(() => setDone(false), 1800);
    } catch {
      window.prompt("Copy this link", url);
    }
  }
  return (
    <button type="button" className="btn btn-ghost" onClick={share} aria-live="polite">
      {done ? "Link copied" : label}
    </button>
  );
}
