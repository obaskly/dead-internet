import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

/**
 * The browser-side of the way in. Behaviour in a real browser is covered by scripts/e2e/welcome.mjs (run against a live copy); this pins the
 * wiring that is easy to lose by accident: every place that says "sign in to take part" also offers the one-tap way in, a shared link is
 * never covered, and the page learns who is signed in without a reload.
 */
describe("every door has the one-tap way in", () => {
  for (const f of ["src/components/Welcome.tsx", "src/components/LandingBanner.tsx", "src/components/AuthForm.tsx", "src/components/Composer.tsx", "src/components/SpotterTest.tsx", "src/components/RumourForm.tsx"]) {
    it(`${f} offers it`, () => {
      const src = read(f);
      expect(src).toMatch(/import \{ GuestButton \} from "\.\/GuestButton"/);
      expect(src).toMatch(/<GuestButton/);
    });
  }

  it("the thread page (where a shared card lands) always renders the reply box, which offers a guest reply to somebody signed out", () => {
    const page = read("src/app/p/[id]/page.tsx");
    expect(page).toMatch(/<Composer parentId=\{id\}/);
    expect(page).not.toMatch(/\{v \? <div><div className="label mb-2">/); // it used to vanish for strangers
    expect(read("src/components/Composer.tsx")).toMatch(/Reply as a guest/);
  });

  it("the button makes one POST to the guest route, refreshes in place, and reports a refusal instead of pretending it worked", () => {
    const src = read("src/components/GuestButton.tsx");
    expect(src).toMatch(/fetch\("\/api\/auth\/guest", \{ method: "POST" \}\)/);
    expect(src).toMatch(/router\.refresh\(\)/);
    expect(src).toMatch(/if \(!r\.ok\)[\s\S]*setErr\(/);
    expect(src).toMatch(/role="alert"/);
    expect(src).toMatch(/disabled=\{busy \|\| !ready\}/); // no double taps (no two accounts), and nothing before the page can handle it
  });
});

describe("a button is never clickable before the page can handle it", () => {
  // Before the page is interactive a click on a form's button is a native submit: a reload that wipes what was typed (found on the live site:
  // a claim tapped straight after the page loaded did nothing at all). The buttons stay disabled until hydrated.
  for (const [f, button] of [["src/components/ClaimForm.tsx", /disabled=\{busy \|\| !ready\} data-testid="claim-submit"/], ["src/components/AuthForm.tsx", /disabled=\{busy \|\| !ready\}>/], ["src/components/GuestButton.tsx", /disabled=\{busy \|\| !ready\}/]] as const) {
    it(`${f} waits for hydration`, () => {
      const src = read(f);
      expect(src).toMatch(/useHydrated\(\)/);
      expect(src).toMatch(button);
    });
  }
  it("the hook is false until the browser has mounted the component", () => {
    const src = read("src/components/useHydrated.ts");
    expect(src).toMatch(/useState\(false\)/);
    expect(src).toMatch(/useEffect\(\(\) => setHydrated\(true\), \[\]\)/);
  });
  it("their fields are uncontrolled, so text typed (or filled in by the browser) before the page is ready survives instead of being reset to empty", () => {
    for (const f of ["src/components/ClaimForm.tsx", "src/components/AuthForm.tsx"]) {
      const src = read(f);
      const inputs = src.match(/<input [^>]*>/g) ?? [];
      for (const i of inputs) {
        expect(i, `${f}: ${i.slice(0, 70)}`).not.toMatch(/\svalue=\{/); // a controlled input is wiped when React takes the page over
        expect(i, `${f}: ${i.slice(0, 70)}`).toMatch(/\sref=\{/);
      }
      expect(src).not.toMatch(/setF\(/);
    }
  });
  it("no password or name field has a `name` attribute, so an early native submit can never put a password in the URL", () => {
    for (const f of ["src/components/ClaimForm.tsx", "src/components/AuthForm.tsx"]) {
      const inputs = read(f).match(/<input [^>]*>/g) ?? [];
      expect(inputs.length, f).toBeGreaterThan(1);
      for (const i of inputs) expect(i, `${f}: ${i.slice(0, 60)}`).not.toMatch(/\sname=/);
    }
  });
});

describe("a shared link is never covered", () => {
  it("the dialog and the bar are both mounted once, in the root layout, inside the provider that knows who is signed in", () => {
    const layout = read("src/app/layout.tsx");
    expect(layout.match(/<Welcome \/>/g)).toHaveLength(1);
    expect(layout.match(/<LandingBanner \/>/g)).toHaveLength(1);
    expect(layout.indexOf("<LiveProvider")).toBeLessThan(layout.indexOf("<LandingBanner />"));
  });

  it("the bar is a fixed strip at the bottom (not a dialog), says what the place is, and is dismissible", () => {
    const src = read("src/components/LandingBanner.tsx");
    expect(src).toMatch(/fixed inset-x-0 bottom-0/);
    expect(src).not.toMatch(/aria-modal|backdrop-blur-sm|overflow = "hidden"/); // it never locks the page or covers it
    expect(src).toMatch(/is a fictional town/);
    expect(src).toMatch(/AI-driven/);
    expect(src).toMatch(/aria-label="Dismiss"/);
    expect(src).toMatch(/shouldShowBanner\(/);
  });

  it("the dialog is decided by the same rules module, and defers to the bar and to a dismissal", () => {
    const src = read("src/components/Welcome.tsx");
    expect(src).toMatch(/shouldShowWelcome\(/);
    expect(src).toMatch(/greeting\.shown \|\| greeting\.dismissed/);
    expect(src).toMatch(/greeting\.dismissed = true/);
  });
});

describe("the page knows who is signed in without a reload", () => {
  it("the live provider takes signed-in and guest from the server again whenever they change", () => {
    const src = read("src/components/Live.tsx");
    expect(src).toMatch(/guest: boolean/);
    expect(src).toMatch(/initial\.signedIn/);
    expect(src).toMatch(/\[initial\.signedIn, initial\.guest, initial\.unread\]/);
  });

  it("the layout passes guest on to both the provider and the menu, which offers a guest the way to keep the account", () => {
    const layout = read("src/app/layout.tsx");
    expect(layout).toMatch(/guest: !!viewer\?\.guest/);
    expect(layout).toMatch(/<UserMenu username=\{viewer\?\.username \?\? null\} guest=\{!!viewer\?\.guest\} \/>/);
    const chrome = read("src/components/Chrome.tsx");
    expect(chrome).toMatch(/href="\/claim"/);
    expect(chrome).toMatch(/save account/);
  });

  it("the claim page sends strangers to join and people who already have a password home", () => {
    const page = read("src/app/claim/page.tsx");
    expect(page).toMatch(/if \(!v\) redirect\("\/join"\)/);
    expect(page).toMatch(/if \(!v\.guest\) redirect\("\/"\)/);
  });
});

describe("what visitors are told", () => {
  it("About mentions guests and that residents keep UTC hours, and no longer says 'fifty'", () => {
    const about = read("src/app/about/page.tsx");
    expect(about).toMatch(/step in as a guest with one tap and no password/);
    expect(about).toMatch(/UTC/);
    expect(about).not.toMatch(/\bFifty\b/);
  });
  it("the welcome dialog says how many residents there are from the live count, not from a number written into the page", () => {
    const src = read("src/components/Welcome.tsx");
    expect(src).not.toMatch(/\bFifty\b/);
    expect(src).toMatch(/residents > 0 \? residents/);
  });
});
