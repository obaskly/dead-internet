import { describe, expect, it } from "vitest";
import { buildLayout } from "@/server/town/layout";
import { footprint, pointInBox } from "@/server/town/geometry";
import { WORLD, type TownLayout } from "@/lib/town";
import { Batch } from "@/components/town/batch";
import { StreetIndex } from "@/components/town/roads";
import { placeFurniture } from "@/components/town/furniture";

const crowd = (n: number) => {
  const where = ["Old Town", "Harbour", "Orlin", "Civic", "Calder", "Marrow", "Brightwater", "Westfield"];
  return Array.from({ length: n }, (_, i) => ({ seq: i + 1, username: `person_${i}`, location: where[i % where.length] }));
};

const lay = (): TownLayout => buildLayout(crowd(52));

function furnish(layout: TownLayout, poles: [number, number][] = []) {
  const b = new Batch();
  const out = placeFurniture(layout, new StreetIndex(layout), () => 0, b, poles);
  return { out, b };
}

describe("street furniture", () => {
  it("is the same every time for the same town", () => {
    const l = lay();
    const a = furnish(l);
    const b = furnish(l);
    expect(a.out.spots).toEqual(b.out.spots);
    expect(a.b.triangles).toBe(b.b.triangles);
    expect(a.out.spots.length).toBeGreaterThan(20);
  });

  it("stays inside the three walls and off the beach", () => {
    for (const s of furnish(lay()).out.spots) {
      expect(s.x).toBeGreaterThan(WORLD.west + 5);
      expect(s.x).toBeLessThan(WORLD.east - 5);
      expect(s.z).toBeGreaterThan(WORLD.north + 3);
      expect(s.z).toBeLessThan(WORLD.shore);
    }
  });

  it("never stands in a house, a lot or a building", () => {
    const l = lay();
    const open = new Set(["pier", "beach", "park", "field", "market"]);
    const boxes = [
      ...l.homes.map((h) => footprint(h.x, h.z, h.rot, h.w, h.d)),
      ...l.spare.map((h) => footprint(h.x, h.z, h.rot, h.w, h.d)),
      ...l.places.filter((p) => !open.has(p.shape)).map((p) => footprint(p.x, p.z, p.rot, p.w, p.d)),
    ];
    for (const s of furnish(l).out.spots) for (const box of boxes) expect(pointInBox(box, s.x, s.z)).toBe(false);
  });

  it("keeps clear of the lamp posts and of each other", () => {
    const l = lay();
    const poles: [number, number][] = [[-60, -30], [20, 10]];
    const { out } = furnish(l, poles);
    for (let i = 0; i < out.spots.length; i++) {
      for (const [px, pz] of poles) expect(Math.hypot(out.spots[i].x - px, out.spots[i].z - pz)).toBeGreaterThan(3.3);
      for (let j = i + 1; j < out.spots.length; j++) {
        expect(Math.hypot(out.spots[i].x - out.spots[j].x, out.spots[i].z - out.spots[j].z)).toBeGreaterThan(3);
      }
    }
  });

  it("puts two benches facing the old door", () => {
    const benches = furnish(lay()).out.spots.filter((s) => s.kind === "bench");
    expect(benches).toHaveLength(2);
    for (const s of benches) {
      expect(Math.abs(s.x - WORLD.doorX)).toBeLessThan(5);
      expect(s.z).toBeLessThan(WORLD.north + 8);
    }
  });
});
