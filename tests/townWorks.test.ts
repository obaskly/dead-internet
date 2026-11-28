import { describe, expect, it, vi } from "vitest";
import { buildLayout } from "@/server/town/layout";
import { WORKS_EPOCH, diggableEdges, publicWorks, worksSchedule } from "@/server/town/works";
import { PAVEMENT, SETBACK, type TownLayout, type TownMarks, type TownWork } from "@/lib/town";
import { distToStreet } from "@/components/town/roads";
import { buildBuildings } from "@/components/town/buildings";
import { Works } from "@/components/town/works";
import { freshness } from "@/components/town/graves";
import {
  eavesOf,
  fallCost,
  fallDirection,
  offRoad,
  tapeCorners,
  frontSpot,
  holeOf,
  inRoadWorks,
  local,
  roadFrame,
  roadPlan,
  roadPlanPoints,
  scaffoldPlan,
  toLetSpot,
  toLocal,
  type P2,
} from "@/components/town/worksPlan";

const crowd = (n: number) => {
  const where = ["Old Town", "Harbour", "Orlin", "Civic", "Calder", "Marrow", "Brightwater", "Westfield"];
  return Array.from({ length: n }, (_, i) => ({ seq: i + 1, username: `person_${i}`, location: where[i % where.length] }));
};
const layout: TownLayout = buildLayout(crowd(52));
const DAY = 86_400_000;

/** The road works of a year of the schedule (and every diggable edge, as a stretch of its own middle). */
const year = worksSchedule(layout, WORKS_EPOCH + 365 * DAY);
const roads = year.filter((w) => w.kind === "road");

/** The street a point of a road plan stands on: the nearest one that is not a path. */
function carriageway(x: number, z: number): number {
  let best = Infinity;
  for (const s of layout.streets) if (s.kind !== "path") best = Math.min(best, distToStreet(x, z, s) - s.width / 2);
  return best;
}

describe("a dug-up road", () => {
  it("the schedule digs some roads up over a year", () => {
    expect(roads.length).toBeGreaterThan(10);
    expect(diggableEdges(layout).length).toBeGreaterThan(5);
  });

  it("keeps every barrier, cone, board, heap and machine on the asphalt, off the pavements", () => {
    for (const w of roads) {
      const plan = roadPlan(w.a!, w.b!, w.width!);
      const f = plan.frame;
      for (const { pts, foot } of roadPlanPoints(plan)) {
        for (const [x, z] of pts) {
          const v = (x - f.cx) * f.nx + (z - f.cz) * f.nz;
          expect(Math.abs(v) + foot, `${w.id} across`).toBeLessThanOrEqual(f.half + 1e-6);
          // and in the world: inside the carriageway of the street it is on
          expect(carriageway(x, z) + foot, `${w.id} at ${x.toFixed(1)},${z.toFixed(1)}`).toBeLessThanOrEqual(0.05);
        }
      }
    }
  });

  it("stays clear of the junctions at either end of the edge", () => {
    for (const w of roads) {
      const plan = roadPlan(w.a!, w.b!, w.width!);
      const f = plan.frame;
      const [n0, n1] = w.nodes!;
      const edgeHalf = Math.hypot(layout.nodes[n1][0] - layout.nodes[n0][0], layout.nodes[n1][1] - layout.nodes[n0][1]) / 2;
      for (const { pts, foot } of roadPlanPoints(plan)) {
        for (const [x, z] of pts) expect(Math.abs((x - f.cx) * f.dx + (z - f.cz) * f.dz) + foot, w.id).toBeLessThan(edgeHalf);
      }
    }
  });

  it("puts the hole inside the barriers and a board at each end facing the oncoming traffic", () => {
    for (const w of roads) {
      const plan = roadPlan(w.a!, w.b!, w.width!);
      const f = plan.frame;
      for (const [x, z] of plan.hole) {
        const u = (x - f.cx) * f.dx + (z - f.cz) * f.dz;
        const v = (x - f.cx) * f.nx + (z - f.cz) * f.nz;
        expect(Math.abs(u)).toBeLessThan(f.len / 2 + 0.5);
        expect(Math.abs(v)).toBeLessThan(f.half - 0.32);
      }
      expect(plan.boards).toHaveLength(2);
      for (const b of plan.boards) {
        // the face points away from the works, towards whoever drives up
        const out = (b.x - f.cx) * Math.sin(b.rot) + (b.z - f.cz) * Math.cos(b.rot);
        expect(out).toBeGreaterThan(f.len / 2);
      }
    }
  });

  it("knows a parked car in the stretch from one down the street", () => {
    const w = roads[0];
    const f = roadFrame(w.a!, w.b!, w.width!);
    const kerb = (u: number): P2 => [f.cx + f.dx * u + f.nx * (f.half - 1.3), f.cz + f.dz * u + f.nz * (f.half - 1.3)];
    expect(inRoadWorks(w.a!, w.b!, w.width!, ...kerb(0))).toBe(true);
    expect(inRoadWorks(w.a!, w.b!, w.width!, ...kerb(f.len / 2 + 2))).toBe(true);
    expect(inRoadWorks(w.a!, w.b!, w.width!, ...kerb(f.len / 2 + 12))).toBe(false);
    // the far side of the pavement is not in it
    expect(inRoadWorks(w.a!, w.b!, w.width!, f.cx + f.nx * (f.half + PAVEMENT + 1), f.cz + f.nz * (f.half + PAVEMENT + 1))).toBe(false);
  });

  it("new tarmac goes exactly where the hole was", () => {
    const w = roads[0];
    expect(holeOf(roadFrame(w.a!, w.b!, w.width!))).toEqual(roadPlan(w.a!, w.b!, w.width!).hole);
  });
});

