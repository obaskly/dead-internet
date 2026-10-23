import { describe, expect, it } from "vitest";
import { WELCOME_COOKIE_MAX_AGE, WELCOME_KEY, cookieHas, hasSeenWelcome, markWelcomeSeen, shouldShowWelcome, type WelcomeEnv } from "@/lib/welcome";

/** A fake browser: its own localStorage and cookie jar, either of which can be made hostile. */
function browser(o: { local?: "ok" | "blocked" | "full"; cookies?: "ok" | "blocked"; secure?: boolean; cookie?: string; stored?: string } = {}) {
  const state = { local: o.stored ?? (null as string | null), cookie: o.cookie ?? "", writes: [] as string[] };
  const env: WelcomeEnv = {
    getLocal: () => { if (o.local === "blocked") throw new DOMException("denied", "SecurityError"); return state.local; },
    setLocal: (v) => { if (o.local === "blocked") throw new DOMException("denied", "SecurityError"); if (o.local === "full") throw new DOMException("quota", "QuotaExceededError"); state.local = v; },
    getCookie: () => state.cookie,
    setCookie: (v) => {
      state.writes.push(v);
      if (o.cookies === "blocked") return; // silently ignored, like a real blocked cookie
      const [pair] = v.split(";");
      state.cookie = [state.cookie, pair].filter(Boolean).join("; ");
    },
    secure: !!o.secure,
  };
  return { env, state };
}
const show = (seen: boolean, signedIn = false, pathname = "/") => shouldShowWelcome({ seen, signedIn, pathname });

describe("the first visit", () => {
  it("is greeted exactly once: shown first, never again in the same browser", () => {
    const b = browser();
    expect(hasSeenWelcome(b.env)).toBe(false);
    expect(show(hasSeenWelcome(b.env))).toBe(true);
    expect(markWelcomeSeen(b.env)).toBe(true);
    expect(hasSeenWelcome(b.env)).toBe(true);
    expect(show(hasSeenWelcome(b.env))).toBe(false);
    expect(show(hasSeenWelcome(b.env), false, "/people")).toBe(false);
  });
  it("a different browser, a different device or a private window starts with nothing saved, so it is greeted again", () => {
    const first = browser();
    markWelcomeSeen(first.env);
    const privateWindow = browser();
    expect(show(hasSeenWelcome(privateWindow.env))).toBe(true);
    expect(show(hasSeenWelcome(browser().env))).toBe(true);
  });
  it("marking is idempotent", () => {
    const b = browser();
    for (let i = 0; i < 4; i++) expect(markWelcomeSeen(b.env)).toBe(true);
    expect(hasSeenWelcome(b.env)).toBe(true);
    expect(b.state.local).toBe("1");
  });
});

describe("when the browser fights back", () => {
  it("falls back to the cookie when localStorage is blocked", () => {
    const b = browser({ local: "blocked" });
    expect(hasSeenWelcome(b.env)).toBe(false);
    expect(markWelcomeSeen(b.env)).toBe(true);
    expect(hasSeenWelcome(b.env)).toBe(true);
    expect(show(hasSeenWelcome(b.env))).toBe(false);
  });
  it("falls back to localStorage when cookies are blocked", () => {
    const b = browser({ cookies: "blocked" });
    expect(markWelcomeSeen(b.env)).toBe(true);
    expect(hasSeenWelcome(b.env)).toBe(true);
    expect(b.state.cookie).toBe("");
  });
  it("copes with a full storage quota", () => {
    const b = browser({ local: "full" });
    expect(markWelcomeSeen(b.env)).toBe(true); // the cookie took it
    expect(hasSeenWelcome(b.env)).toBe(true);
  });
  it("when NOTHING can be saved it reports that honestly, never throws, and the visitor is simply greeted again next load", () => {
    const b = browser({ local: "blocked", cookies: "blocked" });
    expect(() => markWelcomeSeen(b.env)).not.toThrow();
    expect(markWelcomeSeen(b.env)).toBe(false);
    expect(hasSeenWelcome(b.env)).toBe(false);
    expect(show(hasSeenWelcome(b.env))).toBe(true);
  });
  it("never throws even if reading fails in odd ways", () => {
    const hostile: WelcomeEnv = { getLocal: () => { throw new Error("boom"); }, setLocal: () => { throw new Error("boom"); }, getCookie: () => { throw new Error("boom"); }, setCookie: () => { throw new Error("boom"); }, secure: false };
    expect(() => hasSeenWelcome(hostile)).not.toThrow();
    expect(hasSeenWelcome(hostile)).toBe(false);
    expect(markWelcomeSeen(hostile)).toBe(false);
  });
});

