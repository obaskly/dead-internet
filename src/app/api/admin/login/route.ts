import { z } from "zod";
import { NextResponse } from "next/server";
import { assertSameOrigin, handle, HttpError, limit, readBody } from "@/server/http";
import { ADMIN_COOKIE, checkAdminToken, issueAdminCookie } from "@/server/auth";

const Body = z.object({ token: z.string().max(200) });
export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  limit(req, "adminlogin", 8, 10 * 60_000);
  const b = await readBody(req, Body);
  if (!checkAdminToken(b.token)) throw new HttpError(401, "Wrong operator token.");
  const res = NextResponse.json({ ok: true });
  res.cookies.set(ADMIN_COOKIE, issueAdminCookie(), { httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 12 * 3600 });
  return res;
});
export const DELETE = handle(async (req: Request) => {
  assertSameOrigin(req);
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(ADMIN_COOKIE);
  return res;
});
