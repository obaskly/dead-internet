import { clientSource } from "./ratelimit";

/**
 * Whether the operator panel may be reached over this connection at all.
 *
 * With CF_ORIGIN_SECRET set, a request that did not come through our Cloudflare zone ("direct", for instance via the *.up.railway.app
 * address) is refused admin access. Anything you set up in Cloudflare to protect /control (rate limits, Cloudflare Access with
 * a second factor, bot rules) is bypassed by going straight to the origin, so the origin must not serve the operator at all.
 *
 * Break-glass if Cloudflare is ever down and you must get in: set ADMIN_ALLOW_DIRECT=1 on the service (and remove it afterwards).
 */
export function adminReachable(req: Request): boolean {
  return clientSource(req) !== "direct" || process.env.ADMIN_ALLOW_DIRECT === "1";
}
