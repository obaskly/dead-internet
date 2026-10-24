import type { BodyLook } from "@/lib/town";
import { seeded } from "./layout";

const SKIN = ["#f1d3bd", "#e4b896", "#c99470", "#a8754f", "#8a5a3b", "#5f3d29"];
const HAIR = ["#1d1714", "#3b2618", "#6a4126", "#a0672f", "#d9b06a", "#7a1f1a", "#2a2a33"];
const GREY = ["#bdbab5", "#dedad3", "#8f8b86"];
const TOPS = ["#3dffa0", "#5ad7ff", "#ffb020", "#c792ff", "#ff7a90", "#e8e2d6", "#2f3b52", "#7d4a35", "#4f8a4f", "#d8b25c", "#a33b4a", "#1f2a33"];
const BOTTOMS = ["#22262e", "#2f3b52", "#5b4a3a", "#3a4a3a", "#6b6f78", "#1a1a1f"];

/** How someone looks in the town: from their avatar seed and age only, the same every visit. */
export function bodyLook(seed: string, age: number): BodyLook {
  const r = seeded(`body:${seed}`);
  const old = age >= 62;
  const hair = old && r() < 0.75 ? GREY[Math.floor(r() * GREY.length)] : HAIR[Math.floor(r() * HAIR.length)];
  const hairStyle = (old && r() < 0.25 ? 3 : Math.floor(r() * 3)) as BodyLook["hairStyle"];
  return {
    skin: SKIN[Math.floor(r() * SKIN.length)],
    hair,
    hairStyle,
    top: TOPS[Math.floor(r() * TOPS.length)],
    bottom: BOTTOMS[Math.floor(r() * BOTTOMS.length)],
    height: Math.round((0.9 + r() * 0.22 - (age < 17 ? 0.06 : 0)) * 100) / 100,
    build: Math.round((0.85 + r() * 0.3) * 100) / 100,
    pace: Math.round((age >= 70 ? 0.6 : age >= 55 ? 0.8 : 1) * (0.9 + r() * 0.2) * 100) / 100,
  };
}
