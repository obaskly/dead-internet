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

/**
 * Who is this? Behind Cloudflare the real visitor address is in `CF-Connecting-IP` (Cloudflare overwrites it, so it can't
 * be spoofed through the proxy); otherwise the first X-Forwarded-For entry; otherwise X-Real-IP.
 */
export function clientKey(req: Request): string {
  const cf = req.headers.get("cf-connecting-ip")?.trim();
  if (cf && looksLikeIp(cf)) return cf;
  const xf = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (xf && looksLikeIp(xf)) return xf;
  const real = req.headers.get("x-real-ip")?.trim();
  return real && looksLikeIp(real) ? real : "local";
}
