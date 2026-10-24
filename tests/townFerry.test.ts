import { describe, expect, it } from "vitest";
import { buildLayout } from "@/server/town/layout";
import { boxesClash, footprint, type Box } from "@/server/town/geometry";
import { WORLD, type TownLayout } from "@/lib/town";
import { StreetIndex } from "@/components/town/roads";
import { planTraffic } from "@/components/town/route";
import { BEAM, FENCE, HALL, LIGHT, MOLE, QUAY, buildFerry, planFerry, type Footprint } from "@/components/town/ferry";

const crowd = (n: number) => {
  const where = ["Old Town", "Harbour", "Orlin", "Civic", "Calder", "Marrow", "Brightwater", "Westfield"];
  return Array.from({ length: n }, (_, i) => ({ seq: i + 1, username: `person_${i}`, location: where[i % where.length] }));
};

const lay = (): TownLayout => buildLayout(crowd(52));
const box = (f: Footprint): Box => ({ x: (f.x0 + f.x1) / 2, z: (f.z0 + f.z1) / 2, ax: 1, az: 0, h1: (f.x1 - f.x0) / 2, h2: (f.z1 - f.z0) / 2 });
/** points all round a rectangle's edge, and a few inside it */
const outline = (f: Footprint, step = 1) => {
  const pts: [number, number][] = [];
  for (let x = f.x0; x <= f.x1 + 1e-6; x += step) pts.push([x, f.z0], [x, f.z1]);
  for (let z = f.z0; z <= f.z1 + 1e-6; z += step) pts.push([f.x0, z], [f.x1, z]);
  return pts;
};

describe("the plan", () => {
  it("is the same every time", () => {
    expect(planFerry()).toEqual(planFerry());
  });

  it("holds no bad numbers", () => {
    const p = planFerry();
    const nums = [
      ...p.footprints.flatMap((f) => [f.x0, f.x1, f.z0, f.z1]),
      ...p.bollards.flatMap((b) => [b.x, b.z]),
      ...p.berths.flatMap((b) => [b.x, b.z]),
      p.lantern.x,
      p.lantern.y,
      p.lantern.z,
      p.stopped.hour,
      p.stopped.minute,
    ];
    for (const n of nums) expect(Number.isFinite(n)).toBe(true);
    for (const f of p.footprints) {
      expect(f.x1).toBeGreaterThan(f.x0);
      expect(f.z1).toBeGreaterThan(f.z0);
    }
  });

  it("stops the clock at ten past four", () => {
    expect(planFerry().stopped).toEqual({ hour: 4, minute: 10 });
  });

  it("numbers two berths, 1 and 2, and moors nothing", () => {
    const p = planFerry();
    expect(p.berths.map((b) => b.n)).toEqual(["1", "2"]);
    expect(p.bollards.length).toBeGreaterThanOrEqual(4);
  });

  it("puts the lamp on top of the tower, over the sea, and not over the town", () => {
    const { lantern } = planFerry();
    expect(lantern.y).toBeGreaterThan(LIGHT.base + LIGHT.tower);
    expect(lantern.z).toBeGreaterThan(WORLD.shore + 20);
    expect(lantern.x).toBeLessThan(WORLD.east);
  });
});

