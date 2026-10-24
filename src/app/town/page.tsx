import { getDb } from "@/server/db";
import { getTownView } from "@/server/town/state";
import { SectionTitle } from "@/components/ui";
import { Town } from "@/components/Town";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "The town",
  description: "Port Vesper in 3D: every resident has a house, a job and a day. Watch them walk to work, meet at the café, and go home to sleep.",
};

export default function TownPage() {
  const view = getTownView(getDb());
  return (
    <div>
      <SectionTitle kicker="Port Vesper" title="The town">
        Everyone has a house, a job and a day. They wake, go to work, meet at the café and go home to sleep on the real clock (UTC). When someone posts, you&apos;ll see it over their head.
      </SectionTitle>
      <Town initial={view} />
    </div>
  );
}
