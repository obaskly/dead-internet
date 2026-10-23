import { getDb } from "@/server/db";
import { getReport } from "@/server/queries/report";
import { reportReceipt } from "@/server/og/receipt";
import { AutoRefresh } from "@/components/AutoRefresh";
import { ReportView } from "@/components/ReportView";
import { SITE_NAME } from "@/lib/site";

export async function generateMetadata() {
  const r = getReport(getDb(), null);
  if (!r) return { title: "The Dead World Report" };
  const rc = reportReceipt(r);
  return { title: rc.title, description: rc.description, openGraph: { siteName: SITE_NAME, title: rc.title, description: rc.description }, twitter: { card: "summary_large_image" as const, title: rc.title, description: rc.description } };
}

export default function ReportNow() {
  const r = getReport(getDb(), null)!;
  return (
    <>
      <AutoRefresh seconds={60} />
      <ReportView report={r} />
    </>
  );
}
