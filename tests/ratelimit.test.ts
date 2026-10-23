import { afterEach, describe, expect, it } from "vitest";
import { clientKey, clientSource, ORIGIN_SECRET_HEADER, rateLimit } from "@/server/ratelimit";

const req = (h: Record<string, string>) => new Request("http://x.example/", { headers: h });

afterEach(() => {
  delete process.env.CF_ORIGIN_SECRET;
});

describe("who a request comes from (origin secret not configured)", () => {
  it("takes Cloudflare's real-visitor header on trust, and says so", () => {
    expect(clientSource(req({}))).toBe("unverified");
    expect(clientKey(req({ "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.1, 10.0.0.1" }))).toBe("203.0.113.9");
    expect(clientKey(req({ "cf-connecting-ip": "2001:db8::1" }))).toBe("2001:db8::1");
  });
  it("otherwise the first X-Forwarded-For entry (Railway overwrites it; its last entry rotates through internal hops), then X-Real-IP, then 'local'", () => {
    expect(clientKey(req({ "x-forwarded-for": "198.51.100.1" }))).toBe("198.51.100.1");
    expect(clientKey(req({ "x-forwarded-for": "198.51.100.1, 10.0.0.1" }))).toBe("198.51.100.1");
    expect(clientKey(req({ "x-forwarded-for": "198.51.100.1, 10.0.0.1" }))).toBe(clientKey(req({ "x-forwarded-for": "198.51.100.1, 10.0.7.9" }))); // a rotating last hop doesn't split one visitor
    expect(clientKey(req({ "x-real-ip": "192.0.2.5" }))).toBe("192.0.2.5");
    expect(clientKey(req({}))).toBe("local");
  });
  it("ignores header values that aren't addresses (no junk becomes a rate-limit key)", () => {
    expect(clientKey(req({ "cf-connecting-ip": "<script>", "x-forwarded-for": "198.51.100.2" }))).toBe("198.51.100.2");
    expect(clientKey(req({ "x-forwarded-for": "not an ip at all, 1.2.3.4" }))).toBe("local");
    expect(clientKey(req({ "cf-connecting-ip": "", "x-forwarded-for": "" }))).toBe("local");
    expect(clientKey(req({ "cf-connecting-ip": "x".repeat(200) }))).toBe("local");
  });
  it("two visitors behind the same proxy hop get separate limits", () => {
    const a = clientKey(req({ "cf-connecting-ip": "203.0.113.10", "x-forwarded-for": "172.70.0.1" }));
    const b = clientKey(req({ "cf-connecting-ip": "203.0.113.11", "x-forwarded-for": "172.70.0.1" }));
    expect(a).not.toBe(b);
    for (let i = 0; i < 3; i++) expect(rateLimit(`t:${a}`, 3, 60_000).ok).toBe(true);
    expect(rateLimit(`t:${a}`, 3, 60_000).ok).toBe(false);
    expect(rateLimit(`t:${b}`, 3, 60_000).ok).toBe(true);
  });
});

describe("who a request comes from (origin secret configured)", () => {
  const SECRET = "s3cret-origin-value";

  it("trusts CF-Connecting-IP only on requests that carry the secret Cloudflare adds", () => {
    process.env.CF_ORIGIN_SECRET = SECRET;
    const viaCf = req({ "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "172.70.0.1", [ORIGIN_SECRET_HEADER]: SECRET });
    expect(clientSource(viaCf)).toBe("cloudflare");
    expect(clientKey(viaCf)).toBe("203.0.113.9");
  });
  it("a forged CF-Connecting-IP sent straight to the origin is ignored, so it can't dodge the per-address limits", () => {
    process.env.CF_ORIGIN_SECRET = SECRET;
    const forged = (ip: string) => req({ "cf-connecting-ip": ip, "x-forwarded-for": "198.51.100.77, 10.8.0.3" });
    expect(clientSource(forged("1.1.1.1"))).toBe("direct");
    // every forged value collapses onto the address the platform proxy really saw
    expect(clientKey(forged("1.1.1.1"))).toBe("198.51.100.77");
    expect(clientKey(forged("2.2.2.2"))).toBe("198.51.100.77");
    for (let i = 0; i < 3; i++) expect(rateLimit(`forge:${clientKey(forged(`9.9.9.${i}`))}`, 3, 60_000).ok).toBe(true);
    expect(rateLimit(`forge:${clientKey(forged("9.9.9.99"))}`, 3, 60_000).ok).toBe(false);
  });
  it("a wrong or empty secret is treated as direct", () => {
    process.env.CF_ORIGIN_SECRET = SECRET;
    expect(clientSource(req({ [ORIGIN_SECRET_HEADER]: "nope" }))).toBe("direct");
    expect(clientSource(req({ [ORIGIN_SECRET_HEADER]: "" }))).toBe("direct");
    expect(clientSource(req({ [ORIGIN_SECRET_HEADER]: SECRET.slice(0, -1) }))).toBe("direct");
    expect(clientSource(req({ [ORIGIN_SECRET_HEADER]: ` ${SECRET} ` }))).toBe("cloudflare"); // proxies may pad header values
  });
  it("direct requests with no forwarding headers at all share one 'local' bucket (nothing forgeable becomes a key)", () => {
    process.env.CF_ORIGIN_SECRET = SECRET;
    expect(clientKey(req({ "cf-connecting-ip": "1.1.1.1" }))).toBe("local");
  });
});
