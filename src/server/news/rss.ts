/**
 * A small, defensive RSS 2.0 / Atom reader. Feeds are untrusted third-party input: bodies are size-capped, only
 * http(s) links are kept, markup is stripped, entities are decoded, and anything malformed is skipped, never thrown.
 */

export interface FeedItem {
  guid: string;
  title: string;
  summary: string;
  url: string;
  publishedMs: number | null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const dropScripts = (t: string) => t.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ");

/** Strip tags, drop script/style bodies (also when they arrive entity-encoded), decode entities (feeds often double-encode), collapse whitespace. */
export function cleanMarkup(s: string): string {
  let t = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  for (let pass = 0; pass < 2; pass++) t = decodeEntities(dropScripts(t)); // markup can be encoded once or twice
  t = dropScripts(t).replace(/<[^>]*>/g, " ");
  // eslint-disable-next-line no-control-regex
  t = t.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, "");
  return t.replace(/\s+/g, " ").trim();
}

const tag = (block: string, name: string): string | null => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
  return m ? m[1] : null;
};

function safeUrl(raw: string | null): string | null {
  if (!raw) return null;
  const u = cleanMarkup(raw);
  try {
    const url = new URL(u);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function parseFeed(xml: string, maxItems = 40): FeedItem[] {
  if (!xml || typeof xml !== "string") return [];
  const out: FeedItem[] = [];
  const blocks = [...xml.matchAll(/<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)].map((m) => m[2]).slice(0, maxItems * 2);
  for (const b of blocks) {
    const title = cleanMarkup(tag(b, "title") ?? "");
    let link = safeUrl(tag(b, "link"));
    if (!link) {
      const href = b.match(/<link[^>]*\shref=["']([^"']+)["']/i);
      link = safeUrl(href ? href[1] : null);
    }
    if (!title || !link) continue;
    const guid = cleanMarkup(tag(b, "guid") ?? tag(b, "id") ?? "") || link;
    const summary = cleanMarkup(tag(b, "description") ?? tag(b, "summary") ?? tag(b, "content") ?? "");
    const dateRaw = cleanMarkup(tag(b, "pubDate") ?? tag(b, "published") ?? tag(b, "updated") ?? tag(b, "dc:date") ?? "");
    const t = dateRaw ? Date.parse(dateRaw) : NaN;
    out.push({ guid: guid.slice(0, 300), title, summary, url: link, publishedMs: Number.isFinite(t) ? t : null });
    if (out.length >= maxItems) break;
  }
  return out;
}
