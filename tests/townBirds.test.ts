import { describe, expect, it } from "vitest";
import { buildLayout } from "@/server/town/layout";
import { footprint, pointInBox } from "@/server/town/geometry";
import { WORLD, type TownLayout, type TownPlace } from "@/lib/town";
import { makeSurface } from "@/components/town/ground";
import { pierPosts } from "@/components/town/open";
import { FLUSH, GULLS, PIGEONS_PER_SQUARE, buildBirds, flushAt, gullAt, pigeonAt, planBirds } from "@/components/town/birds";

const crowd = (n: number) => {
  const where = ["Old Town", "Harbour", "Orlin", "Civic", "Calder", "Marrow", "Brightwater", "Westfield"];
  return Array.from({ length: n }, (_, i) => ({ seq: i + 1, username: `person_${i}`, location: where[i % where.length] }));
};

const lay = (): TownLayout => buildLayout(crowd(52));
const plan = (l = lay()) => planBirds(l, makeSurface(l));
const pierOf = (l: TownLayout) => l.places.find((p) => p.shape === "pier") as TownPlace;
/** the paved squares, in the order the plan makes their flocks */
const paved = (l: TownLayout) => l.squares.filter((q) => q.kind !== "green");
const times = (to: number, step: number) => Array.from({ length: Math.floor(to / step) }, (_, i) => i * step);

describe("the plan", () => {
  it("is the same every time: the layout and a fixed seed decide everything", () => {
    expect(plan()).toEqual(plan());
  });

  it("has the flocks it says it has", () => {
    const l = lay();
    const p = plan(l);
    expect(p.gulls).toHaveLength(GULLS);
    expect(p.pigeons).toHaveLength(paved(l).length * PIGEONS_PER_SQUARE);
    expect(p.perches.length).toBeGreaterThan(0);
    expect(p.perches.length).toBeLessThanOrEqual(5);
  });

  it("holds no bad numbers", () => {
    const p = plan();
    const numbers = [
      ...p.gulls.flatMap((g) => [g.cx, g.cz, g.r, g.y, g.w, g.phase, g.size, g.hardy]),
      ...p.pigeons.flatMap((b) => [b.x, b.z, b.y, b.walk, b.w, b.phase, b.period, b.lag, b.size, b.hardy, ...b.spread]),
      ...p.perches.flatMap((q) => [q.x, q.y, q.z, q.heading]),
    ];
    for (const n of numbers) expect(Number.isFinite(n)).toBe(true);
  });
});

describe("the gulls", () => {
  it("circle over the water, not over the town", () => {
    for (const g of plan().gulls) {
      expect(g.cz).toBeGreaterThan(WORLD.shore + 8);
      expect(g.cz).toBeLessThan(WORLD.shore + 40);
    }
  });

  it("stay inside the walls, and never come low over land", () => {
    for (const g of plan().gulls) {
      for (const t of times(1200, 3)) {
        const p = gullAt(g, t);
        expect(p.x).toBeGreaterThan(WORLD.west + 4);
        expect(p.x).toBeLessThan(WORLD.east - 4);
        expect(p.z).toBeGreaterThan(WORLD.shore - 22);
        // over the sand or the street a gull is well above the roofs; over the sea it may come down closer
        if (p.z < WORLD.shore) expect(p.y).toBeGreaterThan(7);
        expect(p.y).toBeGreaterThan(6);
        expect(p.y).toBeLessThan(30);
      }
    }
  });

  it("really go round: the turn is a real circle and the direction is kept", () => {
    for (const g of plan().gulls) {
      const a = gullAt(g, 0);
      const b = gullAt(g, 1);
      // about 2.4 to 3.8 m a second along the circle, a little more or less as its radius breathes
      const speed = Math.hypot(b.x - a.x, b.z - a.z);
      expect(speed).toBeGreaterThan(1.6);
      expect(speed).toBeLessThan(5);
    }
  });

  it("do not all circle the same way or sit at one height", () => {
    const gs = plan().gulls;
    expect(new Set(gs.map((g) => Math.sign(g.w))).size).toBe(2);
    expect(new Set(gs.map((g) => Math.round(g.y))).size).toBeGreaterThan(4);
  });

  it("are a little different in size and in how rough a day they will fly in", () => {
    const gs = plan().gulls;
    expect(Math.max(...gs.map((g) => g.size)) - Math.min(...gs.map((g) => g.size))).toBeGreaterThan(0.2);
    expect(Math.min(...gs.map((g) => g.hardy))).toBeLessThan(0.3);
    expect(Math.max(...gs.map((g) => g.hardy))).toBeGreaterThan(0.7);
  });
});

