import { db, handle, json } from "@/server/http";
import { getTownView } from "@/server/town/state";

export const dynamic = "force-dynamic";
// Public: the town map and where each resident is (from their schedule and public posts). `?part=people` skips the map for the page's refreshes.
export const GET = handle(async (req: Request) => {
  const view = getTownView(db());
  if (new URL(req.url).searchParams.get("part") === "people") return json({ now: view.now, rev: view.rev, people: view.people, companions: view.companions, graves: view.graves, happenings: view.happenings, works: view.works, marks: view.marks });
  return json(view);
});
