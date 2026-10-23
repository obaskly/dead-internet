import { ImageResponse } from "next/og";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Mood, Receipt } from "./receipt";

/**
 * Draws a Receipt as a 1200x630 newspaper front page / court exhibit, the picture that appears when a link is pasted into a chat or a
 * feed. Pure layout: every word on it was decided in ./receipt.ts. Fonts are the project's own packages (read once, from disk); the
 * finished PNGs are kept in memory by content, so a crawler storm costs one render, not one per request.
 */
export const WIDTH = 1200;
export const HEIGHT = 630;

const INK = "#15110c";
const MUTED = "#6a5f4c";
const PAPER: Record<Mood, string> = { heat: "#f4ecd8", warm: "#f1eddb", rumour: "#f3ead3", news: "#eeeadb", quiet: "#f1ebdb", versus: "#e9e5d7", report: "#ebe9de", spotter: "#f3ead6", site: "#f2ecda" };
const ACCENT: Record<Mood, string> = { heat: "#c8102e", warm: "#1f7a4d", rumour: "#b4570a", news: "#1e4a7a", quiet: "#4a4338", versus: "#8a0c20", report: "#1e4a7a", spotter: "#c8102e", site: "#c8102e" };

type FontDef = { name: string; data: ArrayBuffer; weight: 400 | 500 | 800; style: "normal" | "italic" };
let fonts: FontDef[] | null = null;
function loadFonts(): FontDef[] {
  if (fonts) return fonts;
  const file = (rel: string): ArrayBuffer => {
    const b = readFileSync(path.join(process.cwd(), "node_modules", rel));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  };
  fonts = [
    { name: "Anton", data: file("@fontsource/anton/files/anton-latin-400-normal.woff"), weight: 400, style: "normal" },
    { name: "Inter", data: file("@fontsource/inter/files/inter-latin-500-normal.woff"), weight: 500, style: "normal" },
    { name: "Inter", data: file("@fontsource/inter/files/inter-latin-800-normal.woff"), weight: 800, style: "normal" },
    { name: "Instrument Serif", data: file("@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff"), weight: 400, style: "normal" },
    { name: "Instrument Serif", data: file("@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff"), weight: 400, style: "italic" },
  ];
  return fonts;
}

const ADVANCE = 0.425; // average width of an upper-case Anton letter, in ems (a little generous, so a headline never overflows)
function wrapLines(text: string, perLine: number): number {
  let lines = 1;
  let len = 0;
  for (const w of text.split(" ")) {
    const add = (len ? 1 : 0) + w.length;
    if (len + add > perLine && len) {
      lines++;
      len = w.length;
    } else len += add;
  }
  return lines;
}
/** The biggest headline that still fits in `maxH` pixels on at most four lines. */
export function fitHeadline(text: string, maxH: number, width = 1100): { size: number; lines: number } {
  for (const size of [132, 118, 104, 92, 82, 74, 66, 60, 54, 48]) {
    const lines = wrapLines(text, Math.floor(width / (size * ADVANCE)));
    if (lines <= 4 && lines * size * 1.02 <= maxH) return { size, lines };
  }
  return { size: 44, lines: wrapLines(text, Math.floor(width / (44 * ADVANCE))) };
}

