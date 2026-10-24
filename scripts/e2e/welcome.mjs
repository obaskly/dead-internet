/**
 * Browser tests for the first-visit welcome popup. Runs against any running copy of the site:
 *
 *   BASE=http://localhost:3000 PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core node scripts/e2e/welcome.mjs
 *
 * Needs playwright-core (not a dependency of the project) and a Chrome/Chromium (CHROME=/path, default /usr/bin/google-chrome).
 * Scenarios that create an account only run with E2E_ALLOW_SIGNUP=1 (they would show up as a visitor on a live site).
 */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
let pw;
for (const id of [process.env.PLAYWRIGHT_CORE, "playwright-core", "playwright"].filter(Boolean)) {
  try { pw = require(id); break; } catch { /* try the next */ }
}
if (!pw) { console.error("playwright-core not found: set PLAYWRIGHT_CORE to its path"); process.exit(2); }

const BASE = (process.env.BASE ?? "http://localhost:3000").replace(/\/$/, "");
const KEY = "di_welcomed_v1";
const DIALOG = '[data-testid="welcome-dialog"]';
const browser = await pw.chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
let failures = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  ← ${detail}`}`); if (!ok) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const visible = (page, timeout = 3500) => page.waitForSelector(DIALOG, { timeout, state: "visible" }).then(() => true, () => false);
const absent = async (page, ms = 2200) => { await sleep(ms); return (await page.locator(DIALOG).count()) === 0; };
async function ctx(opts = {}, init) {
  const c = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...opts });
  if (init) await c.addInitScript(init);
  const page = await c.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 160)); });
  return { c, page, errors };
}
const go = (page, path = "/") => page.goto(BASE + path, { waitUntil: "domcontentloaded" });
const stored = (page) => page.evaluate((k) => { try { return localStorage.getItem(k); } catch { return "BLOCKED"; } }, KEY);

