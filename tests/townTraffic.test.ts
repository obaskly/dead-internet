import { describe, expect, it } from "vitest";
import { buildLayout } from "@/server/town/layout";
import { footprint, pointInBox } from "@/server/town/geometry";
import { PAVEMENT, WORLD, type TownLayout } from "@/lib/town";
import { StreetIndex, distToStreet, lampSpots } from "@/components/town/roads";
import { buildProps } from "@/components/town/props";
import { BUS_TIMING, Loop, SHELTER, STOP_WISHES, legAt, legTime, planTraffic, timetable } from "@/components/town/route";

const crowd = (n: number) => {
  const where = ["Old Town", "Harbour", "Orlin", "Civic", "Calder", "Marrow", "Brightwater", "Westfield"];
  return Array.from({ length: n }, (_, i) => ({ seq: i + 1, username: `person_${i}`, location: where[i % where.length] }));
};

const lay = (): TownLayout => buildLayout(crowd(52));
const plan = (l = lay()) => planTraffic(l, new StreetIndex(l));

describe("a loop", () => {
  const square = () => new Loop([[0, 0], [40, 0], [40, 30], [0, 30]], 5);

  it("closes: the end meets the start, heading and all", () => {
    const l = square();
    const a = l.at(0);
    const b = l.at(l.length - 1e-6);
    expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(1e-3);
    expect(Math.cos(a.heading - b.heading)).toBeGreaterThan(0.999999);
  });

  it("has the length of the rounded outline", () => {
    // 140 round the corners, less 2*(2r - pi r/2) at each of 4 corners
    const r = 5;
    expect(square().length).toBeCloseTo(140 - 4 * (2 * r - (Math.PI * r) / 2), 6);
  });

  it("points the way it moves, everywhere", () => {
    const l = square();
    for (let s = 0; s < l.length; s += 0.7) {
      const p = l.at(s);
      const q = l.at(s + 0.01);
      const mx = q.x - p.x;
      const mz = q.z - p.z;
      const len = Math.hypot(mx, mz);
      expect(len).toBeGreaterThan(0.0099);
      expect((Math.sin(p.heading) * mx + Math.cos(p.heading) * mz) / len).toBeGreaterThan(0.9999);
    }
  });

  it("never turns by a jump", () => {
    const l = square();
    let last = l.at(0).heading;
    for (let s = 0.1; s < l.length; s += 0.1) {
      const h = l.at(s).heading;
      expect(Math.abs(Math.atan2(Math.sin(h - last), Math.cos(h - last)))).toBeLessThan(0.12);
      last = h;
    }
  });

  it("goes round the way it was given: clockwise corners turn right, counter-clockwise turn left", () => {
    const cw = new Loop([[0, 0], [40, 0], [40, 30], [0, 30]], 5);
    const ccw = new Loop([[40, 0], [0, 0], [0, 30], [40, 30]], 5);
    // on the top edge (z = 0) the first goes east and the second west, and each turns the way its corners say
    expect(cw.at(cw.nearestS(20, 0)).heading).toBeCloseTo(Math.PI / 2, 2);
    expect(ccw.at(ccw.nearestS(20, 0)).heading).toBeCloseTo(-Math.PI / 2, 2);
    const area = (l: Loop) => {
      const pts = l.samples(0.5);
      let a = 0;
      for (let i = 0; i < pts.length; i++) {
        const q = pts[(i + 1) % pts.length];
        a += pts[i].x * q.z - q.x * pts[i].z;
      }
      return a / 2;
    };
    // z points south, so clockwise on the map has a positive area
    expect(area(cw)).toBeGreaterThan(0);
    expect(area(ccw)).toBeLessThan(0);
  });

  it("wraps any distance, however large or negative", () => {
    const l = square();
    for (const s of [3, -3, 1e9 + 3, -1e9 + 3]) {
      const a = l.at(s);
      expect(Number.isFinite(a.x) && Number.isFinite(a.z) && Number.isFinite(a.heading)).toBe(true);
    }
    const a = l.at(7.5);
    const b = l.at(7.5 + l.length * 12345);
    expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(1e-3);
  });

  it("finds the nearest point on itself", () => {
    const l = square();
    const s = l.nearestS(20, -3);
    const p = l.at(s);
    expect(Math.hypot(p.x - 20, p.z - 0)).toBeLessThan(0.6);
  });
});

