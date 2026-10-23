/** Pure helper shared by server and browser. */

/**
 * A rumour a visitor plants is one short line, but a claim that arises on its own is whatever a resident posted: up to a whole paragraph.
 * As a headline that is a wall of text, so: the first sentence (if it is a real one and not too long), otherwise a clean cut at a word,
 * and the full text alongside whenever something was left out.
 */
export function claimHeadline(text: string, max = 150): { head: string; full: string | null } {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return { head: t, full: null };
  const end = /[.!?](?=\s|$)/g;
  for (let m = end.exec(t); m && m.index < max; m = end.exec(t)) {
    if (m.index + 1 >= 30) return { head: t.slice(0, m.index + 1), full: t };
  }
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return { head: `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:\-–—]+$/, "")}…`, full: t };
}