const host = () => (process.env.PUBLIC_URL || "https://dead-world.xyz").replace(/^https?:\/\//, "").replace(/\/.*$/, "").toUpperCase();

function Card({ r }: { r: Receipt }) {
  const accent = ACCENT[r.mood];
  const quote = r.quote.length > 150 ? `${r.quote.slice(0, r.quote.lastIndexOf(" ", 148) > 90 ? r.quote.lastIndexOf(" ", 148) : 148)}…` : r.quote;
  const qSize = quote.length > 90 ? 30 : 34;
  const qLines = quote ? Math.ceil((quote.length * qSize * 0.4) / 1040) : 0;
  const quoteH = quote ? qLines * qSize * 1.2 + 44 : 0;
  const fixed = 30 + 56 + 8 + 14 + 64 + 20 + 14 + 96 + 26;
  const head = fitHeadline(r.headline, Math.max(150, HEIGHT - fixed - quoteH));
  const filled = r.meter === null ? 0 : Math.max(r.meter > 0 ? 1 : 0, Math.round(r.meter * 10));
  const mastRight = r.mood === "versus" ? "PORT VESPER DISTRICT COURT" : r.mood === "report" ? "THE MONTHLY REPORT" : "PORT VESPER EDITION";
  return (
    <div style={{ width: WIDTH, height: HEIGHT, display: "flex", flexDirection: "column", position: "relative", background: PAPER[r.mood], color: INK, fontFamily: "Inter", padding: "28px 50px 26px" }}>
      <div style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, display: "flex", backgroundImage: "linear-gradient(180deg, rgba(255,255,255,0.45) 0%, rgba(255,255,255,0) 38%, rgba(110,80,30,0.16) 100%)" }} />
      <div style={{ position: "absolute", top: 0, left: 0, bottom: 0, width: 14, display: "flex", background: accent }} />

      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between" }}>
        <div style={{ display: "flex", fontFamily: "Instrument Serif", fontSize: 58, lineHeight: 1, letterSpacing: -1 }}>DEAD INTERNET</div>
        <div style={{ display: "flex", fontSize: 17, fontWeight: 500, letterSpacing: 3, color: MUTED, paddingBottom: 6 }}>{`${mastRight} · ${r.date}`}</div>
      </div>
      <div style={{ display: "flex", height: 4, background: INK, marginTop: 8 }} />
      <div style={{ display: "flex", height: 1, background: INK, marginTop: 3 }} />

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 14, height: 64 }}>
        <div style={{ display: "flex", background: accent, color: "#ffffff", fontSize: 20, fontWeight: 800, letterSpacing: 3, padding: "8px 18px" }}>{r.kicker}</div>
        <div style={{ display: "flex", border: `5px solid ${accent}`, color: accent, fontFamily: "Anton", fontSize: 38, letterSpacing: 3, padding: "2px 16px", transform: "rotate(-6deg)", opacity: 0.9 }}>{r.stamp}</div>
      </div>

      <div style={{ display: "flex", marginTop: 20, fontFamily: "Anton", fontSize: head.size, lineHeight: 1.02, letterSpacing: 0.5, color: INK, maxWidth: 1100 }}>{r.headline}</div>

      <div style={{ display: "flex", flexGrow: 1 }} />

      {quote ? (
        <div style={{ display: "flex", flexDirection: "column", borderLeft: `8px solid ${accent}`, paddingLeft: 22, marginBottom: 14 }}>
          <div style={{ display: "flex", fontFamily: "Instrument Serif", fontStyle: "italic", fontSize: qSize, lineHeight: 1.2, color: "#2b251c" }}>{`“${quote}”`}</div>
          {r.quoteBy ? <div style={{ display: "flex", marginTop: 8, fontSize: 16, fontWeight: 800, letterSpacing: 3, color: MUTED }}>{`— ${r.quoteBy.toUpperCase()}`}</div> : null}
        </div>
      ) : null}

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", borderTop: `3px solid ${INK}`, paddingTop: 12, height: 96 }}>
        <div style={{ display: "flex" }}>
          {r.stats.map((s, i) => (
            <div key={i} style={{ display: "flex", flexDirection: "column", marginRight: 46 }}>
              <div style={{ display: "flex", fontFamily: "Anton", fontSize: 52, lineHeight: 1, color: INK }}>{s.value}</div>
              <div style={{ display: "flex", marginTop: 4, fontSize: 14, fontWeight: 800, letterSpacing: 2.5, color: MUTED }}>{s.label}</div>
            </div>
          ))}
        </div>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
          {r.meter !== null ? (
            <div style={{ display: "flex", alignItems: "center" }}>
              <div style={{ display: "flex", fontSize: 14, fontWeight: 800, letterSpacing: 2.5, color: MUTED, marginRight: 12 }}>{r.meterLabel}</div>
              {Array.from({ length: 10 }, (_, i) => (
                <div key={i} style={{ display: "flex", width: 18, height: 30, marginLeft: 4, background: i < filled ? accent : "transparent", border: `2px solid ${i < filled ? accent : "#b9ad93"}` }} />
              ))}
            </div>
          ) : null}
          <div style={{ display: "flex", marginTop: r.meter !== null ? 10 : 0, fontSize: 15, fontWeight: 800, letterSpacing: 3, color: INK }}>{host()}</div>
        </div>
      </div>
    </div>
  );
}

const cache = new Map<string, Uint8Array>();
const CACHE_MAX = 120;

/**
 * A link that goes viral is fetched by many crawlers at once, for a card nobody has drawn yet, on the same machine that runs the world.
 * So: the same card is drawn once however many ask (they share the one render), at most MAX_RENDERS are ever drawn at the same time,
 * and when too many are waiting the answer is a polite "try again" instead of an ever-growing queue.
 */
const MAX_RENDERS = 2;
const MAX_WAITING = 24;
export class RenderBusy extends Error {
  constructor() {
    super("too many cards are being drawn right now");
    this.name = "RenderBusy";
  }
}
let running = 0;
const waiting: (() => void)[] = [];
async function acquire(): Promise<void> {
  if (running < MAX_RENDERS) {
    running++;
    return;
  }
  if (waiting.length >= MAX_WAITING) throw new RenderBusy();
  await new Promise<void>((resolve) => waiting.push(resolve)); // the slot is handed over directly: `running` stays as it is
}
function release(): void {
  const next = waiting.shift();
  if (next) next();
  else running--;
}
const inflight = new Map<string, Promise<Uint8Array>>();

export function renderStats() {
  return { running, waiting: waiting.length, cached: cache.size, inflight: inflight.size };
}

export async function receiptPng(r: Receipt): Promise<Uint8Array> {
  const key = createHash("sha1").update(JSON.stringify(r)).digest("hex");
  const hit = cache.get(key);
  if (hit) return hit;
  const shared = inflight.get(key);
  if (shared) return shared;
  const job = (async () => {
    await acquire();
    try {
      const img = new ImageResponse(<Card r={r} />, { width: WIDTH, height: HEIGHT, fonts: loadFonts() });
      const png = new Uint8Array(await img.arrayBuffer());
      cache.set(key, png);
      if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
      return png;
    } finally {
      release();
    }
  })().finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}

export async function receiptImage(r: Receipt): Promise<Response> {
  try {
    const png = await receiptPng(r);
    return new Response(png as BodyInit, { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=300, s-maxage=600, stale-while-revalidate=3600" } });
  } catch (e) {
    if (e instanceof RenderBusy) return new Response("The picture is being drawn: try again in a few seconds.", { status: 503, headers: { "Retry-After": "5", "Cache-Control": "no-store" } });
    throw e;
  }
}