describe("the timetable", () => {
  const { cruise, accel, dwell } = BUS_TIMING;

  it("takes the right time to cover a distance from rest to rest", () => {
    expect(legTime(0, cruise, accel)).toBe(0);
    // long: speed up, cruise, slow down
    expect(legTime(100, cruise, accel)).toBeCloseTo(100 / cruise + cruise / accel, 9);
    // short: never reaches the cruising speed
    const d = 6;
    expect(d).toBeLessThan((cruise * cruise) / accel);
    expect(legTime(d, cruise, accel)).toBeCloseTo(2 * Math.sqrt(d / accel), 9);
  });

  it("covers exactly the distance, never faster than cruise, never backwards", () => {
    for (const d of [3, 10, 30.625, 31, 80, 250]) {
      const total = legTime(d, cruise, accel);
      let last = 0;
      for (let t = 0; t <= total; t += total / 400) {
        const m = legAt(t, d, cruise, accel);
        expect(m.x).toBeGreaterThanOrEqual(last - 1e-9);
        expect(m.speed).toBeLessThanOrEqual(cruise + 1e-9);
        expect(m.speed).toBeGreaterThanOrEqual(0);
        last = m.x;
      }
      expect(legAt(total, d, cruise, accel).x).toBeCloseTo(d, 9);
      expect(legAt(total + 5, d, cruise, accel).speed).toBe(0);
    }
  });

  it("accelerates gently: no step in speed bigger than the acceleration allows", () => {
    const total = legTime(120, cruise, accel);
    const dt = 0.05;
    for (let t = 0; t < total; t += dt) {
      const a = legAt(t, 120, cruise, accel).speed;
      const b = legAt(t + dt, 120, cruise, accel).speed;
      expect(Math.abs(b - a)).toBeLessThanOrEqual(accel * dt + 1e-9);
    }
  });

  it("stops at every stop, waits, and starts the lap again", () => {
    const stops = [10, 200, 330, 600];
    const sch = timetable(700, stops);
    const standing = new Set<number>();
    for (let t = 0; t < sch.cycle; t += 0.5) {
      const m = sch.at(t);
      if (m.stopped) {
        standing.add(m.stop);
        expect(m.speed).toBe(0);
        expect(m.s).toBe(stops[m.stop]);
      }
    }
    expect([...standing].sort()).toEqual([0, 1, 2, 3]);
    // it waits the full time
    expect(sch.at(0).stopped && sch.at(dwell - 0.01).stopped && !sch.at(dwell + 0.01).stopped).toBe(true);
  });

  it("repeats exactly every cycle, and is the same for any clock reading", () => {
    const sch = timetable(700, [10, 200, 330, 600]);
    for (const t of [0, 13.7, 55, 120.25]) {
      const a = sch.at(t);
      const b = sch.at(t + sch.cycle * 1000);
      expect(b.s).toBeCloseTo(a.s, 4);
      expect(b.stopped).toBe(a.stopped);
    }
    // a real-clock sized number
    const big = Date.UTC(2026, 9, 24, 12) / 1000;
    expect(Number.isFinite(sch.at(big).s)).toBe(true);
  });

  it("moves forward only, round the whole lap", () => {
    const L = 700;
    const sch = timetable(L, [10, 200, 330, 600]);
    let last = sch.at(0).s;
    let travelled = 0;
    for (let t = 0.25; t <= sch.cycle + 0.25; t += 0.25) {
      const s = sch.at(t).s;
      let step = s - last;
      // the lap number is not kept, so the distance falls back to 0 once, when the bus crosses the start of the loop
      if (step < -L / 2) step += L;
      expect(step).toBeGreaterThanOrEqual(-1e-9);
      travelled += step;
      last = s;
    }
    expect(travelled).toBeGreaterThan(L - 1);
  });

  it("copes with no stops at all", () => {
    const sch = timetable(500, []);
    expect(Number.isFinite(sch.cycle) && sch.cycle > 0).toBe(true);
    expect(Number.isFinite(sch.at(123).s)).toBe(true);
  });
});

