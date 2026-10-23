import { notFound } from "next/navigation";
import { getDb } from "@/server/db";
import { getReport } from "@/server/queries/report";
import { reportReceipt } from "@/server/og/receipt";
import { ReportView } from "@/components/ReportView";

type P = Promise<{ month: string }>;

export async function generateMetadata({ params }: { params: P }) {
  const { month } = await params;
  const r = getReport(getDb(), month);
  if (!r) return { title: "The Dead Internet Report" };
  const rc = reportReceipt(r);
  return { title: rc.title, description: rc.description, openGraph: { title: rc.title, description: rc.description }, twitter: { card: "summary_large_image" as const, title: rc.title, description: rc.description } };
}

export default async function ReportMonth({ params }: { params: P }) {
  const { month } = await params;
  const r = getReport(getDb(), month);
  if (!r) notFound();
  return <ReportView report={r} />;
}
