import { db, handle, json, num } from "@/server/http";
import { listPeople } from "@/server/queries/social";

export const dynamic = "force-dynamic";
export const GET = handle(async (req: Request) => {
  const u = new URL(req.url).searchParams;
  const act = u.get("activity");
  const sort = u.get("sort");
  return json({
    people: listPeople(db(), {
      q: u.get("q") ?? undefined, minAge: num(u.get("minAge")), maxAge: num(u.get("maxAge")), community: u.get("community") ?? undefined,
      interest: u.get("interest") ?? undefined, occupation: u.get("occupation") ?? undefined,
      activity: act === "high" || act === "quiet" ? act : undefined, sort: sort === "age" || sort === "active" || sort === "followed" ? sort : "name", limit: num(u.get("limit"), 200),
    }),
  });
});
