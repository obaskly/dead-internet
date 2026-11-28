import * as THREE from "three";
import { WORLD } from "@/lib/town";
import { BUMP_MAP, bumpTexture, sandGLSL } from "./beach";

/** Waves that reach the beach: the distance between crests (metres), the time between them (seconds), the most a crest lifts the water, and how far above the water's edge the sand is still dark. */
const WAVE_LEN = 11;
const WAVE_PERIOD = 9;
const RUNUP = 0.34;
const WET = 0.1;

/**
 * Materials. Almost everything is a MeshStandardMaterial that has been patched with a few lines of shader, so it keeps the scene's lighting,
 * shadows and fog but can add what a plain material can't: noise on the grass, slab lines on the pavement, windows that glow at night,
 * trees that sway. The values the patches share (time, how dark it is) live in `U` and are updated once per frame.
 */

export const U = {
  time: { value: 0 },
  /** 0 by day, 1 at night */
  night: { value: 0 },
  /** how much the lamps and lit windows are wanted: night, and a little of it under a dark wet sky (see `lampLevel`) */
  lamp: { value: 0 },
  /** wind strength, 0..1 */
  wind: { value: 0.4 },
  /** how grey and dull the light is under cloud, rain and mist, 0..1 */
  gloom: { value: 0 },
  /** how wet the ground is, 0..1: soaked in rain, drying for an hour after (see `wetnessFor`) */
  wet: { value: 0 },
  /** how hard it is raining right now, 0..1 */
  rain: { value: 0 },
  /** white frost on the grass, the roofs and the parked cars on a cold clear morning, 0..1 (see `frostFor`) */
  frost: { value: 0 },
  sunDir: { value: new THREE.Vector3(0.4, 0.8, 0.3) },
  sunCol: { value: new THREE.Color("#fff1d6") },
  horizon: { value: new THREE.Color("#9cc7de") },
  zenith: { value: new THREE.Color("#5f9cc4") },
};

export const GLSL_NOISE = /* glsl */ `
float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p){
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 11.7; a *= 0.5; }
  return s;
}
`;

interface Patch {
  key: string;
  uniforms?: Record<string, THREE.IUniform>;
  /** declarations at the top of the vertex shader */
  vertexHead?: string;
  /** after the vertex has been placed (`transformed` is the local position) */
  vertex?: string;
  fragHead?: string;
  /** after the base colour has been read (`diffuseColor`) */
  fragColor?: string;
  /** after the roughness has been read (`roughnessFactor` is yours to change) */
  fragRough?: string;
  /** after the emissive colour has been read (`totalEmissiveRadiance`) */
  fragEmissive?: string;
  /** at the very end, `gl_FragColor` is set */
  fragEnd?: string;
  /** replaces the fog (inside `#ifdef USE_FOG`; `fogFactor` is yours to set) */
  fragFog?: string;
}

export function patch<M extends THREE.Material>(m: M, p: Patch): M {
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, p.uniforms ?? {});
    let v = shader.vertexShader;
    let f = shader.fragmentShader;
    if (p.vertexHead) v = v.replace("#include <common>", `#include <common>\n${p.vertexHead}`);
    if (p.vertex) v = v.replace("#include <begin_vertex>", `#include <begin_vertex>\n${p.vertex}`);
    if (p.fragHead) f = f.replace("#include <common>", `#include <common>\n${p.fragHead}`);
    if (p.fragColor) f = f.replace("#include <color_fragment>", `#include <color_fragment>\n${p.fragColor}`);
    if (p.fragRough) f = f.replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>\n${p.fragRough}`);
    if (p.fragEmissive) f = f.replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n${p.fragEmissive}`);
    if (p.fragEnd) f = f.replace("#include <dithering_fragment>", `${p.fragEnd}\n#include <dithering_fragment>`);
    if (p.fragFog) f = f.replace("#include <fog_fragment>", p.fragFog);
    shader.vertexShader = v;
    shader.fragmentShader = f;
  };
  m.customProgramCacheKey = () => p.key;
  return m;
}

const lin = (hex: string) => new THREE.Color(hex);

/** Everything built from a Batch: vertex colours, flat shading. */
export function solid(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.92, metalness: 0 });
}

/**
 * `solid()` for street furniture that stands still (parked cars, benches, bollards): white with frost on top on a cold clear morning, and the
 * cars' glass misted over with it too.
 */
export function frostedSolid(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.92, metalness: 0 });
  return patch(m, {
    key: "town-frosted-solid",
    uniforms: FROST_UNIFORMS,
    ...WPOS_V,
    fragHead: `varying vec3 vWPos;\n${GLSL_NOISE}\n${FROST_HEAD}`,
    fragColor: `
      if (uFrost > 0.0) {
        vec3 fn = normalize(cross(dFdx(vWPos), dFdy(vWPos)));
        float up = smoothstep(0.45, 0.85, abs(fn.y));
        // the side glass of a car (dark and bluish, at window height) frosts over as well
        float glass = (1.0 - up) * step(0.85, vWPos.y) * step(vWPos.y, 1.5) * step(0.015, diffuseColor.b - diffuseColor.r) * step(max(diffuseColor.r, diffuseColor.g), 0.06);
        diffuseColor.rgb = frosted(diffuseColor.rgb, vWPos.xz * 3.0 + vWPos.y, up + glass * 0.75);
      }
    `,
  });
}

/**
 * The same as `solid()` for the things that stand still (houses, shops): the colour drifts from wall to wall, the foot of a wall is dirty, rain leaves
 * long streaks, the tops of roofs go green with moss, and everything darkens and shines a little when wet. Moving things keep `solid()`, because
 * this reads the world position and would swim over them.
 */
