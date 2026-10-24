import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { buildLayout } from "@/server/town/layout";
import { boxesClash, footprint, type Box } from "@/server/town/geometry";
import { WORLD, type TownLayout } from "@/lib/town";
import { BANDS, CATS, CAT_IDS, bandOf, buildHaunts, catAt, catsAt, delayMs, haunting, hash01, makeCtx, placeLocal, poseFor, whereIs, type CatCtx, type CatId, type Haunt } from "@/lib/townCats";
import { StreetIndex } from "@/components/town/roads";
import { planTraffic } from "@/components/town/route";
import { Router } from "@/components/town/walk";
import { makeSurface } from "@/components/town/ground";
import { CAT_SCALE, Cats, deckSurface, ferryAnchors } from "@/components/town/cats";
import { FENCE, HALL, MOLE, QUAY, planFerry } from "@/components/town/ferry";

const crowd = (n: number) => {
  const where = ["Old Town", "Harbour", "Orlin", "Civic", "Calder", "Marrow", "Brightwater", "Westfield"];
  return Array.from({ length: n }, (_, i) => ({ seq: i + 1, username: `person_${i}`, location: where[i % where.length] }));
};
const layout: TownLayout = buildLayout(crowd(52));
const streets = new StreetIndex(layout);
const anchors = ferryAnchors();
const dry = () => false;
const wet = () => true;
const ctxDry: CatCtx = makeCtx(layout, anchors, dry);
const ctxWet: CatCtx = makeCtx(layout, anchors, wet);
const all = (ctx: CatCtx): Haunt[] => CAT_IDS.flatMap((id) => ctx.haunts[id]);

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 9, 24, 0, 0, 0);
const at = (h: number, d = 0) => T0 + d * DAY + h * 3_600_000;

// what is solid to a cat: buildings, houses, and the ferry hall, the lighthouse cottage and the tower
const SOLID_SHAPES = new Set(["block", "tower", "hall", "shop", "truck"]);
const ferry = planFerry().footprints;
const solids: Box[] = [
  ...layout.places.filter((p) => SOLID_SHAPES.has(p.shape)).map((p) => footprint(p.x, p.z, p.rot, p.w, p.d)),
  ...layout.homes.map((h) => footprint(h.x, h.z, h.rot, h.w, h.d)),
  ...ferry
    .filter((f) => f.id === "hall" || f.id === "cottage" || f.id === "platform")
    .map((f): Box => ({ x: (f.x0 + f.x1) / 2, z: (f.z0 + f.z1) / 2, ax: 1, az: 0, h1: (f.x1 - f.x0) / 2, h2: (f.z1 - f.z0) / 2 })),
];
const spot = (x: number, z: number, r = 0.25): Box => ({ x, z, ax: 1, az: 0, h1: r, h2: r });
const blocked = (x: number, z: number, r = 0.25) => solids.some((b) => boxesClash(spot(x, z, r), b, 0));
const nearTree = (x: number, z: number, r = 0.7) => layout.trees.some(([tx, tz]) => Math.hypot(tx - x, tz - z) < r);

const router = new Router(layout);
const surface = makeSurface(layout);
const made = () => new Cats(layout, surface, router, false);

describe("the strays", () => {
  it("are three, each with a name and a few words about them", () => {
    expect(CAT_IDS).toEqual(["marmalade", "soot", "pewter"]);
    expect(new Set(CAT_IDS.map((id) => CATS[id].name)).size).toBe(3);
    for (const id of CAT_IDS) {
      expect(CATS[id].blurb.length).toBeGreaterThan(20);
      expect(CATS[id].slotMs).toBeGreaterThan(5 * 60_000);
      expect(CATS[id].speed).toBeGreaterThan(0.5);
    }
  });

  it("have haunts with their own keys, and no bad numbers", () => {
    const keys = new Set<string>();
    for (const id of CAT_IDS) {
      expect(ctxDry.haunts[id].length, id).toBeGreaterThanOrEqual(4);
      for (const h of ctxDry.haunts[id]) {
        for (const n of [h.x, h.z, h.heading, h.lift, ...h.via.flatMap((p) => [p.x, p.z]), ...Object.values(h.weight)]) expect(Number.isFinite(n), `${id}/${h.key}`).toBe(true);
        expect(h.poses.length).toBeGreaterThan(0);
        // one cat may share a spot with another (the canopy), but a key names one place for one cat
        const k = `${id}/${h.key}`;
        expect(keys.has(k), k).toBe(false);
        keys.add(k);
      }
    }
  });

  it("have a haunt in every part of the day, so nobody is left with nowhere to be", () => {
    for (const id of CAT_IDS) for (const b of BANDS) expect(ctxDry.haunts[id].some((h) => h.weight[b] > 0), `${id} ${b}`).toBe(true);
  });
});

