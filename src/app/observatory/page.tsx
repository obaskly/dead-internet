import { getDb } from "@/server/db";
import { getStatus, networkGraph } from "@/server/queries/world";
import { Observatory } from "@/components/Observatory";
import { NetworkMap } from "@/components/NetworkMap";
import { SectionTitle } from "@/components/ui";

export const metadata = { title: "Observatory" };
export default function ObservatoryPage() {
  const db = getDb();
  const status = getStatus(db);
  const g = networkGraph(db);
  return (
    <div>
      <SectionTitle kicker="instruments" title="Observatory">Live readings from the world: whether the simulation is really running, how the model keys are holding up, what it all costs, and who is connected to whom. These numbers come straight from the system.</SectionTitle>
      <Observatory initial={status} map={<NetworkMap nodes={g.nodes} links={g.links} />} />
    </div>
  );
}
