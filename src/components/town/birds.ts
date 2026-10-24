import * as THREE from "three";
import { WORLD, type TownLayout, type TownPlace } from "@/lib/town";
import { Batch, rng } from "./batch";
import { solid, U } from "./materials";
import { pierPosts } from "./open";
import type { Surface } from "./ground";

/**
 * The birds. Gulls circle over the shore and the pier (and stand on its mooring posts), pigeons walk the squares and now and then all go up
 * together, circle once and come down again. Nothing is moved on the CPU: every flying bird places itself in the vertex shader from the clock,
 * so a bird is wherever the page clock says it is (birds are not part of the shared world: each visitor has their own). `gullAt` and `pigeonAt`
 * are the same sums written in plain code for the tests.
 * By night the gulls roost and the pigeons are gone; under a heavy sky fewer of them are up.
 */

export const GULLS = 14;
export const PIGEONS_PER_SQUARE = 6;
const TAU = Math.PI * 2;

export interface GullPlan {
  cx: number;
  cz: number;
  r: number;
  y: number;
  /** radians a second, the sign is the way it turns */
  w: number;
  phase: number;
  size: number;
  /** 0..1: how bad the weather has to be before this one stays down */
  hardy: number;
}

export interface PigeonPlan {
  x: number;
  z: number;
  y: number;
  /** the radius it wanders in, and how fast it goes round */
  walk: number;
  w: number;
  phase: number;
  /** the flock goes up every `period` seconds, `lag` seconds into the cycle */
  period: number;
  lag: number;
  /** where it circles when it is up: angle, radius, height (the circle is round the middle of its square) */
  spread: [number, number, number];
  /** the middle of its square */
  sx: number;
  sz: number;
  size: number;
  hardy: number;
}

export interface Perch {
  x: number;
  y: number;
  z: number;
  heading: number;
}

export interface BirdPlan {
  gulls: GullPlan[];
  pigeons: PigeonPlan[];
  perches: Perch[];
}

/** How long a flock stays in the air, and the flock's climb. */
export const FLUSH = { up: 6.5, lift: 1.1 };

/** The shape of a gull's circle at time `t` (seconds): the same sum as the vertex shader. */
export function gullAt(g: GullPlan, t: number): { x: number; y: number; z: number } {
  const a = g.phase + g.w * t;
  const r = g.r * (1 + 0.14 * Math.sin(t * 0.11 + g.phase * 3));
  return { x: g.cx + Math.cos(a) * r, y: g.y + 1.6 * Math.sin(t * 0.27 + g.phase * 5), z: g.cz + Math.sin(a) * r };
}

/** 0 on the ground, 1 at the top of a flush: a pigeon's flight at time `t`. */
export function flushAt(p: PigeonPlan, t: number): number {
  const u = (((t + p.lag) % p.period) + p.period) % p.period;
  if (u >= FLUSH.up) return 0;
  return Math.sin((Math.PI * u) / FLUSH.up);
}

/** Where a pigeon is at time `t`: walking its patch, or up in the air with the rest of its flock. */
export function pigeonAt(p: PigeonPlan, t: number): { x: number; y: number; z: number; up: number } {
  const a = p.phase + p.w * t;
  const gx = p.x + Math.cos(a) * p.walk;
  const gz = p.z + Math.sin(a) * p.walk;
  const up = flushAt(p, t);
  if (up <= 0) return { x: gx, y: p.y, z: gz, up };
  const u = (((t + p.lag) % p.period) + p.period) % p.period;
  const b = p.spread[0] + u * 1.6;
  const lx = p.sx + Math.cos(b) * p.spread[1];
  const lz = p.sz + Math.sin(b) * p.spread[1];
  const k = smooth(up);
  return { x: gx + (lx - gx) * k, y: p.y + up * p.spread[2] * FLUSH.lift, z: gz + (lz - gz) * k, up };
}

function smooth(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}