export function weathered(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.92, metalness: 0 });
  return patch(m, {
    key: "town-weathered",
    uniforms: { ...WET_UNIFORMS, ...FROST_UNIFORMS },
    vertexHead: "varying vec3 vWPos;",
    vertex: "vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;",
    fragHead: `varying vec3 vWPos;\n${GLSL_NOISE}\n${WET_HEAD}\n${FROST_HEAD}`,
    fragColor: `
      vec3 wp = vWPos;
      // the colour drifts a little from one building to the next, and across a wall
      diffuseColor.rgb *= 0.9 + 0.2 * fbm(wp.xz * 0.45 + wp.y * 0.25);
      // dirt at the foot of a wall, splashed up from the street
      float foot = 1.0 - smoothstep(0.0, 1.5, wp.y);
      diffuseColor.rgb *= 1.0 - 0.3 * foot * (0.55 + 0.45 * vnoise(wp.xz * 3.0 + wp.y * 1.7));
      // long pale and dark streaks where rain has run down
      float st = vnoise(vec2((wp.x + wp.z) * 5.0, wp.y * 0.3));
      diffuseColor.rgb *= 1.0 - 0.14 * smoothstep(0.62, 0.9, st) * smoothstep(0.4, 2.5, wp.y);
      // moss on the tops of roofs
      vec3 fn = normalize(cross(dFdx(wp), dFdy(wp)));
      float top = smoothstep(0.55, 0.9, abs(fn.y)) * step(2.5, wp.y);
      float moss = smoothstep(0.55, 0.78, fbm(wp.xz * 1.3 + 4.0)) * top;
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.13, 0.2, 0.08) * (0.7 + 0.6 * vnoise(wp.xz * 6.0)), moss * 0.5);
      // frost on the roofs and the tops of walls (what faces the sky), not on the walls themselves
      diffuseColor.rgb = frosted(diffuseColor.rgb, wp.xz * 2.0, smoothstep(0.45, 0.85, abs(fn.y)) * step(1.0, wp.y));
      ${wetColor("wp.xz", "0.0", "0.7", "0.0")}
    `,
    fragRough: WET_ROUGH,
  });
}

/** A world-position varying for the ground materials. */
const WPOS_V = { vertexHead: "varying vec3 vWPos;", vertex: "vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;" };


/**
 * What rain does to a surface. The shared uniforms are assigned by identity (never merged or cloned: the weather moves them every frame).
 * A surface calls `wetColor(...)` in its colour stage (that darkens it and works out the puddles), then `WET_ROUGH` and `WET_GLOSS` in the
 * roughness and emissive stages (wet stone is smooth, and a puddle is a mirror: it shows the sky, a warm tint under the lamps, and
 * rings while it is raining). The puddle threshold moves with `uWet`, so puddles shrink as the ground dries instead of popping off.
 */
const WET_UNIFORMS = { uWet: U.wet, uRain: U.rain, uLamp: U.lamp, uTime: U.time, uHor: U.horizon, uZen: U.zenith };

const WET_HEAD = /* glsl */ `
uniform float uWet; uniform float uRain; uniform float uLamp; uniform float uTime; uniform vec3 uHor; uniform vec3 uZen;
float gPud = 0.0; float gRip = 0.0; float gWetK = 0.0;
float puddleField(vec2 gp, float low) {
  float f = fbm(gp * 0.5 + 3.1) * 0.85 + vnoise(gp * 2.3) * 0.15 + low * 0.2;
  float thr = 0.8 - 0.14 * smoothstep(0.1, 0.9, uWet);
  return smoothstep(thr, thr + 0.05, f) * smoothstep(0.15, 0.5, uWet);
}
float rippleRings(vec2 gp) {
  float r = 0.0;
  for (int i = 0; i < 2; i++) {
    vec2 q = gp * (2.2 + float(i) * 1.3);
    vec2 id = floor(q);
    vec2 f = fract(q) - 0.5;
    float h = h21(id + float(i) * 17.0);
    float ph = fract(uTime * 0.9 + h);
    vec2 jit = (vec2(h21(id + 3.1), h21(id + 7.7)) - 0.5) * 0.4;
    float d = length(f - jit);
    r += smoothstep(0.05, 0.0, abs(d - ph * 0.45)) * (1.0 - ph) * step(0.4, h21(id + 11.0));
  }
  return r;
}
`;

/**
 * Hoar frost: a pale, slightly blue rime that settles in patches (thicker in the open, thinner where something shelters the ground), on
 * whatever faces the sky. `k` is how much of it a surface takes (a lawn all of it, a path some). Needs GLSL_NOISE before it.
 */
const FROST_HEAD = /* glsl */ `
uniform float uFrost;
vec3 frosted(vec3 c, vec2 gp, float k) {
  if (uFrost <= 0.0) return c;
  float patchy = 0.55 + 0.6 * vnoise(gp * 0.9 + 13.0) - 0.25 * fbm(gp * 0.12 + 2.0);
  float f = clamp(uFrost * k * patchy * 1.25, 0.0, 1.0);
  vec3 rime = vec3(0.66, 0.71, 0.77) * (0.9 + 0.14 * h21(floor(gp * 37.0)));
  return mix(c, rime, f * 0.88);
}
`;
const FROST_UNIFORMS = { uFrost: U.frost };

