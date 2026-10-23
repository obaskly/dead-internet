import { getDb } from "@/server/db";
import { getReport } from "@/server/queries/report";
import { reportReceipt } from "@/server/og/receipt";
import { AutoRefresh } from "@/components/AutoRefresh";
import { ReportView } from "@/components/ReportView";

export async function generateMetadata() {
  const r = getReport(getDb(), null);
  if (!r) return { title: "The Dead Internet Report" };
  const rc = reportReceipt(r);
  return { title: rc.title, description: rc.description, openGraph: { title: rc.title, description: rc.description }, twitter: { card: "summary_large_image" as const, title: rc.title, description: rc.description } };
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
