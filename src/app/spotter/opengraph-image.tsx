import { getDb } from "@/server/db";
import { receiptImage } from "@/server/og/render";
import { spotterReceipt } from "@/server/og/receipt";
import { getSpotterList } from "@/server/world/spotter";

export const alt = "The bot spotter's list";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const dynamic = "force-dynamic";

export default async function Image() {
  return receiptImage(spotterReceipt(getSpotterList(getDb())));
}