describe("the day of a stray", () => {
  const stamp = (n: ReturnType<typeof catAt>) => `${n.id} ${n.leg} ${n.from?.key} ${n.to?.key} ${n.t.toFixed(3)} ${n.pose}`;

  it("is the same every time it is asked, for everybody", () => {
    for (let h = 0; h < 48; h += 0.37) {
      const a = catsAt(at(h), ctxDry).map(stamp);
      const b = catsAt(at(h), makeCtx(layout, anchors, dry)).map(stamp);
      expect(b).toEqual(a);
    }
  });

  it("splits the day into the same parts the sky uses", () => {
    expect(bandOf(at(2))).toBe("night");
    expect(bandOf(at(8))).toBe("morning");
    expect(bandOf(at(12))).toBe("midday");
    expect(bandOf(at(16))).toBe("afternoon");
    expect(bandOf(at(19))).toBe("evening");
    expect(bandOf(at(22))).toBe("night");
  });

  it("brings each of them out some of the time, and keeps each of them in some of the time", () => {
    for (const id of CAT_IDS) {
      let seen = 0;
      let unseen = 0;
      for (let m = 0; m < 3 * 24 * 60; m += 7) (catAt(id, at(0) + m * 60_000, ctxDry).leg === "gone" ? unseen++ : seen++);
      expect(seen, id).toBeGreaterThan(30);
      expect(unseen, id).toBeGreaterThan(30);
    }
  });

  it("keeps the ginger tom and the old grey in at night", () => {
    for (const id of ["marmalade", "pewter"] as CatId[])
      for (let d = 0; d < 6; d++) for (let m = 21 * 60; m <= 28 * 60 + 30; m += 5) expect(catAt(id, at(0, d) + m * 60_000, ctxDry).leg, `${id} day ${d} +${m}`).toBe("gone");
  });

  it("lets the black one out after dark more than the tom", () => {
    const out = (id: CatId) => {
      let n = 0;
      for (let d = 0; d < 20; d++) for (let h = 21; h < 28; h += 0.5) if (catAt(id, at(h, d), ctxDry).leg !== "gone") n++;
      return n;
    };
    expect(out("soot")).toBeGreaterThan(out("marmalade"));
  });

  it("sends the ones that stay out in the rain under cover, and the ginger tom home", () => {
    for (let m = 0; m < 4 * 24 * 60; m += 3) {
      const t = at(0) + m * 60_000;
      for (const n of catsAt(t, ctxWet)) {
        if (n.id === "marmalade") expect(n.leg).toBe("gone");
        for (const h of [n.from, n.to]) if (h) expect(h.dry, `${n.id} ${h.key}`).toBe(true);
      }
    }
  });

  it("puts the old grey under the canopy of the ferry hall in the rain", () => {
    let seen = 0;
    for (let m = 0; m < 6 * 24 * 60; m += 5) {
      const n = catAt("pewter", at(0) + m * 60_000, ctxWet);
      if (n.leg === "stay") {
        seen++;
        expect(n.from!.key).toMatch(/^canopy-/);
      }
    }
    expect(seen).toBeGreaterThan(20);
  });

  it("holds a pose for a while, not for a frame", () => {
    const h = ctxDry.haunts.marmalade[0];
    let changes = 0;
    let last = poseFor("marmalade", h, at(10));
    for (let s = 1; s <= 600; s++) {
      const p = poseFor("marmalade", h, at(10) + s * 1000);
      if (p !== last) changes++;
      last = p;
    }
    // ten minutes: a pose is held about 45 s, so there are a dozen or so changes, not hundreds
    expect(changes).toBeLessThan(25);
  });

  it("curls up to sleep on a sunny bench in the afternoon, never at night", () => {
    const bench = ctxDry.haunts.marmalade.find((h) => h.key === "park-bench")!;
    expect(bench.naps).toBe(true);
    let curls = 0;
    for (let s = 0; s < 3600; s += 30) if (poseFor("marmalade", bench, at(14) + s * 1000) === "curl") curls++;
    expect(curls).toBeGreaterThan(10);
    for (let s = 0; s < 3600; s += 30) expect(poseFor("marmalade", bench, at(1) + s * 1000)).not.toBe("curl");
  });

  it("starts a walk after the slot begins and gets there before the next one", () => {
    for (const id of CAT_IDS) {
      const def = CATS[id];
      for (let n = 0; n < 200; n++) {
        const d = delayMs(def, n);
        expect(d).toBeGreaterThanOrEqual(0);
        expect(d).toBeLessThanOrEqual(0.25 * def.slotMs);
      }
    }
  });

  it("walks from where it was to where it is going, then stays", () => {
    const cats = made();
    let walks = 0;
    for (const id of CAT_IDS) {
      for (let m = 0; m < 2 * 24 * 60; m++) {
        const n = catAt(id, at(0) + m * 60_000, ctxDry);
        if (n.leg !== "walk") continue;
        walks++;
        expect(n.from, id).toBeTruthy();
        expect(n.to, id).toBeTruthy();
        expect(n.from!.key).not.toBe(n.to!.key);
        expect(n.t).toBeGreaterThanOrEqual(0);
        // it never walks longer than its slot has left
        const r = cats.walkFrom(n.from!.key, n.to!.key)!;
        expect(r, `${id} ${n.from!.key} > ${n.to!.key}`).toBeTruthy();
      }
    }
    expect(walks).toBeGreaterThan(50);
    cats.dispose();
  });

  it("says in a few words where each one is, and says nothing of one that is not about", () => {
    let said = 0;
    for (let m = 0; m < 24 * 60; m += 11) {
      for (const n of catsAt(at(0) + m * 60_000, ctxDry)) {
        const w = whereIs(n);
        if (n.leg === "gone") expect(w).toBeNull();
        else {
          expect(w).toBeTruthy();
          said++;
        }
      }
    }
    expect(said).toBeGreaterThan(30);
  });

  it("hashes into [0, 1)", () => {
    for (let i = 0; i < 2000; i++) {
      const v = hash01("x", i, "y");
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("remembers a slot's draw, and forgets it when the sky is changed by hand", () => {
    const cats = made();
    cats.rainy = wet;
    const first = cats.context.memo.size;
    haunting(CATS.pewter, 5, cats.context);
    expect(cats.context.memo.size).toBeGreaterThan(first);
    cats.rainy = dry;
    expect(cats.context.memo.size).toBe(0);
    cats.dispose();
  });
});

describe("where they sit", () => {
  const world = (h: Haunt) => {
    expect(h.x).toBeGreaterThan(WORLD.west + 2);
    expect(h.x).toBeLessThan(WORLD.east - 2);
    expect(h.z).toBeGreaterThan(WORLD.north + 2);
    expect(h.z).toBeLessThan(120);
  };

  it("is inside the walls and the reach of the camera", () => {
    for (const h of all(ctxDry)) world(h);
  });

  it("is never inside a building, a house, the ferry hall or the lighthouse", () => {
    for (const id of CAT_IDS) for (const h of ctxDry.haunts[id]) expect(blocked(h.x, h.z), `${id}/${h.key}`).toBe(false);
  });

  it("is clear of every tree", () => {
    for (const id of CAT_IDS) for (const h of ctxDry.haunts[id]) expect(nearTree(h.x, h.z), `${id}/${h.key}`).toBe(false);
  });

  it("is not out on the road, nor in a square (a pavement is fine)", () => {
    for (const id of CAT_IDS)
      for (const h of ctxDry.haunts[id]) {
        // the carriageway is the street's half width; the pavement is the two units beyond it
        expect(streets.clearance(h.x, h.z), `${id}/${h.key}`).toBeGreaterThanOrEqual(-1.9);
        expect(streets.inSquare(h.x, h.z), `${id}/${h.key}`).toBe(false);
      }
  });

  it("is off the bus and car lanes", () => {
    const traffic = planTraffic(layout, streets);
    for (const id of CAT_IDS) for (const h of ctxDry.haunts[id]) expect(traffic.nearLane(h.x, h.z, 0.4), `${id}/${h.key}`).toBe(false);
  });

  it("puts the ferry's haunts where the ferry is, and the park's in the park", () => {
    const by = new Map(all(ctxDry).map((h) => [h.key, h]));
    const park = layout.places.find((p) => p.id === "park")!;
    for (const k of ["park-bench", "sandpit", "pond"]) {
      const h = by.get(k)!;
      expect(boxesClash(spot(h.x, h.z, 0.1), footprint(park.x, park.z, park.rot, park.w, park.d), 0), k).toBe(true);
      // and they come in through the one gap in the rail
      expect(h.via.length, k).toBe(2);
    }
    for (const k of ["canopy-0", "canopy-1"]) {
      const h = by.get(k)!;
      expect(h.x).toBeGreaterThan(QUAY.x0);
      expect(h.x).toBeLessThan(QUAY.x1);
      expect(h.z).toBeGreaterThan(HALL.cz + HALL.d / 2);
      expect(h.z).toBeLessThan(QUAY.z1);
      expect(h.dry).toBe(true);
    }
    const mole = by.get("mole")!;
    expect(mole.x).toBeGreaterThan(MOLE.x0);
    expect(mole.x).toBeLessThan(MOLE.x1);
    expect(mole.z).toBeGreaterThan(MOLE.z0);
    expect(mole.z).toBeLessThan(MOLE.z1);
    const door = by.get("wall-door")!;
    expect(door.z).toBeLessThan(WORLD.north + 8);
    expect(Math.abs(door.x - WORLD.doorX)).toBeLessThan(4);
  });

  it("leaves a place out when the town does not have it, without failing", () => {
    const bare: TownLayout = { ...layout, places: layout.places.filter((p) => !["park", "market", "bakery", "beach", "pier", "tacos", "anchor"].includes(p.id)) };
    const h = buildHaunts(bare, { wallDoor: anchors.wallDoor, ferry: null });
    expect(h.marmalade).toEqual([]);
    expect(h.soot.map((x) => x.key)).toEqual(["wall-door"]);
    expect(h.pewter).toEqual([]);
    const ctx = makeCtx(bare, { wallDoor: anchors.wallDoor, ferry: null }, dry);
    for (let m = 0; m < 24 * 60; m += 13) expect(() => catsAt(at(0) + m * 60_000, ctx)).not.toThrow();
  });

  it("puts the ferry's numbers where the ferry is", () => {
    const f = anchors.ferry!;
    expect(f.gateX).toBe(FENCE.gateX);
    expect(f.fenceZ).toBe(FENCE.z);
    expect(f.approachZ).toBeLessThan(FENCE.z);
    expect(f.hallStep.z).toBeGreaterThan(FENCE.z);
    expect(f.hallStep.z).toBeLessThan(HALL.cz - HALL.d / 2);
    for (const b of f.benches) {
      expect(b.x).toBeGreaterThan(QUAY.x0);
      expect(b.x).toBeLessThan(QUAY.x1);
      expect(b.z).toBeGreaterThan(HALL.cz + HALL.d / 2);
    }
    expect(f.westLane).toBeLessThan(HALL.cx - HALL.w / 2);
    expect(f.eastLane).toBeGreaterThan(HALL.cx + HALL.w / 2);
    expect(f.westLane).toBeGreaterThan(FENCE.x0);
    expect(f.eastLane).toBeLessThan(FENCE.x1);
    expect(f.moleStart.x).toBeGreaterThan(MOLE.x0);
    expect(f.moleStart.x).toBeLessThan(MOLE.x1);
  });
});

describe("the ground under a cat", () => {
  const deck = deckSurface(surface);

  it("is the town's own, away from the water", () => {
    for (const [x, z] of [[-20, -20], [0, 0], [30, 40], [-100, 70]] as [number, number][]) expect(deck(x, z)).toBeCloseTo(surface(x, z), 9);
  });

  it("is raised onto the quay and the mole", () => {
    expect(deck(66, 84)).toBeCloseTo(QUAY.top, 6);
    expect(deck(MOLE.x0 + 2.8, 90)).toBeCloseTo(MOLE.top, 6);
  });

  it("steps up at the kerb of the quay as a ramp, not a jump, where a cat comes in", () => {
    // in at the gate, from the town side: the ground is the pavement, and the quay's edge is a short ramp
    let worst = 0;
    let last = deck(FENCE.gateX, QUAY.z0 - 2);
    for (let z = QUAY.z0 - 2; z <= QUAY.z0 + 2; z += 0.02) {
      const y = deck(FENCE.gateX, z);
      worst = Math.max(worst, Math.abs(y - last) / 0.02);
      last = y;
    }
    expect(worst).toBeLessThan(2);
  });
});

/** Every route a cat can take between two of its haunts. */
function everyRoute(cats: Cats) {
  const out: { id: CatId; from: Haunt; to: Haunt; pts: { x: number; z: number }[]; len: number }[] = [];
  for (const id of CAT_IDS)
    for (const a of cats.context.haunts[id])
      for (const b of cats.context.haunts[id]) {
        if (a.key === b.key) continue;
        const r = cats.walkFrom(a.key, b.key);
        if (r) out.push({ id, from: a, to: b, pts: r.pts, len: r.len });
      }
  return out;
}

describe("the ways between haunts", () => {
  const cats = made();
  const routes = everyRoute(cats);

  it("exist, between every two haunts of the same cat", () => {
    const n = CAT_IDS.reduce((s, id) => s + cats.context.haunts[id].length * (cats.context.haunts[id].length - 1), 0);
    expect(routes.length).toBe(n);
    for (const r of routes) {
      expect(r.pts.length, `${r.id} ${r.from.key} > ${r.to.key}`).toBeGreaterThanOrEqual(2);
      for (const p of r.pts) expect(Number.isFinite(p.x) && Number.isFinite(p.z)).toBe(true);
      expect(Number.isFinite(r.len)).toBe(true);
    }
  });

  it("start at the first haunt and end at the second", () => {
    for (const r of routes) {
      const a = r.pts[0];
      const b = r.pts[r.pts.length - 1];
      expect(Math.hypot(a.x - r.from.x, a.z - r.from.z), `${r.from.key}`).toBeLessThan(1e-6);
      expect(Math.hypot(b.x - r.to.x, b.z - r.to.z), `${r.to.key}`).toBeLessThan(1e-6);
    }
  });

  it("go through no wall, no house, no hall and no tree", () => {
    for (const r of routes) {
      for (let i = 1; i < r.pts.length; i++) {
        const a = r.pts[i - 1];
        const b = r.pts[i];
        const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.25));
        for (let k = 0; k <= n; k++) {
          const x = a.x + ((b.x - a.x) * k) / n;
          const z = a.z + ((b.z - a.z) * k) / n;
          expect(blocked(x, z, 0.12), `${r.id} ${r.from.key} > ${r.to.key} at ${x.toFixed(1)},${z.toFixed(1)}`).toBe(false);
          expect(nearTree(x, z, 0.35), `${r.id} ${r.from.key} > ${r.to.key} tree at ${x.toFixed(1)},${z.toFixed(1)}`).toBe(false);
          expect(x).toBeGreaterThan(WORLD.west);
          expect(x).toBeLessThan(WORLD.east);
          expect(z).toBeGreaterThan(WORLD.north);
          expect(z).toBeLessThan(120);
        }
      }
    }
  });

  it("cross the ferry's fence only at the gate, and the park's rail only at its gap", () => {
    const park = layout.places.find((p) => p.id === "park")!;
    // a point in the park's own frame: a along its width, b towards its front
    const local = (x: number, z: number) => {
      const dx = x - park.x;
      const dz = z - park.z;
      return { a: Math.cos(park.rot) * dx - Math.sin(park.rot) * dz, b: Math.sin(park.rot) * dx + Math.cos(park.rot) * dz };
    };
    const hw = park.w / 2;
    const hd = park.d / 2;
    const inside = (x: number, z: number) => {
      const { a, b } = local(x, z);
      return Math.abs(a) < hw - 0.05 && Math.abs(b) < hd - 0.05;
    };
    for (const r of routes) {
      for (let i = 1; i < r.pts.length; i++) {
        const a = r.pts[i - 1];
        const b = r.pts[i];
        const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.1));
        let px = a.x;
        let pz = a.z;
        for (let k = 1; k <= n; k++) {
          const x = a.x + ((b.x - a.x) * k) / n;
          const z = a.z + ((b.z - a.z) * k) / n;
          // the fence: along z = FENCE.z from x0 to x1, one gate
          if ((pz - FENCE.z) * (z - FENCE.z) < 0 && x > FENCE.x0 - 0.2 && x < FENCE.x1 + 0.2) expect(Math.abs(x - FENCE.gateX), `${r.id} ${r.from.key} > ${r.to.key} crosses the fence at ${x.toFixed(1)}`).toBeLessThan(FENCE.gate / 2);
          // the rail: going in or out of the lot
          if (inside(px, pz) !== inside(x, z)) {
            const edge = local((x + px) / 2, (z + pz) / 2);
            expect(edge.b, `${r.id} ${r.from.key} > ${r.to.key} crosses the rail at ${x.toFixed(1)},${z.toFixed(1)}`).toBeGreaterThan(hd - 0.5);
            expect(Math.abs(edge.a), `${r.id} ${r.from.key} > ${r.to.key} crosses the rail off the gap`).toBeLessThan(1.2);
          }
          px = x;
          pz = z;
        }
      }
    }
  });

  it("are short enough to walk in the time a slot allows, with the longest wait", () => {
    for (const r of routes) {
      const def = CATS[r.id];
      const secs = r.len / cats.speedOf(r.id, r.len);
      expect(secs * 1000 + 0.25 * def.slotMs, `${r.id} ${r.from.key} > ${r.to.key}: ${r.len.toFixed(0)} units`).toBeLessThan(def.slotMs);
    }
  });

  it("do not go round a gate they both use: from the canopy to the step is a short way inside", () => {
    const a = cats.walkFrom("canopy-0", "hall-step");
    const b = cats.walkFrom("hall-step", "canopy-0");
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    // never out through the gate and back in: no point past the fence on the town's side
    for (const p of a!.pts) expect(p.z).toBeGreaterThan(FENCE.z);
    expect(a!.len).toBeLessThan(60);
    expect(b!.len).toBeCloseTo(a!.len, 6);
  });

  it("are the same route every time, and speed up on a long one", () => {
    const x = cats.walkFrom("bakery", "pub")!;
    expect(cats.walkFrom("bakery", "pub")).toBe(x);
    expect(cats.speedOf("marmalade", 10)).toBe(CATS.marmalade.speed);
    expect(cats.speedOf("marmalade", 100)).toBeGreaterThan(CATS.marmalade.speed);
    expect(cats.walkFrom("nowhere", "pub")).toBeNull();
  });
});

