import { createHash, timingSafeEqual } from "node:crypto";
import { logger } from "./util/log";

/** Small in-memory sliding-window limiter for user actions and expensive endpoints. */
const buckets = new Map<string, number[]>();

export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfterMs: number } {
  const now = Date.now();
  const arr = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) {
    buckets.set(key, arr);
    return { ok: false, retryAfterMs: windowMs - (now - arr[0]) };
  }
  arr.push(now);
  buckets.set(key, arr);
  if (buckets.size > 5000) for (const [k, v] of buckets) if (!v.length || now - v[v.length - 1] > windowMs * 2) buckets.delete(k);
  return { ok: true, retryAfterMs: 0 };
}

const looksLikeIp = (s: string) => /^[0-9a-f:.]{3,45}$/i.test(s);
const digest = (s: string) => createHash("sha256").update(s).digest();

/** A Cloudflare Transform Rule adds this header (value = CF_ORIGIN_SECRET) to every request it forwards to the origin. */
export const ORIGIN_SECRET_HEADER = "x-di-origin";

/**
 * - `cloudflare`: CF_ORIGIN_SECRET is set and the request carries it, so it really came through our Cloudflare zone.
 * - `direct`: CF_ORIGIN_SECRET is set but the request doesn't carry it (someone hit the origin, e.g. the *.up.railway.app URL, directly).
 * - `unverified`: CF_ORIGIN_SECRET isn't set, so the Cloudflare headers are taken on trust (anyone hitting the origin can forge them).
 */
export type ClientSource = "cloudflare" | "direct" | "unverified";

export function clientSource(req: Request): ClientSource {
  const secret = process.env.CF_ORIGIN_SECRET?.trim();
  if (!secret) return "unverified";
  const given = req.headers.get(ORIGIN_SECRET_HEADER)?.trim() ?? "";
  return timingSafeEqual(digest(given), digest(secret)) ? "cloudflare" : "direct";
}

let warnedUnverified = false;

/**
 * Who is this? Cloudflare puts the real visitor address in `CF-Connecting-IP`, but that header is only worth anything when
 * the request provably came through Cloudflare (see `clientSource`); anyone can send it to the origin directly. Otherwise
 * we use the FIRST X-Forwarded-For entry, then X-Real-IP. That is right on Railway, measured on the live site: Railway's edge
 * discards whatever the client sent, so the first entry is the address it saw (forged values don't change the key), while the
 * LAST entry rotates through Railway's internal hops (using it split one visitor across several rate-limit buckets).
 * If this ever moves off Railway, check that the new proxy also overwrites a client-supplied X-Forwarded-For.
 */
export function clientKey(req: Request): string {
  const source = clientSource(req);
  const cf = req.headers.get("cf-connecting-ip")?.trim();
  if (source !== "direct" && cf && looksLikeIp(cf)) {
    if (source === "unverified" && process.env.NODE_ENV === "production" && !warnedUnverified) {
      warnedUnverified = true;
      logger("http").warn("CF-Connecting-IP is being trusted without proof (CF_ORIGIN_SECRET is not set): per-address rate limits can be bypassed by hitting the origin directly");
    }
    return cf;
  }
  const hops = req.headers.get("x-forwarded-for")?.split(",").map((h) => h.trim()).filter(Boolean) ?? [];
  const xf = hops[0];
  if (xf && looksLikeIp(xf)) return xf;
  const real = req.headers.get("x-real-ip")?.trim();
  return real && looksLikeIp(real) ? real : "local";
}