describe("a tree that came down", () => {
  const big = layout.trees.map((t, i) => [i, t] as const).filter(([, t]) => t[2] >= 0.9);

  it("falls clear of the roads whenever any way would be", () => {
    let clear = 0;
    for (const [i, [x, z]] of big) {
      for (const pine of [false, true]) {
        const d = fallDirection(layout, i, pine);
        expect(d.len).toBeGreaterThan(2);
        const anyClear = Array.from({ length: 24 }, (_, k) => fallCost(layout, x, z, (k / 24) * Math.PI * 2, d.len)).some((c) => !c.road);
        if (anyClear) expect(d.road, `tree ${i}`).toBe(false);
        if (!d.road) clear++;
      }
    }
    // nearly every tree has a way down that misses the road
    expect(clear / (big.length * 2)).toBeGreaterThan(0.9);
  });

  it("is taped off without the tape running out into the road", () => {
    let pulled = 0;
    for (const [i, [x, z, size]] of big) {
      const d = fallDirection(layout, i);
      const half = Math.max(1, 1.35 * size + 0.5) + 0.45;
      const corners = tapeCorners(layout, x, z, d.angle, d.len, half);
      expect(corners).toHaveLength(4);
      for (const [cx, cz] of corners) {
        expect(offRoad(layout, cx, cz), `tree ${i}`).toBeGreaterThan(0);
        // never further from the trunk than the ground it covers
        expect(Math.hypot(cx - x, cz - z)).toBeLessThanOrEqual(Math.hypot(d.len + 0.4, half) + 1e-6);
      }
      if (corners.some(([cx, cz]) => Math.abs(Math.hypot(cx - x, cz - z) - Math.hypot(0.9, half)) > 1e-6 && Math.abs(Math.hypot(cx - x, cz - z) - Math.hypot(d.len + 0.4, half)) > 1e-6)) pulled++;
    }
    expect(pulled).toBeGreaterThan(0);
  });

  it("is the same fall every time", () => {
    const [i] = big[0];
    expect(fallDirection(layout, i)).toEqual(fallDirection(layout, i));
  });
});