describe("the model", () => {
  const cats = made();

  it("draws a little, in a few calls", () => {
    expect(cats.triangles).toBeGreaterThan(100);
    expect(cats.triangles).toBeLessThan(5000);
    const meshes = cats.group.children.filter((c) => (c as THREE.InstancedMesh).isInstancedMesh);
    // one mesh per part, not per cat
    expect(meshes.length).toBeLessThanOrEqual(6);
    expect(cats.group.children.length).toBe(meshes.length);
  });

  it("has only finite numbers in every mesh", () => {
    cats.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.geometry) return;
      for (const a of Object.values(m.geometry.attributes)) {
        const arr = a.array;
        let bad = 0;
        for (let i = 0; i < arr.length; i++) if (!Number.isFinite(arr[i])) bad++;
        expect(bad, o.name || o.type).toBe(0);
      }
    });
  });

  it("is a cat's size, not a person's", () => {
    // standing, the cat is about 0.3 units tall before it is scaled up
    expect(CAT_SCALE).toBeGreaterThan(1);
    expect(CAT_SCALE).toBeLessThan(3);
    const body = cats.group.children.find((c) => c.name === "cats:body") as THREE.InstancedMesh;
    body.geometry.computeBoundingBox();
    const bb = body.geometry.boundingBox!;
    expect(bb.max.y - bb.min.y).toBeLessThan(0.3);
    expect(bb.max.z - bb.min.z).toBeLessThan(0.6);
  });

  it("keeps every matrix finite through a whole day of frames, in any weather", () => {
    const c = made();
    const finite = () =>
      c.group.children.forEach((m) => {
        const a = (m as THREE.InstancedMesh).instanceMatrix.array;
        for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) throw new Error(`${m.name}[${i}] = ${a[i]}`);
      });
    for (const rain of [false, true]) {
      c.rainy = rain ? wet : dry;
      let sec = 0;
      for (let m = 0; m < 24 * 60; m += 3) {
        const now = at(0) + m * 60_000;
        // a few seconds of frames at each moment, then a jump (as the page's clock does when it re-syncs)
        for (let f = 0; f < 40; f++) {
          sec += 0.05;
          c.step(0.05, sec, now + f * 50);
        }
        finite();
      }
    }
    c.dispose();
  });

  it("copes with a frame that is far too long, a frame of nothing and a clock that goes back", () => {
    const c = made();
    const t = at(15);
    expect(() => {
      c.step(0, 0, t);
      c.step(0.1, 0.1, t);
      c.step(5, 5, t + 5000);
      c.step(0.016, 5.016, t - 3_600_000);
      c.step(0.016, 5.032, t + 7 * DAY);
    }).not.toThrow();
    c.dispose();
  });

  it("disposes without throwing, twice, and ignores a frame after", () => {
    const c = made();
    c.step(0.05, 1, at(15));
    expect(() => c.dispose()).not.toThrow();
    expect(() => c.dispose()).not.toThrow();
    expect(() => c.step(0.05, 2, at(15))).not.toThrow();
  });
});

