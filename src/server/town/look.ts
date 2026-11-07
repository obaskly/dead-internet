import type { BodyGender, BodyLook, HairStyle, LifeStage } from "@/lib/town";
import { seeded } from "./layout";

const SKIN = ["#f1d3bd", "#e4b896", "#c99470", "#a8754f", "#8a5a3b", "#5f3d29"];
const HAIR = ["#1d1714", "#3b2618", "#6a4126", "#a0672f", "#d9b06a", "#7a1f1a", "#2a2a33"];
const BLOND = ["#d9b06a", "#e6c98a", "#c99a52"];
const GREY = ["#bdbab5", "#dedad3", "#8f8b86"];
const TOPS = ["#3dffa0", "#5ad7ff", "#ffb020", "#c792ff", "#ff7a90", "#e8e2d6", "#2f3b52", "#7d4a35", "#4f8a4f", "#d8b25c", "#a33b4a", "#1f2a33"];
const WARM_TOPS = ["#ff7a90", "#c792ff", "#ffb020", "#e8e2d6", "#a33b4a", "#5ad7ff", "#3dffa0", "#d8b25c", "#e58bb4", "#8fb8e8"];
const DRESSES = ["#a33b4a", "#2f3b52", "#c792ff", "#4f8a4f", "#d8b25c", "#e58bb4", "#1f2a33", "#5ad7ff", "#7d4a35"];
const BOTTOMS = ["#22262e", "#2f3b52", "#5b4a3a", "#3a4a3a", "#6b6f78", "#1a1a1f"];
const KID_TOPS = ["#ffd54a", "#ff8a65", "#4fc3f7", "#81c784", "#ba68c8", "#f06292", "#fff176", "#64b5f6"];
const COATS = ["#3b3f48", "#6b4f3a", "#2f3b52", "#4a4a40", "#7a2f3a"];

/** Hairstyles each presentation tends to wear. */
const F_STYLES: HairStyle[] = [1, 1, 2, 4, 4, 5, 5, 6, 0];
const M_STYLES: HairStyle[] = [0, 0, 0, 7, 7, 3, 6];
const N_STYLES: HairStyle[] = [0, 1, 2, 4, 5, 6, 7];

/** pronouns -> how a body is built and dressed. "they/them" (or nothing) goes either way, by seed. */
export function genderOf(pronouns: string | undefined | null): BodyGender {
  const p = (pronouns ?? "").toLowerCase();
  const she = /\bshe\b/.test(p);
  const he = /\bhe\b/.test(p);
  if (she && !he) return "f";
  if (he && !she) return "m";
  return "n";
}

export function stageOf(ageYears: number): LifeStage {
  return ageYears < 2 ? "baby" : ageYears < 13 ? "child" : ageYears < 18 ? "teen" : ageYears >= 65 ? "elder" : "adult";
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length) % xs.length];

/** How someone looks in the town: from their avatar seed, age and pronouns only, the same every visit. */
export function bodyLook(seed: string, age: number, pronouns?: string | null): BodyLook {
  const r = seeded(`body:${seed}`);
  const gender = genderOf(pronouns);
  // a non-binary resident is drawn the way their seed says (a silhouette, not a claim)
  const shape: "f" | "m" = gender === "n" ? (r() < 0.5 ? "f" : "m") : gender;
  const stage = stageOf(age);
  const old = age >= 62;
  const skin = pick(r, SKIN);
  const styles = gender === "f" ? F_STYLES : gender === "m" ? M_STYLES : N_STYLES;
  let hairStyle = pick(r, styles);
  let hair = old && r() < 0.75 ? pick(r, GREY) : r() < 0.12 ? pick(r, BLOND) : pick(r, HAIR);
  // some older men are bald or crop it; older women keep it up
  if (old && shape === "m" && r() < 0.4) hairStyle = 3;
  if (old && shape === "f" && (hairStyle === 4 || hairStyle === 6)) hairStyle = 2;
  if (stage === "teen" && hairStyle === 3) hairStyle = 0;
  const outfitRoll = r();
  let outfit: BodyLook["outfit"] = 0;
  if (shape === "f" && outfitRoll < 0.38) outfit = 1;
  else if (old && outfitRoll > 0.8) outfit = 2;
  const top = outfit === 1 ? pick(r, DRESSES) : outfit === 2 ? pick(r, COATS) : shape === "f" ? pick(r, WARM_TOPS) : pick(r, TOPS);
  const bottom = pick(r, BOTTOMS);
  const beard = shape === "m" && stage !== "teen" && r() < (old ? 0.4 : 0.3);
  const glasses = r() < (old ? 0.5 : 0.18);
  const cap = (shape === "m" && old && r() < 0.35) || (shape === "m" && r() < 0.07);
  // shoulders and hips: women a little narrower and shorter, men a little broader
  const heightBase = shape === "f" ? 0.9 : 1.0;
  const buildBase = shape === "f" ? 0.82 : 0.98;
  return {
    skin,
    hair,
    hairStyle,
    top,
    bottom,
    gender,
    stage,
    outfit,
    beard,
    glasses,
    cap,
    headScale: stage === "teen" ? 1.04 : 1,
    height: round2((heightBase + r() * 0.18 - (stage === "teen" ? 0.07 : 0) - (age >= 75 ? 0.04 : 0))),
    build: round2(buildBase + r() * 0.26),
    pace: round2((age >= 70 ? 0.6 : age >= 55 ? 0.8 : 1) * (0.9 + r() * 0.2)),
  };
}

/** A child or baby: small, big-headed, bright clothes. `ageYears` may be a fraction. */
export function childLook(seed: string, ageYears: number, gender: BodyGender, parentSkin?: string, parentHair?: string): BodyLook {
  const r = seeded(`kid:${seed}`);
  const stage = stageOf(ageYears);
  const shape: "f" | "m" = gender === "n" ? (r() < 0.5 ? "f" : "m") : gender;
  const baby = stage === "baby";
  const grow = Math.min(1, ageYears / 17);
  const hairStyle: HairStyle = baby ? (r() < 0.5 ? 3 : 0) : shape === "f" ? pick(r, [1, 4, 4, 5, 6, 2] as HairStyle[]) : pick(r, [0, 0, 7, 6] as HairStyle[]);
  return {
    skin: parentSkin ?? pick(r, SKIN),
    hair: parentHair && r() < 0.6 ? parentHair : pick(r, HAIR),
    hairStyle,
    top: pick(r, KID_TOPS),
    bottom: pick(r, ["#3a4a6a", "#5b4a3a", "#2f3b52", "#6b6f78"]),
    gender,
    stage,
    outfit: shape === "f" && !baby && r() < 0.5 ? 1 : ageYears < 13 && r() < 0.3 ? 3 : 0,
    beard: false,
    glasses: !baby && r() < 0.08,
    cap: false,
    headScale: baby ? 1.55 : stage === "child" ? round2(1.4 - 0.2 * Math.min(1, (ageYears - 2) / 11)) : 1.08,
    height: baby ? 0.3 : round2(0.38 + 0.52 * grow),
    build: baby ? 0.5 : round2(0.5 + 0.4 * grow),
    pace: round2(baby ? 0.6 : 0.9 + r() * 0.3),
  };
}
