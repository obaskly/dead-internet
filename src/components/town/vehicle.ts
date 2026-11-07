import * as THREE from "three";
import { Batch } from "./batch";
import { glowMesh } from "./buildings";
import { makeCtx, type Ctx } from "./facade";
import { U, glow, solid, windows } from "./materials";

/**
 * What every road vehicle in the town is made of: a body in one merged mesh (with dark lenses), the lit windows, the lamp glows and the
 * wedges of light each headlamp throws on the road. The lamps and their light are one child group that is switched off while a vehicle is
 * parked, so one vehicle can be driven and parked without being built twice. Used by the buses (traffic.ts) and by the residents' own
 * cars, motorbikes and bicycles (rides.ts).
 */

/** A patch of light on the road ahead of one lamp, in the vehicle's frame (+z ahead). `x` is the lamp's place across the front. */
export interface Beam {
  x: number;
  z: number;
  len: number;
  wide: number;
  /** a small turn outwards, so two lamps light two patches and not one blur */
  yaw: number;
}

/** Soft wedges of light on the road ahead of a vehicle; only there when it is dark or gloomy. */
export function headlightMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -8,
    polygonOffsetUnits: -8,
    uniforms: { uLamp: U.lamp },
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: `
      varying vec2 vUv; uniform float uLamp;
      void main(){
        float along = vUv.y;
        float across = abs(vUv.x - 0.5) * 2.0;
        float spread = mix(0.35, 1.0, along);
        float a = (1.0 - along) * (1.0 - along) * clamp(1.0 - across / spread, 0.0, 1.0) * 0.5 * smoothstep(0.15, 0.7, uLamp);
        if (a < 0.004) discard;
        gl_FragColor = vec4(vec3(1.0, 0.93, 0.74) * a, 1.0);
      }`,
  });
}

/** The beams of a vehicle with two headlamps: one patch of light per lamp, a little apart. */
export function twinBeams(lampX: number, z: number, len: number, wide: number, yaw: number): Beam[] {
  return [
    { x: -lampX, z, len, wide, yaw },
    { x: lampX, z, len, wide, yaw: -yaw },
  ];
}

export interface VehicleKit {
  /** build one vehicle at the origin facing +z. `draw` draws it into a context, lit or with dark lenses. */
  make(draw: (c: Ctx, lit: boolean) => void, name: string, beams: Beam[]): THREE.Group;
  triangles(): number;
  dispose(): void;
}

/** Switch a vehicle's lamps (glow and light on the road) on or off: a parked one has them off. */
export function setLamps(g: THREE.Group, on: boolean): void {
  const l = g.getObjectByName("lamps");
  if (l) l.visible = on;
}

export function vehicleKit(): VehicleKit {
  const disposables: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(x: T): T => (disposables.push(x), x);
  let triangles = 0;
  const bodyMat = own(solid());
  const glowMat = own(glow());
  const paneMat = own(windows());
  const beamMat = own(headlightMaterial());
  const beamGeo = own(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0, 0, 0.5));

  function make(draw: (c: Ctx, lit: boolean) => void, name: string, beams: Beam[]): THREE.Group {
    // the body is drawn with dark lenses; the same vehicle drawn lit supplies only the glows that sit over them
    const b = new Batch();
    const c = makeCtx(b, name, "place", "#808080");
    draw(c, false);
    const lit = makeCtx(new Batch(), name, "place", "#808080");
    draw(lit, true);

    const g = new THREE.Group();
    g.name = name;
    const geo = own(b.geometry());
    triangles += b.triangles;
    const body = new THREE.Mesh(geo, bodyMat);
    body.castShadow = true;
    body.receiveShadow = true;
    g.add(body);
    if (c.wins.length) {
      const paneGeo = own(new THREE.PlaneGeometry(1, 1));
      const state = new Float32Array(c.wins.length * 2);
      const mtx = new THREE.Matrix4();
      const q = new THREE.Quaternion();
      const up = new THREE.Vector3(0, 1, 0);
      const pos = new THREE.Vector3();
      const sc = new THREE.Vector3();
      const panes = new THREE.InstancedMesh(paneGeo, paneMat, c.wins.length);
      c.wins.forEach((w, i) => {
        q.setFromAxisAngle(up, w.rot);
        mtx.compose(pos.set(w.x, w.y, w.z), q, sc.set(w.w, w.h, 1));
        panes.setMatrixAt(i, mtx);
        // a bus is always lit inside
        state[i * 2] = 1;
        state[i * 2 + 1] = w.rand;
      });
      paneGeo.setAttribute("aWin", new THREE.InstancedBufferAttribute(state, 2));
      panes.instanceMatrix.needsUpdate = true;
      panes.computeBoundingSphere();
      g.add(panes);
      own(panes);
    }
    const lamps = new THREE.Group();
    lamps.name = "lamps";
    if (lit.glows.length) {
      const lights = glowMesh(lit.glows, glowMat);
      own(lights.geometry);
      own(lights);
      lamps.add(lights);
    }
    for (const be of beams) {
      const m = new THREE.Mesh(beamGeo, beamMat);
      m.position.set(be.x, 0.12, be.z);
      m.rotation.y = be.yaw;
      m.scale.set(be.wide, 1, be.len);
      m.renderOrder = 6;
      m.frustumCulled = false;
      m.name = `${name}-beam`;
      lamps.add(m);
    }
    g.add(lamps);
    return g;
  }

  return {
    make,
    triangles: () => triangles,
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