/** a time when this cat is settled at a haunt, and the haunt */
function settled(id: CatId, ctx: CatCtx, from = 0): { t: number; h: Haunt } {
  for (let m = from; m < 6 * 24 * 60; m += 1) {
    const t = at(0) + m * 60_000;
    const n = catAt(id, t, ctx);
    // a minute clear of a change, so it has finished walking and fading in
    if (n.leg === "stay" && catAt(id, t - 90_000, ctx).leg === "stay" && catAt(id, t + 90_000, ctx).leg === "stay") return { t, h: n.from! };
  }
  throw new Error(`${id} never settles`);
}

function run(c: Cats, t: number, frames = 60, dt = 0.05) {
  let sec = 100;
  for (let f = 0; f < frames; f++) {
    sec += dt;
    c.step(dt, sec, t + f * dt * 1000);
  }
}

describe("seen in the scene", () => {
  it("fades in, sits where its haunt is, and is found by a ray", () => {
    for (const id of CAT_IDS) {
      const c = made();
      c.rainy = dry;
      const { t, h } = settled(id, c.context);
      expect(c.visible(id)).toBe(false);
      run(c, t, 60);
      expect(c.visible(id), id).toBe(true);
      const p = new THREE.Vector3();
      expect(c.position(id, p)).toBe(true);
      expect(Math.hypot(p.x - h.x, p.z - h.z), `${id} at ${h.key}`).toBeLessThan(0.3);
      // and it stands on what it sits on
      const ground = c.ground(id);
      expect(p.y - ground).toBeCloseTo(h.lift, 1);
      // a ray from above the town, down on it
      const ray = new THREE.Ray(new THREE.Vector3(p.x + 8, p.y + 30, p.z + 20), new THREE.Vector3(-8, -30, -20).normalize());
      const hit = c.pick(ray, 0.05);
      expect(hit?.id, id).toBe(id);
      expect(hit!.t).toBeGreaterThan(20);
      // and a ray that goes past it does not
      const miss = new THREE.Ray(new THREE.Vector3(p.x + 8, p.y + 30, p.z + 20), new THREE.Vector3(-8, -30, -20 + 15).normalize());
      expect(c.pick(miss, 0)?.id).not.toBe(id);
      const head = new THREE.Vector3();
      expect(c.head(id, head)).toBe(true);
      expect(head.y).toBeGreaterThan(p.y);
      expect(c.focus(id)).toEqual({ x: p.x, z: p.z });
      c.dispose();
    }
  });

  it("is not there, nor findable, while it is out of sight", () => {
    const c = made();
    c.rainy = dry;
    // 03:00, the tom is in
    run(c, at(3), 20);
    expect(c.visible("marmalade")).toBe(false);
    expect(c.position("marmalade", new THREE.Vector3())).toBe(false);
    expect(c.head("marmalade", new THREE.Vector3())).toBe(false);
    expect(c.focus("marmalade")).toBeNull();
    const down = new THREE.Ray(new THREE.Vector3(0, 50, 0), new THREE.Vector3(0, -1, 0));
    expect(c.pick(down, 5)?.id).not.toBe("marmalade");
    c.dispose();
  });

  it("lists the three with where each is, for the sidebar", () => {
    const c = made();
    c.rainy = dry;
    const { t } = settled("soot", c.context);
    const list = c.list(t);
    expect(list.map((x) => x.id)).toEqual(CAT_IDS);
    expect(list.find((x) => x.id === "soot")!.where).toBeTruthy();
    for (const x of list) {
      expect(x.name).toBe(CATS[x.id].name);
      expect(x.blurb).toBe(CATS[x.id].blurb);
      expect(x.where === null || typeof x.where === "string").toBe(true);
    }
    c.dispose();
  });

  it("can be held at a haunt for a look, and let go", () => {
    const c = made();
    c.rainy = dry;
    c.hold("pewter", "mole", "loaf");
    run(c, at(3), 60);
    expect(c.visible("pewter")).toBe(true);
    const p = new THREE.Vector3();
    c.position("pewter", p);
    const mole = c.context.haunts.pewter.find((h) => h.key === "mole")!;
    expect(Math.hypot(p.x - mole.x, p.z - mole.z)).toBeLessThan(0.3);
    // up on the mole, not down in the sea
    expect(p.y).toBeCloseTo(MOLE.top, 1);
    c.hold("pewter", null);
    run(c, at(3), 120);
    expect(c.visible("pewter")).toBe(false);
    c.hold("pewter", "no-such-place");
    run(c, at(3), 120);
    expect(c.visible("pewter")).toBe(false);
    c.dispose();
  });

  it("walks along its route and keeps to the ground while it does", () => {
    const c = made();
    c.rainy = dry;
    // find a walk, and watch the first stretch of it
    let found: { t: number; id: CatId } | null = null;
    for (let m = 0; m < 3 * 24 * 60 && !found; m++) for (const id of CAT_IDS) if (!found && catAt(id, at(0) + m * 60_000, c.context).leg === "walk" && catAt(id, at(0) + m * 60_000, c.context).t > 5) found = { t: at(0) + m * 60_000, id };
    expect(found).toBeTruthy();
    const { t, id } = found!;
    let last: THREE.Vector3 | null = null;
    let travelled = 0;
    const p = new THREE.Vector3();
    let sec = 0;
    for (let f = 0; f < 200; f++) {
      sec += 0.05;
      c.step(0.05, sec, t + f * 50);
      if (f > 40 && c.position(id, p)) {
        if (last) {
          const d = Math.hypot(p.x - last.x, p.z - last.z);
          // never faster than a trot, never a jump
          expect(d).toBeLessThan(0.6);
          travelled += d;
        }
        last = p.clone();
      }
    }
    expect(travelled).toBeGreaterThan(1);
    c.dispose();
  });

  it("stays where it is for someone who asked for less motion, and shows no walking", () => {
    const c = new Cats(layout, surface, router, true);
    c.rainy = dry;
    const { t, h } = settled("marmalade", c.context);
    c.step(0.016, 1, t);
    expect(c.visible("marmalade")).toBe(true);
    const p = new THREE.Vector3();
    c.position("marmalade", p);
    expect(Math.hypot(p.x - h.x, p.z - h.z)).toBeLessThan(0.05);
    // a walk in progress is drawn where it ends
    let walk: { t: number; to: Haunt } | null = null;
    for (let m = 0; m < 3 * 24 * 60 && !walk; m++) {
      const n = catAt("marmalade", at(0) + m * 60_000, c.context);
      if (n.leg === "walk" && n.t > 5) walk = { t: at(0) + m * 60_000, to: n.to! };
    }
    expect(walk).toBeTruthy();
    c.step(0.016, 2, walk!.t);
    c.position("marmalade", p);
    expect(Math.hypot(p.x - walk!.to.x, p.z - walk!.to.z)).toBeLessThan(0.05);
    c.dispose();
  });
});

