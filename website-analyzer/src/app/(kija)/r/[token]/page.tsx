import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ReportView } from "@/components/report/ReportView";
import { getEngineDb } from "@/engine/db/runtime";
import { resolveShare } from "@/engine/reports/store";
import "@/styles/kija-viz-tokens.css";
import "@/components/report/report.css";

// A shared report is one business's private analysis. It is never cached, never indexed, and each visit is counted.
export const dynamic = "force-dynamic";
// Metadata is static on purpose: resolving the link here as well as in the page would count every visit twice.
export const metadata: Metadata = { title: "Competitive analysis", robots: { index: false, follow: false, nocache: true } };

export default async function SharedReportPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const db = await getEngineDb();
  const result = await resolveShare(db, token, new Date());
  // Unknown, expired, revoked, used up and withdrawn all look the same to the visitor.
  if (!result.ok) notFound();
  return <ReportView doc={result.report} />;
}
