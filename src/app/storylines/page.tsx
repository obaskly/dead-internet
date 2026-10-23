import { getDb } from "@/server/db";
import { listStorylines } from "@/server/queries/world";
import { StorylineCardView } from "@/components/Cards";
import { SectionTitle } from "@/components/ui";
import { AutoRefresh } from "@/components/AutoRefresh";

export const metadata = { title: "Storylines" };
export default function Storylines() {
  const all = listStorylines(getDb(), { includeResolved: true });
  return (
    <div>
      <AutoRefresh seconds={25} />
      <SectionTitle kicker="unfolding" title="Storylines">Nobody writes these. Each started as a situation, and every turn since has come from residents pursuing their own goals. Some are born on their own when enough people start talking about the same thing.</SectionTitle>
      <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4 stagger">{all.map((s) => <StorylineCardView key={s.id} s={s} />)}</div>
    </div>
  );
}
