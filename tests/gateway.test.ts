import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiUnavailableError, estimateCost } from "@/server/llm/gateway";
import { LlmError, ZERO_USAGE, buildRequestBody } from "@/server/llm/provider";
import { cleanText, oneLine, safeSlice, wellFormed } from "@/server/util/text";
import { getSettings } from "@/server/settings";
import { ScriptedProvider, count, fakeKey, makeGateway, memDb, ok, setting } from "./helpers";

const req = (kind = "agent_turn") => ({ input: { system: [{ text: "s" }], user: "u" }, meta: { kind } });

const LONE = /\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f][0-9a-f]{2})|(?<!\\ud[89ab][0-9a-f]{2})\\ud[c-f][0-9a-f]{2}/i; // an unpaired surrogate escape in serialised JSON

describe("text that is safe to send to the API", () => {
  const emoji = "Great news 🏡 about the 👩🏽‍💻 harbour 🌊🌊";
  it("truncation never leaves half an emoji, at any cut position", () => {
    for (let n = 0; n <= emoji.length + 2; n++) {
      for (const out of [safeSlice(emoji, n), oneLine(emoji, n + 1), cleanText(emoji, n + 1)]) {
        expect(JSON.stringify({ t: out }), `cut ${n}`).not.toMatch(LONE);
        expect(out).toBe(wellFormed(out));
      }
    }
    expect(oneLine("🏡".repeat(100), 51).length).toBeLessThanOrEqual(51);
  });
  it("incoming text with unpaired surrogates is cleaned instead of stored", () => {
    expect(cleanText("ok \ud83c broken \udf0a end", 100)).toBe("ok  broken  end");
    expect(wellFormed("a\ud83cb")).toBe("a\ufffdb");
    expect(wellFormed("fine 🏡")).toBe("fine 🏡");
  });
  it("the request body sent to the provider is always valid JSON for the API, even if a prompt carries a lone surrogate", () => {
    const cut = "Great news 🏡 today".slice(0, 12); // the real-world failure: an emoji sliced in half
    const body = buildRequestBody({ model: "claude-haiku-5-5", effort: "low", thinking: "adaptive", maxTokens: 100, system: [{ text: `rules ${cut}`, cache: true }, { text: "persona \udc00" }], user: `feed: ${cut} and \ud83d` });
    expect(JSON.stringify(body)).not.toMatch(LONE);
    expect(JSON.parse(JSON.stringify(body)).messages[0].content).toContain("\ufffd");
    expect(body.messages).toHaveLength(1);
  });
});