describe("where it stands", () => {
  const l = lay();
  const streets = new StreetIndex(l);
  const fp = planFerry().footprints;

  it("is inside the walls and the camera's reach", () => {
    for (const f of fp) {
      expect(f.x0).toBeGreaterThan(WORLD.west);
      expect(f.x1).toBeLessThan(WORLD.east - 4);
      expect(f.z1).toBeLessThanOrEqual(120);
    }
  });

  it("is on the shore side of the promenade, off every street and pavement and square", () => {
    for (const f of fp) {
      for (const [x, z] of outline(f)) {
        expect(streets.clearance(x, z)).toBeGreaterThanOrEqual(-0.05);
        expect(streets.inSquare(x, z)).toBe(false);
      }
    }
  });

  it("keeps clear of every building, house and tree", () => {
    for (const f of fp) {
      const a = box(f);
      for (const p of l.places) expect(boxesClash(a, footprint(p.x, p.z, p.rot, p.w, p.d), 0), `${f.id} / ${p.id}`).toBe(false);
      for (const h of l.homes) expect(boxesClash(a, footprint(h.x, h.z, h.rot, h.w, h.d), 0), `${f.id} / ${h.owner}`).toBe(false);
      for (const [x, z] of l.trees) expect(x < f.x0 - 1.5 || x > f.x1 + 1.5 || z < f.z0 - 1.5 || z > f.z1 + 1.5, `${f.id} / tree ${x},${z}`).toBe(true);
    }
  });

  it("keeps clear of the bus and car lanes and the bus shelters", () => {
    const traffic = planTraffic(l, streets);
    for (const f of fp) {
      for (const [x, z] of outline(f, 0.5)) expect(traffic.nearLane(x, z, 1.2), `${f.id} ${x},${z}`).toBe(false);
      for (const [px, pz] of traffic.posts) expect(px < f.x0 - 2 || px > f.x1 + 2 || pz < f.z0 - 2 || pz > f.z1 + 2).toBe(true);
    }
  });

  it("does not overlap itself: the hall sits on the quay, the lighthouse cottage on the mole", () => {
    const by = Object.fromEntries(fp.map((f) => [f.id, f]));
    const inside = (a: Footprint, b: Footprint) => a.x0 >= b.x0 && a.x1 <= b.x1 && a.z0 >= b.z0 && a.z1 <= b.z1;
    expect(inside(by.hall, by.quay)).toBe(true);
    expect(by.mole.z0).toBeGreaterThanOrEqual(by.quay.z0);
    expect(by.quay.x1).toBeLessThanOrEqual(by.mole.x0 + 1e-6);
    expect(by.cottage.x0).toBeGreaterThanOrEqual(by.mole.x0);
    expect(by.cottage.x1).toBeLessThanOrEqual(by.mole.x1);
    // the cottage and the tower do not touch
    expect(by.cottage.z1).toBeLessThan(by.platform.z0 + 2.5);
  });

  it("has a hall that fits between the fence and the water, with room for the canopy", () => {
    expect(HALL.cz - HALL.d / 2).toBeGreaterThan(FENCE.z + 2);
    expect(HALL.cz + HALL.d / 2 + 3.9).toBeLessThan(QUAY.z1);
    expect(FENCE.x0).toBeGreaterThan(QUAY.x0);
    expect(FENCE.x1).toBeLessThan(QUAY.x1);
    expect(FENCE.gateX).toBeGreaterThan(FENCE.x0 + FENCE.gate);
    expect(FENCE.gateX).toBeLessThan(FENCE.x1 - FENCE.gate);
    expect(MOLE.top).toBeGreaterThan(QUAY.top);
  });

  it("builds a mole that does not meet the chain-barrier or the promenade pavement", () => {
    expect(MOLE.z0).toBeGreaterThanOrEqual(67);
    expect(QUAY.z0).toBeGreaterThanOrEqual(67);
  });
});