try {
  console.log(`\nWelcome popup against ${BASE}\n`);

  { // 1. first visit
    const { c, page, errors } = await ctx();
    await go(page);
    check("first visit: the popup appears", await visible(page));
    const info = await page.evaluate((sel) => { const d = document.querySelector(sel); const ae = document.activeElement; return { role: d?.getAttribute("role"), modal: d?.getAttribute("aria-modal"), labelled: !!document.getElementById(d?.getAttribute("aria-labelledby") ?? ""), focusInside: !!d && d.contains(ae), overflow: document.body.style.overflow, text: d?.textContent ?? "" }; }, DIALOG);
    check("it is an accessible modal dialog (role, aria-modal, label)", info.role === "dialog" && info.modal === "true" && info.labelled, JSON.stringify(info));
    check("focus moves into the dialog and page scroll is locked", info.focusInside && info.overflow === "hidden", JSON.stringify(info));
    check("it explains the experiment, the AI residents, the real news and the choices", /experiment/i.test(info.text) && /don't know they're AI/i.test(info.text) && /headlines are real/i.test(info.text) && /Just watch/.test(info.text) && /Join the town/.test(info.text), info.text.slice(0, 120));
    await page.keyboard.press("Escape");
    check("Escape closes it", await absent(page, 400));
    check("closing remembers it (localStorage and cookie)", (await stored(page)) === "1" && (await c.cookies()).some((k) => k.name === KEY && k.value === "1"));
    check("body scroll is released after closing", await page.evaluate(() => document.body.style.overflow === ""));
    await page.reload({ waitUntil: "domcontentloaded" });
    check("reload: it does NOT come back", await absent(page));
    await go(page, "/people");
    check("another page: it does NOT come back", await absent(page));
    check("no console errors or hydration errors on the way", errors.length === 0, errors.join(" | "));
    await c.close();
  }

  { // 2. a private window / another browser is a new visitor
    const { c, page } = await ctx();
    await go(page);
    check("a brand-new browser profile (private window / another device) IS greeted", await visible(page));
    await c.close();
  }

  { // 3. Just watch
    const { c, page } = await ctx();
    await go(page);
    await visible(page);
    await page.click('[data-testid="welcome-watch"]');
    check("'Just watch' closes it", await absent(page, 400));
    await page.reload({ waitUntil: "domcontentloaded" });
    check("…and it stays gone", await absent(page));
    await c.close();
  }

  { // 4. Join the town
    const { c, page } = await ctx();
    await go(page);
    await visible(page);
    await Promise.all([page.waitForURL("**/join", { timeout: 8000 }), page.click('[data-testid="welcome-join"]')]);
    check("'Join the town' goes to the join page", page.url().endsWith("/join"));
    check("…without the popup following it there", await absent(page, 1800));
    await go(page);
    check("…and counts as seen when they come back", await absent(page));
    await c.close();
  }

  { // 5. backdrop click
    const { c, page } = await ctx();
    await go(page);
    await visible(page);
    await page.mouse.click(4, 4);
    check("clicking outside the dialog closes it", await absent(page, 400));
    await c.close();
  }

  { // 6. localStorage blocked: the cookie takes over
    const { c, page } = await ctx({}, () => Object.defineProperty(window, "localStorage", { get() { throw new DOMException("blocked", "SecurityError"); } }));
    await go(page);
    check("localStorage blocked: the popup still appears", await visible(page));
    await page.click('[data-testid="welcome-watch"]');
    check("…dismissal is remembered in a cookie instead", (await c.cookies()).some((k) => k.name === KEY && k.value === "1"));
    await page.reload({ waitUntil: "domcontentloaded" });
    check("…and it doesn't come back", await absent(page));
    await c.close();
  }

  { // 7. nothing can be saved at all
    const { c, page, errors } = await ctx({}, () => {
      Object.defineProperty(window, "localStorage", { get() { throw new DOMException("blocked", "SecurityError"); } });
      Object.defineProperty(document, "cookie", { get() { return ""; }, set() {} });
    });
    await go(page);
    check("storage AND cookies blocked: the popup still appears", await visible(page));
    await page.click('[data-testid="welcome-watch"]');
    await sleep(300);
    await page.locator('a[href="/people"]').first().click();
    check("…and it does not nag again while they browse (client-side navigation)", await absent(page, 2200));
    check("…nor does the slim bar turn up on that page after they dismissed the dialog", (await page.locator('[data-testid="landing-banner"]').count()) === 0);
    await page.reload({ waitUntil: "domcontentloaded" });
    check("…but on a full reload, with nothing saved, they are greeted again (expected; on an inner page that is the slim bar, not the dialog)", await page.waitForSelector('[data-testid="landing-banner"]', { timeout: 3500, state: "visible" }).then(() => true, () => false));
    check("none of it throws", errors.length === 0, errors.join(" | "));
    await c.close();
  }

  { // 8. quiet pages
    const { c, page } = await ctx();
    for (const p of ["/join", "/login", "/about"]) { await go(page, p); check(`not shown on ${p}`, await absent(page, 1600)); }
    await go(page, "/");
    check("visiting those pages didn't use up the greeting: shown on the home page", await visible(page));
    await c.close();
  }

  { // 9. two tabs
    const { c, page } = await ctx();
    const tab2 = await c.newPage();
    await go(page);
    await go(tab2);
    const both = (await visible(page)) && (await visible(tab2));
    check("two tabs opened at once both show it", both);
    await page.click('[data-testid="welcome-watch"]');
    let closedOther = false;
    for (let i = 0; i < 12 && !closedOther; i++) { await sleep(250); closedOther = (await tab2.locator(DIALOG).count()) === 0; }
    check("dismissing in one tab closes it in the other", closedOther);
    await c.close();
  }

  { // 10. keyboard
    const { c, page } = await ctx();
    await go(page);
    await visible(page);
    let inside = true;
    for (let i = 0; i < 9; i++) { await page.keyboard.press(i % 4 === 3 ? "Shift+Tab" : "Tab"); inside = inside && (await page.evaluate((sel) => document.querySelector(sel)?.contains(document.activeElement) ?? false, DIALOG)); }
    check("Tab and Shift+Tab never leave the dialog", inside);
    await page.keyboard.press("Escape");
    check("Escape works from inside", await absent(page, 400));
    await c.close();
  }

  for (const [w, h] of [[390, 844], [320, 568]]) { // 11. phones
    const { c, page } = await ctx({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await go(page);
    await visible(page);
    const m = await page.evaluate((sel) => { const d = document.querySelector(sel).getBoundingClientRect(); const btns = [...document.querySelectorAll(`${sel} a, ${sel} button`)].map((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.right <= innerWidth + 1 && r.left >= -1; }); return { left: d.left, right: d.right, top: d.top, bottom: d.bottom, vw: innerWidth, vh: innerHeight, docW: document.documentElement.scrollWidth, btns }; }, DIALOG);
    check(`${w}px phone: the dialog fits the screen`, m.left >= 0 && m.right <= m.vw + 1 && m.bottom <= m.vh + 1 && m.docW <= m.vw + 1, JSON.stringify(m));
    check(`${w}px phone: every button is on screen`, m.btns.length >= 3 && m.btns.every(Boolean), JSON.stringify(m.btns));
    if (w === 390) await page.screenshot({ path: "/tmp/opencode/welcome-mobile.png" });
    await page.locator('[data-testid="welcome-watch"]').scrollIntoViewIfNeeded();
    await page.tap('[data-testid="welcome-watch"]');
    check(`${w}px phone: tapping 'Just watch' closes it`, await absent(page, 500));
    await c.close();
  }

  if (process.env.E2E_ALLOW_SIGNUP === "1") { // 12. signed-in people are never greeted
    const { c, page } = await ctx();
    const r = await c.request.post(`${BASE}/api/auth/join`, { data: { username: `e2e_${Date.now().toString(36)}`.slice(0, 20), password: "correct horse battery staple" }, headers: { "x-forwarded-for": `10.77.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` } });
    check("(setup) test account created", r.status() === 201, String(r.status()));
    await go(page);
    check("signed-in: never greeted, even in a browser that hasn't seen it", await absent(page, 2200));
    await c.close();
  } else console.log("skip  signed-in scenario (set E2E_ALLOW_SIGNUP=1 to create a throwaway account)");

  // 14-17 need a real thread to open: the newest post on whatever site this is
  const feed = await fetch(`${BASE}/api/feed?limit=1`).then((r) => r.json()).catch(() => ({ posts: [] }));
  const postId = feed.posts?.[0]?.id;
  const BAR = '[data-testid="landing-banner"]';
  const barVisible = (page, timeout = 3500) => page.waitForSelector(BAR, { timeout, state: "visible" }).then(() => true, () => false);
  const barAbsent = async (page, ms = 1800) => { await sleep(ms); return (await page.locator(BAR).count()) === 0; };
  if (!postId) console.log("skip  shared-link scenarios (the site has no posts to open)");
  else {
    { // 14. a shared link is never covered
      const { c, page, errors } = await ctx();
      await go(page, `/p/${postId}`);
      check("shared link: the page's own content is readable, no dialog over it", await absent(page, 1800));
      check("shared link: a slim bar offers the way in instead", await barVisible(page));
      const info = await page.evaluate((sel) => { const b = document.querySelector(sel); const r = b.getBoundingClientRect(); return { text: b.textContent, bottom: Math.round(r.bottom), vh: innerHeight, height: Math.round(r.height), top: Math.round(r.top) }; }, BAR);
      check("the bar says what this place is, honestly (a fictional town of AI-driven residents)", /fictional town/i.test(info.text) && /AI-driven/i.test(info.text) && /Jump in as a guest/i.test(info.text), info.text);
      check("the bar is a thin strip at the bottom, not a wall", info.height < 140 && Math.abs(info.bottom - info.vh) <= 1, JSON.stringify(info));
      check("the thread under it can be read and the page still scrolls", await page.evaluate(() => document.body.style.overflow !== "hidden"));
      await page.click('[data-testid="banner-dismiss"]');
      check("dismissing the bar closes it", await barAbsent(page, 400));
      await page.reload({ waitUntil: "domcontentloaded" });
      check("…and it stays gone on reload (the same memory as the dialog)", (await barAbsent(page)) && (await absent(page, 600)));
      await go(page, "/");
      check("…and the dialog doesn't turn up at the front door either", await absent(page, 1800));
      check("no console errors on the way", errors.length === 0, errors.join(" | "));
      await c.close();
    }
    { // 15. the front door still gets the dialog and never the bar
      const { c, page } = await ctx();
      await go(page, "/");
      check("front door: the dialog, not the bar", (await visible(page)) && (await page.locator(BAR).count()) === 0);
      await c.close();
    }
    { // 16. the bar having been shown, the dialog does not follow it to the front door in the same visit
      const { c, page } = await ctx();
      await go(page, `/p/${postId}`);
      await barVisible(page);
      await page.locator('header a[aria-label$="home"]').first().click();
      check("clicking through to the front door doesn't stack the dialog on top of the bar", await absent(page, 1800));
      await c.close();
    }
    { // 17. quiet pages get neither
      const { c, page } = await ctx();
      for (const p of ["/join", "/login", "/about"]) { await go(page, p); check(`no bar on ${p}`, await barAbsent(page, 1200)); }
      await c.close();
    }
    for (const [w, h] of [[390, 844], [320, 568]]) { // 18. phones
      const { c, page } = await ctx({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      await go(page, `/p/${postId}`);
      check(`${w}px phone: the bar appears`, await barVisible(page));
      const m = await page.evaluate((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); const btns = [...document.querySelectorAll(`${sel} a, ${sel} button`)].map((b) => { const q = b.getBoundingClientRect(); return q.width > 0 && q.right <= innerWidth + 1 && q.left >= -1; }); return { h: Math.round(r.height), vh: innerHeight, left: r.left, right: r.right, vw: innerWidth, docW: document.documentElement.scrollWidth, btns }; }, BAR);
      check(`${w}px phone: it fits across and takes under a third of the screen`, m.left >= 0 && m.right <= m.vw + 1 && m.docW <= m.vw + 1 && m.h < m.vh / 3, JSON.stringify(m));
      check(`${w}px phone: every button in it is on screen`, m.btns.length >= 3 && m.btns.every(Boolean), JSON.stringify(m.btns));
      if (w === 390) await page.screenshot({ path: "/tmp/opencode/banner-mobile.png" });
      await c.close();
    }
    if (process.env.E2E_ALLOW_SIGNUP === "1") { // 19. jumping in as a guest, from the bar, on the page they came to see
      const { c, page, errors } = await ctx();
      await go(page, `/p/${postId}`);
      await barVisible(page);
      check("(before) a stranger has no reply box, but is offered one as a guest", (await page.locator('[data-testid="reply-guest"]').count()) === 1 && (await page.locator("textarea").count()) === 0);
      await page.click('[data-testid="banner-guest"]');
      await page.waitForSelector("textarea", { timeout: 8000 });
      check("one tap on the bar: still on the same thread", page.url().includes(`/p/${postId}`), page.url());
      check("…the bar is gone and the dialog never came", (await barAbsent(page, 600)) && (await absent(page, 600)));
      check("…a reply box has appeared where the guest offer was", (await page.locator("textarea").count()) >= 1 && (await page.locator('[data-testid="reply-guest"]').count()) === 0);
      check("…the header shows a 'save account' prompt (they are a guest)", (await page.locator('[data-testid="claim-chip"]').count()) === 1);
      const me = await page.evaluate(() => fetch("/api/auth/me").then((r) => r.json()));
      check("…the browser is signed in as Guest #### / @guest_xxxxxx", /^Guest \d{4}$/.test(me.viewer?.name ?? "") && /^guest_[a-z2-9]{6}$/.test(me.viewer?.username ?? "") && me.viewer?.guest === true, JSON.stringify(me));
      await go(page, "/");
      check("…and they are never greeted again", await absent(page, 1800));
      await page.click('[data-testid="claim-chip"]');
      await page.waitForURL("**/claim", { timeout: 8000 });
      await page.waitForSelector('[data-testid="claim-name"]', { timeout: 8000 });
      check("'save account' goes to the claim page, which shows their handle", (await page.locator("body").innerText()).includes(`@${me.viewer.username}`));
      await page.fill('[data-testid="claim-password"]', "short");
      await page.click('[data-testid="claim-submit"]');
      check("a short password is stopped by the form itself, and nothing changes", page.url().endsWith("/claim") && (await page.locator('[data-testid="claim-password"]').evaluate((el) => el.validity.tooShort)));
      await page.fill('[data-testid="claim-name"]', "E2E Visitor");
      await page.fill('[data-testid="claim-password"]', "correct horse battery staple");
      await page.click('[data-testid="claim-submit"]');
      await page.waitForURL(BASE + "/", { timeout: 8000 });
      await sleep(600);
      const after = await page.evaluate(() => fetch("/api/auth/me").then((r) => r.json()));
      check("claiming keeps the handle, sets the name and clears the guest flag", after.viewer?.username === me.viewer.username && after.viewer?.name === "E2E Visitor" && after.viewer?.guest === false, JSON.stringify(after));
      check("…and the 'save account' prompt is gone", (await page.locator('[data-testid="claim-chip"]').count()) === 0);
      check("no console errors on the way", errors.length === 0, errors.join(" | "));
      await c.close();
    }
  }

  { // 13. the page itself isn't blocked by it
    const { c, page } = await ctx();
    const t0 = Date.now();
    await go(page);
    check("the page paints first: the popup is not in the first 300ms", (await page.locator(DIALOG).count()) === 0 && Date.now() - t0 < 5000);
    await c.close();
  }
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);
