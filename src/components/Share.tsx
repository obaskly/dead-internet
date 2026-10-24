"use client";

import { useRef, useState } from "react";
import { cardFilename, cardUrl } from "@/lib/share";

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

/** The page's picture, but only if it really is one: a busy-server answer or an error page must never be saved as a .png. */
async function fetchCard(url: string): Promise<Blob> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`card ${res.status}`);
  if (!(res.headers.get("content-type") || "").toLowerCase().startsWith("image/png")) throw new Error("not a picture");
  const blob = await res.blob();
  if (blob.size < 1000) throw new Error("too small to be a picture");
  return blob;
}

function download(blob: Blob, name: string) {
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

type SaveState = "idle" | "busy" | "done" | "error";

/** Save this page's share picture: handed to the phone's share sheet (which has "Save image" and Instagram) on a touch screen, otherwise downloaded. */
export function SaveImageButton({ title, label = "Save image" }: { title: string; label?: string }) {
  const [state, setState] = useState<SaveState>("idle");
  const [failedUrl, setFailedUrl] = useState("");
  // Phones only open the share sheet soon after a tap, so the picture is asked for the moment a finger lands, not after the tap completes.
  const early = useRef<{ url: string; at: number; card: Promise<Blob> } | null>(null);

  function prefetch() {
    const url = cardUrl(window.location.pathname);
    const card = fetchCard(url);
    card.catch(() => {});
    early.current = { url, at: Date.now(), card };
  }

  async function save() {
    if (state === "busy") return;
    const path = window.location.pathname;
    const url = cardUrl(path);
    const head = early.current;
    early.current = null;
    setState("busy");
    let blob: Blob;
    try {
      blob = await (head && head.url === url && Date.now() - head.at < 15_000 ? head.card : fetchCard(url));
    } catch {
      setFailedUrl(url);
      setState("error");
      return;
    }
    const name = cardFilename(path);
    const file = new File([blob], name, { type: "image/png" });
    const touch = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
    if (touch && typeof navigator.share === "function" && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title });
        setState("idle");
        return;
      } catch (e) {
        if ((e as { name?: string })?.name === "AbortError") {
          setState("idle");
          return;
        }
        /* the sheet refused: save it instead */
      }
    }
    download(blob, name);
    setState("done");
    setTimeout(() => setState("idle"), 1800);
  }

  return (
    <>
      <button
        type="button"
        className="btn btn-ghost"
        onClick={save}
        onPointerDown={prefetch}
        disabled={state === "busy"}
        aria-busy={state === "busy"}
        aria-live="polite"
      >
        {state === "busy" ? "Saving…" : state === "done" ? "Image saved" : label}
      </button>
      {state === "error" ? (
        <span role="alert" className="text-[12px] text-alert">
          Couldn’t get the image.{" "}
          <a href={failedUrl} target="_blank" rel="noopener" style={{ color: "var(--color-ice)", textDecoration: "underline", textUnderlineOffset: 3 }}>Open it</a> and save it from there.
        </span>
      ) : null}
    </>
  );
}

/** Share and Save image, side by side. Both act on the page they are on. */
export function ShareActions({ title, text, label }: { title: string; text?: string; label?: string }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <ShareButton title={title} text={text} label={label} />
      <SaveImageButton title={title} />
    </span>
  );
}
