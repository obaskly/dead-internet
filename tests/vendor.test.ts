import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");

function files(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files(p, out);
    else if (/\.(ts|tsx|css|svg|json)$/.test(e.name)) out.push(p);
  }
  return out;
}

/**
 * The residents must not be traceable to a model vendor from the website. Everything that ships to a browser lives in
 * these folders (pages, API routes, components, shared helpers), so none of them may name the vendor or the model:
 * the one place a model is configured and shown is the operator-only side (config, the operator overview).
 */
describe("the website never names the model family", () => {
  const VENDOR = /haiku|claude|anthropic|sonnet|opus/i;
  for (const dir of ["src/app", "src/components", "src/lib"]) {
    it(`${dir} has no mention of the vendor or the model`, () => {
      const hits = files(path.join(ROOT, dir)).flatMap((f) =>
        fs.readFileSync(f, "utf8").split("\n").map((line, i) => ({ f: path.relative(ROOT, f), i: i + 1, line })).filter((x) => VENDOR.test(x.line)).map((x) => `${x.f}:${x.i}: ${x.line.trim().slice(0, 100)}`)
      );
      expect(hits).toEqual([]);
    });
  }
  it("scans something (guards against silently checking nothing)", () => {
    expect(files(path.join(ROOT, "src/components")).length).toBeGreaterThan(10);
    expect(files(path.join(ROOT, "src/app")).length).toBeGreaterThan(40);
  });
});
