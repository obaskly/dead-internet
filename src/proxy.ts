import { NextResponse, type NextRequest } from "next/server";
import { ADMIN_COOKIE, isAdminCookie } from "@/server/operatorCookie";
import { adminReachable } from "@/server/adminChannel";

/**
 * Keeps the operator panel away from strangers, before anything renders.
 *
 * - /control is the login form. Its page never references the panel's code.
 * - /control/panel is the panel. A page lists the client code it imports in what it sends to the browser even when it then redirects, and
 *   the app has a root loading boundary that flushes the page shell early, so a redirect issued from inside the page would still hand the
 *   panel's script names to whoever asked.
 *
 * So the choice is made here, as an internal REWRITE: a stranger who asks for the panel is simply served the login page, and the operator
 * who asks for the login is served the panel. No redirect means no Location header, so nothing depends on which host name this server
 * thinks it has behind Cloudflare and the platform proxy (a proxy redirect must be an absolute URL).
 */
export function proxy(req: NextRequest) {
  // Not through Cloudflare (e.g. the *.up.railway.app address) while Cloudflare is the only door: there is no operator area here at all (a plain 404)
  if (!adminReachable(req)) return NextResponse.rewrite(new URL("/control/_not_here", req.url));
  const operator = isAdminCookie(req.cookies.get(ADMIN_COOKIE)?.value);
  const { pathname } = req.nextUrl;
  if (pathname === "/control/panel" && !operator) return NextResponse.rewrite(new URL("/control", req.url));
  if (pathname === "/control" && operator) return NextResponse.rewrite(new URL("/control/panel", req.url));
  return NextResponse.next();
}

export const config = { matcher: ["/control", "/control/panel"] };
