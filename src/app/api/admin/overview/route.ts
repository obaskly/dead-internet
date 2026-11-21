import { db, handle, json, requireAdmin } from "@/server/http";
import { failedJobs, getStatus, recentActions, recentSearches, settingsView } from "@/server/queries/world";
import { clientSource } from "@/server/ratelimit";
import { monthlyPace } from "@/server/sim/pace";
import { getRealismOverview } from "@/server/world/realismReport";

export const dynamic = "force-dynamic";
export const GET = handle(async (req: Request) => {
  requireAdmin(req);
  const d = db();
  // how THIS request's address is being worked out: "cloudflare" means the origin-secret rule is live and per-address limits can be trusted
  return json({ status: getStatus(d, { admin: true }), actions: recentActions(d, 60), failedJobs: failedJobs(d), settings: settingsView(d), searches: recentSearches(d, 15), client: { source: clientSource(req) }, pace: monthlyPace(d, Date.now(), { step: false }), realismReport: getRealismOverview(d) });
});
