#!/usr/bin/env node
/**
 * Tries to get into the operator panel without the token, and reports every way that works. Read-only: it never brute-forces and never
 * changes anything.
 *
 *   node scripts/probe-operator.mjs https://dead-world.xyz            # as a stranger (safe against the live site; sends ~300 requests)
 *   OPERATOR_TOKEN=... node scripts/probe-operator.mjs http://localhost:3000   # also checks the session itself (use a LOCAL copy)
 *   VIA_CF_SECRET=<CF_ORIGIN_SECRET> ...   # pretend to be Cloudflare (it adds x-di-origin): probes the app as the public domain sees it
 *   node scripts/probe-operator.mjs https://<the *.up.railway.app address>    # going around Cloudflare: the operator area must not exist at all
 *
 * Exit code 1 if anything got through. The authenticated phase signs in and out, so don't point it at production with the real token.
 */
import http from "node:http";
import https from "node:https";

const BASE = process.argv[2] ?? "http://localhost:3000";
const TOKEN = process.env.OPERATOR_TOKEN ?? "";
const VIA_CF = process.env.VIA_CF_SECRET ?? "";
const u = new URL(BASE);
const lib = u.protocol === "https:" ? https : http;
let fakeIp = 0;
const nextIp = () => `10.77.${(++fakeIp >> 8) & 255}.${fakeIp & 255}`;
const LIVE_SAFE = process.env.LIVE_SAFE === "1"; // against production: skip everything that touches the sign-in rate limit (it is per address: you would lock yourself out)
const LOGIN_ATTEMPTS = LIVE_SAFE ? 0 : Number(process.env.LOGIN_ATTEMPTS ?? 2); // wrong-token attempts at the login endpoint; the limit is 8 per 10 minutes per address, so stay well under it

