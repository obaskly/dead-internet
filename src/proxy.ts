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
 *
 * It also turns away a path that is not valid percent-encoding (a stray "%", bytes that are not UTF-8): the router decodes the path before any
 * page runs and answered those with a bare 500 (a 502 through the platform proxy).
 */
export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  try {
    decodeURIComponent(pathname);
  } catch {
    return new NextResponse("Bad Request", { status: 400, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }
  if (pathname !== "/control" && pathname !== "/control/panel") return NextResponse.next();
  // Not through Cloudflare (e.g. the *.up.railway.app address) while Cloudflare is the only door: there is no operator area here at all (a plain 404)
  if (!adminReachable(req)) return NextResponse.rewrite(new URL("/control/_not_here", req.url));
  const operator = isAdminCookie(req.cookies.get(ADMIN_COOKIE)?.value);
  if (pathname === "/control/panel" && !operator) return NextResponse.rewrite(new URL("/control", req.url));
  if (pathname === "/control" && operator) return NextResponse.rewrite(new URL("/control/panel", req.url));
  return NextResponse.next();
}

/** Every page and API request (the build's own static files and images never reach the proxy). */
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