/** The colour stage of a wet surface. `soak` is how much of the wetness it takes up (0..1), `pud` how many puddles it may hold (0..1), `low` (0..1) where water gathers. */
function wetColor(gp: string, low: string, soak: string, pud: string): string {
  return `
    gWetK = uWet * ${soak};
    gPud = ${pud} > 0.001 ? puddleField(${gp}, ${low}) * ${pud} : 0.0;
    gRip = (gPud > 0.02 && uRain > 0.02) ? rippleRings(${gp}) * uRain : 0.0;
    diffuseColor.rgb *= 1.0 - 0.38 * gWetK;
    diffuseColor.rgb *= 1.0 - 0.62 * gPud;
  `;
}

const WET_ROUGH = "roughnessFactor = mix(roughnessFactor, 0.36, gWetK * 0.8); roughnessFactor = mix(roughnessFactor, 0.04, gPud);";

const WET_GLOSS = /* glsl */ `
  {
    float fr = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 3.0);
    vec3 sky = mix(uHor, uZen, 0.35);
    sky = mix(vec3(dot(sky, vec3(0.33))), sky, 0.45) * vec3(0.8, 0.94, 1.14);
    // the lamps only colour the water once it is really dark: on a gloomy afternoon the lamps are half up and a warm tint read as spilt sand
    float dark = smoothstep(0.7, 1.0, uLamp);
    totalEmissiveRadiance += sky * (0.015 + 0.22 * fr) * gPud * (1.0 - 0.5 * dark);
    totalEmissiveRadiance += vec3(1.0, 0.72, 0.45) * dark * gPud * 0.05;
    totalEmissiveRadiance += vec3(0.55, 0.62, 0.7) * gRip * 0.35;
  }
`;

/** How far into autumn the leaves are, 0..1. Set once by the props builder; the lawns and the leaf litter under the trees read it. */
export const LEAVES = { autumn: { value: 0 } };

/** The look of mown and unmown grass. `stripe` is how strong the mowing bands are, `trails` how visible the worn desire paths are. */
const LAWN_HEAD = /* glsl */ `
uniform float uAutumn;
vec3 lawnLook(vec3 gc, vec2 gp, float viewDist, float stripe, float trails) {
  gc *= 0.86 + 0.28 * fbm(gp * 0.55 + 9.1);
  // bare worn earth where feet and wheels go
  float bare = smoothstep(0.66, 0.80, fbm(gp * 0.35 + 3.7));
  gc = mix(gc, vec3(0.27, 0.25, 0.19), bare * 0.55);
  // clover: a paler, yellower green
  float clo = smoothstep(0.64, 0.78, fbm(gp * 0.8 + 21.0));
  gc = mix(gc, gc * vec3(1.08, 1.12, 0.92) + vec3(0.02, 0.025, 0.0), clo * 0.45);
  // a few daisies, only close up
  float near = 1.0 - smoothstep(25.0, 60.0, viewDist);
  vec2 dc = floor(gp * 9.0);
  vec2 df = fract(gp * 9.0) - 0.5 - (vec2(h21(dc + 1.7), h21(dc + 5.3)) - 0.5) * 0.5;
  float fleck = step(0.985, h21(dc)) * smoothstep(0.17, 0.08, length(df)) * near * (1.0 - bare);
  gc = mix(gc, vec3(0.82, 0.8, 0.68), fleck * 0.8);
  // mowing: broad alternate bands
  gc *= 1.0 + stripe * (step(0.5, fract(gp.x / 3.2)) * 2.0 - 1.0);
  // faint desire paths: thin lines where the grass is worn, along the contours of a slow noise
  float dp = 1.0 - smoothstep(0.0, 0.03, abs(fbm(gp * 0.045 + 40.0) - 0.5));
  gc = mix(gc, vec3(0.30, 0.27, 0.2), dp * trails * smoothstep(0.45, 0.6, fbm(gp * 0.08 + 5.0)));
  // late in the year the grass yellows in patches
  gc = mix(gc, gc * vec3(1.22, 1.0, 0.62) + vec3(0.03, 0.01, 0.0), uAutumn * 0.4 * smoothstep(0.3, 0.7, fbm(gp * 0.06 + 2.0)));
  return gc;
}
`;
const LAWN_UNIFORMS = { uAutumn: LEAVES.autumn };

export function grass(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 1, metalness: 0 });
  return patch(m, {
    key: "town-grass-2",
    uniforms: { ...WET_UNIFORMS, ...LAWN_UNIFORMS, ...FROST_UNIFORMS },
    ...WPOS_V,
    fragHead: `varying vec3 vWPos;\n${GLSL_NOISE}\n${WET_HEAD}\n${LAWN_HEAD}\n${FROST_HEAD}`,
    fragColor: `
      vec2 gp = vWPos.xz;
      float big = fbm(gp * 0.021);
      float fine = vnoise(gp * 1.3);
      float grit = h21(floor(gp * 5.0));
      // a cool, grey-green northern lawn
      vec3 lush = vec3(0.10, 0.19, 0.07);
      vec3 sun  = vec3(0.17, 0.265, 0.095);
      vec3 dry  = vec3(0.25, 0.27, 0.13);
      vec3 gc = mix(lush, sun, smoothstep(0.30, 0.70, big));
      gc = mix(gc, dry, smoothstep(0.62, 0.86, fbm(gp * 0.012 + 7.3)) * 0.7);
      gc *= 0.88 + 0.14 * fine + 0.06 * grit;
      // in the lee of the walls the grass is darker and damper
      float dw = min(min(gp.x - ${WORLD.west.toFixed(1)}, ${WORLD.east.toFixed(1)} - gp.x), gp.y - ${WORLD.north.toFixed(1)});
      float lee = smoothstep(0.0, 34.0, dw);
      gc *= 0.6 + 0.4 * lee;
      gc = lawnLook(gc, gp, length(vViewPosition), 0.0, 1.0);
      // frost lies thinner in the lee of the walls, where the air is stiller and damper
      diffuseColor.rgb = frosted(gc, gp, 0.7 + 0.3 * lee);
      ${wetColor("gp", "0.0", "0.55", "0.0")}
    `,
    fragRough: WET_ROUGH,
  });
}

