import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { buildLayout } from "@/server/town/layout";
import type { TownLayout } from "@/lib/town";
import { StreetIndex } from "@/components/town/roads";
import { planTraffic } from "@/components/town/route";
import { Router, pathLength } from "@/components/town/walk";
import { Rides, MIN_TRIP } from "@/components/town/rides";
import { serviceRunning } from "@/components/town/traffic";
import { twinBeams, vehicleKit, setLamps } from "@/components/town/vehicle";
import { Batch } from "@/components/town/batch";
import { makeCtx } from "@/components/town/facade";
import { bike, car, moto } from "@/components/town/open";
import { rideLine, rideOf, roamLine, ROAM_MS } from "@/server/town/vehicles";
import { listAiCharacters } from "@/server/world/characters";
import { townContext, whereIs } from "@/server/town/whereabouts";
import { townBlock, whereYouAre } from "@/server/town/knowledge";
import { blankDb } from "./helpers";

const MACHINE = /\bAI\b|\ba\.i\.|\bbots?\b|\brobots?\b|artificial|language model|simulat\w*|\bLLM\b|\bNPC\b|algorithm\w*|\bprogram(s|med)?\b|\bprompt\b|\bserver\b|\bdatabase\b|\bcode\b|digital|virtual|\bmachines?\b|\bmodel\b/i;
const STRANGE = /\bwalls?\b|bricked|\bboats?\b|\bships?\b|\bferr(y|ies)\b|lighthouse|beyond the sea|open sea|street ?lamp|\blamp\b/i;
const PRIVATE_WORDS = /budget|bucket|snapshot|journal|haiku|claude|anthropic|rate limit/i;
const ORDER = /\b(post about|tell (them|people|everyone)|share (it|this)|you should|why not|consider|set action|try to|go and|make sure|don't forget|remember to)\b/i;

const crowd = (n: number) => {
  const where = ["Old Town", "Harbour", "Orlin", "Civic", "Calder", "Marrow", "Brightwater", "Westfield"];
  return Array.from({ length: n }, (_, i) => ({ seq: i + 1, username: `person_${i}`, location: where[i % where.length] }));
};
const lay = (): TownLayout => buildLayout(crowd(52));

describe("who has what", () => {
  const jobs = ["baker", "teacher", "plumber", "nurse", "accountant", "student", "retired sailor", "barista", "poet", "lawyer"];
  const folks = Array.from({ length: 400 }, (_, i) => ({ id: `chr_${i}`, age: 20 + (i % 55), occupation: jobs[i % jobs.length] }));

  it("is the same every time for the same person", () => {
    for (const f of folks.slice(0, 40)) expect(rideOf(f)).toBe(rideOf({ ...f }));
  });

  it("gives some a car, some a motorbike, some a bicycle and some nothing", () => {
    const n = { car: 0, moto: 0, bike: 0, none: 0 };
    for (const f of folks) n[rideOf(f)]++;
    for (const k of Object.keys(n) as (keyof typeof n)[]) expect(n[k]).toBeGreaterThan(20);
    expect(n.car).toBeGreaterThan(n.moto);
    expect(n.none).toBeGreaterThan(40);
  });

  it("leans on the job and the age", () => {
    const drivers = folks.filter((f) => f.occupation === "plumber");
    expect(drivers.filter((f) => rideOf(f) === "car").length / drivers.length).toBeGreaterThan(0.5);
    const old = folks.map((f) => ({ ...f, age: 85 }));
    expect(old.every((f) => ["car", "none"].includes(rideOf(f)))).toBe(true);
  });

  it("writes plain facts into a resident's sheet: no machine words, no strange parts, no orders", () => {
    for (const r of ["car", "moto", "bike", "none"] as const) {
      const t = rideLine(r);
      expect(t).not.toMatch(MACHINE);
      expect(t).not.toMatch(STRANGE);
      expect(t).not.toMatch(PRIVATE_WORDS);
      expect(t).not.toMatch(ORDER);
    }
    for (const r of ["car", "moto", "bike"] as const) {
      const t = roamLine(r);
      expect(t).not.toMatch(MACHINE);
      expect(t).not.toMatch(STRANGE);
      expect(t).not.toMatch(ORDER);
    }
  });
});

describe("roaming", () => {
  const db = blankDb();
  const chars = listAiCharacters(db).filter((c) => !c.isDormant);
  const ctx = townContext(db);
  const start = Date.UTC(2026, 10, 9, 0);

  it("only happens to vehicle owners, in the open hours, and only for a while", () => {
    let roams = 0;
    const owners = new Set<string>();
    for (let m = 0; m < 3 * 24 * 60; m += 20) {
      const now = start + m * 60_000;
      const h = (m / 60) % 24;
      for (const c of chars) {
        const w = whereIs(c, now, ctx);
        if (!w.roam) continue;
        roams++;
        owners.add(c.username);
        expect(rideOf(c)).not.toBe("none");
        expect(w.doing).toBe("out");
        expect(h).toBeGreaterThanOrEqual(8);
        expect(h).toBeLessThan(21.5 + ROAM_MS / 3_600_000);
      }
    }
    expect(roams).toBeGreaterThan(5);
    expect(owners.size).toBeGreaterThan(3);
  });

  it("is put into the resident's own words, and a resident who is not roaming never gets the line", () => {
    let seen = 0;
    for (let m = 0; m < 2 * 24 * 60 && seen < 3; m += 30) {
      const now = start + m * 60_000;
      for (const c of chars) {
        const w = whereIs(c, now, ctx);
        const text = whereYouAre(db, c, now);
        if (w.roam) {
          seen++;
          expect(text).toContain("nowhere in particular");
          expect(text).not.toMatch(MACHINE);
          expect(text).not.toMatch(STRANGE);
        } else expect(text).not.toContain("nowhere in particular");
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  it("puts the vehicle in the sheet's town block and never mentions the lamp by the door", () => {
    for (const c of chars.slice(0, 25)) {
      const t = townBlock(db, c);
      expect(t).toContain(rideLine(rideOf(c)));
      expect(t).not.toMatch(STRANGE);
    }
  });
});

describe("driving in lanes", () => {
  const l = lay();
  const streets = new StreetIndex(l);
  const plan = planTraffic(l, streets);
  const router = new Router(l);

  it("takes the lane, not the pavement, and keeps to its own side", () => {
    const a = router.nearest(-8, -80);
    const b = router.nearest(54, 14);
    const lane = router.laneRoute(a, b);
    expect(lane.length).toBeGreaterThan(3);
    const walk = router.route({ x: l.nodes[a][0], z: l.nodes[a][1] }, a, { x: l.nodes[b][0], z: l.nodes[b][1] }, b);
    expect(pathLength(lane[0], lane)).toBeGreaterThan(45);
    // a walker sits further from the middle of the road than a car does
    const off = (pts: { x: number; z: number }[]) => {
      let sum = 0;
      for (const p of pts) {
        let best = Infinity;
        for (const [x, z] of l.nodes) best = Math.min(best, Math.hypot(p.x - x, p.z - z));
        sum += best;
      }
      return sum / pts.length;
    };
    expect(off(lane)).toBeLessThanOrEqual(off(walk) + 0.5);
  });

  it("has no route between a node and itself", () => {
    expect(router.laneRoute(3, 3)).toEqual([]);
  });

  it("runs the buses only from the first to the last service", () => {
    const at = (h: number) => Date.UTC(2026, 10, 9, Math.floor(h), Math.round((h % 1) * 60));
    expect(serviceRunning(at(3))).toBe(false);
    expect(serviceRunning(at(5))).toBe(false);
    expect(serviceRunning(at(6))).toBe(true);
    expect(serviceRunning(at(14))).toBe(true);
    expect(serviceRunning(at(23))).toBe(true);
    expect(serviceRunning(at(23.75))).toBe(false);
    expect(serviceRunning(at(0.5))).toBe(false);
  });

  describe("the owners' vehicles", () => {
    const pick = () => {
      const a = router.nearest(-8, -80);
      let far = a;
      let best = 0;
      for (let i = 0; i < l.nodes.length; i++) {
        const d = Math.hypot(l.nodes[i][0] - l.nodes[a][0], l.nodes[i][1] - l.nodes[a][1]);
        if (d > best) {
          best = d;
          far = i;
        }
      }
      return { a, far };
    };

    it("starts with nothing on the road at all", () => {
      const rides = new Rides(router, plan.car);
      expect(rides.list()).toEqual([]);
      rides.step(0.05, Date.UTC(2026, 10, 9, 3));
      expect(rides.list()).toEqual([]);
    });

    it("drives a trip, parks, tells the owner where, and switches its lamps off", () => {
      const rides = new Rides(router, plan.car);
      const { a, far } = pick();
      const from = { x: l.nodes[a][0], z: l.nodes[a][1] };
      let arrived: { x: number; z: number; heading: number } | null = null;
      expect(rides.trip("ana", "car", from, a, far, (at) => (arrived = at))).toBe(true);
      expect(rides.list()[0].mode).toBe("trip");
      expect(rides.list()[0].lit).toBe(true);
      for (let i = 0; i < 20000 && !arrived; i++) rides.step(0.05, 0);
      expect(arrived).not.toBeNull();
      expect(rides.list()[0].mode).toBe("parked");
      expect(rides.list()[0].lit).toBe(false);
      const to = { x: l.nodes[far][0], z: l.nodes[far][1] };
      expect(Math.hypot(arrived!.x - to.x, arrived!.z - to.z)).toBeLessThan(8);
      rides.dismiss("ana");
      expect(rides.list()).toEqual([]);
      expect(rides.where("ana")).toBeNull();
    });

    it("refuses a trip with nowhere to go, and caps how many are out at once", () => {
      const rides = new Rides(router, plan.car);
      expect(rides.trip("ana", "car", { x: 0, z: 0 }, 5, 5, () => {})).toBe(false);
      let ok = 0;
      for (let i = 0; i < 40; i++) if (rides.cruise(`cruiser_${i}`, "car")) ok++;
      expect(ok).toBeLessThan(40);
      expect(ok).toBeGreaterThan(4);
    });

    it("lets a cruiser go round the ring road by the clock, so two screens agree", () => {
      const a = new Rides(router, plan.car);
      const b = new Rides(router, plan.car);
      a.cruise("ben", "bike");
      b.cruise("ben", "bike");
      a.step(0.05, 1e9);
      b.step(0.05, 1e9);
      expect(a.list()[0].x).toBeCloseTo(b.list()[0].x, 6);
      expect(a.list()[0].z).toBeCloseTo(b.list()[0].z, 6);
    });

    it("reuses a painted vehicle instead of building another", () => {
      const rides = new Rides(router, plan.car);
      rides.cruise("cy", "car");
      const before = rides.group.children.length;
      rides.dismiss("cy");
      rides.cruise("cy", "car");
      expect(rides.group.children.length).toBe(before);
    });

    it("keeps trips shorter than the walking limit on foot (the people code asks)", () => {
      expect(MIN_TRIP).toBeGreaterThan(20);
    });
  });
});

describe("headlights", () => {
  it("casts two patches on the road for a car, one lamp each side", () => {
    const beams = twinBeams(0.6, 2.2, 9, 1.9, 0.07);
    expect(beams.length).toBe(2);
    expect(beams[0].x).toBeCloseTo(-beams[1].x);
    expect(beams[0].z).toBe(beams[1].z);
    expect(beams[0].yaw).toBeCloseTo(-beams[1].yaw);
  });

  it("puts two beam meshes on a car, one on a motorbike and one on a bicycle, all under the lamps group", () => {
    const kit = vehicleKit();
    const two = kit.make((c, lit) => car(c, 0, 0, 0, "#336699", lit), "t-car", twinBeams(0.6, 2.2, 9, 1.9, 0.07));
    const one = kit.make((c, lit) => moto(c, 0, 0, 0, "#993333", lit), "t-moto", [{ x: 0, z: 1.1, len: 7, wide: 1.5, yaw: 0 }]);
    const lamps = (g: THREE.Group) => g.getObjectByName("lamps") as THREE.Group;
    const planes = (g: THREE.Group) => lamps(g).children.filter((o) => (o as THREE.Mesh).geometry instanceof THREE.PlaneGeometry).length;
    expect(planes(two)).toBe(2);
    expect(planes(one)).toBe(1);
    setLamps(two, false);
    expect(lamps(two).visible).toBe(false);
    setLamps(two, true);
    expect(lamps(two).visible).toBe(true);
    kit.dispose();
  });

  it("draws a bicycle and a motorbike", () => {
    const b = new Batch();
    const ctx = makeCtx(b, "t", "lot", "#888888");
    bike(ctx, 0, 0, 0, "#336699");
    moto(ctx, 4, 0, 0, "#993333");
    expect(b.triangles).toBeGreaterThan(50);
  });
});

describe("the lamp by the old door", () => {
  it("is part of the walls: a bulb and three washes of light (warm on the ground and wall, a cold one under the door) that come on with the town's lamps", async () => {
    const { buildWalls } = await import("@/components/town/walls");
    const { U } = await import("@/components/town/materials");
    const w = buildWalls();
    const lit = w.group.children.filter((o) => {
      const m = (o as THREE.Mesh).material as THREE.ShaderMaterial | undefined;
      return !!m && "uniforms" in m && (m.uniforms as Record<string, unknown>).uNight === U.lamp;
    });
    expect(lit.length).toBe(3);
    // the washes sit at the door, at the end of the main avenue
    for (const o of lit) expect(Math.abs(o.position.x - -8)).toBeLessThan(6);
    w.dispose();
  });

  it("is never written into anything a resident or a visitor reads", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const dirs = ["src/server", "src/app/api"];
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    for (const f of dirs.flatMap(walk)) {
      const t = fs.readFileSync(f, "utf8");
      expect(/lamp by the (old )?door|door lamp|streetlight by the door/i.test(t), f).toBe(false);
    }
  });
});
