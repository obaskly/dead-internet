import type { Character } from "../world/types";
import { workplaceFor } from "./layout";
import type { TownContext } from "./whereabouts";

/**
 * Who works alongside whom. Offices and studios are many small employers under one roof, so sharing the building is not knowing each
 * other: they have no workmates. Everybody else who has the same workplace is in one group, in roster order; each person knows the next few
 * in the ring (and so, the other way round, the few before them). The prompt block and the relationships written once at the start read the
 * SAME answer, so what a resident is told about their workmates is who they actually know.
 */

export const WORKMATES_EACH = 3;

export function workGroups(ctx: TownContext): Map<string, Character[]> {
  const out = new Map<string, Character[]>();
  for (const c of ctx.chars) {
    if (c.isDormant || !ctx.homes.has(c.username)) continue;
    const id = workplaceFor(c.occupation);
    if (!id || id === "offices" || id === "studios") continue;
    (out.get(id) ?? out.set(id, []).get(id)!).push(c);
  }
  return out;
}

/** The ring of pairs: each person with the next WORKMATES_EACH in their group. */
export function workPairs(groups: Map<string, Character[]>): { a: Character; b: Character; place: string }[] {
  const seen = new Set<string>();
  const out: { a: Character; b: Character; place: string }[] = [];
  for (const [place, group] of groups) {
    for (let i = 0; i < group.length; i++) {
      for (let step = 1; step <= Math.min(WORKMATES_EACH, group.length - 1); step++) {
        const a = group[i];
        const b = group[(i + step) % group.length];
        const k = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
        if (a.id === b.id || seen.has(k)) continue;
        seen.add(k);
        out.push({ a, b, place });
      }
    }
  }
  return out;
}

/** The people this resident works alongside (nearest in the ring first), at most `limit`. */
export function workmatesOf(ctx: TownContext, c: Character, limit = WORKMATES_EACH): Character[] {
  const id = workplaceFor(c.occupation);
  const group = id ? workGroups(ctx).get(id) : undefined;
  const i = group ? group.findIndex((o) => o.id === c.id) : -1;
  if (!group || i < 0) return [];
  const n = group.length;
  const out: Character[] = [];
  for (let step = 1; step <= Math.min(WORKMATES_EACH, n - 1); step++) {
    for (const o of [group[(i + step) % n], group[(i - step + n) % n]]) if (o.id !== c.id && !out.some((x) => x.id === o.id)) out.push(o);
  }
  return out.slice(0, limit);
}
