import { NextResponse } from "next/server";
import { assertSameOrigin, db, handle, limit, setSessionCookie, viewerOf } from "@/server/http";
import { registerGuest } from "@/server/auth";

/** One tap, no password: makes an ordinary newcomer ("Guest 1234") and signs the browser in as them. Somebody already signed in gets themselves back. */
export const POST = handle(async (req: Request) => {
  assertSameOrigin(req);
  const already = viewerOf(req);
  if (already) return NextResponse.json({ viewer: already }, { headers: { "Cache-Control": "no-store" } });
  limit(req, "guest", 8, 3_600_000);
  const { viewer, token } = registerGuest(db());
  const res = NextResponse.json({ viewer }, { status: 201, headers: { "Cache-Control": "no-store" } });
  setSessionCookie(res, token);
  return res;
});
