import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) sourceFiles(p, out);
    else if (/\.(ts|tsx|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}
const files = ["src", "worker", "scripts"].flatMap((d) => sourceFiles(path.join(ROOT, d)));
const source = files.map((f) => fs.readFileSync(f, "utf8")).join("\n");

const used = new Set([...source.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]));
const documented = new Set([...fs.readFileSync(path.join(ROOT, ".env.example"), "utf8").matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));

/** Set by the platform, or only by the browser-test scripts: nobody configures these for the app. */
const NOT_APP_CONFIG = new Set(["NODE_ENV", "BASE", "CHROME", "PLAYWRIGHT_CORE", "E2E_ALLOW_SIGNUP", "OPERATOR_TOKEN", "LOGIN_ATTEMPTS", "VIA_CF_SECRET", "LIVE_SAFE"]); // (the last four are inputs of scripts/probe-operator.mjs)

describe(".env.example stays in step with the code", () => {
  it("documents every environment variable the app reads", () => {
    const missing = [...used].filter((v) => !documented.has(v) && !NOT_APP_CONFIG.has(v)).sort();
    expect(missing, `add these to .env.example: ${missing.join(", ")}`).toEqual([]);
  });
  it("doesn't document variables nothing reads any more", () => {
    // numbered variables (ANTHROPIC_API_KEY_1, _2 …) are read through a pattern, so look for the base name
    const stale = [...documented].filter((v) => !source.includes(v.replace(/_\d+$/, ""))).sort();
    expect(stale, `no longer used anywhere: ${stale.join(", ")}`).toEqual([]);
  });
  it("sees the variables it should (guards against this test silently scanning nothing)", () => {
    expect(files.length).toBeGreaterThan(80);
    for (const v of ["DATA_DIR", "ADMIN_TOKEN", "WORLD_GENERATION", "CF_ORIGIN_SECRET"]) expect(used.has(v), v).toBe(true);
  });
});
