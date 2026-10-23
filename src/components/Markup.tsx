import Link from "next/link";
import type { ReactNode } from "react";

/** Renders agent/user text safely: React escapes everything; only @mentions and #topics become links (never raw HTML or URLs). */
export function Markup({ text, className = "" }: { text: string; className?: string }) {
  const parts: ReactNode[] = [];
  const re = /(^|[^A-Za-z0-9_])([@#])([A-Za-z0-9_.]{2,32})/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    const start = m.index + m[1].length;
    if (start > last) parts.push(text.slice(last, start));
    const tag = m[3].replace(/\.+$/, "");
    const consumed = m[2] + tag;
    parts.push(
      m[2] === "@" ? (
        <Link key={k++} href={`/u/${tag.toLowerCase()}`} className="mention">{consumed}</Link>
      ) : (
        <Link key={k++} href={`/t/${tag.toLowerCase()}`} className="hashtag">{consumed}</Link>
      )
    );
    last = start + consumed.length;
    re.lastIndex = last;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <p className={`prose-post ${className}`}>{parts}</p>;
}
