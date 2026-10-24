import { SITE_NAME } from "@/lib/site";

/** Every page that can be shared has its picture at its own address plus this. */
const CARD = "/opengraph-image";

/** The path part of an address, without the query, the hash or trailing slashes ("/p/x/?a=1#b" gives "/p/x"). */
function cleanPath(pathname: string): string {
  const bare = pathname.split("#")[0].split("?")[0].replace(/\/+$/, "");
  return bare.startsWith("/") ? bare : `/${bare}`;
}

/** Where the picture of the page at this path lives. */
export function cardUrl(pathname: string): string {
  const p = cleanPath(pathname);
  return p === "/" ? CARD : `${p}${CARD}`;
}

/** What a saved picture is called: dead-world-<what the page is>.png, using only characters every system accepts in a file name. */
export function cardFilename(pathname: string): string {
  let path = cleanPath(pathname);
  try {
    path = decodeURIComponent(path);
  } catch {
    /* keep it as it is */
  }
  const prefix = SITE_NAME.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const slug = path.toLowerCase().replace(/[^a-z0-9_]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/g, "");
  return `${slug ? `${prefix}-${slug}` : prefix}.png`;
}
