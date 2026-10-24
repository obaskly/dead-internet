import * as THREE from "three";
import { U } from "./materials";

/**
 * Rain. It is drawn on the screen, not in the town: one big triangle covering the view, with three layers of falling streaks computed in the
 * fragment shader from the clock. That costs one cheap pass and no geometry, looks the same from any height, and is switched off completely
 * (the mesh is hidden, so there is no draw call at all) while it is dry.
 */

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = position.xy * 0.5 + 0.5;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uRain;
  uniform float uAspect;
  uniform float uWind;
  uniform float uClose;
  uniform float uNight;
  uniform float uLayers;
  uniform float uWash;
  uniform vec3 uHorizon;
  varying vec2 vUv;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  // one sheet of streaks: tall thin cells, one streak (or none) in each, sliding down the screen
  float sheet(vec2 uv, float cols, float rows, float speed, float seed, float lean, float amount) {
    vec2 p = uv * vec2(cols, rows);
    p.x += p.y * lean;
    p.y += uTime * speed;
    vec2 id = floor(p);
    vec2 f = fract(p);
    float h = hash(id + seed);
    float h2 = hash(id * 1.37 + seed + 9.1);
    float centre = 0.2 + 0.6 * h;
    float across = abs(f.x - centre);
    // a streak is a short bright head with a fading tail
    float along = smoothstep(0.0, 0.12, f.y) * (1.0 - smoothstep(0.12, 0.75, f.y));
    float line = smoothstep(0.055, 0.0, across);
    return line * along * step(h2, amount);
  }

  void main() {
    if (uRain < 0.01 && uWash < 0.02) discard;
    vec2 uv = vec2(vUv.x * uAspect, vUv.y);
    float lean = 0.1 + uWind * 0.22;
    float amount = 0.28 + 0.62 * uRain;
    float a = sheet(uv, 62.0, 10.0, 7.5, 1.0, lean, amount) * 0.55;
    a += sheet(uv, 105.0, 16.0, 11.0, 2.0, lean * 1.15, amount) * 0.4;
    if (uLayers > 2.5) a += sheet(uv, 170.0, 24.0, 15.0, 3.0, lean * 1.3, amount) * 0.28;
    // far away the streaks thin to a haze; close in they are plain
    a *= uRain * uClose;
    a = clamp(a, 0.0, 0.7);
    vec3 col = mix(uHorizon * 1.1 + 0.05, vec3(0.88, 0.92, 1.0), 0.5 * (1.0 - uNight));
    // a thin grey veil over the whole view under cloud and mist: it takes the colour out of the town
    float w = uWash * (1.0 - 0.55 * uNight);
    float alpha = 1.0 - (1.0 - w) * (1.0 - a);
    vec3 veil = uHorizon * 0.9;
    gl_FragColor = vec4((veil * w * (1.0 - a) + col * a) / max(alpha, 0.0001), alpha);
  }
`;

export interface Rain {
  mesh: THREE.Mesh;
  /** how hard it rains, how near the camera is (0..1), the aspect ratio of the view, and how much grey veil lies over it; both 0 hides it */
  set(rain: number, close: number, aspect: number, wash: number): void;
  /** fewer streak sheets on slow machines */
  setLayers(n: 2 | 3): void;
  dispose(): void;
}

export function buildRain(): Rain {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const uniforms = {
    uTime: U.time,
    uRain: { value: 0 },
    uAspect: { value: 1.6 },
    uWind: U.wind,
    uClose: { value: 1 },
    uNight: U.night,
    uLayers: { value: 3 },
    uWash: { value: 0 },
    uHorizon: U.horizon,
  };
  const mat = new THREE.ShaderMaterial({ uniforms, vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthTest: false, depthWrite: false, fog: false });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 100;
  mesh.visible = false;
  mesh.name = "rain";
  return {
    mesh,
    set(rain, close, aspect, wash) {
      uniforms.uRain.value = rain;
      uniforms.uClose.value = close;
      uniforms.uAspect.value = aspect;
      uniforms.uWash.value = wash;
      mesh.visible = rain >= 0.01 || wash >= 0.02;
    },
    setLayers(n) {
      uniforms.uLayers.value = n;
    },
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}
