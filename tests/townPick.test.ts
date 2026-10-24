import { describe, expect, it } from "vitest";
import { buildLayout } from "@/server/town/layout";
import { hitBox, pickBuilding, type RayLike } from "@/components/town/pick";
import { Router } from "@/components/town/walk";
import type { PickBox } from "@/components/town/buildings";

const box = (over: Partial<PickBox> = {}): PickBox => ({ kind: "home", id: "a", x: 0, z: 0, rot: 0, hw: 4, hd: 3, h: 8, ...over });
const ray = (o: [number, number, number], to: [number, number, number]): RayLike => {
  const d = [to[0] - o[0], to[1] - o[1], to[2] - o[2]];
  const l = Math.hypot(d[0], d[1], d[2]);
  return { ox: o[0], oy: o[1], oz: o[2], dx: d[0] / l, dy: d[1] / l, dz: d[2] / l };
};

describe("picking a building", () => {
  it("hits a box from the front and from above, at the right distance", () => {
    const b = box();
    expect(hitBox(ray([0, 4, 30], [0, 4, 0]), b)).toBeCloseTo(27, 5);
    expect(hitBox(ray([0, 40, 0], [0, 0, 0]), b)).toBeCloseTo(32, 5);
  });

  it("misses past the side, over the roof and behind the camera", () => {
    const b = box();
    expect(hitBox(ray([20, 4, 30], [20, 4, 0]), b)).toBeNull();
    expect(hitBox(ray([0, 20, 30], [0, 20, 0]), b)).toBeNull();
    expect(hitBox(ray([0, 4, -30], [0, 4, -60]), b)).toBeNull();
  });

  it("turns with the building", () => {
    // a long thin house turned a quarter: its front now faces +x and its long side runs along z
    const b = box({ hw: 8, hd: 2, rot: Math.PI / 2 });
    expect(hitBox(ray([6, 4, 30], [6, 4, 0]), b)).toBeNull();
    expect(hitBox(ray([30, 4, 10], [0, 4, 10]), b)).toBeNull();
    expect(hitBox(ray([1, 4, 30], [1, 4, 0]), b)).toBeCloseTo(22, 5);
    expect(hitBox(ray([30, 4, 6], [0, 4, 6]), b)).toBeCloseTo(28, 5);
  });

  it("agrees with a brute-force march for boxes turned every which way", () => {
    for (let i = 0; i < 200; i++) {
      const rot = (i * 0.7) % (Math.PI * 2);
      const b = box({ x: (i % 7) * 3 - 9, z: (i % 5) * 4 - 8, rot, hw: 2 + (i % 4), hd: 1.5 + (i % 3), h: 5 + (i % 6) });
      const r = ray([40 * Math.cos(i), 18 + (i % 9), 40 * Math.sin(i)], [(i % 7) * 3 - 9, 3, (i % 5) * 4 - 8]);
      const c = Math.cos(rot);
      const s = Math.sin(rot);
      let marched: number | null = null;
      for (let t = 0; t < 120; t += 0.02) {
        const px = r.ox + r.dx * t - b.x;
        const pz = r.oz + r.dz * t - b.z;
        const lx = px * c - pz * s;
        const lz = px * s + pz * c;
        const y = r.oy + r.dy * t;
        if (Math.abs(lx) <= b.hw && Math.abs(lz) <= b.hd && y >= 0 && y <= b.h) {
          marched = t;
          break;
        }
      }
      const exact = hitBox(r, b);
      if (marched == null) expect(exact).toBeNull();
      else {
        expect(exact).not.toBeNull();
        expect(Math.abs((exact as number) - marched)).toBeLessThan(0.05);
      }
    }
  });

  it("returns the nearest building and ignores the ones too far to matter", () => {
    const near = box({ id: "near", z: 0 });
    const far = box({ id: "far", z: -20 });
    const r = ray([0, 4, 30], [0, 4, -40]);
    expect(pickBuilding(r, [far, near])?.box.id).toBe("near");
    expect(pickBuilding(r, [far])?.box.id).toBe("far");
    expect(pickBuilding(r, [far], 40)).toBeNull();
    expect(pickBuilding(ray([0, 4, 30], [0, 4, 60]), [near, far])).toBeNull();
    expect(pickBuilding(r, [])).toBeNull();
  });

  it("handles a ray straight down", () => {
    const b = box();
    expect(pickBuilding({ ox: 1, oy: 60, oz: 1, dx: 0, dy: -1, dz: 0 }, [b])?.t).toBeCloseTo(52, 5);
    expect(pickBuilding({ ox: 9, oy: 60, oz: 1, dx: 0, dy: -1, dz: 0 }, [b])).toBeNull();
  });
});

describe("walking the roads", () => {
  const owners = Array.from({ length: 50 }, (_, i) => ({ seq: i + 1, username: `person_${i}`, location: ["Old Town", "Harbour", "Orlin", "Civic", "Calder", "Marrow", "Brightwater", "Westfield"][i % 8] }));
  const layout = buildLayout(owners);
  const router = new Router(layout);

  it("always ends exactly where it was going", () => {
    for (let i = 0; i < layout.homes.length; i += 3) {
      for (let j = 1; j < layout.places.length; j += 4) {
        const h = layout.homes[i];
        const p = layout.places[j];
        const to = { x: p.x, z: p.z };
        const path = router.route({ x: h.x, z: h.z }, h.node, to, p.node);
        expect(path.length).toBeGreaterThan(0);
        expect(path[path.length - 1]).toEqual(to);
        for (const q of path) expect(Number.isFinite(q.x) && Number.isFinite(q.z)).toBe(true);
      }
    }
  });

  it("keeps walkers out of the middle of a square", () => {
    for (const q of layout.squares) {
      const keep = Math.max(3.8, q.r * 0.34);
      const c = router.clear(q.x + 0.4, q.z - 0.2);
      expect(Math.hypot(c.x - q.x, c.z - q.z)).toBeGreaterThanOrEqual(keep - 1e-6);
      const far = router.clear(q.x + q.r * 2, q.z);
      expect(far).toEqual({ x: q.x + q.r * 2, z: q.z });
    }
  });

  it("never takes a long way round for a short trip", () => {
    const h = layout.homes[0];
    const next = layout.homes.find((o) => o.node === h.node && o !== h) ?? layout.homes[1];
    const path = router.route({ x: h.x, z: h.z }, h.node, { x: next.x, z: next.z }, next.node);
    let len = 0;
    for (let i = 1; i < path.length; i++) len += Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z);
    const straight = Math.hypot(h.x - next.x, h.z - next.z);
    expect(len).toBeLessThan(straight * 3 + 120);
  });
});
