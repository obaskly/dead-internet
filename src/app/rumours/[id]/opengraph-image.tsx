import { getDb } from "@/server/db";
import { receiptImage } from "@/server/og/render";
import { rumourReceipt, siteReceipt } from "@/server/og/receipt";
import { getRumourSpread } from "@/server/world/rumours";

export const alt = "A rumour spreading through Port Vesper";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const dynamic = "force-dynamic";

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = getRumourSpread(getDb(), id);
  return receiptImage(s ? rumourReceipt(s) : siteReceipt());
}