export function pavement(layer = 1): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.95, metalness: 0, polygonOffset: true, polygonOffsetFactor: -layer, polygonOffsetUnits: -layer });
  return patch(m, {
    key: "town-pavement-2",
    uniforms: WET_UNIFORMS,
    ...WPOS_V,
    fragHead: `varying vec3 vWPos;\n${GLSL_NOISE}\n${WET_HEAD}`,
    fragColor: `
      vec2 gp = vWPos.xz;
      vec2 cell = fract(gp / vec2(1.2, 0.8));
      float seam = step(cell.x, 0.035) + step(cell.y, 0.05);
      float tone = 0.9 + 0.2 * h21(floor(gp / vec2(1.2, 0.8)));
      vec3 pc = vec3(0.50, 0.49, 0.46) * tone;
      pc *= 0.93 + 0.12 * vnoise(gp * 2.5);
      // old stone: dirt in the joints, a few darker stains, the odd cracked slab
      pc = mix(pc, pc * 0.62, clamp(seam, 0.0, 1.0));
      pc *= 1.0 - 0.16 * smoothstep(0.55, 0.8, fbm(gp * 0.7 + 2.0));
      float crack = 1.0 - smoothstep(0.0, 0.015, abs(fbm(gp * 1.6 + 8.0) - 0.5));
      pc *= 1.0 - 0.35 * crack * step(0.86, h21(floor(gp / vec2(1.2, 0.8)) + 4.0));
      diffuseColor.rgb = pc;
      float slabs = 0.4 * clamp(seam, 0.0, 1.0);
      ${wetColor("gp", "slabs", "0.8", "0.75")}
    `,
    fragRough: WET_ROUGH,
    fragEmissive: WET_GLOSS,
  });
}

/**
 * The carriageway. The geometry (see `surfaces.ts`) carries `aRoad` = (metres across from the middle, half width, how much of the wear
 * to show, distance along): worn wheel tracks, grime in the gutter, tar seams, cracks, repair patches, oil, manholes and drain grates. The wear
 * is faded out at junctions so the lines never run across a side street.
 */
export function asphalt(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.9, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  return patch(m, {
    key: "town-asphalt-2",
    uniforms: WET_UNIFORMS,
    vertexHead: "attribute vec4 aRoad; varying vec4 vRoad;\nvarying vec3 vWPos;",
    vertex: "vRoad = aRoad; vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;",
    fragHead: `varying vec3 vWPos; varying vec4 vRoad;\n${GLSL_NOISE}\n${WET_HEAD}`,
    fragColor: `
      vec2 gp = vWPos.xz;
      float across = vRoad.x;
      float ea = abs(across);
      float hw = max(vRoad.y, 0.5);
      float fade = clamp(vRoad.z, 0.0, 1.0);
      float s = vRoad.w;
      float toKerb = hw - ea;
      float speck = vnoise(gp * 11.0) * 0.5 + vnoise(gp * 31.0) * 0.5;
      float patchy = fbm(gp * 0.09);
      vec3 ac = vec3(0.075, 0.078, 0.085);
      ac *= 0.82 + 0.4 * speck;
      ac = mix(ac, ac * 1.35, smoothstep(0.55, 0.75, patchy) * 0.7);
      ac = mix(ac, ac * 0.7, smoothstep(0.30, 0.18, patchy) * 0.6);

      // wheel tracks: two polished, darker bands in each lane
      float lane = hw * 0.5;
      float dTrack = min(abs(ea - (lane - 0.72)), abs(ea - (lane + 0.72)));
      float track = (1.0 - smoothstep(0.12, 0.34, dTrack)) * (0.6 + 0.4 * vnoise(vec2(s * 0.35, ea * 2.0))) * fade;
      ac *= 1.0 - 0.2 * track;
      // grime in the gutter, ragged along the kerb
      float rag = vnoise(vec2(s * 0.9, 3.7));
      float gut = (1.0 - smoothstep(0.12, 0.5 + 0.5 * rag, toKerb)) * fade;
      ac = mix(ac, vec3(0.045, 0.043, 0.04), gut * 0.65);
      // the seam down the middle (a thin dark line where two passes of tar met), and a seam across every few metres
      float cl = (1.0 - smoothstep(0.0, 0.035, ea)) * step(0.35, vnoise(vec2(s * 0.8, 1.3))) * fade;
      float tr = (1.0 - smoothstep(0.0, 0.05, abs(fract((s + sin(across * 0.8) * 0.1) / 9.0 + 0.5) - 0.5) * 9.0)) * fade;
      ac *= 1.0 - 0.45 * max(cl, tr);
      // cracks along the contours of a slow noise
      float crk = 1.0 - smoothstep(0.0, 0.012, abs(fbm(gp * 0.9 + 5.0) - 0.5));
      ac *= 1.0 - 0.55 * crk * smoothstep(0.55, 0.7, fbm(gp * 0.12 + 20.0)) * fade;
      // repair patches: darker, smoother rectangles with a sealed edge
      vec2 rq = vec2(s / 5.5, across / 1.8 + 7.0);
      vec2 rid = floor(rq);
      vec2 rf = fract(rq);
      float isPatch = step(0.935, h21(rid + 31.0)) * fade;
      float inside = step(0.12, rf.x) * step(rf.x, 0.88) * step(0.15, rf.y) * step(rf.y, 0.85);
      float rim = inside * (1.0 - step(0.18, rf.x) * step(rf.x, 0.82) * step(0.22, rf.y) * step(rf.y, 0.78));
      ac = mix(ac, ac * 0.74, inside * isPatch * 0.85);
      ac *= 1.0 - 0.4 * rim * isPatch;
      // oil where cars stop, in the lane
      vec2 oq = vec2(s / 7.3, (ea - lane) / 1.5);
      vec2 oid = floor(oq);
      float oh = h21(oid + 59.0);
      float oil = step(0.8, oh) * smoothstep(0.38, 0.1, length(fract(oq) - 0.5 - (vec2(h21(oid + 2.0), h21(oid + 9.0)) - 0.5) * 0.4)) * fade;
      ac *= 1.0 - 0.45 * oil;
      // manhole covers and drain grates
      vec2 mp = vec2((fract(s / 31.0) - 0.5) * 31.0, across - hw * 0.35);
      float mHere = step(0.35, h21(vec2(floor(s / 31.0), 5.0)));
      float md = length(mp);
      float man = smoothstep(0.44, 0.40, md) * mHere * fade;
      float manLine = step(0.5, fract(md * 9.0)) * 0.5 + 0.5;
      ac = mix(ac, vec3(0.11, 0.105, 0.1) * manLine, man);
      ac *= 1.0 - 0.5 * smoothstep(0.40, 0.46, md) * smoothstep(0.52, 0.46, md) * mHere * fade;
      vec2 dg = vec2((fract(s / 23.0 + 0.3) - 0.5) * 23.0, toKerb - 0.3);
      float gHere = step(0.3, h21(vec2(floor(s / 23.0 + 0.3), 8.0)));
      float grate = step(abs(dg.x), 0.42) * step(abs(dg.y), 0.17) * gHere * fade;
      ac = mix(ac, vec3(0.03, 0.03, 0.032) + vec3(0.07) * step(0.5, fract(dg.x * 7.0)), grate);
      diffuseColor.rgb = ac;
      float lowK = clamp(track * 0.8 + gut * 0.6 + oil * 0.2, 0.0, 1.0);
      ${wetColor("gp", "lowK", "1.0", "1.0")}
    `,
    fragRough: `${WET_ROUGH}`,
    fragEmissive: WET_GLOSS,
  });
}

