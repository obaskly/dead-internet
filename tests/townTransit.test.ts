import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { buildLayout } from "@/server/town/layout";
import { bodyLook } from "@/server/town/look";
import type { TownLayout, TownPerson } from "@/lib/town";
import { doorPoint } from "@/lib/town";
import { StreetIndex } from "@/components/town/roads";
import { planTraffic, BUS_TIMING } from "@/components/town/route";
import { Router, pathLength } from "@/components/town/walk";
import { Rides } from "@/components/town/rides";
import { People } from "@/components/town/people";
import { BUS_MAX_RIDE, BUS_MIN_WALK, busFor, nextTrip, stopStarts, waitSpot, type TransitPlan } from "@/components/town/transit";

/**
 * People getting about between buildings: walking from one door to another instead of vanishing from one and appearing at the other,
 * driving if they own a vehicle, and taking the bus (the real one, by its timetable) when they have none and it is far.
 */

const crowd = (n: number) => {
  const where = ["Old Town", "Harbour", "Orlin", "Civic", "Calder", "Marrow", "Brightwater", "Westfield"];
  return Array.from({ length: n }, (_, i) => ({ seq: i + 1, username: `person_${i}`, location: where[i % where.length] }));
};
const layout: TownLayout = buildLayout(crowd(52));
const plan = planTraffic(layout, new StreetIndex(layout));
const transit: TransitPlan = { stops: plan.stops, schedule: plan.schedule, offsets: plan.buses.map((b) => b.offset) };
const flat = () => 0;
const TEN_AM = Date.UTC(2026, 10, 30, 10);

/** Where bus `i` is at clock `ms` by the timetable the buses are drawn from. */
const busAt = (i: number, ms: number) => plan.schedule.at(ms / 1000 + transit.offsets[i]);

function person(h: (typeof layout.homes)[number], o: Partial<TownPerson>): TownPerson {
  const d = doorPoint(h);
  return {
    username: h.owner, name: h.owner, occupation: "clerk", seed: h.owner, district: h.district, look: bodyLook(h.owner, 40, "she/her"),
    doing: "home", at: "home", label: "", x: d.x, z: d.z, node: h.node, bubble: null, indoors: true, facing: h.rot, lift: 0, ride: "none", ...o,
  };
}

/** Indoors at a place (its door is their spot). */
function inside(h: (typeof layout.homes)[number], placeId: string, o: Partial<TownPerson> = {}): TownPerson {
  const p = layout.places.find((x) => x.id === placeId)!;
  const d = doorPoint(p);
  return person(h, { doing: "working", at: p.id, x: d.x, z: d.z, node: p.node, facing: p.rot, ...o });
}

/** Step the people for `secs` seconds of the town's clock from `from`, calling `each` after every step. */
function run(people: People, from: number, secs: number, each?: (ms: number) => boolean | void) {
  for (let i = 0; i < secs * 20; i++) {
    const ms = from + i * 50;
    people.step(0.05, i * 0.05, ms);
    if (each?.(ms)) return ms;
  }
  return from + secs * 1000;
}

