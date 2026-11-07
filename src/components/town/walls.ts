import * as THREE from "three";
import { WORLD } from "@/lib/town";
import { Batch, rng, type Col } from "./batch";
import { GLSL_NOISE, glow, patch, solid, U } from "./materials";
import { glowMesh } from "./buildings";
import type { GlowRec } from "./facade";

/**
 * The three walls: west, east and north, far taller than anything in the town, running on out into the sea at the sides. Nobody has
 * climbed them or seen what is behind them, so the tops are lost in mist. They are plain geometry (one mesh) with the stone drawn by a
 * shader from the position on the wall, so a hundred-metre face costs no texture. One thing breaks them: an old doorway in the north wall,
 * at the end of the main avenue, filled in with brick.
 */

const WHITE = "#ffffff";
const STONE = "#8d8878";
const STONE_DARK = "#6e6a5e";
const STONE_LIGHT = "#a29c89";
const BRICK_A = "#8a4838";
const BRICK_B = "#a9604a";
const MORTAR = "#4a4038";
const IRON = "#2b2b2f";

/** The wall's stone: panels, seams, courses at the foot, stains running down, damp and moss, and a mist that takes the top. */
function wallMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 1, metalness: 0, flatShading: true });
  return patch(m, {
    key: "town-wall",
    uniforms: { uTime: U.time },
    vertexHead: "varying vec3 vWPos;",
    vertex: "vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;",
    fragHead: `
      varying vec3 vWPos;
      uniform float uTime;
      ${GLSL_NOISE}
      float lodFade(float px, float scale){ return 1.0 - smoothstep(0.2, 0.7, px * scale); }
    `,
    fragColor: `
      vec3 P = vWPos;
      vec3 an = abs(normalize(cross(dFdx(P), dFdy(P))));
      float u = an.x > 0.6 ? P.z : P.x;
      float v = P.y;
      if (an.y > 0.6) { u = P.x + P.z * 0.37; v = P.z - P.x * 0.37 + 40.0; }
      float px = length(fwidth(P));
      vec2 uv = vec2(u, v);

      // big panels, each a little different, with a faint seam between
      const vec2 PANEL = vec2(17.0, 23.0);
      vec2 cell = uv / PANEL;
      vec2 cid = floor(cell);
      vec2 cf = fract(cell);
      float tone = 0.93 + 0.14 * h21(cid * 1.7 + 5.3);
      vec2 ed = min(cf, 1.0 - cf) * PANEL;
      float seam = (1.0 - smoothstep(0.12, 0.5, min(ed.x, ed.y))) * lodFade(px, 1.6);

      float mott = fbm(uv * 0.05);
      vec3 c = vec3(0.30, 0.295, 0.285) * tone;
      c *= 0.88 + 0.24 * mott;
      c *= 1.0 + 0.10 * (vnoise(uv * 3.5) - 0.5) * lodFade(px, 3.5);
      c = mix(c, c * 0.45, seam * 0.5);

      // long stains running down the face
      float st = fbm(vec2(u * 0.55, v * 0.014 + 3.1));
      float stain = smoothstep(0.52, 0.78, st) * smoothstep(150.0, 8.0, v);
      c = mix(c, c * vec3(0.55, 0.52, 0.5), stain * 0.65);

      // the foot of the wall is cut stone in courses
      float foot = smoothstep(14.0, 9.0, v);
      vec2 bc = vec2(u / 2.6 + 0.5 * floor(v / 0.85), v / 0.85);
      vec2 bf = fract(bc);
      float mort = 1.0 - smoothstep(0.03, 0.1, min(min(bf.x, 1.0 - bf.x) * 2.6, min(bf.y, 1.0 - bf.y) * 0.85));
      vec3 fc = vec3(0.34, 0.325, 0.30) * (0.86 + 0.28 * h21(floor(bc) + 9.1)) * (0.9 + 0.2 * mott);
      fc = mix(fc, fc * 0.45, mort * lodFade(px, 8.0));
      c = mix(c, fc, foot);

      // damp and moss where the grass meets it
      float damp = smoothstep(18.0, 0.5, v + (fbm(vec2(u * 0.35, 0.0)) - 0.5) * 12.0);
      float patchy = smoothstep(0.35, 0.65, fbm(vec2(u * 0.2, v * 0.12)));
      c = mix(c, vec3(0.085, 0.12, 0.055) * (0.8 + 0.4 * fbm(uv * 0.6)), damp * 0.55 * patchy);
      c *= 1.0 - 0.45 * smoothstep(5.0, 0.0, v);
      diffuseColor.rgb = c;
    `,
    fragFog: `
      #ifdef USE_FOG
        float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
        // the top of the wall is lost in a slow mist, and so are the far ends that run out to sea
        float drift = fbm(vec2((vWPos.x + vWPos.z) * 0.018, vWPos.y * 0.025 - uTime * 0.012)) - 0.5;
        float mist = smoothstep(88.0, 166.0, vWPos.y + drift * 46.0);
        float ends = smoothstep(${(WORLD.wallEnd - 64).toFixed(1)}, ${(WORLD.wallEnd + 4).toFixed(1)}, vWPos.z);
        fogFactor = max(fogFactor, max(mist * 0.97, ends));
        gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogFactor);
      #endif
    `,
  });
}

