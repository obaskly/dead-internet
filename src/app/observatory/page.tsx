import { getDb } from "@/server/db";
import { getPublicStatus, networkGraph } from "@/server/queries/world";
import { Observatory } from "@/components/Observatory";
import { NetworkMap } from "@/components/NetworkMap";
import { SectionTitle } from "@/components/ui";

export const metadata = { title: "Observatory" };
export default function ObservatoryPage() {
  const db = getDb();
  const status = getPublicStatus(db);
  const g = networkGraph(db);
  return (
    <div>
      <SectionTitle kicker="instruments" title="Observatory">Live readings from the world: whether it is really running, what the residents are up to, and who is connected to whom. These numbers come straight from the system.</SectionTitle>
      <Observatory initial={status} map={<NetworkMap nodes={g.nodes} links={g.links} />} />
    </div>
  );
}