/** Paint on the road: a flat colour that sits above the asphalt. */
export function paint(hex: string, layer = 3): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color: hex, roughness: 0.8, metalness: 0, polygonOffset: true, polygonOffsetFactor: -layer, polygonOffsetUnits: -layer });
}

/**
 * Flat colour ground (plazas, lawns, paths, sand, kerbs) with a bit of grain.
 * `mode` says what rain does to it: "mixed" (paths and lawns: stone and gravel hold puddles, green vertex colours become damp grass instead), or
 * "soak" (it darkens and shines but never holds a puddle: sand, kerbs).
 */
export function ground(hex: string, layer: number, grain = 0.12, mode: "mixed" | "soak" = "mixed", frost = 0.3): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: hex, roughness: 1, metalness: 0, polygonOffset: true, polygonOffsetFactor: -layer, polygonOffsetUnits: -layer, vertexColors: true });
  const mixed = mode === "mixed";
  return patch(m, {
    key: `town-ground-2-${grain}-${mode}-${frost}`,
    uniforms: { ...WET_UNIFORMS, ...LAWN_UNIFORMS, ...FROST_UNIFORMS },
    ...WPOS_V,
    fragHead: `varying vec3 vWPos;\n${GLSL_NOISE}\n${WET_HEAD}\n${LAWN_HEAD}\n${FROST_HEAD}`,
    fragColor: `
      diffuseColor.rgb *= ${(1 - grain).toFixed(3)} + ${(grain * 2).toFixed(3)} * (vnoise(vWPos.xz * 3.1) * 0.6 + vnoise(vWPos.xz * 13.0) * 0.4);
      vec2 gp = vWPos.xz;
      float lawn = ${mixed ? "smoothstep(0.02, 0.07, diffuseColor.g - max(diffuseColor.r, diffuseColor.b))" : "0.0"};
      if (lawn > 0.0) diffuseColor.rgb = mix(diffuseColor.rgb, lawnLook(diffuseColor.rgb, gp, length(vViewPosition), 0.045, 0.6), lawn);
      // a lawn takes the frost; stone and gravel only a little of it
      ${frost > 0 ? `diffuseColor.rgb = frosted(diffuseColor.rgb, gp, mix(${frost.toFixed(3)}, 1.0, lawn));` : ""}
      ${wetColor("gp", "0.0", mixed ? "mix(0.8, 0.55, lawn)" : "0.7", mixed ? "(1.0 - lawn)" : "0.0")}
    `,
    fragRough: WET_ROUGH,
    fragEmissive: WET_GLOSS,
  });
}

/**
 * Fallen leaves under a tree: an instanced flat square per tree (local -0.5..0.5, scaled to the crown), cut into scattered leaf-sized flecks by the
 * fragment shader (`discard`, so it needs no blending and no sorting). The litter thins towards the edge, is browner in the wet, and only
 * shows once the year is into autumn (`uAutumn`).
 */
