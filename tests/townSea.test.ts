import { describe, expect, it } from "vitest";
import { U, sea } from "@/components/town/materials";

describe("the sea", () => {
  it("shares the scene's clock, wind and sky uniforms (a cloned copy would freeze the water)", () => {
    const m = sea(74);
    for (const [name, shared] of Object.entries({ uTime: U.time, uWind: U.wind, uNight: U.night, uGloom: U.gloom, uSunDir: U.sunDir, uSunCol: U.sunCol, uHorizon: U.horizon, uZenith: U.zenith })) {
      expect(m.uniforms[name], name).toBe(shared);
    }
  });
});