describe("scaffolding", () => {
  it("hugs the front of every house: clear of the wall, in the front garden or the inner edge of the pavement, never on the road", () => {
    for (const h of layout.homes) {
      const s = scaffoldPlan(h);
      expect(s.zin, h.owner).toBeGreaterThan(h.d / 2 + 0.2);
      expect(s.zout - s.zin).toBeGreaterThan(0.5);
      expect(s.zout, `${h.owner} ${h.style}`).toBeLessThanOrEqual(h.d / 2 + SETBACK[h.style] + PAVEMENT * 0.3);
      expect(s.lifts.length).toBeGreaterThan(0);
      expect(s.top).toBeLessThanOrEqual(eavesOf(h) + 1.3);
      for (const xs of s.standards) {
        expect(xs.length).toBeGreaterThan(1);
        for (const x of xs) {
          expect(Math.abs(x)).toBeLessThanOrEqual(h.w / 2 + 0.3);
          for (const z of [s.zin, s.zout]) {
            const [wx, wz] = local(h, x, z);
            expect(carriageway(wx, wz), `${h.owner} pole on the road`).toBeGreaterThan(0.3);
          }
        }
      }
    }
  });

  it("stands in front of the house, not beside or behind it", () => {
    for (const h of layout.homes) {
      const s = scaffoldPlan(h);
      const [wx, wz] = local(h, 0, s.zout);
      const [lx, lz] = toLocal(h, wx, wz);
      expect(lx).toBeCloseTo(0, 6);
      expect(lz).toBeCloseTo(s.zout, 6);
      // the front is the side the door node is on
      const node = layout.nodes[h.node];
      const toNode = (node[0] - h.x) * Math.sin(h.rot) + (node[1] - h.z) * Math.cos(h.rot);
      expect(toNode).toBeGreaterThan(h.d / 2);
    }
  });
});

describe("boards", () => {
  /** Does a board at this spot face the street: stepping out of its face brings you nearer the nearest road? */
  const facesStreet = (s: { x: number; z: number; rot: number }) => {
    const ahead = carriageway(s.x + Math.sin(s.rot) * 1.5, s.z + Math.cos(s.rot) * 1.5);
    const behind = carriageway(s.x - Math.sin(s.rot) * 1.5, s.z - Math.cos(s.rot) * 1.5);
    return ahead < behind;
  };

  it("a letting board stands in the front garden and faces the street", () => {
    let facing = 0;
    for (const h of layout.homes) {
      const s = toLetSpot(h);
      const [lx, lz] = toLocal(h, s.x, s.z);
      expect(lz).toBeGreaterThan(h.d / 2);
      expect(lz).toBeLessThan(h.d / 2 + SETBACK[h.style]);
      expect(Math.abs(lx)).toBeLessThan(h.w / 2);
      expect(carriageway(s.x, s.z)).toBeGreaterThan(PAVEMENT * 0.9);
      if (facesStreet(s)) facing++;
    }
    expect(facing).toBe(layout.homes.length);
  });

  it("a shop's notice stands on the pavement in front of it, facing out", () => {
    for (const id of ["bakery", "grindhouse", "fade", "anchor", "tacos"]) {
      const p = layout.places.find((x) => x.id === id);
      if (!p || p.shape === "truck") continue;
      const s = frontSpot(p, 0.9);
      expect(s.rot).toBe(p.rot);
      expect(facesStreet(s), id).toBe(true);
      expect(carriageway(s.x, s.z), `${id} board on the road`).toBeGreaterThan(0);
    }
  });
});

