import * as THREE from "three";
import type { Weather } from "@/lib/weather";
import { GLSL_NOISE, U } from "./materials";

/**
 * The sky: a gradient dome with drifting clouds, stars, a sun that really rises in the east and sets in the west, and a moon whose phase is
 * the real one for the date. Nothing is a texture; the whole thing is one shader on one sphere that follows the camera.
 * `update(now)` returns what the rest of the scene needs to match it (light colours, fog) and writes the shared uniforms.
 */

export interface SkyLook {
  /** 0 by day .. 1 in the dark */
  night: number;
  day: number;
  dawn: number;
  /** the colour of the sky at the horizon: the fog and the clear colour */
  horizon: THREE.Color;
  /** where the sun light comes from (a point, for a directional light aimed at the town) */
  sunPos: THREE.Vector3;
  sunColour: THREE.Color;
  sunIntensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
}

const smooth = (x: number, a: number, b: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const C = (h: string) => new THREE.Color(h);
const NIGHT_H = C("#101c33");
const DAY_H = C("#9cc7de");
const DAWN_H = C("#e59a6b");
const NIGHT_Z = C("#050912");
const DAY_Z = C("#4f90c8");
const DAWN_Z = C("#6b7fb0");
// under cloud and in mist the sky goes to grey: a pale one by day, a dark one by night
const GREY_DAY = C("#a7b1b8");
const GREY_ZENITH = C("#7f8d99");
const MIST_DAY = C("#cdd3d6");
const tmp = new THREE.Color();

/** 0 = new moon, 0.5 = full; counted from a known new moon (6 January 2000, 18:14 UTC). */
export function moonPhase(now: number): number {
  const synodic = 29.530588853;
  const days = (now - Date.UTC(2000, 0, 6, 18, 14)) / 86400000;
  return ((days % synodic) + synodic) % synodic / synodic;
}

/** The target of the sun's light: the middle of the town. */
export const SUN_TARGET = new THREE.Vector3(-25, 0, 5);

export class Sky {
  readonly mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;
  private geo: THREE.SphereGeometry;
  private u: Record<string, THREE.IUniform>;
  private look: SkyLook = {
    night: 0,
    day: 1,
    dawn: 0,
    horizon: new THREE.Color(),
    sunPos: new THREE.Vector3(),
    sunColour: new THREE.Color(),
    sunIntensity: 1,
    hemiSky: new THREE.Color(),
    hemiGround: new THREE.Color("#4a5a3a"),
    hemiIntensity: 1,
  };

  constructor(radius = 700) {
    this.geo = new THREE.SphereGeometry(radius, 32, 20);
    this.u = {
      uTime: U.time,
      uHorizon: U.horizon,
      uZenith: U.zenith,
      uNight: U.night,
      uSun: { value: new THREE.Vector3(0, 1, 0) },
      uMoon: { value: new THREE.Vector3(0, -1, 0) },
      uPhase: { value: 0.5 },
      uDawn: { value: 0 },
      uClouds: { value: 0.5 },
      uClear: { value: 1 },
      uSunCol: U.sunCol,
    };
    this.mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: this.u,
      vertexShader: `
        varying vec3 vDir;
        void main(){
          vDir = normalize(position);
          vec4 p = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * p;
          gl_Position.z = gl_Position.w * 0.99999;
        }`,
      fragmentShader: `
        varying vec3 vDir;
        uniform float uTime, uNight, uPhase, uDawn, uClouds, uClear;
        uniform vec3 uHorizon, uZenith, uSun, uMoon, uSunCol;
        ${GLSL_NOISE}
        float h31(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }

        // the part of the moon that the sun lights, from the phase (0 new, 0.5 full)
        float moonDisc(vec3 d, float radius){
          vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), uMoon));
          vec3 up = cross(uMoon, right);
          vec2 p = vec2(dot(d - uMoon, right), dot(d - uMoon, up)) / radius;
          float r2 = dot(p, p);
          if (r2 >= 1.0) return 0.0;
          float z = sqrt(1.0 - r2);
          float phi = uPhase * 6.2831853;
          vec3 s = vec3(sin(phi), 0.0, -cos(phi));
          float lit = smoothstep(-0.03, 0.08, dot(vec3(p, z), s));
          float maria = 0.82 + 0.18 * vnoise(p * 4.0 + 3.0);
          return lit * maria * smoothstep(1.0, 0.92, sqrt(r2));
        }

        void main(){
          vec3 d = normalize(vDir);
          float up = clamp(d.y, -0.2, 1.0);
          float t = pow(clamp(up, 0.0, 1.0), 0.55);
          vec3 col = mix(uHorizon, uZenith, t);

          // warm haze round the sun at dawn and dusk
          float sd = max(dot(d, uSun), 0.0);
          col += vec3(1.0, 0.55, 0.28) * pow(sd, 5.0) * uDawn * (1.0 - clamp(up * 1.5, 0.0, 1.0));
          // the sun itself
          float disc = smoothstep(0.9993, 0.9997, sd);
          col += uSunCol * (disc * 2.2 + pow(sd, 90.0) * 0.55 + pow(sd, 14.0) * 0.12) * (1.0 - uNight) * uClear;

          // stars, only where it is dark and the sky is clear
          if (uNight > 0.3 && d.y > 0.0) {
            vec3 g = d * 210.0;
            float s = h31(floor(g));
            float star = step(0.9962, s) * smoothstep(0.0, 0.25, 1.0 - length(fract(g) - 0.5) * 1.8);
            float tw = 0.65 + 0.35 * sin(uTime * (1.5 + s * 5.0) + s * 60.0);
            col += vec3(0.85, 0.9, 1.0) * star * tw * smoothstep(0.3, 1.0, uNight) * (0.5 + d.y) * uClear;
          }

          // the moon
          if (uNight > 0.15 && uMoon.y > -0.1) {
            float m = moonDisc(d, 0.045);
            float halo = pow(max(dot(d, uMoon), 0.0), 220.0) * 0.18;
            col += (vec3(0.86, 0.9, 1.0) * m * 1.15 * uNight + vec3(0.5, 0.6, 0.85) * halo * uNight) * uClear;
          }

          // clouds: slow, flat, thinning towards the horizon
          if (uClouds > 0.02 && d.y > 0.01) {
            vec2 cp = d.xz / (d.y + 0.18) * 0.9 + vec2(uTime * 0.006, uTime * 0.002);
            float n = fbm(cp * 1.6) * 0.65 + fbm(cp * 4.0 + 7.0) * 0.35;
            float c = smoothstep(1.0 - uClouds * 0.6 - 0.12, 1.0 - uClouds * 0.6 + 0.2, n + 0.0) * smoothstep(0.01, 0.28, d.y);
            vec3 lit = mix(vec3(0.97, 0.98, 1.0), vec3(1.0, 0.7, 0.5), uDawn * 0.7);
            vec3 dark = mix(vec3(0.62, 0.68, 0.78), vec3(0.62, 0.45, 0.45), uDawn * 0.6);
            vec3 cc = mix(dark, lit, smoothstep(0.35, 0.8, n)) * (1.0 - uNight * 0.93);
            cc += vec3(0.02, 0.03, 0.06) * uNight;
            col = mix(col, cc, c * 0.92);
          }

          // a breath of noise so the gradient never bands
          col += (h31(vec3(gl_FragCoord.xy, uTime)) - 0.5) * 0.012;
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -10;
    this.mesh.name = "sky";
  }

  setClouds(cover: number) {
    this.u.uClouds.value = cover;
  }

  /** Keep the dome centred on the camera so it has no edge. */
  follow(camera: THREE.Camera) {
    this.mesh.position.copy(camera.position);
  }

  update(now: number, wx?: Weather): SkyLook {
    const d = new Date(now);
    const h = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
    const elev = Math.sin(((h - 6) / 12) * Math.PI);
    const day = smooth(elev, -0.15, 0.35);
    const dawn = Math.max(0, 1 - Math.abs(elev) * 4) * 0.8;
    const night = 1 - day;
    const az = ((h - 6) / 24) * Math.PI * 2;

    const L = this.look;
    L.night = night;
    L.day = day;
    L.dawn = dawn;
    L.horizon.copy(NIGHT_H).lerp(DAY_H, day).lerp(DAWN_H, dawn * 0.55);
    const zenith = U.zenith.value.copy(NIGHT_Z).lerp(DAY_Z, day).lerp(DAWN_Z, dawn * 0.4);
    const cover = wx?.cover ?? 0.25;
    const rain = wx?.rain ?? 0;
    const mist = wx?.mist ?? 0;
    const gloom = wx?.gloom ?? 0.2;
    if (wx) {
      // cloud greys the whole sky, rain darkens it, mist whitens the horizon and swallows the zenith
      L.horizon.lerp(tmp.copy(NIGHT_H).lerp(GREY_DAY, day), cover * 0.5 + rain * 0.22);
      L.horizon.lerp(tmp.copy(NIGHT_H).lerp(MIST_DAY, day * 0.9 + 0.1), mist * 0.85);
      zenith.lerp(tmp.copy(NIGHT_Z).lerp(GREY_ZENITH, day), cover * 0.55 + rain * 0.2);
      zenith.lerp(L.horizon, mist * 0.7);
    }
    this.u.uClear.value = 1 - Math.max(gloom * 0.9, mist * 0.95);
    this.u.uClouds.value = 0.12 + cover * 0.88;
    U.horizon.value.copy(L.horizon);
    U.night.value = night;

    // the sun crosses the south: east at six, high over the sea at noon, west at six in the evening
    L.sunPos.set(SUN_TARGET.x + Math.cos(az) * 220, 40 + Math.max(0.15, elev) * 220, SUN_TARGET.z + Math.sin(az) * 120 + 60);
    const sunDir = this.u.uSun.value as THREE.Vector3;
    sunDir.set(Math.cos(az), elev, Math.sin(az) * 0.6).normalize();
    (this.u.uMoon.value as THREE.Vector3).copy(sunDir).multiplyScalar(-1);
    this.u.uPhase.value = moonPhase(now);
    this.u.uDawn.value = dawn;
    U.sunDir.value.copy(L.sunPos).sub(SUN_TARGET).normalize();

    // under cloud the sun is a weaker, softer light and the sky itself does more of the lighting
    L.sunIntensity = (0.5 + day * 1.8) * (1 - 0.78 * gloom) * (1 - 0.25 * mist);
    if (dawn > 0.3) L.sunColour.set("#ffc58a");
    else if (day > 0.5) L.sunColour.set("#fff1d6");
    else L.sunColour.set("#9fb4ff");
    U.sunCol.value.copy(L.sunColour);
    L.hemiSky.set("#cfe6ff").lerp(C("#5a6fa0"), night * 0.75).lerp(tmp.set("#c4ccd3"), gloom * 0.7 * (1 - night));
    L.hemiIntensity = (0.7 + day * 0.4) * (1 + 0.2 * gloom + 0.1 * mist);
    void zenith;
    return L;
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
  }
}
