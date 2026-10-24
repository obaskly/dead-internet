"use client";

import { useEffect, useState } from "react";

/**
 * False in the server-rendered HTML and until the page can handle clicks, true afterwards. A form button that is clickable before that does
 * nothing useful: the browser submits the bare form (a reload that wipes what was typed), which on a slow phone looks like the site ignoring you.
 */
export function useHydrated(): boolean {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return hydrated;
}
