import { z } from "zod";
import { NextResponse } from "next/server";
import { assertSameOrigin, db, handle, HttpError, limit, readBody, setSessionCookie } from "@/server/http";
import { loginUser } from "@/server/auth";

const Body = z.object({ username: z.string().max(40), password: z.string().max(200) });
export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  limit(req, "login", 10, 10 * 60_000);
  const b = await readBody(req, Body);
  const r = loginUser(db(), b.username, b.password);
  if (!r) throw new HttpError(401, "Wrong username or password.");
  const res = NextResponse.json({ viewer: r.viewer });
  setSessionCookie(res, r.token);
  return res;
});
