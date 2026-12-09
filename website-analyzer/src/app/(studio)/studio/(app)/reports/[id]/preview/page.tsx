import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { ReportView } from "@/components/report/ReportView";
import { getEngineDb } from "@/engine/db/runtime";
import { loadReport } from "@/engine/reports/store";
import { requireStaff } from "../../../../../_server/staff";
import "@/styles/kija-viz-tokens.css";
import "@/components/report/report.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Report preview" };

const ID = /^[A-Za-z0-9_-]{1,80}$/;

// Renders the stored report exactly as a shared link would: loadReport without the internal brief, and the same view.
export default async function ReportPreviewPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const staff = await requireStaff();
  const { id } = await params;
  if (!ID.test(id)) notFound();
  const report = await loadReport(await getEngineDb(), id);
  if (!report || report.organizationId !== staff.organizationId) notFound();
  return (
    <>
      <p className="st-note st-note--info">
        Staff preview. This is what the client sees, with nothing internal. <Link href={`/studio/reports/${id}`}>Back to the report</Link>
      </p>
      <div className="st-preview">
        <ReportView doc={report.document} />
      </div>
    </>
  );
}
