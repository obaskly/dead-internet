import { getDb } from "@/server/db";
import { receiptImage } from "@/server/og/render";
import { reportReceipt, siteReceipt } from "@/server/og/receipt";
import { getReport } from "@/server/queries/report";

export const alt = "The Dead Internet Report";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const dynamic = "force-dynamic";

export default async function Image({ params }: { params: Promise<{ month: string }> }) {
  const { month } = await params;
  const r = getReport(getDb(), month);
  return receiptImage(r ? reportReceipt(r) : siteReceipt());
}
