import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { cardFilename, cardUrl } from "@/lib/share";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) walk(rel, out);
    else out.push(rel);
  }
  return out;
}

describe("where a page's picture lives", () => {
  it("is the page's own address plus /opengraph-image", () => {
    expect(cardUrl("/p/pst_aw62m1jt")).toBe("/p/pst_aw62m1jt/opengraph-image");
    expect(cardUrl("/report")).toBe("/report/opengraph-image");
    expect(cardUrl("/report/2026-10")).toBe("/report/2026-10/opengraph-image");
    expect(cardUrl("/u/priya_r/vs/daxattack")).toBe("/u/priya_r/vs/daxattack/opengraph-image");
  });
  it("ignores a trailing slash, a query string and a hash", () => {
    expect(cardUrl("/spotter/")).toBe("/spotter/opengraph-image");
    expect(cardUrl("/spotter///")).toBe("/spotter/opengraph-image");
    expect(cardUrl("/p/abc?utm_source=x&y=/z")).toBe("/p/abc/opengraph-image");
    expect(cardUrl("/p/abc#replies")).toBe("/p/abc/opengraph-image");
    expect(cardUrl("/p/abc/?a=1#b")).toBe("/p/abc/opengraph-image");
  });
  it("keeps an encoded path as it is (the server decodes it) and treats the front page as the root", () => {
    expect(cardUrl("/u/a%20b/vs/c")).toBe("/u/a%20b/vs/c/opengraph-image");
    expect(cardUrl("/")).toBe("/opengraph-image");
    expect(cardUrl("")).toBe("/opengraph-image");
  });
  it("always stays on this site: the result is a path, never an address that leaves it", () => {
    for (const p of ["//evil.example/x", "/\\evil.example", "https://evil.example/x", "/p/../../x"]) {
      expect(cardUrl(p).startsWith("/"), p).toBe(true);
    }
  });
});

describe("what a saved picture is called", () => {
  it("is dead-world-<what the page is>.png", () => {
    expect(cardFilename("/p/pst_aw62m1jt")).toBe("dead-world-p-pst_aw62m1jt.png");
    expect(cardFilename("/report")).toBe("dead-world-report.png");
    expect(cardFilename("/report/2026-10")).toBe("dead-world-report-2026-10.png");
    expect(cardFilename("/u/priya_r/vs/daxattack")).toBe("dead-world-u-priya_r-vs-daxattack.png");
    expect(cardFilename("/rumours/clm_ji5ri5xc/")).toBe("dead-world-rumours-clm_ji5ri5xc.png");
    expect(cardFilename("/")).toBe("dead-world.png");
  });
  it("only ever uses characters every system accepts in a file name", () => {
    for (const p of ["/u/a%20b/vs/c", "/p/<script>", "/p/a b", "/x/%E0%A4%A", "/p/../../etc/passwd", "/p/" + "a".repeat(400), "/ü/é"]) {
      const name = cardFilename(p);
      expect(name, p).toMatch(/^dead-world[a-z0-9_-]*\.png$/);
      expect(name.length, p).toBeLessThanOrEqual(100);
      expect(name, p).not.toMatch(/--|-\.png$/);
    }
  });
  it("is the site's name from the one constant, not a second copy of it", () => {
    const code = read("src/lib/share.ts").split("\n").filter((l) => !/^\s*(\/\*\*|\*|\/\/)/.test(l)).join("\n");
    expect(code).toMatch(/SITE_NAME/);
    expect(code).not.toMatch(/dead[ _-]?world/i);
  });
});

describe("every Share button comes with a Save image button", () => {
  const sources = [...walk("src/app"), ...walk("src/components")].filter((f) => /\.tsx$/.test(f) && f !== "src/components/Share.tsx");

  it("no page uses the bare Share button any more", () => {
    expect(sources.filter((f) => /\bShareButton\b/.test(read(f)))).toEqual([]);
  });
  it("the five places that offer sharing all use the pair", () => {
    const using = sources.filter((f) => /<ShareActions\b/.test(read(f))).sort();
    expect(using).toEqual(
      ["src/app/p/[id]/page.tsx", "src/app/rumours/[id]/page.tsx", "src/app/spotter/page.tsx", "src/app/u/[username]/vs/[other]/page.tsx", "src/components/ReportView.tsx"].sort()
    );
  });
  it("each page that offers it has a picture to save: an opengraph-image route next to it (the report component is used by two pages)", () => {
    for (const page of ["src/app/p/[id]", "src/app/rumours/[id]", "src/app/spotter", "src/app/u/[username]/vs/[other]", "src/app/report", "src/app/report/[month]"]) {
      expect(fs.existsSync(path.join(ROOT, page, "opengraph-image.tsx")), page).toBe(true);
    }
    const reportPages = ["src/app/report/page.tsx", "src/app/report/[month]/page.tsx"].map(read);
    for (const src of reportPages) expect(src).toMatch(/ReportView/);
  });
  it("both buttons take the same title the page was given, and the wrapper passes the label through", () => {
    const s = read("src/components/Share.tsx");
    expect(s).toMatch(/export function ShareActions/);
    expect(s).toMatch(/<ShareButton title=\{title\} text=\{text\} label=\{label\} \/>/);
    expect(s).toMatch(/<SaveImageButton title=\{title\} \/>/);
  });
});

describe("Save image never saves something that isn't the picture, and never traps the visitor", () => {
  const s = read("src/components/Share.tsx");
  it("saves only a real PNG: the answer must be ok, an image/png and not a stub", () => {
    expect(s).toMatch(/if \(!res\.ok\) throw/);
    expect(s).toMatch(/startsWith\("image\/png"\)/);
    expect(s).toMatch(/blob\.size < 1000/);
  });
  it("on a touch screen it offers the picture to the share sheet, and a closed sheet saves nothing", () => {
    expect(s).toMatch(/\(pointer: coarse\)/);
    expect(s).toMatch(/navigator\.canShare\(\{ files: \[file\] \}\)/);
    expect(s).toMatch(/files: \[file\]/);
    expect(s).toMatch(/"AbortError"/);
  });
  it("if the sheet is refused it falls back to a download, and a failure shows a way out (a link to the picture)", () => {
    expect(s).toMatch(/the sheet refused: save it instead/);
    expect(s).toMatch(/download\(blob, name\)/);
    expect(s).toMatch(/role="alert"/);
    expect(s).toMatch(/href=\{failedUrl\}/);
    // the site's global `a { color: inherit; text-decoration: none }` beats Tailwind's classes, so the link is only visible as a link if it is styled inline
    expect(s).toMatch(/color: "var\(--color-ice\)", textDecoration: "underline"/);
  });
  it("names the file from the page and releases the temporary address afterwards", () => {
    expect(s).toMatch(/cardFilename\(path\)/);
    expect(s).toMatch(/URL\.revokeObjectURL/);
  });
  it("the busy button can't be pressed twice", () => {
    expect(s).toMatch(/disabled=\{state === "busy"\}/);
    expect(s).toMatch(/if \(state === "busy"\) return;/);
  });
});
