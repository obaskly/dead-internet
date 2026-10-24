import * as THREE from "three";
import { rng } from "./batch";
import type { ChimneyRec } from "./facade";
import { U } from "./materials";

/**
 * Smoke from the chimneys. One instanced mesh of soft puffs, every puff animated in the vertex shader from the clock (nothing is moved on the CPU
 * while it rises). A chimney smokes when somebody is home (or a workplace has people in it), more in the cool months and at the ends of the day:
 * a house with nobody in it, or an empty lot, stays cold.
 */

export const PUFFS = 5;

/** How much of the town has its fires going: most of it in winter, a few in summer, a little more in the evening and early morning, and more under a grey sky. */
export function smokeShare(now: number, night: number, damp = 0): number {
  const month = new Date(now).getUTCMonth();
  // Jan..Dec
  const season = [0.95, 0.9, 0.85, 0.6, 0.35, 0.15, 0.1, 0.12, 0.35, 0.65, 0.88, 0.95][month];
  return Math.min(1, season + 0.2 * Math.min(1, night * 1.5) + 0.15 * damp);
}

/** Is this chimney's fire lit? `cold` is the chimney's own threshold (0..1), `share` is `smokeShare`. */
export function fireLit(cold: number, share: number, occupied: boolean): boolean {
  return occupied && cold < share;
}

const VERT = /* glsl */ `
  attribute vec3 aBase;
  attribute vec3 aPuff;
  attribute float aOn;
  uniform float uTime;
  uniform float uWind;
  varying vec2 vUv;
  varying float vAlpha;
  varying float vSeed;
  #include <fog_pars_vertex>
  void main() {
    float age = fract(uTime * 0.105 + aPuff.x);
    float rise = age * (9.0 + aPuff.y * 3.0);
    // the wind leans the plume over as it climbs, and it wobbles a little
    vec3 drift = vec3(1.0, 0.0, 0.35) * (age * age * (2.0 + uWind * 6.0));
    float wob = sin(uTime * 0.7 + aPuff.y * 6.2831 + age * 5.0) * 0.35 * age;
    vec3 centre = aBase + vec3(wob, rise, wob * 0.6) + drift;
    float size = 0.95 + age * (3.1 + aPuff.z * 1.3);
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 world = centre + (right * position.x + up * position.y) * size;
    vUv = position.xy + 0.5;
    vAlpha = aOn * smoothstep(0.0, 0.14, age) * pow(1.0 - age, 1.3) * 0.82;
    vSeed = aPuff.y + aPuff.z;
    vec4 mvPosition = viewMatrix * vec4(world, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const FRAG = /* glsl */ `
  uniform vec3 uTint;
  varying vec2 vUv;
  varying float vAlpha;
  varying float vSeed;
  #include <fog_pars_fragment>
  void main() {
    if (vAlpha < 0.004) discard;
    vec2 p = vUv - 0.5;
    // a lumpy edge, different for every puff, so the plume reads as smoke and not as a row of discs
    float lump = 1.0 + 0.2 * sin(atan(p.y, p.x) * 3.0 + vSeed * 12.0) + 0.1 * sin(atan(p.y, p.x) * 5.0 - vSeed * 7.0);
    float d = length(p) * 2.0 / lump;
    float soft = 1.0 - smoothstep(0.3, 1.0, d);
    gl_FragColor = vec4(uTint, vAlpha * soft);
    #include <fog_fragment>
  }
`;

export interface Smoke {
  mesh: THREE.Mesh;
  /** chimneys drawn */
  count: number;
  /** who is home, which workplaces have people, how dark it is, the date: decides which chimneys smoke */
  setActive(now: number, night: number, awake: ReadonlySet<string>, busy: ReadonlyMap<string, number>, damp?: number): void;
  /** ease the fires on and off, once a frame */
  step(dt: number): void;
  /** the colour of the smoke follows the light */
  tint(night: number): void;
  /** how many chimneys are lit right now (target, not eased) */
  lit(): number;
  /** where the lit chimneys are (for the tests and for looking at them) */
  litSpots(): { x: number; y: number; z: number; owner: string }[];
  dispose(): void;
}

export function buildSmoke(chimneys: ChimneyRec[]): Smoke {
  const n = chimneys.length;
  const total = Math.max(1, n * PUFFS);
  const base = new Float32Array(total * 3);
  const puff = new Float32Array(total * 3);
  const on = new Float32Array(total);
  const want = new Float32Array(n);
  const cold = new Float32Array(n);
  const r = rng("smoke");
  chimneys.forEach((k, i) => {
    cold[i] = r();
    const phase = r();
    for (let j = 0; j < PUFFS; j++) {
      const at = i * PUFFS + j;
      base.set([k.x, k.y, k.z], at * 3);
      puff.set([(phase + j / PUFFS) % 1, r(), r()], at * 3);
    }
  });

  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  geo.setAttribute("aBase", new THREE.InstancedBufferAttribute(base, 3));
  geo.setAttribute("aPuff", new THREE.InstancedBufferAttribute(puff, 3));
  const onAttr = new THREE.InstancedBufferAttribute(on, 1);
  onAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute("aOn", onAttr);
  geo.instanceCount = n * PUFFS;

  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uTime: U.time, uWind: U.wind, uTint: { value: new THREE.Color("#d4d8dc") } }]);
  uniforms.uTime = U.time;
  uniforms.uWind = U.wind;
  const mat = new THREE.ShaderMaterial({ uniforms, vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, fog: true });
  // every puff places itself from its own attributes, so this is plain instanced geometry rather than an InstancedMesh (which wants a matrix each)
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 4;
  mesh.name = "smoke";

  const owners = chimneys.map((k) => k.owner);
  let easing = false;
  const day = new THREE.Color("#e6e8ea");
  const dusk = new THREE.Color("#2b3140");
  const mixed = new THREE.Color();

  return {
    mesh,
    count: n,
    setActive(now, night, awake, busy, damp = 0) {
      const share = smokeShare(now, night, damp);
      for (let i = 0; i < n; i++) {
        const owner = owners[i];
        want[i] = fireLit(cold[i], share, awake.has(owner) || (busy.get(owner) ?? 0) > 0) ? 1 : 0;
      }
      easing = true;
    },
    step(dt) {
      if (!easing) return;
      let moving = false;
      const k = Math.min(1, dt * 0.45);
      for (let i = 0; i < n; i++) {
        const o = i * PUFFS;
        const cur = on[o];
        const w = want[i];
        if (cur === w) continue;
        let nx = cur + (w - cur) * k;
        if (Math.abs(w - nx) < 0.01) nx = w;
        else moving = true;
        for (let j = 0; j < PUFFS; j++) on[o + j] = nx;
      }
      onAttr.needsUpdate = true;
      if (!moving) easing = false;
    },
    tint(night) {
      uniforms.uTint.value.copy(mixed.copy(day).lerp(dusk, Math.min(1, night * 1.15)));
    },
    lit() {
      let c = 0;
      for (let i = 0; i < n; i++) if (want[i] > 0) c++;
      return c;
    },
    litSpots() {
      return chimneys.filter((_, i) => want[i] > 0).map((k) => ({ x: k.x, y: k.y, z: k.z, owner: k.owner }));
    },
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}
