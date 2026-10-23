import { NextResponse } from "next/server";
import { assertSameOrigin, db, handle } from "@/server/http";
import { destroySession, parseCookies, SESSION_COOKIE } from "@/server/auth";

export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  destroySession(db(), parseCookies(req.headers.get("cookie"))[SESSION_COOKIE]);
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(SESSION_COOKIE);
  return res;
});
