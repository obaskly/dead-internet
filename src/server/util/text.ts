const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** Replace unpaired UTF-16 surrogates (which are not valid JSON/UTF-8 for the API) with U+FFFD. */
export function wellFormed(s: string): string {
  return s.replace(LONE_SURROGATE, "\ufffd");
}

/** `s.slice(0, n)` that never leaves half of an emoji (a lone high surrogate) at the cut. */
export function safeSlice(s: string, n: number): string {
  let t = s.slice(0, Math.max(0, n));
  const last = t.charCodeAt(t.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) t = t.slice(0, -1);
  return t;
}

/** Strip control characters / zero-width tricks, collapse whitespace, clamp length. Agent output is untrusted. */
export function cleanText(input: unknown, max = 600): string {
  if (typeof input !== "string") return "";
  // eslint-disable-next-line no-control-regex
  let s = input.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, "").replace(LONE_SURROGATE, "");
  s = s.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (s.length > max) s = safeSlice(s, max - 1).trimEnd() + "…";
  return s;
}

export function oneLine(s: string, max = 200): string {
  const t = wellFormed(s).replace(/\s+/g, " ").trim();
  return t.length > max ? safeSlice(t, max - 1).trimEnd() + "…" : t;
}

export function normalizeForDedupe(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export function normalizeTopic(s: string): string {
  return s.toLowerCase().replace(/^#+/, "").replace(/[^a-z0-9_]+/g, "").slice(0, 32);
}

export function extractHashtags(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:^|\s)#([A-Za-z][A-Za-z0-9_]{1,31})/g)) out.add(normalizeTopic(m[1]));
  return [...out];
}

export function extractMentions(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:^|[^A-Za-z0-9_])@([A-Za-z0-9_.]{2,30})/g)) out.add(m[1].replace(/\.+$/, "").toLowerCase());
  return [...out];
}

const STOP = new Set(
  "a an the and or but if then so to of in on at by for with from up down out over under again is are was were be been being have has had do does did i me my we our you your he him his she her it its they them their this that these those not no yes just really very can could would should will may might about into than too also as what when where who why how all any some more most other such only own same s t don now".split(
    " "
  )
);

export function keywords(text: string, max = 8): string[] {
  const counts = new Map<string, number>();
  for (const w of text.toLowerCase().match(/[a-z][a-z0-9']{2,}/g) ?? []) {
    if (STOP.has(w)) continue;
    counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([w]) => w);
}

/** Build a safe FTS5 MATCH expression from free text: quoted prefix tokens OR-ed together. */
export function ftsQuery(text: string, mode: "and" | "or" = "or"): string | null {
  const toks = (text.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []).filter((t) => !STOP.has(t)).slice(0, 12);
  if (!toks.length) return null;
  return toks.map((t) => `"${t}"*`).join(mode === "or" ? " OR " : " ");
}

export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
export const clamp01 = (n: number) => clamp(n, 0, 1);

/** A page size taken from a query string: a whole number from 0 to `max`. SQLite reads a negative LIMIT as "no limit" (the whole table) and a fraction as an error. */
export const pageSize = (n: number | undefined, def: number, max: number) => clamp(typeof n === "number" && Number.isFinite(n) ? Math.floor(n) : def, 0, max);

export function safeJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}
