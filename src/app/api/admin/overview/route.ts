import { db, handle, json, requireAdmin } from "@/server/http";
import { failedJobs, getStatus, recentActions, recentSearches, settingsView } from "@/server/queries/world";

export const dynamic = "force-dynamic";
export const GET = handle(async (req: Request) => {
  requireAdmin(req);
  const d = db();
  return json({ status: getStatus(d, { admin: true }), actions: recentActions(d, 60), failedJobs: failedJobs(d), settings: settingsView(d), searches: recentSearches(d, 15) });
});
