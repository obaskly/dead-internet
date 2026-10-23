import { beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";

beforeAll(() => {
  process.env.SESSION_SECRET = "test-session-secret-for-the-proxy-0123456789";
});

async function load() {
  const { proxy } = await import("../src/proxy");
  const { issueAdminCookie, ADMIN_COOKIE } = await import("@/server/operatorCookie");
  const call = (path: string, cookie?: string) => proxy(new NextRequest(`http://internal-host:8080${path}`, { headers: cookie ? { cookie } : {} }));
  return { call, ADMIN_COOKIE, operator: () => `${ADMIN_COOKIE}=${issueAdminCookie()}` };
}
const rewrittenTo = (r: Response) => {
  const v = r.headers.get("x-middleware-rewrite");
  return v ? new URL(v).pathname : null;
};
const passesThrough = (r: Response) => r.headers.get("x-middleware-next") === "1";

describe("the request proxy keeps the operator panel away from strangers", () => {
  it("serves a stranger who asks for the panel the login page instead (an internal rewrite: no redirect, no Location, no panel)", async () => {
    const { call } = await load();
    const r = call("/control/panel");
    expect(rewrittenTo(r)).toBe("/control");
    expect(r.headers.get("location")).toBeNull(); // nothing that depends on the host name this server thinks it has
    expect(r.status).toBe(200);
  });

  it("treats a forged, expired, malformed or empty operator cookie as a stranger", async () => {
    const { call, ADMIN_COOKIE } = await load();
    for (const c of [`${ADMIN_COOKIE}=1`, `${ADMIN_COOKIE}=9999999999999.deadbeef`, `${ADMIN_COOKIE}=${Date.now() - 1000}.abc`, `${ADMIN_COOKIE}=`, `${ADMIN_COOKIE}=%E0%A4%A`, "other=thing", `${ADMIN_COOKIE}=garbage; di_session=x`]) {
      expect(rewrittenTo(call("/control/panel", c)), c).toBe("/control");
    }
  });

  it("lets the operator straight into the panel, and gives them the panel at /control too", async () => {
    const { call, operator } = await load();
    expect(passesThrough(call("/control/panel", operator()))).toBe(true);
    expect(rewrittenTo(call("/control", operator()))).toBe("/control/panel");
  });

  it("leaves the login form alone for strangers", async () => {
    const { call } = await load();
    expect(passesThrough(call("/control"))).toBe(true);
  });

  it("only guards those two paths", async () => {
    const { config } = await import("../src/proxy");
    expect(config.matcher).toEqual(["/control", "/control/panel"]);
  });
});