/** A convex outline in the x-y plane (counter-clockwise, seen from +z) pushed out from z0 to z1. */
function prism(b: Batch, pts: [number, number][], z0: number, z1: number, col: Col, side: Col = col) {
  const n = pts.length;
  for (let i = 1; i < n - 1; i++) b.tri([pts[0][0], pts[0][1], z1], [pts[i][0], pts[i][1], z1], [pts[i + 1][0], pts[i + 1][1], z1], col);
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const c = pts[(i + 1) % n];
    b.quad([a[0], a[1], z0], [c[0], c[1], z0], [c[0], c[1], z1], [a[0], a[1], z1], side, 1);
  }
}

/** Where the pilasters stand along a wall: the same spacing on every side, so the three read as one work. */
const RIBS = [-124, -72, -20, 32, 84];
const RIBS_SIDE = [-58, -6, 46, 98, 150, 202];

function shell(): Batch {
  const b = new Batch();
  b.ao = 0;
  b.jitter = 0;
  const { west: W, east: E, north: N, wallEnd: END, wallThick: T, wallHeight: H } = WORLD;
  const y0 = -14;
  const h = H - y0;
  b.slab(W - T, N - T, W, END, y0, h, WHITE);
  b.slab(E, N - T, E + T, END, y0, h, WHITE);
  b.slab(W, N - T, E, N, y0, h, WHITE);
  // pilasters: tall ribs that carry the eye up
  const rib = 7;
  const out = 3;
  for (const x of RIBS) b.slab(x - rib / 2, N, x + rib / 2, N + out, y0, h, WHITE);
  for (const z of RIBS_SIDE) {
    b.slab(W, z - rib / 2, W + out, z + rib / 2, y0, h, WHITE);
    b.slab(E - out, z - rib / 2, E, z + rib / 2, y0, h, WHITE);
  }
  // a battered plinth and one string course, all the way along
  b.slab(W, N, E, N + 1.4, y0, 4 - y0, WHITE);
  b.slab(W, N, W + 1.4, END, y0, 4 - y0, WHITE);
  b.slab(E - 1.4, N, E, END, y0, 4 - y0, WHITE);
  b.slab(W, N, E, N + 0.8, 12, 0.9, WHITE);
  b.slab(W, N, W + 0.8, END, 12, 0.9, WHITE);
  b.slab(E - 0.8, N, E, END, 12, 0.9, WHITE);
  return b;
}

/** The old doorway in the north wall: a stone surround and arch, filled in with brick, hinges still on the wall beside it. */
/** The street lamp by the old door, in the door's own frame (x along the wall, z out towards the town). */
const LAMP = { lx: -7.4, lz: 4.4, h: 5.4 } as const;

/** A soft warm wash: on the ground in front of the door and up the wall round it, only at night. */
function wash(alpha: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -6,
    polygonOffsetUnits: -6,
    side: THREE.DoubleSide,
    uniforms: { uNight: U.lamp, uAlpha: { value: alpha } },
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: `
      varying vec2 vUv; uniform float uNight; uniform float uAlpha;
      void main(){
        float r = length(vUv - 0.5) * 2.0;
        float a = pow(clamp(1.0 - r, 0.0, 1.0), 1.7) * uAlpha * smoothstep(0.1, 0.7, uNight);
        if (a < 0.004) discard;
        gl_FragColor = vec4(vec3(1.0, 0.74, 0.42) * a, 1.0);
      }`,
  });
}