/** Who is where. Everything comes from the layout and a fixed seed. */
export function planBirds(layout: TownLayout, surface: Surface): BirdPlan {
  const r = rng("birds");
  const pier = layout.places.find((p) => p.shape === "pier");
  const beach = layout.places.find((p) => p.shape === "beach");

  // gulls: three loose flocks over the water off the pier, the beach and the east shore
  const roosts: [number, number][] = [
    [pier ? pier.x + 3 : 14, WORLD.shore + 28],
    [beach ? beach.x : -104, WORLD.shore + 14],
    [WORLD.east - 40, WORLD.shore + 22],
  ];
  const gulls: GullPlan[] = [];
  for (let i = 0; i < GULLS; i++) {
    const [cx, cz] = roosts[i % roosts.length];
    const dir = r() < 0.5 ? 1 : -1;
    const rad = 9 + r() * 15;
    gulls.push({
      cx: cx + (r() - 0.5) * 8,
      cz: cz + (r() - 0.5) * 8,
      r: rad,
      y: 9 + r() * 12,
      // about 3 m/s along the circle, so the small circles go round faster
      w: (dir * (2.4 + r() * 1.4)) / rad,
      phase: r() * TAU,
      size: 1.5 + r() * 0.5,
      hardy: r(),
    });
  }

  // pigeons: a flock in every paved square, each wandering its own patch of the paving
  const pigeons: PigeonPlan[] = [];
  for (const q of layout.squares) {
    if (q.kind === "green") continue;
    const period = 150 + r() * 120;
    const lag = r() * period;
    for (let k = 0; k < PIGEONS_PER_SQUARE; k++) {
      const a = r() * TAU;
      const walk = 0.6 + r() * 1.1;
      // a patch of the paving between the monument and the kerb, wide enough that its wander stays on the stone
      const ring = Math.max(3, Math.min(q.r * 0.6, q.r - 1.3 - walk));
      const x = q.x + Math.cos(a) * ring;
      const z = q.z + Math.sin(a) * ring;
      pigeons.push({
        x,
        z,
        y: surface(x, z) + 0.09,
        walk,
        w: (r() < 0.5 ? 1 : -1) * (0.1 + r() * 0.12),
        phase: r() * TAU,
        period,
        lag: lag + r() * 0.8,
        spread: [r() * TAU, Math.min(q.r - 2, 2.6 + r() * 3.4), 5 + r() * 4],
        sx: q.x,
        sz: q.z,
        size: 1.5 + r() * 0.25,
        hardy: r(),
      });
    }
  }

  // gulls standing on the pier's mooring posts, all facing into the same wind
  const perches: Perch[] = [];
  if (pier) {
    const posts = pierPosts(pier as TownPlace);
    const into = r() * TAU;
    const want = Math.min(5, posts.length);
    const taken = new Set<number>();
    while (perches.length < want) {
      const i = Math.floor(r() * posts.length);
      if (taken.has(i)) continue;
      taken.add(i);
      perches.push({ ...posts[i], heading: into + (r() - 0.5) * 0.7 });
    }
  }
  return { gulls, pigeons, perches };
}

// ---------------------------------------------------------------------------------------------------------------------
// the shapes

type Tri = [number[], number[], number[]];

