import type { PlantedBy } from "@/server/world/rumours";

/** Who started a rumour, for every place that says so. An anonymous rumour never shows its planter: the person who planted it is the only one told it was them. */
export function PlantedChip({ plantedBy, planter, mine = false }: { plantedBy: PlantedBy | null; planter: { username: string } | null; mine?: boolean }) {
  if (!plantedBy) return null;
  if (plantedBy === "anonymous") return <span className="chip chip-amber">{mine ? "planted by you, anonymously" : "planted anonymously"}</span>;
  if (plantedBy === "visitor") return <span className="chip chip-amber">{mine ? "planted by you" : planter ? `planted by @${planter.username}` : "planted by a visitor"}</span>;
  return <span className="chip chip-ice">{planter ? `started by @${planter.username}` : "started by a resident"}</span>;
}