describe("LLM gateway", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
  afterEach(() => vi.useRealTimers());

  it("uses the configured Haiku 5.5 model at low effort, omits temperature, and records real usage", async () => {
    const db = memDb();
    const p = new ScriptedProvider(() => ok("hi"));
    const { gateway } = makeGateway(db, p);
    const r = await gateway.request(req());
    expect(r.text).toBe("hi");
    const sent = p.calls[0].input;
    expect(sent.model).toBe("claude-haiku-5-5");
    expect(sent.effort).toBe("low");
    expect(JSON.stringify(sent)).not.toMatch(/temperature|top_p|top_k/);
    const row = db.prepare(`SELECT * FROM api_usage`).get() as any;
    expect(row.input_tokens).toBe(1200);
    expect(row.output_tokens).toBe(150);
    expect(row.status).toBe("ok");
    expect(row.cost_usd).toBeGreaterThan(0);
  });

  it("records the model the API says served the call (not just the one requested), so a silent swap would be visible", async () => {
    const db = memDb();
    const p = new ScriptedProvider(() => ok("hi", { servedModel: "claude-haiku-5-5-20260301" }));
    const { gateway } = makeGateway(db, p);
    const r = await gateway.request(req());
    expect(r.model).toBe("claude-haiku-5-5-20260301");
    expect((db.prepare(`SELECT model FROM api_usage`).get() as any).model).toBe("claude-haiku-5-5-20260301");
    const q = new ScriptedProvider(() => ok("hi")); // a provider that doesn't report one falls back to the requested id
    const g2 = makeGateway(memDb(), q).gateway;
    expect((await g2.request(req())).model).toBe("claude-haiku-5-5");
  });

  it("changing the model/effort/thinking in settings takes effect on the next request", async () => {
    const db = memDb();
    const p = new ScriptedProvider(() => ok("x"));
    const { gateway } = makeGateway(db, p);
    setting(db, "llm.model", "claude-sonnet-5-5");
    setting(db, "llm.effort", "medium");
    setting(db, "llm.thinking", "disabled");
    await gateway.request(req());
    expect(p.calls[0].input).toMatchObject({ model: "claude-sonnet-5-5", effort: "medium", thinking: "disabled" });
  });

  it("distributes concurrent requests across the keys", async () => {
    const db = memDb();
    const p = new ScriptedProvider(async () => { await new Promise((r) => setTimeout(r, 50)); return ok("x"); });
    const { gateway } = makeGateway(db, p, 5, { perKey: 2 });
    setting(db, "llm.maxConcurrency", 10);
    const all = Promise.all(Array.from({ length: 10 }, () => gateway.request(req())));
    await vi.advanceTimersByTimeAsync(200);
    await all;
    const per = new Map<string, number>();
    p.labels.forEach((l) => per.set(l, (per.get(l) ?? 0) + 1));
    expect(per.size).toBe(5);
    expect([...per.values()].every((n) => n === 2)).toBe(true);
  });

  it("a 429 moves the work to another key instead of hammering the limited one", async () => {
    const db = memDb();
    let first = true;
    const p = new ScriptedProvider((_i, ctx) => {
      if (first) { first = false; return new LlmError("rate_limited", "429 slow down", 429, 5000); }
      return ok(`served by ${ctx.label}`);
    });
    const { gateway, keys } = makeGateway(db, p, 2);
    const done = gateway.request(req());
    await vi.advanceTimersByTimeAsync(5000);
    const r = await done;
    expect(r.attempts).toBe(2);
    expect(p.labels[0]).not.toBe(p.labels[1]);
    expect(keys.snapshot().find((k) => k.label === p.labels[0])!.rateLimited).toBe(1);
    expect(count(db, `SELECT COUNT(*) AS n FROM api_usage WHERE status='rate_limited'`)).toBe(1);
  });

  it("a 401 marks that key unavailable and the request still succeeds on a healthy key", async () => {
    const db = memDb();
    const p = new ScriptedProvider((_i, ctx, n) => (n === 1 ? new LlmError("auth", `401 invalid x-api-key ${fakeKey(1)}`, 401) : ok(ctx.label)));
    const { gateway, keys } = makeGateway(db, p, 2);
    const r = await gateway.request(req());
    expect(r.text).not.toBe(p.labels[0]);
    expect(keys.snapshot().find((k) => k.label === p.labels[0])!.state).toBe("invalid");
    await gateway.request(req());
    await gateway.request(req());
    expect(p.labels.slice(1).every((l) => l !== p.labels[0])).toBe(true);
    gateway.persistKeyStatus();
    const stored = JSON.stringify(db.prepare(`SELECT * FROM api_key_status`).all());
    expect(stored).not.toContain("sk-ant-test"); // key-status rows never contain key material
  });

  it("when every key is rejected, requests fail fast with a clear AI-unavailable error and nothing keeps retrying", async () => {
    const db = memDb();
    const p = new ScriptedProvider(() => new LlmError("auth", "401", 401));
    const { gateway } = makeGateway(db, p, 2);
    await expect(gateway.request(req())).rejects.toBeInstanceOf(AiUnavailableError);
    const calls = p.calls.length;
    expect(calls).toBeLessThanOrEqual(2);
    expect(gateway.availability()).toMatchObject({ ok: false, reason: "all_keys_invalid" });
    await expect(gateway.request(req())).rejects.toBeInstanceOf(AiUnavailableError);
    expect(p.calls.length).toBe(calls); // invalid keys are not tried again
  });

  it("with no keys at all the gateway reports demo mode and rejects instead of crashing", async () => {
    const db = memDb();
    const p = new ScriptedProvider(() => ok("x"));
    const { gateway } = makeGateway(db, p, 0);
    expect(gateway.availability()).toMatchObject({ ok: false, reason: "no_keys" });
    await expect(gateway.request(req())).rejects.toBeInstanceOf(AiUnavailableError);
    expect(p.calls).toHaveLength(0);
  });

  it("does not retry a 400 (our bug) and surfaces a redacted error", async () => {
    const db = memDb();
    const p = new ScriptedProvider(() => new LlmError("bad_request", `400 invalid schema (key ${fakeKey(3)})`, 400));
    const { gateway } = makeGateway(db, p, 2);
    await expect(gateway.request(req())).rejects.toThrow(/invalid schema/);
    expect(p.calls).toHaveLength(1);
    try { await gateway.request(req()); } catch (e) { expect(String((e as Error).message)).not.toContain("sk-ant-test"); }
  });

  it("gives up after the attempt limit on persistent server errors", async () => {
    const db = memDb();
    const p = new ScriptedProvider(() => new LlmError("server", "529 overloaded", 529));
    const { gateway } = makeGateway(db, p, 2);
    const done = gateway.request({ ...req(), maxAttempts: 3 });
    const assertion = expect(done).rejects.toThrow(/overloaded/);
    await vi.advanceTimersByTimeAsync(120_000);
    await assertion;
    expect(p.calls).toHaveLength(3);
  });

  it("pauses autonomous activity when the daily budget is reached", async () => {
    const db = memDb();
    const p = new ScriptedProvider(() => ok("x"));
    const { gateway } = makeGateway(db, p, 2);
    setting(db, "budget.dailyUsd", 0.01);
    db.prepare(`INSERT INTO api_usage (key_label, model, kind, status, cost_usd, created_real) VALUES ('key-1','m','agent_turn','ok',0.02,?)`).run(Date.now());
    const a = gateway.availability();
    expect(a).toMatchObject({ ok: false, reason: "budget_daily" });
    await expect(gateway.request(req())).rejects.toBeInstanceOf(AiUnavailableError);
    expect(p.calls).toHaveLength(0);
  });

  it("has no daily limit by default: only the monthly budget applies", () => {
    const db = memDb();
    const { gateway } = makeGateway(db, new ScriptedProvider(() => ok("x")), 2);
    const s = getSettings(db);
    expect(s["budget.dailyUsd"]).toBe(0); // 0 = none
    expect(s["budget.dailyRequests"]).toBe(0);
    expect(s["budget.monthlyUsd"]).toBeGreaterThan(0);
    // a day's spend and request count that would have tripped the old $2 / 4000 limits
    for (let i = 0; i < 5; i++) db.prepare(`INSERT INTO api_usage (key_label, model, kind, status, cost_usd, created_real) VALUES ('key-1','m','agent_turn','ok',?,?)`).run(1, Date.now());
    db.prepare(`INSERT INTO api_usage (key_label, model, kind, status, cost_usd, created_real) SELECT 'key-1','m','k','ok',0,? FROM (WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 4500) SELECT i FROM n)`).run(Date.now());
    expect(gateway.availability()).toEqual({ ok: true }); // $5 and 4,505 requests today: still running
  });

  it("still stops at the monthly budget, whatever the daily setting is", () => {
    const db = memDb();
    const { gateway } = makeGateway(db, new ScriptedProvider(() => ok("x")), 2);
    setting(db, "budget.monthlyUsd", 3);
    db.prepare(`INSERT INTO api_usage (key_label, model, kind, status, cost_usd, created_real) VALUES ('key-1','m','agent_turn','ok',3.01,?)`).run(Date.now());
    expect(gateway.availability()).toMatchObject({ ok: false, reason: "budget_monthly", message: expect.stringMatching(/Monthly budget reached.*Resumes on the 1st/) });
  });

  it("a daily limit can still be set deliberately (and cleared again with 0)", () => {
    const db = memDb();
    const { gateway } = makeGateway(db, new ScriptedProvider(() => ok("x")), 2);
    db.prepare(`INSERT INTO api_usage (key_label, model, kind, status, cost_usd, created_real) VALUES ('key-1','m','agent_turn','ok',2.5,?)`).run(Date.now());
    setting(db, "budget.dailyUsd", 2);
    expect(gateway.availability()).toMatchObject({ ok: false, reason: "budget_daily" });
    setting(db, "budget.dailyUsd", 0);
    (gateway as unknown as { budgetCache: unknown }).budgetCache = null; // the gateway caches usage for a few seconds
    expect(gateway.availability()).toEqual({ ok: true });
  });

  it("pauses when the daily request limit or the monthly budget is reached", () => {
    const db = memDb();
    const { gateway } = makeGateway(db, new ScriptedProvider(() => ok("x")), 2);
    setting(db, "budget.dailyRequests", 2);
    for (let i = 0; i < 2; i++) db.prepare(`INSERT INTO api_usage (key_label, model, kind, status, cost_usd, created_real) VALUES ('key-1','m','k','ok',0,?)`).run(Date.now());
    expect(gateway.availability()).toMatchObject({ ok: false, reason: "request_limit" });
  });

  it("enforces the global requests-per-minute window", async () => {
    const db = memDb();
    const p = new ScriptedProvider(() => ok("x"));
    const { gateway } = makeGateway(db, p, 2);
    setting(db, "llm.maxRpm", 2);
    const results: number[] = [];
    const reqs = [0, 1, 2].map((i) => gateway.request(req()).then(() => results.push(i)));
    await vi.advanceTimersByTimeAsync(1000);
    expect(p.calls).toHaveLength(2); // third is held back
    await vi.advanceTimersByTimeAsync(60_500);
    await Promise.all(reqs);
    expect(p.calls).toHaveLength(3);
  });

  it("higher-priority work is started first when the queue is contended", async () => {
    const db = memDb();
    const order: string[] = [];
    const p = new ScriptedProvider(async (i) => { order.push(i.user); await new Promise((r) => setTimeout(r, 10)); return ok(i.user); });
    const { gateway } = makeGateway(db, p, 1, { perKey: 1 });
    const mk = (u: string, priority: number) => gateway.request({ input: { system: [{ text: "s" }], user: u }, priority, meta: { kind: "k" } });
    const all = [mk("first", 10), mk("low", 5), mk("high", 90), mk("mid", 40)];
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all(all);
    expect(order).toEqual(["first", "high", "mid", "low"]);
  });

  it("estimates cost from the price list, including the per-search web fee", () => {
    const s = getSettings(memDb(), 0);
    const base = estimateCost({ ...ZERO_USAGE, inputTokens: 1_000_000, outputTokens: 1_000_000 }, s);
    expect(base).toBeCloseTo(0.1 + 0.5, 6);
    const withSearch = estimateCost({ ...ZERO_USAGE, webSearches: 3 }, s);
    expect(withSearch).toBeCloseTo(0.03, 6);
  });
});

describe("per-request effort", () => {
  it("a request can ask for its own effort; without one the configured effort is used", async () => {
    const db = memDb();
    const p = new ScriptedProvider(() => ok("x"));
    const { gateway } = makeGateway(db, p);
    await gateway.request({ ...req(), effort: "medium" });
    await gateway.request(req());
    expect(p.calls[0].input).toMatchObject({ effort: "medium" });
    expect(p.calls[1].input).toMatchObject({ effort: "low" });
  });
});
