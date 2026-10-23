import { getDb } from "@/server/db";
import { receiptImage } from "@/server/og/render";
import { siteReceipt, threadReceipt } from "@/server/og/receipt";

export const alt = "A drama receipt from Port Vesper";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const dynamic = "force-dynamic";

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return receiptImage(threadReceipt(getDb(), id) ?? siteReceipt());
}
