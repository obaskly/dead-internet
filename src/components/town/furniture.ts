import { PAVEMENT, WORLD, type TownLayout } from "@/lib/town";
import type { Batch } from "./batch";
import { rng } from "./batch";
import { IRON, TIMBER, bench } from "./facade";
import { along, polylineLength, type StreetIndex } from "./roads";
import type { Surface } from "./ground";

/**
 * The small things that stand on a pavement: fire hydrants, litter bins, post boxes, and a pair of benches that face the bricked-up door.
 * Everything goes into the one merged mesh that already holds the lamp posts, so none of it costs a draw call.
 */

const HYDRANT = "#b3382c";
const BIN_GREEN = "#4f6b58";
const BIN_GREY = "#59626b";
const POST_BLUE = "#2f5a8f";

export function hydrant(b: Batch, x: number, y: number, z: number) {
  b.cyl(x, y, z, 0.2, 0.17, 0.62, 8, HYDRANT);
  b.cyl(x, y + 0.62, z, 0.2, 0.14, 0.1, 8, HYDRANT);
  b.ball(x, y + 0.78, z, 0.14, 0.12, 0.14, HYDRANT);
  b.box(x, y + 0.36, z, 0.56, 0.12, 0.12, HYDRANT);
  b.box(x, y + 0.36, z, 0.12, 0.12, 0.56, "#9a2f26");
}

export function litterBin(b: Batch, x: number, y: number, z: number, col: string) {
  b.cyl(x, y, z, 0.3, 0.34, 0.86, 8, col);
  b.cyl(x, y + 0.86, z, 0.37, 0.37, 0.07, 8, IRON);
  b.cyl(x, y + 0.93, z, 0.12, 0.12, 0.06, 6, IRON);
}

/** A post box: a stubby pillar with a rounded top and a slot, facing the way it is turned. */
export function postBox(b: Batch, x: number, y: number, z: number, rot: number) {
  b.frame(x, y, z, rot, () => {
    b.box(0, 0, 0, 0.62, 1.0, 0.5, POST_BLUE);
    b.ball(0, 1.0, 0, 0.31, 0.18, 0.25, POST_BLUE);
    b.box(0, 0.62, 0.255, 0.34, 0.07, 0.03, IRON);
    b.box(0, 0.06, 0, 0.7, 0.08, 0.56, IRON);
  });
}

export interface Furniture {
  /** where everything went, for the tests */
  spots: { kind: "hydrant" | "bin" | "postBox" | "bench"; x: number; z: number }[];
}

/** Scatter the pavement furniture along the streets, away from junctions, squares, lamp posts and the beach. */
export function placeFurniture(layout: TownLayout, streets: StreetIndex, surface: Surface, b: Batch, poles: [number, number][]): Furniture {
  const r = rng("furniture");
  const out: Furniture = { spots: [] };
  const taken: [number, number][] = [];
  const free = (x: number, z: number, gap: number) => {
    for (const [px, pz] of poles) if (Math.hypot(px - x, pz - z) < gap) return false;
    for (const [px, pz] of taken) if (Math.hypot(px - x, pz - z) < gap) return false;
    return true;
  };

  for (const st of layout.streets) {
    if (st.kind === "path" || st.kind === "lane" || polylineLength(st.pts) < 40) continue;
    const off = st.width / 2 + PAVEMENT * 0.5;
    for (const p of along(st.pts, 34, 11 + r() * 12)) {
      if (p.z > 56 || streets.clearance(p.x, p.z, st.id) < 5.5 || streets.inSquare(p.x, p.z, 4)) continue;
      const side = r() < 0.5 ? 1 : -1;
      const x = p.x + p.nx * off * side;
      const z = p.z + p.nz * off * side;
      if (!free(x, z, 3.4)) continue;
      const y = surface(x, z);
      const k = r();
      if (k < 0.34) {
        hydrant(b, x, y, z);
        out.spots.push({ kind: "hydrant", x, z });
      } else if (k < 0.8) {
        litterBin(b, x, y, z, r() < 0.5 ? BIN_GREEN : BIN_GREY);
        out.spots.push({ kind: "bin", x, z });
      } else {
        // turned to face the street
        postBox(b, x, y, z, Math.atan2(-p.nx * side, -p.nz * side));
        out.spots.push({ kind: "postBox", x, z });
      }
      taken.push([x, z]);
    }
  }

  // two benches either side of the avenue's end, facing the door that was bricked up, and a bin between them
  const bz = WORLD.north + 5.4;
  for (const dx of [-3.4, 3.4]) {
    const x = WORLD.doorX + dx;
    b.frame(0, surface(x, bz) + 0.05, 0, 0, () => bench(b, x, bz, Math.PI, dx < 0 ? TIMBER : "#5a6a4a"));
    taken.push([x, bz]);
    out.spots.push({ kind: "bench", x, z: bz });
  }
  litterBin(b, WORLD.doorX + 6.6, surface(WORLD.doorX + 6.6, bz), bz, BIN_GREEN);
  out.spots.push({ kind: "bin", x: WORLD.doorX + 6.6, z: bz });
  return out;
}