describe("the pigeons", () => {
  it("never go on the green: it is the grass, they walk the paving", () => {
    const l = lay();
    const greens = l.squares.filter((q) => q.kind === "green");
    expect(greens.length).toBeGreaterThan(0);
    for (const b of plan(l).pigeons) {
      for (const q of greens) expect(Math.hypot(b.x - q.x, b.z - q.z)).toBeGreaterThan(q.r);
    }
  });

  it("walk on the paving of the square their flock belongs to", () => {
    const l = lay();
    const p = plan(l).pigeons;
    paved(l).forEach((q, i) => {
      for (const b of p.slice(i * PIGEONS_PER_SQUARE, (i + 1) * PIGEONS_PER_SQUARE)) {
        for (const t of times(400, 2.5)) {
          const at = pigeonAt(b, t);
          if (at.up > 0) continue;
          expect(Math.hypot(at.x - q.x, at.z - q.z)).toBeLessThan(q.r - 0.8);
        }
      }
    });
  });

  it("do not stand in a building, even at the edge of their wander", () => {
    const l = lay();
    const boxes = [...l.places, ...l.homes, ...l.spare].map((b) => footprint(b.x, b.z, b.rot, b.w, b.d));
    const bad: string[] = [];
    for (const b of plan(l).pigeons) {
      for (const t of times(400, 5)) {
        const at = pigeonAt(b, t);
        if (at.up === 0 && boxes.some((box) => pointInBox(box, at.x, at.z))) bad.push(`${at.x.toFixed(1)},${at.z.toFixed(1)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("circle over their own square when they go up, never over the buildings round it", () => {
    const l = lay();
    const p = plan(l).pigeons;
    paved(l).forEach((q, i) => {
      for (const b of p.slice(i * PIGEONS_PER_SQUARE, (i + 1) * PIGEONS_PER_SQUARE)) {
        for (const t of times(b.period * 2, 0.5)) {
          const at = pigeonAt(b, t);
          expect(Math.hypot(at.x - q.x, at.z - q.z)).toBeLessThan(q.r - 1);
          expect(at.x).toBeGreaterThan(WORLD.west);
          expect(at.x).toBeLessThan(WORLD.east);
          expect(at.z).toBeGreaterThan(WORLD.north);
          expect(at.z).toBeLessThan(WORLD.shore);
          // up for a few seconds, never a long way up
          expect(at.y - b.y).toBeLessThan(11);
          expect(at.y).toBeGreaterThanOrEqual(b.y - 1e-9);
        }
      }
    });
  });

  it("go up together, come down again, and mostly stay down", () => {
    const l = lay();
    const p = plan(l).pigeons;
    paved(l).forEach((_, i) => {
      const flock = p.slice(i * PIGEONS_PER_SQUARE, (i + 1) * PIGEONS_PER_SQUARE);
      const start = (b: (typeof flock)[number]) => b.period - (b.lag % b.period);
      // the whole flock leaves within a second of each other
      const first = Math.min(...flock.map(start));
      for (const b of flock) expect(Math.abs(start(b) - first)).toBeLessThan(1);
      for (const b of flock) {
        let up = 0;
        for (const t of times(b.period * 4, 0.25)) up += flushAt(b, t) > 0 ? 0.25 : 0;
        // four cycles, 6.5 s of flight in each
        expect(up).toBeGreaterThan(FLUSH.up * 3.5);
        expect(up).toBeLessThan(FLUSH.up * 4.5);
        expect(up / (b.period * 4)).toBeLessThan(0.1);
      }
    });
  });

  it("flush as a smooth rise and fall that repeats every period", () => {
    for (const b of plan().pigeons.slice(0, 12)) {
      let peak = 0;
      for (const t of times(b.period * 2, 0.1)) {
        const f = flushAt(b, t);
        expect(f).toBeGreaterThanOrEqual(0);
        expect(f).toBeLessThanOrEqual(1);
        expect(flushAt(b, t + b.period)).toBeCloseTo(f, 6);
        peak = Math.max(peak, f);
      }
      expect(peak).toBeGreaterThan(0.99);
    }
  });

  it("start and end on the ground without a jump", () => {
    for (const b of plan().pigeons.slice(0, 12)) {
      const u0 = b.period - (b.lag % b.period);
      for (const edge of [u0, u0 + FLUSH.up]) {
        const a = pigeonAt(b, edge - 0.02);
        const c = pigeonAt(b, edge + 0.02);
        expect(Math.hypot(a.x - c.x, a.y - c.y, a.z - c.z)).toBeLessThan(0.25);
      }
    }
  });

  it("do not all flush at once across the town", () => {
    const l = lay();
    const p = plan(l).pigeons;
    const periods = paved(l).map((_, i) => p[i * PIGEONS_PER_SQUARE].period);
    expect(new Set(periods.map((x) => Math.round(x))).size).toBeGreaterThan(1);
    for (const x of periods) {
      expect(x).toBeGreaterThanOrEqual(150);
      expect(x).toBeLessThanOrEqual(270);
    }
  });
});

describe("the gulls on the posts", () => {
  it("stand on the top of a mooring post of the pier, each on its own", () => {
    const l = lay();
    const posts = pierPosts(pierOf(l));
    const seen = new Set<string>();
    for (const q of plan(l).perches) {
      const i = posts.findIndex((p) => Math.hypot(p.x - q.x, p.z - q.z) < 1e-9 && Math.abs(p.y - q.y) < 1e-9);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(seen.has(String(i))).toBe(false);
      seen.add(String(i));
    }
  });

  it("face roughly the same way, into the wind", () => {
    const hs = plan().perches.map((q) => q.heading);
    for (const h of hs) expect(Math.abs(Math.atan2(Math.sin(h - hs[0]), Math.cos(h - hs[0])))).toBeLessThan(0.75);
  });
});

describe("pierPosts", () => {
  it("are on the deck, on both rails, at the height of a post", () => {
    const l = lay();
    const pier = pierOf(l);
    const posts = pierPosts(pier);
    expect(posts.length).toBeGreaterThan(6);
    for (const p of posts) {
      expect(Math.abs(p.x - pier.x)).toBeLessThan(pier.w / 2);
      expect(Math.abs(p.z - pier.z)).toBeLessThan(pier.d / 2);
      expect(p.y).toBeGreaterThan(0.6);
      expect(p.y).toBeLessThan(1.5);
    }
    expect(posts.some((p) => p.x < pier.x)).toBe(true);
    expect(posts.some((p) => p.x > pier.x)).toBe(true);
  });

  it("turn with the pier: the same posts, the same distances from its middle", () => {
    const pier = pierOf(lay());
    const a = pierPosts({ ...pier, rot: 0 });
    const b = pierPosts({ ...pier, rot: Math.PI / 2 });
    expect(b).toHaveLength(a.length);
    a.forEach((p, i) => {
      expect(Math.hypot(b[i].x - pier.x, b[i].z - pier.z)).toBeCloseTo(Math.hypot(p.x - pier.x, p.z - pier.z), 9);
      expect(b[i].y).toBe(p.y);
    });
    // a quarter turn takes "along the pier" onto "across the town"
    expect(Math.abs(b[0].x - pier.x)).toBeCloseTo(Math.abs(a[0].z - pier.z), 9);
  });
});

describe("building them", () => {
  it("makes one group with the counts it was planned with, and cleans up", () => {
    const l = lay();
    const birds = buildBirds(l, makeSurface(l));
    expect(birds.group.name).toBe("birds");
    expect(birds.counts.gulls).toBe(GULLS);
    expect(birds.counts.pigeons).toBe(paved(l).length * PIGEONS_PER_SQUARE);
    expect(birds.counts.perched).toBe(plan(l).perches.length);
    // a few hundred triangles: the birds cost next to nothing
    expect(birds.triangles).toBeGreaterThan(100);
    expect(birds.triangles).toBeLessThan(2500);
    expect(() => birds.dispose()).not.toThrow();
  });

  it("is built the same twice", () => {
    const l = lay();
    const a = buildBirds(l, makeSurface(l));
    const b = buildBirds(l, makeSurface(l));
    expect(a.counts).toEqual(b.counts);
    expect(a.triangles).toBe(b.triangles);
    a.dispose();
    b.dispose();
  });
});
