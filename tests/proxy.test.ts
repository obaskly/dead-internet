import { beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

beforeAll(() => {
  process.env.SESSION_SECRET = "test-session-secret-for-the-proxy-0123456789";
});

async function load() {
  const { proxy } = await import("../src/proxy");
  const { issueAdminCookie, ADMIN_COOKIE } = await import("@/server/operatorCookie");
  const call = (path: string, cookie?: string, extra: Record<string, string> = {}) => proxy(new NextRequest(`http://internal-host:8080${path}`, { headers: { ...(cookie ? { cookie } : {}), ...extra } }));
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

  it("when Cloudflare is the only door, a request that skipped it finds no operator area at all (not even the login), whatever the cookie", async () => {
    const { call, operator } = await load();
    vi.stubEnv("CF_ORIGIN_SECRET", "an-origin-secret-for-the-proxy-test");
    try {
      for (const path of ["/control", "/control/panel"]) {
        expect(rewrittenTo(call(path)), path).toBe("/control/_not_here"); // a page that does not exist: a plain 404
        expect(rewrittenTo(call(path, operator())), `${path} with a valid operator cookie`).toBe("/control/_not_here");
        expect(rewrittenTo(call(path, undefined, { "x-di-origin": "guess" })), `${path} with a guessed secret`).toBe("/control/_not_here");
      }
      // through Cloudflare (it adds the secret) everything is as before
      const cf = { "x-di-origin": "an-origin-secret-for-the-proxy-test" };
      expect(rewrittenTo(call("/control/panel", undefined, cf))).toBe("/control");
      expect(rewrittenTo(call("/control", operator(), cf))).toBe("/control/panel");
      expect(passesThrough(call("/control", undefined, cf))).toBe(true);
      // break-glass
      vi.stubEnv("ADMIN_ALLOW_DIRECT", "1");
      expect(passesThrough(call("/control"))).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("only guards those two paths: every other path goes straight through, whatever the cookie or the host", async () => {
    const { call, operator } = await load();
    for (const path of ["/", "/town", "/u/mira_k", "/api/feed", "/control/", "/control/x", "/controls", "/api/admin/overview"]) {
      expect(passesThrough(call(path)), path).toBe(true);
      expect(passesThrough(call(path, operator())), `${path} (operator)`).toBe(true);
    }
    vi.stubEnv("CF_ORIGIN_SECRET", "an-origin-secret-for-the-proxy-test");
    try {
      expect(passesThrough(call("/town")), "not through Cloudflare, an ordinary page is still served").toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
    const { config } = await import("../src/proxy");
    const re = new RegExp(`^${config.matcher[0]}$`);
    expect(re.test("/control")).toBe(true);
    expect(re.test("/control/panel")).toBe(true);
    expect(re.test("/_next/static/chunks/a.js")).toBe(false);
    expect(re.test("/_next/image")).toBe(false);
  });

  it("answers a path that is not valid percent-encoding with a plain 400, for pages, the API, and the operator paths alike", async () => {
    const { call, operator } = await load();
    for (const path of ["/u/%E0%A4%A", "/u/%ff", "/u/%C0%AF", "/api/people/%E0%A4%A", "/p/%", "/nope%E0%A4%A", "/control/%ff", "/%"]) {
      for (const cookie of [undefined, operator()]) {
        const r = call(path, cookie);
        expect(r.status, path).toBe(400);
        expect(r.headers.get("x-middleware-next"), path).toBeNull();
        expect(r.headers.get("x-middleware-rewrite"), path).toBeNull();
        expect(await r.text()).toBe("Bad Request");
      }
    }
    // good encodings (including a multi-byte letter) are untouched
    for (const path of ["/u/%E0%A4%A4", "/t/caf%C3%A9", "/search?q=%E0%A4%A"]) expect(passesThrough(call(path)), path).toBe(true);
  });
});