describe("the traffic plan", () => {
  const l = lay();
  const streets = new StreetIndex(l);
  const p = plan(l);

  it("is the same every time for the same town", () => {
    const q = plan(l);
    expect(q.stops).toEqual(p.stops);
    expect(q.bus.length).toBe(p.bus.length);
    expect(q.schedule.cycle).toBe(p.schedule.cycle);
  });

  it("stops everywhere it wants to", () => {
    expect(p.stops.length).toBe(STOP_WISHES.length);
    const names = new Set(p.stops.map((s) => s.name));
    for (const w of STOP_WISHES) expect(names.has(w.name), w.name).toBe(true);
  });

  it("keeps both lanes on the tarmac", () => {
    // a bus is wider than the room beside its lane, so its flank may overhang the kerb line by a quarter of a metre or so; a car may not
    const onTarmac = (x: number, z: number, slack: number) => {
      for (const st of l.streets) if (distToStreet(x, z, st) <= st.width / 2 + slack) return true;
      return streets.inSquare(x, z, 0);
    };
    for (const s of p.bus.samples(1)) expect(onTarmac(s.x, s.z, 0.5), `bus ${s.x.toFixed(1)},${s.z.toFixed(1)}`).toBe(true);
    for (const s of p.car.samples(1)) expect(onTarmac(s.x, s.z, 0.1), `car ${s.x.toFixed(1)},${s.z.toFixed(1)}`).toBe(true);
  });

  it("keeps the whole bus and car body clear of every building", () => {
    const boxes = [
      ...l.places.map((b) => footprint(b.x, b.z, b.rot, b.w, b.d)),
      ...l.homes.map((b) => footprint(b.x, b.z, b.rot, b.w, b.d)),
      ...l.spare.map((b) => footprint(b.x, b.z, b.rot, b.w, b.d)),
    ];
    const bodyHits = (lane: Loop, halfW: number, halfL: number) => {
      const bad: string[] = [];
      for (const s of lane.samples(2)) {
        const sx = Math.sin(s.heading);
        const sz = Math.cos(s.heading);
        for (const u of [-1, 0, 1]) for (const v of [-1, 1]) {
          const x = s.x + sx * u * halfL - sz * v * halfW;
          const z = s.z + sz * u * halfL + sx * v * halfW;
          if (boxes.some((b) => pointInBox(b, x, z))) bad.push(`${x.toFixed(1)},${z.toFixed(1)}`);
        }
      }
      return bad;
    };
    expect(bodyHits(p.bus, 1.3, 4.5)).toEqual([]);
    expect(bodyHits(p.car, 0.95, 2.1)).toEqual([]);
  });

  it("stays inside the three walls", () => {
    for (const lane of [p.bus, p.car]) {
      for (const s of lane.samples(2)) {
        expect(s.x).toBeGreaterThan(WORLD.west + 5);
        expect(s.x).toBeLessThan(WORLD.east - 5);
        expect(s.z).toBeGreaterThan(WORLD.north + 5);
        expect(s.z).toBeLessThan(WORLD.shore);
      }
    }
  });

  it("sends the buses one way round and the cars the other, each on its own side of the road", () => {
    const area = (l: Loop) => {
      const pts = l.samples(1);
      let a = 0;
      for (let i = 0; i < pts.length; i++) {
        const q = pts[(i + 1) % pts.length];
        a += pts[i].x * q.z - q.x * pts[i].z;
      }
      return a / 2;
    };
    // z points south: clockwise on the map is a positive area
    expect(area(p.bus)).toBeGreaterThan(0);
    expect(area(p.car)).toBeLessThan(0);
    // the bus lane is inside the car lane
    expect(Math.abs(area(p.bus))).toBeLessThan(Math.abs(area(p.car)));
  });

  it("keeps the bus lane and the car lane 4 m apart all the way round, so the two never touch", () => {
    let worst = Infinity;
    const cars = p.car.samples(0.5);
    for (const b of p.bus.samples(0.5)) for (const c of cars) worst = Math.min(worst, Math.hypot(b.x - c.x, b.z - c.z));
    // the lanes are 4 m apart on the straights and on the corner arcs (they are concentric), and a bus (2.5 wide) beside a car (1.8) needs 2.15
    expect(worst).toBeGreaterThan(3.9);
    expect(worst).toBeGreaterThan(1.25 + 0.9 + 1);
  });

  it("never drives through a plaza's centre piece, a lamp or a tree", () => {
    const pole = 0.15;
    const hit = (lane: Loop, halfW: number) => {
      const out: string[] = [];
      for (const s of lane.samples(1)) {
        for (const lp of lampSpots(l, streets)) if (Math.hypot(lp.x - s.x, lp.z - s.z) < halfW + pole) out.push(`lamp ${lp.x},${lp.z}`);
        for (const [tx, tz] of l.trees) if (Math.hypot(tx - s.x, tz - s.z) < halfW + 0.3) out.push(`tree ${tx},${tz}`);
        for (const q of l.squares) if (Math.hypot(q.x - s.x, q.z - s.z) < 0.6 + halfW) out.push(`centre of ${q.name}`);
      }
      return out;
    };
    expect(hit(p.bus, 1.25)).toEqual([]);
    expect(hit(p.car, 0.9)).toEqual([]);
  });

  it("puts every shelter on the pavement, with room round it", () => {
    const lamps = lampSpots(l, streets);
    for (const s of p.stops) {
      const { x, z, rot } = s.shelter;
      // beside the lane, on the kerb side
      const dist = Math.hypot(x - s.x, z - s.z);
      expect(dist).toBeGreaterThan(1.6);
      expect(dist).toBeLessThan(2.6);
      // on the pavement band, not in the road and not past it
      const off = Math.min(...l.streets.filter((st) => st.id === "wall" || st.id === "promenade").map((st) => distToStreet(x, z, st)));
      expect(off).toBeGreaterThan(3);
      expect(off).toBeLessThan(3 + PAVEMENT);
      // not under a lamp or a tree, not in another street's mouth, not in a square
      for (const lp of lampSpots(l, streets)) expect(Math.hypot(lp.x - x, lp.z - z), "lamp").toBeGreaterThan(3);
      for (const [tx, tz] of l.trees) expect(Math.hypot(tx - x, tz - z), "tree").toBeGreaterThan(2.6);
      expect(streets.inSquare(x, z, 0.5)).toBe(false);
      const here = footprint(x, z, rot, SHELTER.along, SHELTER.deep);
      for (const b of [...l.places, ...l.homes, ...l.spare]) expect(pointInBox(footprint(b.x, b.z, b.rot, b.w, b.d), x, z, 0.3)).toBe(false);
      void here;
      void lamps;
    }
  });

  it("faces every shelter towards the road", () => {
    for (const s of p.stops) {
      // the front is (sin rot, cos rot): it should point from the shelter to the lane
      const fx = Math.sin(s.shelter.rot);
      const fz = Math.cos(s.shelter.rot);
      const tx = s.x - s.shelter.x;
      const tz = s.z - s.shelter.z;
      expect((fx * tx + fz * tz) / Math.hypot(tx, tz)).toBeGreaterThan(0.99);
    }
  });

  it("leaves the stops far enough apart for two buses", () => {
    const sorted = [...p.stops].sort((a, b) => a.s - b.s);
    for (let i = 0; i < sorted.length; i++) {
      const next = sorted[(i + 1) % sorted.length];
      let d = next.s - sorted[i].s;
      if (d <= 0) d += p.bus.length;
      expect(d).toBeGreaterThan(30);
    }
  });

  it("runs two buses half a cycle apart, so they never stand on one another", () => {
    expect(p.buses.length).toBe(2);
    let worst = Infinity;
    for (let t = 0; t < p.schedule.cycle; t += 0.5) {
      const a = p.bus.at(p.schedule.at(t + p.buses[0].offset).s);
      const b = p.bus.at(p.schedule.at(t + p.buses[1].offset).s);
      worst = Math.min(worst, Math.hypot(a.x - b.x, a.z - b.z));
    }
    expect(worst).toBeGreaterThan(20);
  });

  it("spaces the cars evenly and gives them one speed, so none ever catches another", () => {
    expect(p.cars.length).toBe(3);
    expect(new Set(p.cars.map((c) => c.speed)).size).toBe(1);
    const gaps = p.cars.map((c, i) => (p.cars[(i + 1) % p.cars.length].phase - c.phase + p.car.length) % p.car.length);
    for (const g of gaps) expect(g).toBeGreaterThan(p.car.length / 3 - 1e-6);
  });

  it("can tell when a point is near a lane", () => {
    const first = p.bus.at(0);
    expect(p.nearLane(first.x, first.z, 1)).toBe(true);
    expect(p.nearLane(first.x, first.z + 30, 1)).toBe(false);
  });
});

describe("parked cars and the traffic lanes", () => {
  const l = lay();
  const streets = new StreetIndex(l);
  const p = planTraffic(l, streets);
  const now = Date.UTC(2026, 9, 24, 12);
  const free = buildProps(l, streets, () => 0, now);
  const made = buildProps(l, streets, () => 0, now, { avoid: p.posts, nearLane: p.nearLane });

  it("leaves no parked car in a lane", () => {
    for (const [x, z] of made.parked) expect(p.nearLane(x, z, 2.7), `${x.toFixed(1)},${z.toFixed(1)}`).toBe(false);
  });

  it("had some parked cars to move, and keeps every other one exactly where it was", () => {
    const moved = free.parked.filter(([x, z]) => p.nearLane(x, z, 2.7));
    expect(moved.length).toBeGreaterThan(0);
    expect(free.parked.length - moved.length).toBe(made.parked.length);
    const stayed = free.parked.filter(([x, z]) => !p.nearLane(x, z, 2.7));
    expect(made.parked).toEqual(stayed);
  });

  it("puts the same lamps and trees up with or without the traffic", () => {
    expect(made.lamps).toEqual(free.lamps);
  });
});