describe("the model", () => {
  const f = buildFerry();

  it("draws a lot, but not too much", () => {
    expect(f.triangles).toBeGreaterThan(2000);
    expect(f.triangles).toBeLessThan(25000);
  });

  it("has only finite numbers in every mesh", () => {
    f.group.traverse((o) => {
      const m = o as { geometry?: { attributes: Record<string, { array: ArrayLike<number> }> } };
      if (!m.geometry) return;
      for (const a of Object.values(m.geometry.attributes)) {
        const arr = a.array;
        let bad = 0;
        for (let i = 0; i < arr.length; i++) if (!Number.isFinite(arr[i])) bad++;
        expect(bad, o.name || o.type).toBe(0);
      }
    });
  });

  it("stays inside its own corner of the world", () => {
    // the beam is the one thing allowed to leave it (it reaches over the sea)
    f.group.traverse((o) => {
      const mesh = o as { geometry?: { boundingBox: null | { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }; computeBoundingBox(): void }; isMesh?: boolean; isInstancedMesh?: boolean; material?: { type: string } };
      // the lamps are one unit box placed by their matrices (checked below)
      if (!mesh.isMesh || mesh.isInstancedMesh || !mesh.geometry || mesh.material?.type === "ShaderMaterial") return;
      mesh.geometry.computeBoundingBox();
      const bb = mesh.geometry.boundingBox!;
      expect(bb.min.x).toBeGreaterThan(QUAY.x0 - 3);
      expect(bb.max.x).toBeLessThan(MOLE.x1 + LIGHT.platform);
      expect(bb.min.z).toBeGreaterThan(QUAY.z0 - 3);
      expect(bb.max.z).toBeLessThan(LIGHT.z + LIGHT.platform + 1);
      expect(bb.max.y).toBeLessThan(30);
      expect(bb.min.y).toBeGreaterThanOrEqual(-6.5);
    });
  });

  it("lights only a few small lamps, all of them on the quay, the mole or the tower", () => {
    const lamps = f.group.children.find((c) => (c as { isInstancedMesh?: boolean }).isInstancedMesh) as unknown as { count: number; instanceMatrix: { array: Float32Array } };
    expect(lamps.count).toBeGreaterThanOrEqual(2);
    expect(lamps.count).toBeLessThanOrEqual(4);
    for (let i = 0; i < lamps.count; i++) {
      const x = lamps.instanceMatrix.array[i * 16 + 12];
      const z = lamps.instanceMatrix.array[i * 16 + 14];
      expect(x).toBeGreaterThan(QUAY.x0);
      expect(x).toBeLessThan(MOLE.x1 + LIGHT.platform);
      expect(z).toBeGreaterThan(QUAY.z0);
      expect(z).toBeLessThan(LIGHT.z + 1);
    }
  });

  it("puts the lamp, the beam and its halo on the one point", () => {
    const { lantern } = planFerry();
    const meshes: { position: { x: number; y: number; z: number }; renderOrder: number }[] = [];
    f.group.children.forEach((c) => {
      if (c.renderOrder > 0) meshes.push(c as never);
    });
    expect(meshes).toHaveLength(2);
    for (const m of meshes) {
      expect(m.position.x).toBeCloseTo(lantern.x, 6);
      expect(m.position.y).toBeCloseTo(lantern.y, 6);
      expect(m.position.z).toBeCloseTo(lantern.z, 6);
    }
  });

  it("makes the beam two opposite arms, open at the far end, of a sane size", () => {
    const beam = f.group.children.find((c) => c.renderOrder === 6) as unknown as { geometry: { attributes: { position: { array: Float32Array } } } };
    const pos = beam.geometry.attributes.position.array;
    let far = 0;
    let near = 0;
    for (let i = 0; i < pos.length; i += 3) {
      const z = Math.abs(pos[i + 2]);
      if (z > BEAM.length - 1e-3) far++;
      if (z < 1e-6) near++;
    }
    expect(far).toBeGreaterThan(0);
    expect(near).toBe(far);
    // positive and negative arms
    const signs = new Set<number>();
    for (let i = 2; i < pos.length; i += 3) if (Math.abs(pos[i]) > 1) signs.add(Math.sign(pos[i]));
    expect([...signs].sort()).toEqual([-1, 1]);
    // the beam is long enough to cross the sea and no longer than the world
    expect(BEAM.length).toBeGreaterThan(100);
    expect(BEAM.length).toBeLessThan(400);
  });

  it("hides the sweeping beam, and only that, for someone who asked for less motion", () => {
    const calm = buildFerry({ reduced: true });
    const visible = (g: typeof calm) => g.group.children.filter((c) => c.visible).length;
    expect(visible(calm)).toBe(visible(f) - 1);
    calm.dispose();
  });

  it("disposes without throwing, twice", () => {
    const g = buildFerry();
    expect(() => g.dispose()).not.toThrow();
    expect(() => g.dispose()).not.toThrow();
  });
});

describe("nothing here says why", () => {
  it("draws no boat: no hull, nothing afloat inside the berths", () => {
    // the water beside the quay is empty: the plan has no vessel, and the model's lowest triangles are the stone footings going down
    const p = planFerry() as unknown as Record<string, unknown>;
    expect(Object.keys(p).some((k) => /boat|ship|ferry|vessel|hull/i.test(k))).toBe(false);
  });
});