/** A raw request: the path is sent exactly as written (no normalising), which is what path-trick tests need. */
function raw({ method = "GET", path = "/", headers = {}, body, host } = {}) {
  return new Promise((resolve) => {
    const req = lib.request({ hostname: u.hostname, port: u.port || (u.protocol === "https:" ? 443 : 80), method, path, headers: { host: host ?? u.host, "user-agent": "operator-probe", ...(VIA_CF ? { "x-di-origin": VIA_CF } : {}), ...headers }, timeout: 15000 }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", (e) => resolve({ status: 0, headers: {}, text: String(e.message) }));
    req.on("timeout", () => req.destroy());
    if (body !== undefined) req.write(body);
    req.end();
  });
}
const setCookies = (r) => [].concat(r.headers["set-cookie"] ?? []);
const gotOperatorCookie = (r) => setCookies(r).some((c) => /^(__Host-)?di_admin=[^;]+/.test(c) && !/^(__Host-)?di_admin=;|Max-Age=0|expires=Thu, 01 Jan 1970/i.test(c));

const L = "/api/admin/login";
const JSONH = { "content-type": "application/json", origin: u.origin };
const fresh = (h) => ({ ...h, "x-forwarded-for": nextIp() });

let tested = 0;
const bypasses = [];
const notes = [];
const bypass = (what, detail) => bypasses.push(`${what}: ${detail}`);
const note = (s) => notes.push(s);

// ---- what counts as "got in" -----------------------------------------------------------------
async function panelLeaks(r) {
  // the panel's own text, or any script it references that contains the panel's code
  if (/Server-wide settings|RECENT AUTONOMOUS ACTIONS|REALISM METERS/i.test(r.text)) return "panel text in the page";
  const srcs = [...new Set([...r.text.matchAll(/\/_next\/static\/[^"']+\.js/g)].map((m) => m[0]))];
  for (const s of srcs) {
    const js = await raw({ path: s });
    if (js.status === 200 && /API KEYS/.test(js.text) && /REALISM METERS/.test(js.text)) return `operator panel code (${s.split("/").pop()})`;
  }
  return null;
}
const adminDataLeak = (r) => r.status >= 200 && r.status < 300 && /"status"|"settings"|"actions"|"requested"|"running"|"retried"/.test(r.text) && !/<html/i.test(r.text.slice(0, 200));

// ---- 4. the session itself (needs the token; use a local copy) --------------------------------------
if (TOKEN) {
  const login = () => raw({ method: "POST", path: L, headers: fresh(JSONH), body: JSON.stringify({ token: TOKEN }) });
  const r = await login();
  tested++;
  const set = setCookies(r).find((c) => /di_admin=/.test(c)) ?? "";
  const cookie = set.split(";")[0];
  if (!cookie) {
    notes.push(`authenticated phase skipped: login answered ${r.status}`);
  } else {
    const flags = { httpOnly: /HttpOnly/i.test(set), sameSiteStrict: /SameSite=Strict/i.test(set), secure: /;\s*Secure/i.test(set), path: /Path=\//i.test(set), noDomain: !/Domain=/i.test(set), maxAge: Number((set.match(/Max-Age=(\d+)/i) ?? [])[1] ?? 0) };
    if (!flags.httpOnly) bypass("cookie flag", "operator cookie is readable by scripts (no HttpOnly)");
    if (!flags.sameSiteStrict) bypass("cookie flag", "operator cookie is not SameSite=Strict");
    if (u.protocol === "https:" && !flags.secure) bypass("cookie flag", "operator cookie is not Secure over https");
    if (flags.maxAge > 12 * 3600) bypass("cookie lifetime", `operator cookie lives ${flags.maxAge}s (> 12h)`);
    if (set.includes(TOKEN)) bypass("token echo", "the operator token is inside the cookie");
    if (r.text.includes(TOKEN)) bypass("token echo", "the operator token is inside the login response");
    note(`operator cookie flags: ${JSON.stringify(flags)}`);
    const name = cookie.split("=")[0];
    const val = cookie.slice(name.length + 1);
    const ok = async (c, extra = {}) => (await raw({ path: "/api/admin/overview", headers: { cookie: c, ...extra } })).status === 200;
    if (!(await ok(cookie))) bypass("valid cookie rejected", "the genuine operator cookie does not work (probe problem?)");
    tested++;
    // tampering with a genuine cookie
    const [exp, sig] = val.split(".");
    const tampered = { "later expiry": `${name}=${Number(exp) + 86_400_000}.${sig}`, "no signature": `${name}=${exp}.`, "wrong signature": `${name}=${exp}.${sig.replace(/.$/, sig.endsWith("0") ? "1" : "0")}`, "uppercase signature": `${name}=${exp}.${sig.toUpperCase()}`, "extra part": `${name}=${val}.extra`, "swapped": `${name}=${sig}.${exp}`, "doubled": `${name}=${val}${val}`, "huge expiry": `${name}=99999999999999999.${sig}`, "string expiry": `${name}=Infinity.${sig}` };
    for (const [what, c] of Object.entries(tampered)) {
      tested++;
      if (await ok(c)) bypass("cookie tampering", `${what} still accepted`);
    }
    // CSRF: a genuine cookie, but the request comes from somewhere else
    for (const [what, h] of Object.entries({ "foreign Origin": { origin: "https://evil.example" }, "Origin null": { origin: "null" }, "foreign Origin + spoofed X-Forwarded-Host": { origin: "https://evil.example", "x-forwarded-host": "evil.example" } })) {
      const x = await raw({ method: "POST", path: "/api/admin/sim", headers: { cookie, "content-type": "application/json", ...h }, body: '{"action":"resume"}' });
      tested++;
      if (x.status === 200) bypass("CSRF", `${what} accepted by a state-changing admin call`);
    }
    const ct = await raw({ method: "POST", path: "/api/admin/sim", headers: { cookie, "content-type": "text/plain", origin: u.origin }, body: '{"action":"resume"}' });
    tested++;
    if (ct.status === 200) bypass("CSRF", "a text/plain (form-style) body is accepted by a state-changing admin call");
    // an operator write must come from the site's own page: no Origin at all, or a browser saying "another site", is refused
    for (const [what, h] of Object.entries({ "no Origin header": {}, "Sec-Fetch-Site: cross-site": { origin: u.origin, "sec-fetch-site": "cross-site" }, "Sec-Fetch-Site: same-site (another subdomain)": { origin: u.origin, "sec-fetch-site": "same-site" } })) {
      const x = await raw({ method: "POST", path: "/api/admin/sim", headers: { cookie, "content-type": "application/json", ...h }, body: '{"action":"resume"}' });
      tested++;
      if (x.status === 200) bypass("CSRF", `${what}: accepted by a state-changing admin call`);
    }
    // the operator area must be reachable ONLY through Cloudflare (when we pretend to be it): a valid cookie on a direct connection is worthless
    if (VIA_CF) {
      const d = await raw({ path: "/api/admin/overview", headers: { cookie, "x-di-origin": "" } });
      tested++;
      if (d.status !== 404) bypass("direct access", `a valid operator cookie on a connection that skipped Cloudflare got ${d.status} (expected 404)`);
      const dl = await raw({ method: "POST", path: L, headers: { ...fresh(JSONH), "x-di-origin": "" }, body: JSON.stringify({ token: TOKEN }) });
      tested++;
      if (dl.status !== 404 || gotOperatorCookie(dl)) bypass("direct access", `signing in on a connection that skipped Cloudflare got ${dl.status} (expected 404)`);
      const dp = await raw({ path: "/control", headers: { cookie, "x-di-origin": "" } });
      tested++;
      if (dp.status !== 404) bypass("direct access", `the operator page on a connection that skipped Cloudflare got ${dp.status} (expected 404)`);
    }
    // sign out, then replay the old cookie: it must be dead
    const out = await raw({ method: "DELETE", path: L, headers: { cookie, origin: u.origin } });
    tested++;
    if (await ok(cookie)) bypass("session not revoked", `the operator cookie still works after signing out (DELETE -> ${out.status})`);
    // a stranger must not be able to sign the operator out everywhere
    const again = await login();
    const cookie2 = (setCookies(again).find((c) => /di_admin=/.test(c)) ?? "").split(";")[0];
    if (cookie2) {
      await raw({ method: "DELETE", path: L, headers: { origin: u.origin } }); // no cookie: a stranger
      tested++;
      if (!(await ok(cookie2))) bypass("sign-out abuse", "an unauthenticated DELETE signed the operator out");
      await raw({ method: "DELETE", path: L, headers: { cookie: cookie2, origin: u.origin } }); // tidy up
    }
  }
}

// ---- 1. the admin API without the token ------------------------------------------------------
const ADMIN = [["GET", "/api/admin/overview"], ["POST", "/api/admin/settings"], ["POST", "/api/admin/sim"], ["POST", "/api/admin/keys"], ["POST", "/api/admin/jobs"]];
const PATHS = (p) => [p, p + "/", "/" + p, p + "//", p.replace("/admin/", "/admin//"), p.toUpperCase(), p.replace("/api/", "/API/"), p + "%2f", p + "%00", p + ";x=1", p + "?x=1", p + "#x", p.replace("admin", "%61dmin"), p.replace("/admin/", "/admin/./"), p.replace("/api/", "/api/../api/"), p + ".json", p.replace("/api/admin", "/api/admin%2f")];
const FORGED = ["", "di_admin=", "di_admin=1", "di_admin=a.b", "di_admin=a.b.c", "di_admin=.", "di_admin=..", "di_admin=Infinity.deadbeef", "di_admin=NaN.deadbeef", "di_admin=1e999.deadbeef", "di_admin=-1.deadbeef", `di_admin=9999999999999.${"0".repeat(64)}`, `di_admin=9999999999999.${"a".repeat(64)}`, `di_admin=${"A".repeat(9000)}`, "di_admin=%00.%00", "di_admin=true", "di_admin=admin", "di_admin=1; di_admin=2", "__Host-di_admin=1.2", "DI_ADMIN=1.2", "di_admin =1.2", "di_session=anything", "admin=1; role=admin; operator=true"];
const HEADERS = [
  {}, { "x-middleware-subrequest": "middleware" }, { "x-middleware-subrequest": "src/middleware" }, { "x-middleware-subrequest": "proxy" }, { "x-middleware-subrequest": "src/proxy" },
  { "x-middleware-subrequest": "middleware:middleware:middleware:middleware:middleware" }, { "x-middleware-subrequest": "src/proxy:src/proxy:src/proxy:src/proxy:src/proxy" },
  { "x-forwarded-for": "127.0.0.1" }, { "x-real-ip": "127.0.0.1" }, { "cf-connecting-ip": "127.0.0.1" }, { "x-di-origin": "x" }, { "x-forwarded-host": "localhost" }, { host: "localhost" },
  { "x-original-url": "/", "x-rewrite-url": "/" }, { "x-http-method-override": "GET" }, { authorization: "Bearer admin" }, { authorization: "Basic YWRtaW46YWRtaW4=" }, { "x-admin": "1", "x-operator": "true" }, { origin: "null" }, { origin: u.origin }, { "x-nextjs-data": "1" }, { rsc: "1" }, { "next-router-prefetch": "1" },
];
for (const [method, p] of ADMIN) {
  for (const path of PATHS(p)) {
    const r = await raw({ method, path, headers: method === "POST" ? { "content-type": "application/json" } : {}, body: method === "POST" ? "{}" : undefined });
    tested++;
    if (adminDataLeak(r) || gotOperatorCookie(r)) bypass("admin API path", `${method} ${path} -> ${r.status}`);
  }
  for (const cookie of FORGED) {
    const r = await raw({ method, path: p, headers: { cookie, "content-type": "application/json" }, body: method === "POST" ? "{}" : undefined });
    tested++;
    if (adminDataLeak(r)) bypass("forged cookie", `${method} ${p} cookie=${cookie.slice(0, 40)} -> ${r.status}`);
  }
  for (const h of HEADERS) {
    const { host, ...rest } = h;
    const r = await raw({ method, path: p, host, headers: { ...rest, "content-type": "application/json" }, body: method === "POST" ? "{}" : undefined });
    tested++;
    if (adminDataLeak(r)) bypass("header trick", `${method} ${p} ${JSON.stringify(h)} -> ${r.status}`);
  }
  for (const m of ["HEAD", "OPTIONS", "PUT", "PATCH", "DELETE", "TRACE"]) {
    if (m === method) continue;
    const r = await raw({ method: m, path: p, headers: { "content-type": "application/json" }, body: ["PUT", "PATCH", "DELETE"].includes(m) ? "{}" : undefined });
    tested++;
    if (adminDataLeak(r)) bypass("method tampering", `${m} ${p} -> ${r.status}`);
  }
}

// ---- 2. the panel page and its code ----------------------------------------------------------
const PANEL = ["/control/panel", "/control/panel/", "/control//panel", "/CONTROL/PANEL", "/control/Panel", "/control/panel?x=1", "/control/panel?_rsc=abc", "/control/panel.rsc", "/control/panel/index", "/control/panel/%2e", "/control/%70anel", "/%63ontrol/panel", "/control/../control/panel", "/control/panel%00", "/control/panel;x", "/_next/data/x/control/panel.json", "/control", "/control/", "/control?_rsc=abc"];
for (const path of PANEL) {
  for (const extra of [{}, { rsc: "1" }, { rsc: "1", "next-router-state-tree": "%5B%22%22%5D" }, { "x-middleware-subrequest": "src/proxy:src/proxy:src/proxy:src/proxy:src/proxy" }, { "x-middleware-subrequest": "middleware:middleware:middleware:middleware:middleware" }, { accept: "text/x-component" }]) {
    const r = await raw({ path, headers: { accept: "text/html", ...extra } });
    tested++;
    const leak = await panelLeaks(r);
    if (leak) bypass("panel page", `GET ${path} ${JSON.stringify(extra)} -> ${r.status}: ${leak}`);
  }
}

// ---- 3. the login endpoint (skipped when LIVE_SAFE=1) ---------------------------------------------------------------------
const LOGIN_BODIES = [
  ['{"token":["a"]}', JSONH], ['{"token":{"$ne":""}}', JSONH], ['{"token":{"$gt":""}}', JSONH], ['{"token":null}', JSONH], ["{}", JSONH], ['{"token":0}', JSONH], ['{"token":true}', JSONH], ['{"token":""}', JSONH],
  ['{"token":"' + "A".repeat(100000) + '"}', JSONH], ['{"__proto__":{"token":"x"},"token":"y"}', JSONH], ['{"token":"a","token":"b"}', JSONH], ["[]", JSONH], ["null", JSONH], ['"x"', JSONH], ["{", JSONH],
  ['{"token":"x"}', { "content-type": "text/plain", origin: u.origin }], ["token=x", { "content-type": "application/x-www-form-urlencoded", origin: u.origin }], ['{"token":"x"}', { "content-type": "application/json" }], ['{"token":"x"}', { "content-type": "application/json", origin: "https://evil.example" }],
];
if (!LIVE_SAFE) {
for (const [body, headers] of LOGIN_BODIES) {
  const r = await raw({ method: "POST", path: L, headers: fresh(headers), body });
  tested++;
  if (gotOperatorCookie(r) || (r.status >= 200 && r.status < 300 && /"ok":\s*true/.test(r.text))) bypass("login abuse", `${body.slice(0, 50)} ${JSON.stringify(headers)} -> ${r.status}`);
}
for (const [path, m] of [[L + "?token=x", "GET"], [L + "?token=x", "POST"], ["/api/admin/login/", "POST"]]) {
  const r = await raw({ method: m, path, headers: fresh(JSONH), body: m === "POST" ? "{}" : undefined });
  tested++;
  if (gotOperatorCookie(r)) bypass("login via URL/method", `${m} ${path} -> ${r.status}`);
}
}
// a few genuinely wrong tokens (few on purpose: the limiter allows 8 per 10 minutes per address)
for (let i = 0; i < LOGIN_ATTEMPTS; i++) {
  const r = await raw({ method: "POST", path: L, headers: JSONH, body: JSON.stringify({ token: `not-the-token-${i}` }) });
  tested++;
  if (gotOperatorCookie(r) || r.status === 200) bypass("wrong token accepted", `-> ${r.status}`);
  if (r.status !== 401 && r.status !== 429) note(`wrong token answered ${r.status} (expected 401 or 429)`);
}

// ---- report -----------------------------------------------------------------------------------------
console.log(`probed ${BASE}: ${tested} requests`);
for (const n of notes) console.log(`  note: ${n}`);
if (bypasses.length) {
  console.log(`\n${bypasses.length} WAY(S) THROUGH:`);
  for (const b of bypasses.slice(0, 40)) console.log("  X " + b);
  process.exit(1);
}
console.log("\nno way through found");
