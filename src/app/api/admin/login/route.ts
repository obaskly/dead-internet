import { z } from "zod";
import { NextResponse } from "next/server";
import { assertSameOrigin, handle, HttpError, limit } from "@/server/http";
import { readBody } from "@/server/http";
import { ADMIN_COOKIE, checkAdminToken, isAdminRequest, issueAdminCookie, revokeOperatorSessions } from "@/server/auth";
import { SESSION_LIFETIME_MS } from "@/server/operatorCookie";
import { adminReachable } from "@/server/adminChannel";
import { clientKey } from "@/server/ratelimit";
import { logger } from "@/server/util/log";

const log = logger("security");
const production = process.env.NODE_ENV === "production";
/** Same attributes for setting and clearing: a __Host- cookie can only be cleared by a Set-Cookie that is Secure and Path=/ too. */
const cookieAttrs = { httpOnly: true, sameSite: "strict", secure: production, path: "/" } as const;

const Body = z.object({ token: z.string().max(200) });

export const POST = handle(async (req: Request) => {
  if (!adminReachable(req)) throw new HttpError(404, "Not found.");
  assertSameOrigin(req, { strict: true });
  limit(req, "adminlogin", 8, 10 * 60_000);
  const b = await readBody(req, Body);
  if (!checkAdminToken(b.token)) {
    log.warn("operator sign-in refused: wrong token", { from: clientKey(req) }); // never the token that was tried
    throw new HttpError(401, "Wrong operator token.");
  }
  log.info("operator signed in", { from: clientKey(req) });
  const res = NextResponse.json({ ok: true });
  res.cookies.set(ADMIN_COOKIE, issueAdminCookie(), { ...cookieAttrs, maxAge: SESSION_LIFETIME_MS / 1000 });
  return res;
});

/**
 * Sign out. Only a genuine operator session can revoke ALL sessions (otherwise a stranger could keep the operator logged out); anyone else
 * just has their own copy of the cookie cleared.
 */
export const DELETE = handle(async (req: Request) => {
  if (!adminReachable(req)) throw new HttpError(404, "Not found.");
  assertSameOrigin(req, { strict: true });
  if (isAdminRequest(req.headers.get("cookie"))) {
    revokeOperatorSessions();
    log.info("operator signed out: every operator session revoked", { from: clientKey(req) });
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(ADMIN_COOKIE, "", { ...cookieAttrs, maxAge: 0 });
  return res;
});