/** A bird drawn from triangles: each corner carries how much it flaps or pecks (part) and how dark it is (shade). */
function birdGeometry(tris: { v: Tri; part: [number, number, number]; shade: [number, number, number] }[]): THREE.InstancedBufferGeometry {
  const pos: number[] = [];
  const part: number[] = [];
  const shade: number[] = [];
  for (const t of tris) {
    let [a, b, c] = t.v;
    let [pa, pb, pc] = t.part;
    let [sa, sb, sc] = t.shade;
    // every face looks up from the front: the shader paints the upper side and the underside differently
    const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    if (ny < 0) {
      [b, c] = [c, b];
      [pb, pc] = [pc, pb];
      [sb, sc] = [sc, sb];
    }
    pos.push(...a, ...b, ...c);
    part.push(pa, pb, pc);
    shade.push(sa, sb, sc);
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("aPart", new THREE.Float32BufferAttribute(part, 1));
  geo.setAttribute("aShade", new THREE.Float32BufferAttribute(shade, 1));
  return geo;
}

/** A gull seen from any side: a pointed body and two long wings that bend at the middle. Local +z is the way it flies, +x its left. */
function gullShape(): THREE.InstancedBufferGeometry {
  const T: Parameters<typeof birdGeometry>[0] = [];
  const add = (a: number[], b: number[], c: number[], part: [number, number, number], shade: [number, number, number]) => T.push({ v: [a, b, c], part, shade });
  // body
  add([0, 0, 0.5], [-0.09, 0, 0.08], [0.09, 0, 0.08], [0, 0, 0], [0.1, 0, 0]);
  add([-0.09, 0, 0.08], [0, 0, -0.42], [0.09, 0, 0.08], [0, 0, 0], [0, 0.15, 0]);
  add([0, 0.07, 0.12], [0.07, 0, 0.1], [-0.07, 0, 0.1], [0, 0, 0], [0, 0, 0]);
  for (const s of [-1, 1]) {
    // inner wing, then the long outer wing with its dark tip
    add([s * 0.08, 0, 0.17], [s * 0.08, 0, -0.14], [s * 0.52, 0.03, -0.04], [0, 0, 0.5], [0, 0, 0]);
    add([s * 0.08, 0, 0.17], [s * 0.52, 0.03, -0.04], [s * 0.5, 0.03, 0.12], [0, 0.5, 0.5], [0, 0, 0]);
    add([s * 0.5, 0.03, 0.12], [s * 0.52, 0.03, -0.04], [s * 1.05, 0.0, -0.3], [0.5, 0.5, 1], [0.2, 0.2, 1]);
  }
  return birdGeometry(T);
}

/** A pigeon: a plump little diamond with a head that can dip and wings that open only when it flies. */
function pigeonShape(): THREE.InstancedBufferGeometry {
  const T: Parameters<typeof birdGeometry>[0] = [];
  const add = (a: number[], b: number[], c: number[], part: [number, number, number], shade: [number, number, number]) => T.push({ v: [a, b, c], part, shade });
  const nose = [0, 0.13, 0.17];
  const tail = [0, 0.11, -0.2];
  const l = [0.075, 0.1, 0.0];
  const rgt = [-0.075, 0.1, 0.0];
  const top = [0, 0.18, 0.03];
  const bot = [0, 0.05, 0.02];
  const z3: [number, number, number] = [0, 0, 0];
  add(nose, l, top, z3, [0.1, 0, 0.1]);
  add(nose, top, rgt, z3, [0.1, 0.1, 0]);
  add(nose, bot, l, z3, z3);
  add(nose, rgt, bot, z3, z3);
  add(tail, top, l, z3, [0.2, 0.1, 0]);
  add(tail, rgt, top, z3, [0.2, 0, 0.1]);
  add(tail, l, bot, z3, [0.2, 0, 0]);
  add(tail, bot, rgt, z3, [0.2, 0, 0]);
  // the head, a small pyramid on the front that dips when it pecks
  const h0 = [0, 0.2, 0.13];
  const hn = [0, 0.19, 0.24];
  const hl = [0.04, 0.17, 0.1];
  const hr = [-0.04, 0.17, 0.1];
  const hb = [0, 0.12, 0.13];
  const hp: [number, number, number] = [1, 1, 1];
  const hs: [number, number, number] = [0.55, 0.55, 0.55];
  add(h0, hl, hn, hp, hs);
  add(h0, hn, hr, hp, hs);
  add(hn, hl, hb, hp, [0.9, 0.55, 0.55]);
  add(hn, hb, hr, hp, [0.9, 0.55, 0.55]);
  add(h0, hr, hl, hp, hs);
  // wings, folded to a sliver until it flies (the shader widens them)
  for (const s of [-1, 1]) add([s * 0.05, 0.15, 0.06], [s * 0.05, 0.15, -0.1], [s * 0.3, 0.15, -0.1], [0, 0, 2], [0.1, 0.1, 0.4]);
  return birdGeometry(T);
}

// ---------------------------------------------------------------------------------------------------------------------
// the shaders

const COMMON_VERT = /* glsl */ `
  attribute float aPart;
  attribute float aShade;
  uniform float uTime;
  uniform float uNight;
  uniform float uGloom;
  varying float vShade;
  #include <fog_pars_vertex>

  // the bird's own frame: +z where it is heading, +x its left, banked into the turn
  vec3 place(vec3 local, vec3 centre, vec3 ahead, float bank) {
    vec3 f = normalize(vec3(ahead.x - centre.x, 0.0, ahead.z - centre.z) + vec3(0.0001, 0.0, 0.0));
    vec3 right = vec3(-f.z, 0.0, f.x);
    float cb = cos(bank);
    float sb = sin(bank);
    vec3 r2 = right * cb - vec3(0.0, 1.0, 0.0) * sb;
    vec3 u2 = vec3(0.0, 1.0, 0.0) * cb + right * sb;
    return centre - r2 * local.x + u2 * local.y + f * local.z;
  }
`;

const GULL_VERT = /* glsl */ `
  attribute vec4 aOrbit;   // centre x, centre z, radius, height
  attribute vec4 aMotion;  // turn rate, phase, size, hardiness
  ${COMMON_VERT}
  vec3 flight(float t) {
    float a = aMotion.y + aMotion.x * t;
    float r = aOrbit.z * (1.0 + 0.14 * sin(t * 0.11 + aMotion.y * 3.0));
    float y = aOrbit.w + 1.6 * sin(t * 0.27 + aMotion.y * 5.0);
    return vec3(aOrbit.x + cos(a) * r, y, aOrbit.y + sin(a) * r);
  }
  void main() {
    // up in the air only while the weather and the hour allow it
    float presence = (1.0 - 0.6 * uGloom) * (1.0 - smoothstep(0.45, 0.8, uNight));
    float vis = smoothstep(aMotion.w * 0.9, aMotion.w * 0.9 + 0.08, presence);
    vec3 p = flight(uTime);
    vec3 q = flight(uTime + 0.3);
    // mostly gliding, now and then a few beats
    float beat = smoothstep(0.6, 0.85, sin(uTime * 0.31 + aMotion.y * 7.0));
    float flap = mix(0.07, sin(uTime * 8.5 + aMotion.y * 11.0) * 0.5, beat);
    vec3 local = position * aMotion.z * vis;
    local.y += aPart * flap * aMotion.z * vis;
    float bank = sign(aMotion.x) * 0.38;
    vec3 world = place(local, p, q, bank);
    vShade = aShade;
    vec4 mvPosition = viewMatrix * vec4(world, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const PIGEON_VERT = /* glsl */ `
  attribute vec4 aHome;    // x, z, height of the paving, walk radius
  attribute vec4 aWalk;    // walk rate, phase, size, hardiness
  attribute vec4 aFlush;   // period, lag, circle angle, circle radius
  attribute vec3 aLift;    // climb, and the middle of the square it circles
  ${COMMON_VERT}
  float upAt(float t) {
    float u = mod(t + aFlush.y, aFlush.x);
    return u < ${FLUSH.up.toFixed(2)} ? sin(3.14159265 * u / ${FLUSH.up.toFixed(2)}) : 0.0;
  }
  vec3 where(float t) {
    float a = aWalk.y + aWalk.x * t;
    vec3 g = vec3(aHome.x + cos(a) * aHome.w, aHome.z, aHome.y + sin(a) * aHome.w);
    float up = upAt(t);
    if (up <= 0.0) return g;
    float u = mod(t + aFlush.y, aFlush.x);
    float b = aFlush.z + u * 1.6;
    vec3 loop = vec3(aLift.y + cos(b) * aFlush.w, 0.0, aLift.z + sin(b) * aFlush.w);
    float k = smoothstep(0.0, 1.0, up);
    return vec3(mix(g.x, loop.x, k), g.y + up * aLift.x * ${FLUSH.lift.toFixed(2)}, mix(g.z, loop.z, k));
  }
  void main() {
    float presence = (1.0 - 0.25 * uGloom) * (1.0 - smoothstep(0.35, 0.65, uNight));
    float vis = smoothstep(aWalk.w * 0.9, aWalk.w * 0.9 + 0.08, presence);
    float up = upAt(uTime);
    vec3 p = where(uTime);
    vec3 q = where(uTime + 0.3);
    // on the ground it pecks now and then; in the air the wings open and beat
    float peck = pow(max(0.0, sin(uTime * 1.9 + aWalk.y * 9.0)), 5.0) * (1.0 - smoothstep(0.0, 0.1, up));
    vec3 local = position * aWalk.z * vis;
    if (aPart > 1.5) {
      local.x *= mix(0.12, 1.0, smoothstep(0.0, 0.25, up));
      local.y += sin(uTime * 22.0 + aWalk.y * 5.0) * 0.12 * up * vis;
    } else if (aPart > 0.5) {
      local.y -= peck * 0.1 * vis;
      local.z += peck * 0.05 * vis;
    }
    // a flushed bird leans into its circle; a walker stays upright
    float bank = up * 0.45;
    vec3 world = place(local, p, q, bank);
    vShade = aShade;
    vec4 mvPosition = viewMatrix * vec4(world, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const FRAG = /* glsl */ `
  uniform vec3 uTop;
  uniform vec3 uTopDark;
  uniform vec3 uUnder;
  uniform vec3 uUnderDark;
  uniform float uNight;
  uniform float uGloom;
  varying float vShade;
  #include <fog_pars_fragment>
  void main() {
    vec3 col = gl_FrontFacing ? mix(uTop, uTopDark, vShade) : mix(uUnder, uUnderDark, vShade);
    // the light the town has: dim at dusk, dim under cloud
    col *= mix(1.0, 0.3, uNight) * (1.0 - 0.22 * uGloom);
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

export interface Birds {
  group: THREE.Group;
  /** gulls in the air, gulls on the posts, pigeons */
  counts: { gulls: number; perched: number; pigeons: number };
  /** triangles drawn (for the performance report) */
  triangles: number;
  dispose(): void;
}

export function buildBirds(layout: TownLayout, surface: Surface): Birds {
  const plan = planBirds(layout, surface);
  const group = new THREE.Group();
  group.name = "birds";
  const disposables: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(x: T): T => (disposables.push(x), x);
  let triangles = 0;

  const material = (vertexShader: string, top: string, topDark: string, under: string, underDark: string) => {
    const uniforms = THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      { uTop: { value: new THREE.Color(top) }, uTopDark: { value: new THREE.Color(topDark) }, uUnder: { value: new THREE.Color(under) }, uUnderDark: { value: new THREE.Color(underDark) } },
    ]);
    uniforms.uTime = U.time;
    uniforms.uNight = U.night;
    uniforms.uGloom = U.gloom;
    return own(new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader: FRAG, side: THREE.DoubleSide, fog: true }));
  };

  function flock<T>(geo: THREE.InstancedBufferGeometry, mat: THREE.ShaderMaterial, name: string, members: T[], fill: Record<string, [number, (m: T) => number[]]>) {
    if (!members.length) return;
    own(geo);
    for (const [key, [size, make]] of Object.entries(fill)) {
      const data = new Float32Array(members.length * size);
      members.forEach((m, i) => data.set(make(m), i * size));
      geo.setAttribute(key, new THREE.InstancedBufferAttribute(data, size));
    }
    geo.instanceCount = members.length;
    const mesh = new THREE.Mesh(geo, mat);
    // the shader places each bird, so the bounds of the base shape say nothing about where they are
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.name = name;
    group.add(mesh);
    triangles += (geo.getAttribute("position").count / 3) * members.length;
  }

  flock(gullShape(), material(GULL_VERT, "#c9ced3", "#2b2e35", "#f3f1ec", "#4a4d55"), "gulls", plan.gulls, {
    aOrbit: [4, (g) => [g.cx, g.cz, g.r, g.y]],
    aMotion: [4, (g) => [g.w, g.phase, g.size, g.hardy]],
  });
  flock(pigeonShape(), material(PIGEON_VERT, "#7f8893", "#3f6a60", "#aeb4bb", "#8b97a0"), "pigeons", plan.pigeons, {
    aHome: [4, (p) => [p.x, p.z, p.y, p.walk]],
    aWalk: [4, (p) => [p.w, p.phase, p.size, p.hardy]],
    aFlush: [4, (p) => [p.period, p.lag, p.spread[0], p.spread[1]]],
    aLift: [3, (p) => [p.spread[2], p.sx, p.sz]],
  });

  // the gulls that stand on the pier: still, merged into one small mesh
  if (plan.perches.length) {
    const b = new Batch();
    for (const s of plan.perches) {
      b.frame(s.x, s.y, s.z, s.heading, () => {
        b.ball(0, 0.2, 0, 0.12, 0.13, 0.27, "#ecebe6");
        b.ball(0, 0.27, -0.05, 0.12, 0.07, 0.2, "#a9b0b8");
        b.ball(0, 0.38, 0.19, 0.065, 0.07, 0.07, "#f1f0ec");
        b.box(0, 0.37, 0.25, 0.03, 0.025, 0.1, "#d9a02b");
        b.box(0, 0.19, -0.3, 0.12, 0.04, 0.2, "#2f333b");
        for (const sx of [-0.05, 0.05]) b.box(sx, 0, 0.0, 0.02, 0.1, 0.02, "#c98b4b");
      });
    }
    const geo = own(b.geometry());
    triangles += b.triangles;
    const mesh = new THREE.Mesh(geo, own(solid()));
    mesh.name = "perched-gulls";
    mesh.castShadow = true;
    group.add(mesh);
  }

  return {
    group,
    counts: { gulls: plan.gulls.length, perched: plan.perches.length, pigeons: plan.pigeons.length },
    triangles: Math.round(triangles),
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
