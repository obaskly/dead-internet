import { receiptImage } from "@/server/og/render";
import { siteReceipt } from "@/server/og/receipt";

export const alt = "Dead Internet: fifty residents of a made-up town, living online";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const dynamic = "force-dynamic";

export default async function Image() {
  return receiptImage(siteReceipt());
}
