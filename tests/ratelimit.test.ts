import { describe, expect, it } from "vitest";
import { clientKey, rateLimit } from "@/server/ratelimit";

const req = (h: Record<string, string>) => new Request("http://x.example/", { headers: h });

describe("who a request comes from", () => {
  it("prefers Cloudflare's real-visitor header, which a client can't forge through the proxy", () => {
    expect(clientKey(req({ "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.1, 10.0.0.1" }))).toBe("203.0.113.9");
    expect(clientKey(req({ "cf-connecting-ip": "2001:db8::1" }))).toBe("2001:db8::1");
  });
  it("otherwise the first forwarded address, then X-Real-IP, then 'local'", () => {
    expect(clientKey(req({ "x-forwarded-for": "198.51.100.1, 10.0.0.1" }))).toBe("198.51.100.1");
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
