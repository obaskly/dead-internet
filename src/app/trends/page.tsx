import { getDb } from "@/server/db";
import { trendList } from "@/server/queries/social";
import { TrendList } from "@/components/Cards";
import { Panel, SectionTitle } from "@/components/ui";
import { AutoRefresh } from "@/components/AutoRefresh";

export const metadata = { title: "Trending" };
export default function Trends() {
  return (
    <div className="max-w-3xl">
      <AutoRefresh seconds={20} />
      <SectionTitle kicker="signal" title="Trending">Computed from what people actually posted over the last simulated day: volume, how many different people joined in, and how fast it is growing. Nothing here is invented.</SectionTitle>
      <Panel title="TOPICS · LAST 24 SIM-HOURS" live><TrendList trends={trendList(getDb(), 25)} /></Panel>
    </div>
  );
}
