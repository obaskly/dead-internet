import type { DB } from "../db";
import { rng } from "../util/rng";
import type { Character } from "../world/types";
import { CATEGORIES, CATEGORY_KEYWORDS, CATEGORY_LABEL, type NewsCategory } from "./feeds";

/** How much a category matters to this person, from their interests, hobbies and job. 0 = not at all. */
export function affinity(c: Pick<Character, "interests" | "hobbies" | "occupation" | "traits">, category: NewsCategory): number {
  const hay = [...c.interests, ...c.hobbies, c.occupation].join(" ").toLowerCase();
  const hits = CATEGORY_KEYWORDS[category].filter((k) => hay.includes(k)).length;
  return Math.min(3, hits) * 0.8 + (category === "world" ? 0.45 : 0) + c.traits.openness * 0.25;
}

/** Not everyone reads every story: once this many residents have seen a headline it isn't offered to more. */
export const MAX_RESIDENTS_PER_HEADLINE = 7;

export interface NewsForResident {
  postId: string;
  outlet: string;
  category: NewsCategory;
  categoryLabel: string;
  title: string;
  summary: string;
  ageMinutes: number;
}

/** Real headlines this resident hasn't seen yet, the ones they'd most plausibly notice first. */
export function newsForResident(db: DB, c: Pick<Character, "id" | "interests" | "hobbies" | "occupation" | "traits">, nowReal: number, limit = 2, maxAgeHours = 10): NewsForResident[] {
  const rows = db
    .prepare(
      `SELECT ni.post_id, ni.outlet, ni.category, ni.title, ni.summary, ni.fetched_real FROM news_items ni
        WHERE ni.post_id IS NOT NULL AND ni.fetched_real >= ?
          AND ni.post_id NOT IN (SELECT post_id FROM post_views WHERE char_id = ?)
          AND (SELECT COUNT(*) FROM post_views v WHERE v.post_id = ni.post_id) < ?
        ORDER BY ni.seq DESC LIMIT 40`
    )
    .all(nowReal - maxAgeHours * 3_600_000, c.id, MAX_RESIDENTS_PER_HEADLINE) as { post_id: string; outlet: string; category: string; title: string; summary: string; fetched_real: number }[];
  return rows
    .filter((r) => (CATEGORIES as string[]).includes(r.category))
    .map((r) => ({ r, s: affinity(c, r.category as NewsCategory) + rng.range(0, 0.7) - ((nowReal - r.fetched_real) / 3_600_000) * 0.04 }))
    .filter((x) => x.s >= 0.65)
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map(({ r }) => ({
      postId: r.post_id, outlet: r.outlet, category: r.category as NewsCategory, categoryLabel: CATEGORY_LABEL[r.category as NewsCategory], title: r.title, summary: r.summary,
      ageMinutes: Math.max(0, Math.round((nowReal - r.fetched_real) / 60_000)),
    }));
}
