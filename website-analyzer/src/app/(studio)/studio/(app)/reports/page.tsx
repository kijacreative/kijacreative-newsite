import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { getEngineDb } from "@/engine/db/runtime";
import { listReports, REPORT_STATUSES, type ReportStatus } from "@/engine/studio/queries";
import { fmtDate, ReportBadge } from "../../../_components/bits";
import { requireStaff } from "../../../_server/staff";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Reports" };

const PAGE = 50;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const staff = await requireStaff();
  const sp = await searchParams;
  const statusParam = one(sp.status);
  const status = REPORT_STATUSES.find((s) => s === statusParam) as ReportStatus | undefined;
  const page = Math.max(1, Math.min(1000, Number.parseInt(one(sp.page) ?? "1", 10) || 1));
  const { rows, total } = await listReports(await getEngineDb(), staff.organizationId, { status, limit: PAGE, offset: (page - 1) * PAGE });
  const qs = (p: number) => `/studio/reports?${new URLSearchParams({ ...(status ? { status } : {}), page: String(p) })}`;

  return (
    <>
      <h1 className="st-h1">Reports</h1>
      <nav aria-label="Filter by status" className="st-filters">
        <Link href="/studio/reports" aria-current={!status ? "true" : undefined}>All</Link>
        {REPORT_STATUSES.map((s) => (
          <Link key={s} href={`/studio/reports?status=${s}`} aria-current={status === s ? "true" : undefined}>{s.replace("_", " ")}</Link>
        ))}
      </nav>

      {rows.length ? (
        <div className="st-tablewrap">
          <table className="st-table">
            <caption className="st-sr">Reports{status ? `, ${status.replace("_", " ")}` : ""}, newest first</caption>
            <thead><tr><th scope="col">Report</th><th scope="col">Status</th><th scope="col">Created</th><th scope="col">Live links</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/studio/reports/${r.id}`}>{r.title}</Link><span className="st-dim"> {r.type.replace(/_/g, " ")}</span></td>
                  <td><ReportBadge status={r.status} /></td>
                  <td>{fmtDate(r.createdAt)}</td>
                  <td>{r.activeShares}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="st-card">No reports{status ? ` with status ${status.replace("_", " ")}` : ""}. Reports appear here when an analysis finishes. Public visitors&apos; own scans are not listed: they belong to the visitor and expire.</p>
      )}

      {total > PAGE ? (
        <nav aria-label="Pages" className="st-pager">
          {page > 1 ? <Link href={qs(page - 1)}>Newer</Link> : <span />}
          <span className="st-dim">Page {page} of {Math.ceil(total / PAGE)}</span>
          {page * PAGE < total ? <Link href={qs(page + 1)}>Older</Link> : <span />}
        </nav>
      ) : null}
    </>
  );
}
