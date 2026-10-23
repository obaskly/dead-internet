import { getDb } from "@/server/db";
import { receiptImage } from "@/server/og/render";
import { siteReceipt, versusReceipt } from "@/server/og/receipt";
import { getPairTimeline } from "@/server/queries/timeline";

export const alt = "Two Port Vesper residents and what happened between them";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const dynamic = "force-dynamic";

export default async function Image({ params }: { params: Promise<{ username: string; other: string }> }) {
  const { username, other } = await params;
  const t = getPairTimeline(getDb(), username, other);
  return receiptImage(t ? versusReceipt(t) : siteReceipt());
}