describe("nothing here says what the town is", () => {
  const words = /\b(ai|a\.i\.|bot|bots|program|simulation|simulated|model|prompt|server|code|machine|algorithm|api|bucket|snapshot|budget|journal|fingerprint|haiku|claude|anthropic|sonnet|opus|llm|npc|dead[- ]?(world|internet))\b/i;

  it("in anything a visitor can read about the strays", () => {
    for (const id of CAT_IDS) {
      expect(CATS[id].name).not.toMatch(words);
      expect(CATS[id].blurb).not.toMatch(words);
    }
    for (const h of all(ctxDry)) expect(h.label, h.key).not.toMatch(words);
    for (const m of [0, 100, 400, 800]) for (const n of catsAt(at(12) + m * 60_000, ctxDry)) expect(whereIs(n) ?? "").not.toMatch(words);
  });

  it("and the residents never hear of them", () => {
    // the strays are the browser's alone: no prompt, no memory and no part of the server so much as names them
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(f) && /townCats|town\/cats|marmalade|pewter/i.test(readFileSync(p, "utf8"))) found.push(p);
      }
    };
    walk(join(process.cwd(), "src/server"));
    walk(join(process.cwd(), "src/app/api"));
    expect(found).toEqual([]);
  });

  it("and the town's data does not carry them", async () => {
    const src = readFileSync(join(process.cwd(), "src/lib/town.ts"), "utf8");
    expect(src).not.toMatch(/townCats|marmalade|pewter/i);
  });
});

describe("a placed point", () => {
  it("is turned into world coordinates the way a place's own frame says", () => {
    const p = { x: 10, z: 20, rot: 0 };
    expect(placeLocal(p, 0, 3)).toEqual({ x: 10, z: 23 });
    expect(placeLocal(p, 2, 0)).toEqual({ x: 12, z: 20 });
    const q = placeLocal({ x: 0, z: 0, rot: Math.PI / 2 }, 0, 1);
    expect(q.x).toBeCloseTo(1, 9);
    expect(q.z).toBeCloseTo(0, 9);
  });
});