export function leafLitter(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.95, metalness: 0, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  return patch(m, {
    key: "town-leaf-litter",
    uniforms: { ...WET_UNIFORMS, ...LAWN_UNIFORMS },
    vertexHead: "varying vec3 vWPos; varying vec2 vLocal;",
    // the instance matrix is applied later by three, so the world position is worked out by hand
    vertex: "vLocal = position.xz * 2.0; vWPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;",
    fragHead: `varying vec3 vWPos; varying vec2 vLocal;\n${GLSL_NOISE}\n${WET_HEAD}\n${LAWN_HEAD}`,
    fragColor: `
      float rad = length(vLocal);
      vec2 lc = vWPos.xz * 4.2;
      vec2 id = floor(lc);
      vec2 lf = fract(lc) - 0.5;
      float hs = h21(id + 2.0);
      // each cell may hold one leaf, a little off-centre and turned; fewer of them towards the rim of the crown
      lf -= (vec2(h21(id + 5.1), h21(id + 9.7)) - 0.5) * 0.35;
      float ang = hs * 6.2832;
      lf = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * lf;
      float inside = 1.0 - smoothstep(0.35, 1.0, rad + (fbm(vWPos.xz * 0.7) - 0.5) * 0.5);
      float leaf = step(hs, 0.18 + 0.7 * inside) * (1.0 - smoothstep(0.1, 0.17, length(lf * vec2(1.0, 2.0))));
      if (uAutumn < 0.2 || leaf < 0.5 || rad > 1.0) discard;
      float h2 = h21(id + 13.0);
      vec3 lc3 = h2 < 0.3 ? vec3(0.62, 0.3, 0.1) : h2 < 0.62 ? vec3(0.72, 0.5, 0.14) : h2 < 0.85 ? vec3(0.45, 0.28, 0.12) : vec3(0.35, 0.22, 0.1);
      diffuseColor.rgb = lc3 * (0.85 + 0.3 * h21(id + 21.0));
      diffuseColor.rgb *= 1.0 - 0.4 * uWet;
      gWetK = uWet * 0.6;
    `,
    fragRough: WET_ROUGH,
  });
}

/** Window panes: glass by day, a warm (or flickering blue) glow behind it at night. `aWin` = (state, seed) per instance. */
export function windows(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.18, metalness: 0.35, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  return patch(m, {
    key: "town-windows",
    uniforms: { uTime: U.time, uNight: U.night, uLamp: U.lamp, uDay: { value: lin("#6d8ea3") }, uDark: { value: lin("#1d2a36") } },
    vertexHead: "attribute vec2 aWin; varying vec2 vWin;",
    vertex: "vWin = aWin;",
    fragHead: "varying vec2 vWin; uniform float uTime; uniform float uNight; uniform float uLamp; uniform vec3 uDay; uniform vec3 uDark;",
    fragColor: `
      float lit = step(0.5, vWin.x) * step(vWin.x, 1.5);
      float tv = step(1.5, vWin.x) * step(vWin.x, 2.5);
      float curtain = step(2.5, vWin.x);
      vec3 glass = mix(uDay, uDark, uNight);
      // a curtain drawn: a pale cloth, dark at night
      glass = mix(glass, mix(vec3(0.55, 0.5, 0.42), vec3(0.12, 0.1, 0.09), uNight), curtain);
      diffuseColor.rgb = glass;
    `,
    fragEmissive: `
      float sd = vWin.y;
      float lit2 = step(0.5, vWin.x) * step(vWin.x, 1.5);
      float tv2 = step(1.5, vWin.x) * step(vWin.x, 2.5);
      vec3 warm = mix(vec3(1.0, 0.66, 0.30), vec3(1.0, 0.82, 0.52), fract(sd * 7.0));
      float flick = 0.55 + 0.45 * sin(uTime * (6.0 + fract(sd * 13.0) * 5.0) + sd * 40.0) * sin(uTime * 2.3 + sd * 9.0);
      vec3 blue = vec3(0.35, 0.55, 1.0) * flick;
      float glow = 0.12 + 1.9 * uLamp;
      totalEmissiveRadiance += (warm * lit2 + blue * tv2) * glow;
    `,
  });
}

/** Tree crowns and hedges: a slow sway, stronger near the top. Colour per instance. */
export function foliage(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.95, metalness: 0, flatShading: true });
  return patch(m, {
    key: "town-foliage",
    uniforms: { uTime: U.time, uWind: U.wind },
    vertexHead: "uniform float uTime; uniform float uWind;",
    vertex: `
      #ifdef USE_INSTANCING
        vec3 ip = vec3(instanceMatrix[3][0], 0.0, instanceMatrix[3][2]);
      #else
        vec3 ip = vec3(0.0);
      #endif
      float sw = sin(uTime * 1.3 + ip.x * 0.37 + ip.z * 0.23) * 0.5 + sin(uTime * 2.1 + ip.x * 0.11) * 0.25;
      transformed.x += sw * 0.07 * uWind * (transformed.y + 1.0);
      transformed.z += cos(uTime * 1.1 + ip.z * 0.31) * 0.05 * uWind * (transformed.y + 1.0);
    `,
  });
}

/** Lamps, bulbs and neon: bright at night, a dull glass by day. Per-instance colour is the lamp's own. */
export function glow(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.4, metalness: 0, emissive: "#ffffff", emissiveIntensity: 0 });
  return patch(m, {
    key: "town-glow",
    uniforms: { uLamp: U.lamp },
    fragHead: "uniform float uLamp;",
    fragEmissive: "totalEmissiveRadiance = diffuseColor.rgb * (0.08 + 3.2 * uLamp);",
  });
}

/**
 * The sea. A flat plane with moving ripples, bluer where it is deep, glints where the sun is, a bright edge where it meets the sand, and
 * a long fade into the horizon colour. Written by hand (no lighting model) so it can be cheap and look the way it should.
 */
