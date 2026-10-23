"use client";

import { simAgo } from "@/lib/time";
import { useSimNow } from "./Live";

export function TimeAgo({ sim, className = "" }: { sim: number; className?: string }) {
  const now = useSimNow();
  return <span className={className} suppressHydrationWarning>{simAgo(sim, now)}</span>;
}
