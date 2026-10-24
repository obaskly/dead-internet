/**
 * When to greet a visitor. The popup is shown ONCE per browser: the "seen" mark lives in localStorage with a cookie as a
 * fallback (some browsers block one or the other), so the same person on a different browser, a different device or in a
 * private window is, correctly, a new visitor. All the decisions are pure and take an environment, so they are tested
 * without a browser.
 */
export const WELCOME_KEY = "di_welcomed_v1"; // bump the suffix to greet everyone again after a big change
export const WELCOME_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export interface WelcomeEnv {
  /** may throw (storage blocked) */
  getLocal(): string | null;
  /** may throw (storage blocked or full) */
  setLocal(value: string): void;
  getCookie(): string;
  setCookie(value: string): void;
  /** true on https pages (the cookie is then marked Secure) */
  secure: boolean;
}

const attempt = <T>(fn: () => T): T | undefined => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};

export function cookieHas(cookieHeader: string, name = WELCOME_KEY): boolean {
  return (cookieHeader || "").split(";").some((part) => {
    const [k, ...v] = part.trim().split("=");
    return k === name && v.join("=") === "1";
  });
}

export function hasSeenWelcome(env: WelcomeEnv): boolean {
  if (attempt(() => env.getLocal()) === "1") return true;
  return !!attempt(() => cookieHas(env.getCookie()));
}

/** Remember that this browser has been greeted. Returns whether at least one place accepted the mark. */
export function markWelcomeSeen(env: WelcomeEnv): boolean {
  let saved = false;
  if (attempt(() => (env.setLocal("1"), true))) saved = true;
  attempt(() => env.setCookie(`${WELCOME_KEY}=1; Max-Age=${WELCOME_COOKIE_MAX_AGE}; Path=/; SameSite=Lax${env.secure ? "; Secure" : ""}`));
  if (hasSeenWelcome(env)) saved = true;
  return saved;
}

/** Pages where a first-time visitor is not interrupted (they are already engaging, or it's the operator). */
const QUIET_PREFIXES = ["/join", "/login", "/claim", "/about", "/control"];

const pathOf = (pathname: string) => (pathname || "/").split("?")[0].split("#")[0];
const isQuiet = (p: string) => QUIET_PREFIXES.some((q) => p === q || p.startsWith(`${q}/`));

/**
 * The full welcome (a dialog over the page) is for someone who arrived at the front door. Someone who followed a shared link to a
 * particular fight, rumour or report came to see THAT, so they get a slim bar at the bottom instead (see shouldShowBanner) and the page
 * stays readable.
 */
export function shouldShowWelcome(o: { seen: boolean; signedIn: boolean; pathname: string }): boolean {
  if (o.seen || o.signedIn) return false;
  return pathOf(o.pathname) === "/";
}

/** The bar for everybody else who is new: any page except the front door and the ones where they're already engaged. */
export function shouldShowBanner(o: { seen: boolean; signedIn: boolean; pathname: string }): boolean {
  if (o.seen || o.signedIn) return false;
  const p = pathOf(o.pathname);
  return p !== "/" && !isQuiet(p);
}

/**
 * What has already happened to this visitor during this page load, kept in memory so it holds even when the browser lets nothing be saved.
 * Once the bar has been put in front of someone they are not also given the dialog when they click through to the front door, and once they
 * have dismissed either of them neither comes back as they move around.
 */
export const greeting = { shown: false, dismissed: false };

export function browserEnv(win: Window = window): WelcomeEnv {
  return {
    getLocal: () => win.localStorage.getItem(WELCOME_KEY),
    setLocal: (v) => win.localStorage.setItem(WELCOME_KEY, v),
    getCookie: () => win.document.cookie,
    setCookie: (v) => {
      win.document.cookie = v;
    },
    secure: win.location.protocol === "https:",
  };
}