describe("the cookie", () => {
  it("is long-lived, site-wide and SameSite=Lax, and Secure only on https", () => {
    const http = browser();
    markWelcomeSeen(http.env);
    expect(http.state.writes[0]).toBe(`${WELCOME_KEY}=1; Max-Age=${WELCOME_COOKIE_MAX_AGE}; Path=/; SameSite=Lax`);
    const https = browser({ secure: true });
    markWelcomeSeen(https.env);
    expect(https.state.writes[0]).toMatch(/; Secure$/);
    expect(WELCOME_COOKIE_MAX_AGE).toBe(31_536_000);
  });
  it("is parsed strictly: lookalike names, other values and empty jars don't count", () => {
    expect(cookieHas("")).toBe(false);
    expect(cookieHas("a=1; b=2")).toBe(false);
    expect(cookieHas(`${WELCOME_KEY}=1`)).toBe(true);
    expect(cookieHas(`x=1;  ${WELCOME_KEY}=1 ; y=2`)).toBe(true);
    expect(cookieHas(`x_${WELCOME_KEY}=1`)).toBe(false);
    expect(cookieHas(`${WELCOME_KEY}_x=1`)).toBe(false);
    expect(cookieHas(`${WELCOME_KEY}=0`)).toBe(false);
    expect(cookieHas(`${WELCOME_KEY}=`)).toBe(false);
    expect(cookieHas(`di_session=${WELCOME_KEY}=1`)).toBe(false);
    expect(cookieHas(undefined as unknown as string)).toBe(false);
  });
  it("a value other than '1' in localStorage doesn't count as seen", () => {
    expect(hasSeenWelcome(browser({ stored: "0" }).env)).toBe(false);
    expect(hasSeenWelcome(browser({ stored: "true" }).env)).toBe(false);
    expect(hasSeenWelcome(browser({ stored: "1" }).env)).toBe(true);
  });
  it("the key carries a version, so a big change can greet everybody again", () => {
    expect(WELCOME_KEY).toMatch(/_v\d+$/);
    expect(hasSeenWelcome(browser({ cookie: "di_welcomed_v0=1" }).env)).toBe(false);
  });
});

describe("who is NOT interrupted", () => {
  it("signed-in people (they obviously know the place), even on a browser that has never seen the popup", () => {
    expect(show(false, true, "/")).toBe(false);
    expect(show(false, true, "/people")).toBe(false);
  });
  it("anyone already on the join, login, about or operator pages, including sub-paths and query strings", () => {
    for (const p of ["/join", "/join/", "/login", "/login?next=/messages", "/about", "/about#how", "/control", "/control/anything"]) expect(show(false, false, p), p).toBe(false);
  });
  it("but visitors on every ordinary page are, and lookalike paths are not mistaken for the quiet ones", () => {
    for (const p of ["/", "/people", "/u/daxattack", "/c/coldboot", "/p/pst_1", "/observatory", "/timeline", "/storylines", "/search?q=join", "/joinery", "/login-help", "/aboutus", "/controlroom", ""]) expect(show(false, false, p), p || "(empty)").toBe(true);
  });
  it("the decision is just 'not seen, not signed in, not on a quiet page'", () => {
    for (const seen of [true, false]) for (const signedIn of [true, false]) expect(show(seen, signedIn, "/")).toBe(!seen && !signedIn);
  });
});
