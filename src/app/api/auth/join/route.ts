import { z } from "zod";
import { NextResponse } from "next/server";
import { assertSameOrigin, db, handle, limit, readBody, setSessionCookie } from "@/server/http";
import { registerUser } from "@/server/auth";

const Body = z.object({ username: z.string().max(40), password: z.string().max(200), name: z.string().max(40).optional(), bio: z.string().max(160).optional() });
export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  limit(req, "signup", 6, 3_600_000);
  const b = await readBody(req, Body);
  const { viewer, token } = registerUser(db(), b);
  const res = NextResponse.json({ viewer }, { status: 201 });
  setSessionCookie(res, token);
  return res;
});