export function sea(shore: number, bumpMap: THREE.Texture = bumpTexture()): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
    uniforms: {
      // merge() would CLONE the shared clock and wind uniforms, freezing the water: keep the shared objects and only copy the fog
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      uTime: U.time,
      uNight: U.night,
      uGloom: U.gloom,
      uWind: U.wind,
      uSunDir: U.sunDir,
      uSunCol: U.sunCol,
      uHorizon: U.horizon,
      uZenith: U.zenith,
      uShore: { value: shore },
      uShallow: { value: lin("#4fb3b4") },
      uDeep: { value: lin("#0f4a6e") },
      /** the tide: the water's height in metres, before any wave */
      uLevel: { value: -0.7 },
      /** how much sea there is today (0 flat .. 1 big) and how much surf is on the beach this minute (0 lull .. 1 a set) */
      uSea: { value: 0.5 },
      uSurf: { value: 0.5 },
      uBump: { value: bumpMap },
    },
    vertexShader: /* glsl */ `
      #include <fog_pars_vertex>
      varying vec3 vW;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz;
        vec4 mvPosition = viewMatrix * w;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <fog_pars_fragment>
      uniform float uTime, uNight, uShore, uGloom, uWind, uLevel, uSea, uSurf;
      uniform vec3 uSunDir, uSunCol, uHorizon, uZenith, uShallow, uDeep;
      uniform sampler2D uBump;
      varying vec3 vW;
      ${GLSL_NOISE}
      ${sandGLSL()}
      // the sand: the plain profile plus the unevenness the beach mesh was built from
      float sandAt(vec2 p) {
        vec2 uv = vec2((p.x - ${BUMP_MAP.x0.toFixed(1)}) / ${(BUMP_MAP.x1 - BUMP_MAP.x0).toFixed(1)}, (p.y - ${BUMP_MAP.z0.toFixed(1)}) / ${(BUMP_MAP.z1 - BUMP_MAP.z0).toFixed(1)});
        float b = (texture2D(uBump, clamp(uv, 0.0, 1.0)).r - 0.5) * ${BUMP_MAP.range.toFixed(2)};
        return sandProfile(p.y) + b;
      }
      // a wave reaching the shore: a sharp crest on a flat trough, one every WAVE_LEN metres, travelling in (towards -z).
      // x is where along the shore, ph the wave's phase. The id of the wave gives each its own height.
      float crestShape(float ph) { return pow(0.5 - 0.5 * cos(6.2831853 * ph), 4.0); }
      float waveHeight(vec2 p, float t, out float crest) {
        float ph = p.y / ${WAVE_LEN.toFixed(1)} + t / ${WAVE_PERIOD.toFixed(1)} + vnoise(vec2(p.x / 55.0, 1.7)) * 0.9;
        float id = floor(ph);
        float own = 0.55 + 0.45 * vnoise(vec2(id * 3.71, p.x / 28.0));
        crest = crestShape(fract(ph));
        return crest * own;
      }
      float height(vec2 p, float t) {
        float h = 0.0;
        h += vnoise(p * 0.16 + vec2(t * 0.10, t * 0.05)) * 1.0;
        h += vnoise(p * 0.45 - vec2(t * 0.17, -t * 0.09)) * 0.45;
        h += vnoise(p * 1.30 + vec2(-t * 0.30, t * 0.22)) * 0.16;
        return h;
      }
      // rolling swell: a few long waves that travel in towards the beach (towards -z), with their slope worked out exactly.
      // returns (height, d/dx, d/dz)
      vec3 swellWave(vec2 p, float t, vec2 dir, float len, float amp, float lean) {
        float k = 6.2831853 / len;
        float w = sqrt(9.8 * k);
        vec2 d = normalize(dir);
        float ph = dot(d, p) * k - w * t;
        // a steeper front than back: the crest leans over a little
        float s = sin(ph + lean * sin(ph));
        float c = cos(ph + lean * sin(ph)) * (1.0 + lean * cos(ph));
        return vec3(s * amp, c * amp * k * d.x, c * amp * k * d.y);
      }
      void main() {
        float t = uTime;
        // where the view ray meets the real surface of the water (the plane is held a little above it)
        vec3 V = normalize(cameraPosition - vW);
        vec3 ray = -V;
        float reach = (uLevel - cameraPosition.y) / min(ray.y, -0.02);
        vec2 p = cameraPosition.xz + ray.xz * max(reach, 0.0);
        float dist = length(cameraPosition - vW);

        // --- the water's edge: tide, plus each wave running up the sand and draining back ---
        float crest;
        float wave = waveHeight(p, t, crest);
        float sand = sandAt(p);
        float restDepth = uLevel - sand;
        // waves grow as the water shoals, and are only there when there is surf
        float shoal = 1.0 - smoothstep(2.2, 6.0, restDepth);
        float surf = clamp(uSurf, 0.0, 1.0);
        float lift = ${RUNUP.toFixed(2)} * surf * shoal * wave - 0.04 * surf * shoal;
        float depth = uLevel + lift - sand;
        // a calm sea still laps a little at the edge
        float lap = 0.5 + 0.5 * sin(t * 0.9 + p.x * 0.11 + vnoise(p * 0.2) * 4.0);
        depth += (0.012 + 0.018 * lap) * (1.0 - surf * 0.5);

        // --- the surface ---
        float e = 0.35;
        float h0 = height(p, t);
        float hx = height(p + vec2(e, 0.0), t);
        float hz = height(p + vec2(0.0, e), t);
        float seaState = clamp(0.25 + uSea * 0.75 + (uWind - 0.4) * 0.6, 0.0, 1.0);
        float chop = 1.3 * (0.6 + uWind * 0.8) * (0.28 + 0.72 * seaState);
        float near = 1.0 - smoothstep(90.0, 420.0, dist);
        float rough = (0.7 + uWind * 1.1) * (0.2 + 0.8 * seaState);
        // the long swell is as big as the sea is: a flat day has next to none
        float big = 0.06 + 0.94 * uSea;
        vec3 sw = swellWave(p, t, vec2(0.18, -1.0), 26.0, 0.62, 0.35) * big;
        sw += swellWave(p, t, vec2(-0.35, -1.0), 13.0, 0.30, 0.3) * big;
        sw += swellWave(p, t, vec2(0.55, -0.8), 7.0, 0.14, 0.0) * mix(0.4, 1.0, near) * (0.2 + 0.8 * seaState);
        sw += swellWave(p, t, vec2(-0.7, -0.6), 3.6, 0.05 * rough, 0.0) * near;
        vec3 n = normalize(vec3(-(hx - h0) * chop - sw.y * rough, 1.0, -(hz - h0) * chop - sw.z * rough));
        float swellH = sw.x;

        float deepK = clamp(restDepth / 3.6, 0.0, 1.0);
        vec3 body = mix(uShallow, uDeep, smoothstep(0.0, 1.0, pow(deepK, 0.6)));
        float lightK = mix(1.0, 0.18, uNight);
        body *= lightK;
        // under cloud the water loses its colour and goes slate
        body = mix(body, vec3(dot(body, vec3(0.34, 0.45, 0.21))) * vec3(0.82, 0.94, 1.0) * 0.8, uGloom * 0.75);
        body *= 0.82 + 0.34 * clamp(swellH * 0.7 + 0.5, 0.0, 1.0);
        float fres = pow(1.0 - max(dot(n, V), 0.0), 3.5);
        vec3 sky = mix(uHorizon, uZenith, 0.35);
        vec3 col = mix(body, sky, clamp(fres * 0.85 + 0.08, 0.0, 1.0));
        vec3 R = reflect(-normalize(uSunDir), n);
        float spec = pow(max(dot(R, V), 0.0), 110.0);
        col += uSunCol * spec * 1.6 * (1.0 - uNight * 0.6) * (1.0 - uGloom * 0.92);
        // sparkle on the crests
        float sp = smoothstep(0.93, 1.0, vnoise(p * 2.2 + vec2(t * 0.8, -t * 0.5))) * (1.0 - uNight * 0.7);
        col += uSunCol * sp * 0.18 * (1.0 - uGloom * 0.9);

        vec3 foamCol = vec3(0.92, 0.96, 0.97) * mix(1.0, 0.35, uNight) * mix(1.0, 0.8, uGloom);
        float lace = 0.45 + 0.55 * vnoise(p * 2.7 + t * 0.35);
        // whitecaps out at sea: the tops of the biggest swells break into streaky foam, only when it is rough
        float cap = smoothstep(0.55, 1.05, swellH + vnoise(p * 0.9 + vec2(t * 0.5, t * 0.3)) * 0.45);
        cap *= smoothstep(0.55, 1.0, seaState) * smoothstep(0.1, 0.4, restDepth) * (1.0 - uGloom * 0.3);
        col = mix(col, foamCol, clamp(cap, 0.0, 1.0) * 0.6);
        // the breakers: a line of white where each wave turns over, in the shallows
        float breakZone = smoothstep(0.15, 0.5, restDepth) * (1.0 - smoothstep(1.2, 2.3, restDepth));
        float broken = smoothstep(0.35, 0.9, crest) * breakZone * surf;
        float behind;
        {
          float c2;
          waveHeight(p + vec2(0.0, ${(WAVE_LEN * 0.2).toFixed(2)}), t, c2);
          behind = smoothstep(0.2, 0.8, c2) * (1.0 - smoothstep(0.9, 2.6, restDepth)) * surf;
        }
        float patchy = 0.55 + 0.45 * vnoise(p * vec2(0.5, 1.2) + vec2(0.0, t * 0.2));
        col = mix(col, foamCol, clamp((broken * 0.95 + behind * 0.5 * lace) * patchy, 0.0, 1.0));
        // foam on the leading edge of the water as it runs up, and the lace it leaves
        float edgeFoam = smoothstep(0.1, 0.0, depth) * (0.4 + 0.6 * surf) + smoothstep(0.35, 0.02, depth) * surf * 0.5 * lace;
        col = mix(col, foamCol, clamp(edgeFoam * lace * 1.2, 0.0, 1.0) * 0.85);

        float alpha = mix(0.34, 0.96, smoothstep(0.0, 1.1, depth));
        alpha = max(alpha, clamp(broken + behind * 0.5, 0.0, 1.0) * 0.8);
        alpha = max(alpha, edgeFoam * lace * 0.9);
        alpha *= smoothstep(0.0, 0.035, depth);

        // the sand the water has just left is dark and shiny for a while
        float wetBand = ${WET.toFixed(2)} + 0.1 * surf;
        float wet = smoothstep(-wetBand, 0.0, depth) * (1.0 - smoothstep(0.0, 0.02, depth));
        vec3 wetCol = mix(vec3(0.36, 0.31, 0.22), sky * 0.5, 0.18) * mix(1.0, 0.25, uNight);
        wetCol = mix(wetCol, vec3(dot(wetCol, vec3(0.33))) * 0.9, uGloom * 0.5);
        col = mix(col, wetCol, wet);
        alpha = max(alpha, wet * 0.55);
        gl_FragColor = vec4(col, alpha);
        #include <fog_fragment>
      }
    `,
  });
  return m;
}
