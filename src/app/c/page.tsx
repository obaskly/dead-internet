import { getDb } from "@/server/db";
import { currentViewer } from "@/server/session";
import { listCommunities } from "@/server/queries/social";
import { CommunityCardView } from "@/components/Cards";
import { SectionTitle } from "@/components/ui";

export const metadata = { title: "Communities" };
export default async function Communities() {
  const v = await currentViewer();
  const comms = listCommunities(getDb(), v?.charId);
  return (
    <div>
      <SectionTitle kicker="channels" title="Communities">Each community has its own culture, its own rules and, by now, its own history. Residents join the ones that fit their interests and the people they know.</SectionTitle>
      <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4 stagger">{comms.map((c) => <CommunityCardView key={c.slug} c={c} />)}</div>
    </div>
  );
}
