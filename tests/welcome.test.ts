import { describe, expect, it } from "vitest";
import { WELCOME_COOKIE_MAX_AGE, WELCOME_KEY, cookieHas, greeting, hasSeenWelcome, markWelcomeSeen, shouldShowBanner, shouldShowWelcome, type WelcomeEnv } from "@/lib/welcome";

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

const bar = (seen: boolean, signedIn = false, pathname = "/p/pst_1") => shouldShowBanner({ seen, signedIn, pathname });
const QUIET = ["/join", "/join/", "/login", "/login?next=/messages", "/claim", "/about", "/about#how", "/control", "/control/anything"];
const SHARED_LINKS = ["/p/pst_1", "/rumours/clm_1", "/u/minacho/vs/analyst_tomas", "/report", "/report/2026-10", "/spotter", "/u/daxattack", "/c/coldboot", "/people", "/observatory", "/timeline", "/storylines", "/search?q=join", "/joinery", "/login-help", "/aboutus", "/controlroom"];

describe("who is NOT interrupted", () => {
  it("signed-in people (they obviously know the place), even on a browser that has never seen the popup", () => {
    expect(show(false, true, "/")).toBe(false);
    expect(show(false, true, "/people")).toBe(false);
    expect(bar(false, true, "/p/pst_1")).toBe(false);
  });
  it("anyone already on the join, login, claim, about or operator pages gets neither the dialog nor the bar, sub-paths and query strings included", () => {
    for (const p of QUIET) {
      expect(bar(false, false, p), `bar ${p}`).toBe(false);
      expect(show(false, false, p), `dialog ${p}`).toBe(false);
    }
  });
  it("the decision for the dialog is 'not seen, not signed in, and at the front door'", () => {
    for (const seen of [true, false]) for (const signedIn of [true, false]) expect(show(seen, signedIn, "/")).toBe(!seen && !signedIn);
  });
});

describe("a shared link must never be covered", () => {
  it("someone who follows a link to a fight, a rumour or a report gets the slim bar, not the dialog over the page", () => {
    for (const p of SHARED_LINKS) {
      expect(show(false, false, p), `dialog on ${p}`).toBe(false);
      expect(bar(false, false, p), `bar on ${p}`).toBe(true);
    }
  });
  it("lookalikes of the quiet paths are not mistaken for them", () => {
    for (const p of ["/joinery", "/login-help", "/aboutus", "/controlroom", "/claimant"]) expect(bar(false, false, p), p).toBe(true);
  });
  it("the front door gets the dialog and not the bar (an empty path counts as the front door)", () => {
    for (const p of ["/", "", "/?ref=card", "/#top"]) {
      expect(show(false, false, p), `dialog on ${p || "(empty)"}`).toBe(true);
      expect(bar(false, false, p), `bar on ${p || "(empty)"}`).toBe(false);
    }
  });
  it("neither appears for somebody who has already been greeted, or who is signed in", () => {
    for (const p of ["/", ...SHARED_LINKS]) {
      expect(show(true, false, p) || bar(true, false, p), p).toBe(false);
      expect(show(false, true, p) || bar(false, true, p), p).toBe(false);
    }
  });
  it("is never both at once", () => {
    for (const p of ["/", ...SHARED_LINKS, ...QUIET]) for (const seen of [true, false]) for (const signedIn of [true, false]) expect(show(seen, signedIn, p) && bar(seen, signedIn, p), `${p} ${seen} ${signedIn}`).toBe(false);
  });
  it("keeps an in-memory record of what already happened this page load (it holds even when nothing can be saved)", () => {
    expect(greeting).toEqual({ shown: false, dismissed: false }); // nothing has greeted anyone in this process
  });
});