function doorway(): Batch {
  const b = new Batch();
  b.ao = 0.12;
  b.aoHeight = 1.6;
  b.jitter = 0.03;
  const r = rng("the-old-door");
  const hw = 3.4;
  const spring = 7.2;
  const rim = 1.3;
  b.frame(WORLD.doorX, 0, WORLD.north, 0, () => {
    // steps up to a door that no longer opens
    b.box(0, 0, 0.9, 10.4, 0.6, 1.8, STONE_DARK);
    b.box(0, 0, 2.0, 9.4, 0.4, 1.5, STONE);
    b.box(0, 0, 3.0, 8.4, 0.2, 1.4, STONE_DARK);

    // the surround: two jambs and an arch of wedge stones, the keystone a little proud
    for (const s of [-1, 1]) b.box(s * (hw + rim / 2), 0, 0.35, rim, spring, 0.7, STONE_LIGHT);
    const n = 11;
    for (let i = 0; i < n; i++) {
      const a0 = (Math.PI * i) / n;
      const a1 = (Math.PI * (i + 1)) / n;
      const key = i === (n - 1) / 2;
      const ro = hw + rim + (key ? 0.7 : 0);
      const pts: [number, number][] = [
        [Math.cos(a0) * hw, spring + Math.sin(a0) * hw],
        [Math.cos(a0) * ro, spring + Math.sin(a0) * ro],
        [Math.cos(a1) * ro, spring + Math.sin(a1) * ro],
        [Math.cos(a1) * hw, spring + Math.sin(a1) * hw],
      ];
      prism(b, pts, 0, key ? 0.95 : 0.7, i % 2 ? STONE_LIGHT : STONE, STONE_DARK);
    }

    // what fills it: dark mortar, then rows of brick, laid short of the arch
    const outline: [number, number][] = [[-hw, 0], [hw, 0], [hw, spring]];
    for (let i = 1; i < 16; i++) {
      const a = (Math.PI * i) / 16;
      outline.push([Math.cos(a) * hw, spring + Math.sin(a) * hw]);
    }
    outline.push([-hw, spring]);
    prism(b, outline, 0.02, 0.2, MORTAR);
    const rowH = 0.38;
    const bw = 0.95;
    for (let row = 0; row * rowH + 0.3 < spring + hw - 0.1; row++) {
      const y = 0.06 + row * rowH;
      const top = y + 0.3;
      const half = top <= spring ? hw : Math.sqrt(Math.max(0, hw * hw - (top - spring) * (top - spring)));
      if (half < 0.4) break;
      const x0 = -half;
      let x = x0 - (row % 2 ? bw / 2 : 0);
      while (x < half - 0.05) {
        const a = Math.max(x, x0);
        const z = Math.min(x + bw - 0.08, half - 0.04);
        if (z - a > 0.22) {
          const c = r() < 0.12 ? BRICK_B : BRICK_A;
          b.box((a + z) / 2, y, 0.2 + 0.07, z - a, 0.3, 0.14, c, { top: c });
        }
        x += bw;
      }
    }
    // an iron lamp bracket beside the door, with no lamp on it
    const bx = hw + rim + 1.7;
    b.box(bx, 6.7, 0.5, 0.34, 0.34, 1.0, IRON);
    b.box(bx, 6.7, 1.1, 0.3, 0.3, 0.3, IRON);
    b.box(bx, 5.7, 1.1, 0.14, 1.0, 0.14, IRON);
    b.box(bx, 6.1, 0.3, 0.7, 1.2, 0.2, IRON);
    // a street lamp on the corner by the pavement, its arm over the steps: it comes on at dusk so the old door can be seen at night
    b.cyl(LAMP.lx, 0, LAMP.lz, 0.13, 0.09, LAMP.h, 6, IRON);
    b.cyl(LAMP.lx, 0, LAMP.lz, 0.24, 0.24, 0.4, 6, IRON);
    b.box(LAMP.lx + 0.9, LAMP.h - 0.05, LAMP.lz, 1.9, 0.1, 0.1, IRON);
    b.box(LAMP.lx + 1.7, LAMP.h - 0.2, LAMP.lz, 0.62, 0.14, 0.46, IRON);
    // weeds in the angle of the steps
    for (let i = 0; i < 9; i++) b.ball((r() - 0.5) * 9, 0.18, 1.3 + r() * 2.4, 0.3 + r() * 0.25, 0.22, 0.3, i % 3 ? "#58803c" : "#7a9a46", r() * 3);
  });
  return b;
}

export interface Walls {
  group: THREE.Group;
  triangles: number;
  dispose: () => void;
}

export function buildWalls(): Walls {
  const group = new THREE.Group();
  group.name = "walls";
  const stone = shell();
  const mat = wallMaterial();
  const mesh = new THREE.Mesh(stone.geometry(), mat);
  mesh.frustumCulled = false;
  group.add(mesh);

  const door = doorway();
  const doorMat = solid();
  const doorMesh = new THREE.Mesh(door.geometry(), doorMat);
  doorMesh.castShadow = true;
  doorMesh.receiveShadow = true;
  group.add(doorMesh);

  // the lamp's bulb, and the light it throws over the steps, the pavement and the brick
  const bulbs: GlowRec[] = [{ x: WORLD.doorX + LAMP.lx + 1.7, y: LAMP.h - 0.36, z: WORLD.north + LAMP.lz, rot: 0, sx: 0.3, sy: 0.08, sz: 0.4, col: "#ffd9a0" }];
  const glowMat = glow();
  const bulb = glowMesh(bulbs, glowMat);
  group.add(bulb);
  const floorMat = wash(0.62);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(26, 20).rotateX(-Math.PI / 2), floorMat);
  floor.position.set(WORLD.doorX - 2.4, 0.12, WORLD.north + 8);
  floor.renderOrder = 5;
  floor.frustumCulled = false;
  group.add(floor);
  const wallMat = wash(0.5);
  const face = new THREE.Mesh(new THREE.PlaneGeometry(24, 15), wallMat);
  face.position.set(WORLD.doorX - 1.6, 5.2, WORLD.north + 0.45);
  face.renderOrder = 5;
  face.frustumCulled = false;
  group.add(face);

  return {
    group,
    triangles: stone.triangles + door.triangles,
    dispose() {
      bulb.geometry.dispose();
      glowMat.dispose();
      floor.geometry.dispose();
      floorMat.dispose();
      face.geometry.dispose();
      wallMat.dispose();
      mesh.geometry.dispose();
      doorMesh.geometry.dispose();
      mat.dispose();
      doorMat.dispose();
    },
  };
}
