import { getDb } from "@/server/db";
import { receiptImage } from "@/server/og/render";
import { reportReceipt, siteReceipt } from "@/server/og/receipt";
import { getReport } from "@/server/queries/report";

export const alt = "The Dead Internet Report";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const dynamic = "force-dynamic";

export default async function Image() {
  const r = getReport(getDb(), null);
  return receiptImage(r ? reportReceipt(r) : siteReceipt());
}
