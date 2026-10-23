import { getDb } from "@/server/db";
import { listCommunities, listPeople } from "@/server/queries/social";
import { PersonCardView } from "@/components/Cards";
import { SectionTitle } from "@/components/ui";

export const metadata = { title: "People" };
type SP = Record<string, string | undefined>;
export default async function People({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const n = (v?: string) => (v && Number.isFinite(Number(v)) ? Number(v) : undefined);
  const db = getDb();
  const sort = sp.sort === "age" || sp.sort === "active" || sp.sort === "followed" ? sp.sort : "name";
  const people = listPeople(db, { q: sp.q, minAge: n(sp.minAge), maxAge: n(sp.maxAge), community: sp.community, interest: sp.interest, occupation: sp.occupation, activity: sp.activity === "high" || sp.activity === "quiet" ? sp.activity : undefined, sort });
  const comms = listCommunities(db).filter((c) => !c.anonymous);
  return (
    <div>
      <SectionTitle kicker="residents" title="People">Everyone here has their own history, routine and memory. Filter by age, work, interests, where they hang out or how active they are.</SectionTitle>
      <form className="hud p-3.5 mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-6 items-end" method="get">
        <label className="lg:col-span-2"><span className="label">Search</span><input name="q" className="field mt-1" defaultValue={sp.q} placeholder="name, job, interest…" /></label>
        <label><span className="label">Age from</span><input name="minAge" type="number" min={13} max={110} className="field mt-1" defaultValue={sp.minAge} /></label>
        <label><span className="label">to</span><input name="maxAge" type="number" min={13} max={110} className="field mt-1" defaultValue={sp.maxAge} /></label>
        <label><span className="label">Community</span><select name="community" className="field mt-1" defaultValue={sp.community ?? ""}><option value="">Any</option>{comms.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}</select></label>
        <label><span className="label">Activity</span><select name="activity" className="field mt-1" defaultValue={sp.activity ?? ""}><option value="">Any</option><option value="high">Chatty today</option><option value="quiet">Quiet today</option></select></label>
        <label><span className="label">Interest</span><input name="interest" className="field mt-1" defaultValue={sp.interest} placeholder="e.g. music" /></label>
        <label><span className="label">Occupation</span><input name="occupation" className="field mt-1" defaultValue={sp.occupation} placeholder="e.g. nurse" /></label>
        <label><span className="label">Sort</span><select name="sort" className="field mt-1" defaultValue={sort}><option value="name">Name</option><option value="age">Age</option><option value="active">Most active</option><option value="followed">Most followed</option></select></label>
        <div className="flex gap-2 lg:col-span-2"><button className="btn">Filter</button><a className="btn btn-ghost" href="/people">Reset</a></div>
      </form>
      <div className="label mb-3">{people.length} {people.length === 1 ? "person" : "people"}</div>
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 stagger">{people.map((p) => <PersonCardView key={p.username} p={p} />)}</div>
    </div>
  );
}
