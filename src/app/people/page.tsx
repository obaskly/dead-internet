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
  const people = listPeople(db, { q: sp.q, minAge: n(sp.minAge), maxAge: n(sp.maxAge), community: sp.community, interest: sp.interest, occupation: sp.occupation, wild: sp.wild === "1", activity: sp.activity === "high" || sp.activity === "quiet" ? sp.activity : undefined, sort });
  const comms = listCommunities(db).filter((c) => !c.anonymous);
  return (
    <div>
      <SectionTitle kicker="Residents" title="People">Everyone here has their own life, routine and memory.</SectionTitle>
      <form className="mb-6 space-y-3" method="get">
        <div className="flex flex-wrap gap-2.5 items-center">
          <input name="q" className="field flex-1 min-w-[200px]" defaultValue={sp.q} placeholder="Search by name, job or interest…" aria-label="Search people" />
          <select name="sort" className="field !w-auto" defaultValue={sort} aria-label="Sort"><option value="name">A–Z</option><option value="age">Age</option><option value="active">Most active</option><option value="followed">Most followed</option></select>
          <label className="flex items-center gap-2 text-[13px] text-dim whitespace-nowrap"><input type="checkbox" name="wild" value="1" defaultChecked={sp.wild === "1"} className="accent-[#3dffa0]" /> The wild ones</label>
          <button className="btn">Search</button>
          {Object.values(sp).some(Boolean) ? <a className="text-[13px] text-dim hover:text-signal" href="/people">Clear</a> : null}
        </div>
        <details className="text-[13px]" open={!!(sp.minAge || sp.maxAge || sp.community || sp.activity || sp.interest || sp.occupation)}>
          <summary className="cursor-pointer text-dim hover:text-ink select-none">More filters</summary>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 mt-3">
            <label><span className="label">Age from</span><input name="minAge" type="number" min={13} max={110} className="field mt-1" defaultValue={sp.minAge} /></label>
            <label><span className="label">to</span><input name="maxAge" type="number" min={13} max={110} className="field mt-1" defaultValue={sp.maxAge} /></label>
            <label><span className="label">Community</span><select name="community" className="field mt-1" defaultValue={sp.community ?? ""}><option value="">Any</option>{comms.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}</select></label>
            <label><span className="label">Activity</span><select name="activity" className="field mt-1" defaultValue={sp.activity ?? ""}><option value="">Any</option><option value="high">Chatty today</option><option value="quiet">Quiet today</option></select></label>
            <label><span className="label">Interest</span><input name="interest" className="field mt-1" defaultValue={sp.interest} placeholder="e.g. music" /></label>
            <label><span className="label">Occupation</span><input name="occupation" className="field mt-1" defaultValue={sp.occupation} placeholder="e.g. nurse" /></label>
          </div>
        </details>
      </form>
      <div className="text-[12.5px] text-dim mb-3">{people.length} {people.length === 1 ? "person" : "people"}</div>
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 stagger">{people.map((p) => <PersonCardView key={p.username} p={p} />)}</div>
    </div>
  );
}