describe("the renderer takes what the server sends", () => {
  const buildings = buildBuildings(layout);
  const props = { treeLook: () => null, hideTrees: vi.fn(), hideParked: vi.fn() };
  const empty: TownMarks = { patches: [], stumps: [], toLet: [], dressed: [] };

  it("draws a year of the schedule, day by day, without a hitch", () => {
    const works = new Works(layout, () => 0, buildings, props);
    let drawn = 0;
    for (let t = WORKS_EPOCH; t < WORKS_EPOCH + 365 * DAY; t += DAY) {
      const now = publicWorks(year, t + 12 * 3_600_000);
      works.set(now, empty);
      const st = works.stats();
      expect(st.works).toBe(now.length);
      if (now.length) {
        expect(st.triangles).toBeGreaterThan(0);
        drawn++;
      }
    }
    expect(drawn).toBeGreaterThan(100);
    works.dispose();
  });

  it("draws every kind of mark, and ignores places, homes and trees it does not know", () => {
    const works = new Works(layout, () => 0, buildings, props);
    const w = roads[0];
    const home = layout.homes[0].owner;
    const list: TownWork[] = [
      { id: "r", kind: "road", a: w.a, b: w.b, width: w.width, nodes: w.nodes, until: 0, sign: "ROAD CLOSED" },
      { id: "s", kind: "refit", place: "bakery", until: 0, sign: "CLOSED FOR REFIT · OPEN AGAIN FRIDAY" },
      { id: "c", kind: "closed", place: "fade", until: 0, sign: "CLOSED" },
      { id: "f", kind: "scaffold", owner: home, until: 0, sign: "" },
      { id: "t", kind: "fallen", tree: 3, until: 0, sign: "" },
      { id: "x1", kind: "refit", place: "nowhere", until: 0, sign: "" },
      { id: "x2", kind: "scaffold", owner: "nobody_at_all", until: 0, sign: "" },
      { id: "x3", kind: "fallen", tree: 99999, until: 0, sign: "" },
      { id: "x4", kind: "road", until: 0, sign: "" },
    ];
    const marks: TownMarks = {
      patches: [[w.a![0], w.a![1], w.b![0], w.b![1], w.width!, 10], [0, 0, 1, 1, 5, 400]],
      stumps: [5, 99999],
      toLet: [home, "nobody_at_all"],
      dressed: [
        { place: "chapel", kind: "wedding" },
        { place: "hotel", kind: "wedding" },
        { place: "chapel", kind: "funeral" },
        { place: "bakery", kind: "soldout" },
        { place: "grindhouse", kind: "reopened" },
        { place: "nowhere", kind: "funeral" },
      ],
    };
    works.set(list, marks);
    expect(works.stats().works).toBe(5);
    // the fallen tree and the stump are taken out of the street; parked cars in the dug stretch are taken away
    const hidden = props.hideTrees.mock.calls.at(-1)![0] as Set<number>;
    expect([...hidden].sort((a, b) => a - b)).toEqual([3, 5]);
    const gone = props.hideParked.mock.calls.at(-1)![0] as (x: number, z: number) => boolean;
    const f = roadFrame(w.a!, w.b!, w.width!);
    expect(gone(f.cx + f.nx * (f.half - 1.3), f.cz + f.nz * (f.half - 1.3))).toBe(true);
    expect(gone(f.cx + 60, f.cz + 60)).toBe(false);
    // the same lists again rebuild nothing; the works ending brings the trees and cars back
    const tri = works.stats().triangles;
    works.set(list, marks);
    expect(works.stats().triangles).toBe(tri);
    works.set([], empty);
    expect(works.stats()).toMatchObject({ works: 0, triangles: 0, meshes: 0 });
    expect((props.hideTrees.mock.calls.at(-1)![0] as Set<number>).size).toBe(0);
    works.dispose();
  });

  it("a grave has a wreath for a week and flowers for two months", () => {
    expect(freshness(0)).toBe(2);
    expect(freshness(6)).toBe(2);
    expect(freshness(7)).toBe(1);
    expect(freshness(59)).toBe(1);
    expect(freshness(60)).toBe(0);
    expect(freshness(undefined)).toBe(0);
    expect(freshness(Number.NaN)).toBe(0);
  });
});
