import { NextResponse } from "next/server";
import type { ZodType } from "zod";
import { getDb, type DB } from "./db";
import { clientKey, rateLimit } from "./ratelimit";
import { publicHost } from "./config";
import { adminReachable } from "./adminChannel";
import { AuthError, isAdminRequest, viewerFromCookieHeader, type Viewer, SESSION_COOKIE } from "./auth";
import { redact } from "./util/redact";

export const db = (): DB => getDb();

export class HttpError extends Error {
  constructor(public status: number, message: string, public headers?: Record<string, string>) {
    super(message);
  }
}

export const json = (data: unknown, init?: ResponseInit) => NextResponse.json(data, { ...init, headers: { "Cache-Control": "no-store", ...(init?.headers ?? {}) } });

export function viewerOf(req: Request): Viewer | null {
  return viewerFromCookieHeader(getDb(), req.headers.get("cookie"));
}
export function requireViewer(req: Request): Viewer {
  const v = viewerOf(req);
  if (!v) throw new HttpError(401, "Sign in to do that (or keep observing).");
  return v;
}
/**
 * The operator, or a refusal. The panel is only reachable through Cloudflare when that is configured (see adminChannel.ts): over any other
 * route the answer is a plain 404, the same as for a page that doesn't exist.
 */
export function requireAdmin(req: Request): void {
  if (!adminReachable(req)) throw new HttpError(404, "Not found.");
  if (!isAdminRequest(req.headers.get("cookie"))) throw new HttpError(401, "Operator authentication required.");
}

/** An operator action that changes something: authenticated, AND provably sent by this site's own page (strict origin check). */
export function requireOperatorWrite(req: Request): void {
  requireAdmin(req);
  assertSameOrigin(req, { strict: true });
}

/**
 * CSRF defence for cookie-authenticated writes: the Origin (when sent) must be this site: either the host this request was addressed to, or the
 * site's public host. Nothing a client can add to a request widens that: in particular X-Forwarded-Host is NOT consulted (anybody can send it to
 * the origin, and what protected us was only that the platform happens to overwrite it).
 *
 * `strict` (used for everything the operator can do) is tighter: a missing Origin is refused too, and so is any request the browser itself says
 * came from another site or even another subdomain of this one (Sec-Fetch-Site). Browsers set those; a page on another origin can't fake them.
 */
export function assertSameOrigin(req: Request, o: { strict?: boolean } = {}): void {
  if (o.strict) {
    const site = req.headers.get("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") throw new HttpError(403, "Cross-origin request blocked.");
  }
  const origin = req.headers.get("origin");
  if (!origin) {
    if (o.strict) throw new HttpError(403, "Cross-origin request blocked.");
    return;
  }
  let ok = false;
  try {
    const host = new URL(origin).host;
    ok = host === req.headers.get("host") || host === publicHost();
  } catch {
    ok = false;
  }
  if (!ok) throw new HttpError(403, "Cross-origin request blocked.");
}

export function limit(req: Request, bucket: string, max: number, windowMs: number, viewer?: Viewer | null): void {
  const r = rateLimit(`${bucket}:${viewer?.userId ?? clientKey(req)}`, max, windowMs);
  if (!r.ok) throw new HttpError(429, "Slow down a little.", { "Retry-After": String(Math.ceil(r.retryAfterMs / 1000)) });
}

export async function readBody<T>(req: Request, schema: ZodType<T>): Promise<T> {
  const ct = req.headers.get("content-type") ?? "";
  if (!ct.includes("application/json")) throw new HttpError(415, "Send JSON.");
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new HttpError(400, "Invalid JSON.");
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw new HttpError(400, r.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  return r.data;
}

export function handle<A extends unknown[]>(fn: (...a: A) => Promise<Response> | Response) {
  return async (...a: A): Promise<Response> => {
    try {
      return await fn(...a);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, { status: e.status, headers: e.headers });
      if (e instanceof AuthError) return json({ error: e.message }, { status: e.status });
      const name = (e as { name?: string })?.name;
      if (name === "RuleError") return json({ error: (e as Error).message }, { status: 422 });
      console.error("[api] unhandled", redact(e));
      return json({ error: "Something went wrong." }, { status: 500 });
    }
  };
}

export function setSessionCookie(res: NextResponse, token: string) {
  res.cookies.set(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 30 * 86400 });
}
export const num = (v: string | null, d?: number) => (v !== null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);