describe("the bus timetable as a passenger sees it", () => {
  it("knows when the bus pulls up at every stop", () => {
    const T = stopStarts(plan.schedule, plan.stops.length);
    expect(plan.stops.length).toBeGreaterThanOrEqual(4);
    T.forEach((t, i) => {
      const m = plan.schedule.at(t + 0.2);
      expect(m.stopped, `stop ${i}`).toBe(true);
      expect(m.stop).toBe(i);
    });
  });

  it("puts them on a bus that is standing at their stop, and off where the same bus stands at theirs", () => {
    let checked = 0;
    for (let k = 0; k < 40; k++) {
      const ready = TEN_AM + k * 37_000;
      for (let a = 0; a < plan.stops.length; a++) for (let b = 0; b < plan.stops.length; b++) {
        const trip = nextTrip(transit, a, b, ready);
        if (a === b) {
          expect(trip).toBeNull();
          continue;
        }
        expect(trip).not.toBeNull();
        const t = trip!;
        expect(t.board).toBeGreaterThanOrEqual(ready);
        const on = busAt(t.bus, t.board);
        expect(on.stopped && on.stop === a, `board ${a}->${b}`).toBe(true);
        const off = busAt(t.bus, t.alight - 1000);
        expect(off.stopped && off.stop === b, `alight ${a}->${b}`).toBe(true);
        // never more than one lap
        expect(t.alight - t.board).toBeLessThan(plan.schedule.cycle * 1000 + 2000);
        // the bus does not leave without them: at least a second of its wait is left when they step on
        expect(busAt(t.bus, t.board + 1000).stopped).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it("runs no bus at night (first 05:30, last 23:30)", () => {
    expect(nextTrip(transit, 0, 1, Date.UTC(2026, 10, 30, 3))).toBeNull();
    expect(nextTrip(transit, 0, 1, Date.UTC(2026, 10, 30, 23, 45))).toBeNull();
    expect(nextTrip(transit, 0, 1, Date.UTC(2026, 10, 30, 6))).not.toBeNull();
  });

  it("is only worth it for a long way with stops near both ends, a short wait and a ride that is not round the whole town", () => {
    const a = waitSpot(plan.stops[0]);
    const b = waitSpot(plan.stops[1]);
    // a short walk: never
    expect(busFor(transit, a, { x: a.x + 20, z: a.z }, 30, 7, TEN_AM)).toBeNull();
    // stops far from both ends: never
    expect(busFor(transit, { x: -30, z: -10 }, { x: 10, z: -20 }, BUS_MIN_WALK + 50, 7, TEN_AM)).toBeNull();
    // right by two stops and a long walk between: yes, unless the wait or the ride is too long
    let yes = 0;
    for (let k = 0; k < 60; k++) {
      const t = busFor(transit, a, b, 400, 7, TEN_AM + k * 11_000);
      if (!t) continue;
      yes++;
      expect(t.alight - t.board).toBeLessThanOrEqual(BUS_MAX_RIDE * 1000);
    }
    expect(yes).toBeGreaterThan(0);
  });
});

describe("getting from one building to another", () => {
  const router = new Router(layout);
  // two homes far apart, and a workplace far from the first
  const homes = layout.homes.slice().sort((x, y) => x.x - y.x);
  const west = homes[0];
  const farPlace = layout.places.filter((p) => ["block", "tower", "hall", "shop"].includes(p.shape)).sort((p, q) => Math.hypot(q.x - west.x, q.z - west.z) - Math.hypot(p.x - west.x, p.z - west.z))[0];

  it("walks out of one door and in at the other, instead of jumping", () => {
    const people = new People(layout, flat, router, false);
    people.set([person(west, {})], true);
    run(people, TEN_AM, 1);
    expect(people.visible(west.owner)).toBe(false);
    // off to work, far away, on foot (no bus: the planner is not given)
    people.set([inside(west, farPlace.id)], false);
    const start = new THREE.Vector3();
    expect(people.position(west.owner, start), "out of the door at once").toBe(true);
    expect(Math.hypot(start.x - doorPoint(west).x, start.z - doorPoint(west).z)).toBeLessThan(1.5);
    run(people, TEN_AM + 1000, 1);
    expect(people.visible(west.owner)).toBe(true);
    const at = new THREE.Vector3();
    const end = run(people, TEN_AM + 2000, 400, () => {
      if (!people.position(west.owner, at)) return true;
    });
    expect(people.visible(west.owner), "they went in at the far door").toBe(false);
    expect(end - TEN_AM).toBeGreaterThan(5000);
    const door = doorPoint(farPlace);
    expect(Math.hypot(at.x - door.x, at.z - door.z), "they went in at the door of the place").toBeLessThan(1.5);
  });

  it("snaps (no walk) on the first load and with reduced motion", () => {
    const people = new People(layout, flat, router, true);
    people.set([person(west, {})], true);
    people.set([inside(west, farPlace.id)], false);
    expect(people.visible(west.owner)).toBe(false);
  });

  it("drives there in their own car when they have one, and goes in at the door when it is parked", () => {
    const people = new People(layout, flat, router, false);
    const rides = new Rides(router, plan.car);
    people.setRides(rides);
    people.set([person(west, { ride: "car" })], true);
    run(people, TEN_AM, 1);
    let drove = 0;
    for (const p of layout.places.filter((x) => ["block", "tower", "hall", "shop"].includes(x.shape) && Math.hypot(x.x - west.x, x.z - west.z) > 90)) {
      people.set([person(west, { ride: "car" })], true);
      people.set([inside(west, p.id, { ride: "car" })], false);
      if (!rides.where(west.owner)) continue;
      drove++;
      expect(people.visible(west.owner), "in the car, not on foot").toBe(false);
      // a refresh with the same answer must not take them out of the car
      people.set([inside(west, p.id, { ride: "car" })], false);
      expect(rides.where(west.owner), "still in the car after a refresh").not.toBeNull();
      let out = false;
      for (let i = 0; i < 20 * 300 && !(out && !people.visible(west.owner)); i++) {
        rides.step(0.05, TEN_AM + i * 50);
        people.step(0.05, i * 0.05, TEN_AM + i * 50);
        if (people.visible(west.owner)) out = true;
      }
      expect(out, "they got out of the car").toBe(true);
      expect(people.visible(west.owner), "and went in").toBe(false);
      break;
    }
    expect(drove).toBe(1);
  });

  it("takes the bus when they have no vehicle and it is far: to the stop, a wait, on board, off at the other stop, in at the door", () => {
    // find a resident and a destination the planner says is worth the bus
    const router2 = new Router(layout);
    let found: { h: (typeof layout.homes)[number]; to: (typeof layout.places)[number] } | null = null;
    for (const h of homes) {
      for (const p of layout.places.filter((x) => ["block", "tower", "hall", "shop"].includes(x.shape))) {
        const from = doorPoint(h);
        const way = router2.route(from, h.node, doorPoint(p), p.node);
        if (busFor(transit, from, doorPoint(p), pathLength(from, way), 7 * bodyLook(h.owner, 40, "she/her").pace, TEN_AM)) {
          found = { h, to: p };
          break;
        }
      }
      if (found) break;
    }
    expect(found, "some journey in town is worth the bus").not.toBeNull();
    const { h, to } = found!;
    // the choice is seeded per person and destination (three times in four): try a few clocks until this one takes it
    let saw = { walk: false, wait: false, ride: false, inAtDoor: false };
    for (let tryN = 0; tryN < 6 && !saw.ride; tryN++) {
      const people = new People(layout, flat, router2, false);
      people.setTransit(transit);
      const t0 = TEN_AM + tryN * 61_000;
      people.set([person(h, {})], true);
      people.step(0.05, 0, t0);
      people.set([inside(h, to.id)], false);
      if (!people.busStats().walking) continue;
      saw = { walk: true, wait: false, ride: false, inAtDoor: false };
      // a refresh with the same answer keeps them on their way to the stop
      people.set([inside(h, to.id)], false);
      expect(people.busStats().walking + people.busStats().waiting).toBe(1);
      const at = new THREE.Vector3();
      let offBus = false;
      run(people, t0, 600, () => {
        people.position(h.owner, at);
        const s = people.busStats();
        if (s.waiting) saw.wait = true;
        if (s.riding) {
          saw.ride = true;
          expect(people.visible(h.owner)).toBe(false);
          // a refresh while on board does not take them off the bus
          people.set([inside(h, to.id)], false);
          expect(people.busStats().riding).toBe(1);
        }
        if (saw.ride && !s.riding && people.visible(h.owner)) offBus = true;
        if (offBus && !people.visible(h.owner)) {
          saw.inAtDoor = true;
          return true;
        }
      });
      const door = doorPoint(to);
      expect(Math.hypot(at.x - door.x, at.z - door.z), "in at the door of the place").toBeLessThan(1.5);
    }
    expect(saw).toEqual({ walk: true, wait: true, ride: true, inAtDoor: true });
  });

  it("calls the bus off when plans change before they get on", () => {
    const router2 = new Router(layout);
    for (const h of homes) {
      for (const p of layout.places.filter((x) => ["block", "tower", "hall", "shop"].includes(x.shape))) {
        const people = new People(layout, flat, router2, false);
        people.setTransit(transit);
        people.set([person(h, {})], true);
        people.step(0.05, 0, TEN_AM);
        people.set([inside(h, p.id)], false);
        if (!people.busStats().walking) continue;
        // they are told to go home again: no bus
        people.set([person(h, {})], false);
        expect(people.busStats()).toEqual({ walking: 0, waiting: 0, riding: 0 });
        run(people, TEN_AM, 120, () => !people.visible(h.owner));
        expect(people.visible(h.owner)).toBe(false);
        return;
      }
    }
    throw new Error("no bus journey found");
  });

  it("drops a bus journey when the clock jumps past it (a forced time, a tab that slept)", () => {
    const router2 = new Router(layout);
    for (const h of homes) {
      for (const p of layout.places.filter((x) => ["block", "tower", "hall", "shop"].includes(x.shape))) {
        const people = new People(layout, flat, router2, false);
        people.setTransit(transit);
        people.set([person(h, {})], true);
        people.step(0.05, 0, TEN_AM);
        people.set([inside(h, p.id)], false);
        if (!people.busStats().walking) continue;
        people.step(0.05, 0.05, TEN_AM + 3 * 3600_000);
        expect(people.busStats()).toEqual({ walking: 0, waiting: 0, riding: 0 });
        expect(BUS_TIMING.dwell).toBeGreaterThan(2);
        return;
      }
    }
    throw new Error("no bus journey found");
  });
});
