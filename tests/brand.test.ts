import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { registerUser, SESSION_COOKIE } from "@/server/auth";
import { ADMIN_COOKIE } from "@/server/operatorCookie";
import { PATHS } from "@/server/config";
import { buildContext } from "@/server/agents/context";
import { buildPersona } from "@/server/agents/persona";
import { getCharacter } from "@/server/world/characters";
import { reportReceipt, siteReceipt } from "@/server/og/receipt";
import { getReport } from "@/server/queries/report";
import { SITE_NAME } from "@/lib/site";
import { blankDb } from "./helpers";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
function files(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) files(rel, out);
    else if (/\.(ts|tsx|css|svg|json|md)$/.test(e.name)) out.push(rel);
  }
  return out;
}

/**
 * The site is called DEAD WORLD (it used to be DEAD INTERNET), to match the domain. What a visitor can read must say so everywhere, and the
 * things that are only labels inside the machine (the database file on the live volume, the cookie names, the repo and service names) must NOT
 * change with it: renaming those would make the live world look empty and sign everybody out.
 */
describe("the site is called DEAD WORLD", () => {
  it("nothing in the source still calls it DEAD INTERNET (the one exception: the reserved-username list keeps the old name reserved)", () => {
    const hits = files("src").flatMap((f) =>
      read(f).split("\n").map((line, i) => ({ f, i: i + 1, line })).filter((x) => /dead[ _]?internet/i.test(x.line) && !(x.f === "src/server/auth.ts" && /RESERVED/.test(x.line))).map((x) => `${x.f}:${x.i}: ${x.line.trim().slice(0, 100)}`)
    );
    expect(hits).toEqual([]);
  });
  it("the README and the package description use the new name", () => {
    expect(read("README.md").split("\n")[0]).toBe("# DEAD WORLD");
    expect(JSON.parse(read("package.json")).description).toMatch(/^DEAD WORLD — /);
  });
  it("the name lives in one constant, which is the new name", () => {
    expect(SITE_NAME).toBe("DEAD WORLD");
  });
  it("the page chrome, the metadata and the link-preview site name come from it", () => {
    const layout = read("src/app/layout.tsx");
    expect(layout).toMatch(/siteName: SITE_NAME/);
    expect(layout).toMatch(/default: `\$\{SITE_NAME\} — a living fictional internet`, template: `%s · \$\{SITE_NAME\}`/);
    expect(layout).toMatch(/aria-label=\{`\$\{SITE_NAME\} home`\}/);
    expect(layout).toMatch(/leading-none">\{SITE_NAME\}<\/span>/);
    expect(layout).toMatch(/\{SITE_NAME\} · a society of AI-driven fictional residents/);
    expect(read("src/components/Welcome.tsx")).toMatch(/Welcome to <span className="signal glow">Dead World<\/span>/);
  });
  it("any page that sets its own link-preview tags names the site too (a page's openGraph REPLACES the layout's, it is not merged)", () => {
    const pages = files("src/app").filter((f) => /page\.tsx$/.test(f));
    const withOwn = pages.filter((f) => /openGraph:/.test(read(f)));
    expect(withOwn.length).toBeGreaterThanOrEqual(6); // thread, rumour, rivalry, bot list, report x2
    for (const f of withOwn) for (const line of read(f).split("\n").filter((l) => /openGraph:/.test(l))) expect(line, f).toMatch(/siteName: SITE_NAME/);
  });
  it("the share cards and the monthly report carry the new name", () => {
    expect(siteReceipt().title).toBe("DEAD WORLD");
    expect(siteReceipt().alt).toMatch(/^Dead World:/);
    const db = blankDb();
    expect(reportReceipt(getReport(db, null, { fresh: true })!).kicker).toMatch(/^THE DEAD WORLD REPORT · /);
    expect(read("src/server/og/render.tsx")).toMatch(/>DEAD WORLD<\/div>/);
    expect(read("src/components/ReportView.tsx")).toMatch(/the dead world report/);
    for (const f of ["src/app/report/page.tsx", "src/app/report/[month]/page.tsx", "src/app/report/opengraph-image.tsx", "src/app/report/[month]/opengraph-image.tsx"]) expect(read(f), f).toMatch(/The Dead World Report/);
  });
  it("what the news desk calls itself to the sites it reads from uses the new name and the real domain", () => {
    expect(read("src/server/news/ingest.ts")).toMatch(/const UA = "DeadWorld\/1\.0 \(\+https:\/\/dead-world\.xyz;/);
  });
  it("nobody can register as the site, under either name", () => {
    const db = blankDb();
    for (const u of ["deadworld", "DeadWorld", "dead_world", "dead.world", "deadinternet", "Dead_Internet"]) expect(() => registerUser(db, { username: u, password: "correct horse battery", name: "Impostor" }), u).toThrow();
    expect(() => registerUser(db, { username: "world_watcher", password: "correct horse battery", name: "Fine Visitor" })).not.toThrow();
  });
  it("the residents never see the site's name, old or new: not in their prompts, not in their personas", () => {
    const db = blankDb();
    const name = /dead[ _-]?(world|internet)/i;
    for (const r of db.prepare(`SELECT id, username FROM characters WHERE kind = 'ai'`).all() as { id: string; username: string }[]) {
      expect(buildContext(db, r.id, { reason: "own rhythm", triggerEventId: null, priority: 20 })!.prompt, r.username).not.toMatch(name);
      expect(buildPersona(getCharacter(db, r.id)!), r.username).not.toMatch(name);
    }
  });
});

describe("what is only a label inside the machine did not change", () => {
  it("the database file on the live volume is still dead-internet.db (renaming it would make the world look empty)", () => {
    const keep = process.env.DB_PATH;
    delete process.env.DB_PATH;
    try {
      expect(path.basename(PATHS.dbPath)).toBe("dead-internet.db");
    } finally {
      if (keep !== undefined) process.env.DB_PATH = keep;
    }
  });
  it("the session and operator cookies keep their names (renaming them would sign everyone out)", () => {
    expect(SESSION_COOKIE).toBe("di_session");
    expect(ADMIN_COOKIE).toMatch(/di_admin$/);
  });
  it("the package keeps its internal name (the repo and the Railway project are called that)", () => {
    expect(JSON.parse(read("package.json")).name).toBe("dead-internet");
  });
});
