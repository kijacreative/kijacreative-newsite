import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { can } from "@/engine/auth/permissions";
import { getEngineDb } from "@/engine/db/runtime";
import { PROSPECT_STATUSES, type ProspectStatus } from "@/engine/db/schema";
import { listProspects } from "@/engine/leads/store";
import { Badge } from "../../../_components/bits";
import { requireStaff } from "../../../_server/staff";
import { ImportForm } from "./ImportForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Leads" };

const PAGE = 50;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const TONE: Record<ProspectStatus, "good" | "warn" | "bad" | "info" | "dim"> = { new: "warn", reviewing: "warn", approved: "info", queued: "info", in_crm: "good", won: "good", lost: "dim", suppressed: "bad" };

export default async function LeadsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const staff = await requireStaff();
  const sp = await searchParams;
  const status = PROSPECT_STATUSES.find((s) => s === one(sp.status));
  const q = (one(sp.q) ?? "").slice(0, 100);
  const page = Math.max(1, Math.min(1000, Number.parseInt(one(sp.page) ?? "1", 10) || 1));
  const { rows, total } = await listProspects(await getEngineDb(), staff.organizationId, { status, q: q || undefined, limit: PAGE, offset: (page - 1) * PAGE, includeSuppressed: status === "suppressed" });
  const base = { ...(status ? { status } : {}), ...(q ? { q } : {}) };
  const href = (p: number) => `/studio/leads?${new URLSearchParams({ ...base, page: String(p) })}`;
  const exportHref = `/studio/leads/export?${new URLSearchParams(base)}`;

  return (
    <>
      <h1 className="st-h1">Leads</h1>
      <form method="get" action="/studio/leads" className="st-search" role="search" aria-label="Find leads">
        <label className="st-field"><span>Name, website or city</span><input name="q" type="search" defaultValue={q} maxLength={100} /></label>
        <label className="st-field">
          <span>Status</span>
          <select name="status" defaultValue={status ?? ""}>
            <option value="">All except suppressed</option>
            {PROSPECT_STATUSES.map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}
          </select>
        </label>
        <button type="submit" className="st-btn st-btn--quiet">Search</button>
      </form>

      <p className="st-dim">{total} {total === 1 ? "lead" : "leads"}{can(staff.role, "lead.export") && total > 0 ? <> · <a href={exportHref}>Download as CSV</a></> : null}</p>

      {rows.length ? (
        <div className="st-tablewrap">
          <table className="st-table">
            <caption className="st-sr">Leads, highest opportunity first</caption>
            <thead><tr><th scope="col">Business</th><th scope="col">Website</th><th scope="col">Place</th><th scope="col">Status</th><th scope="col">Gap</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/studio/leads/${r.id}`}>{r.name}</Link></td>
                  <td>{r.domain ?? <span className="st-dim">none</span>}</td>
                  <td>{[r.city, r.region].filter(Boolean).join(", ") || <span className="st-dim">unknown</span>}</td>
                  <td><Badge tone={TONE[r.status]}>{r.status.replace("_", " ")}</Badge></td>
                  <td>{r.gapScore === null ? <span className="st-dim">not measured</span> : Math.round(r.gapScore)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="st-card">No leads match. {can(staff.role, "lead.import") ? "Import a list below." : "Someone in sales can import a list."}</p>
      )}

      {total > PAGE ? (
        <nav aria-label="Pages" className="st-pager">
          {page > 1 ? <Link href={href(page - 1)}>Previous</Link> : <span />}
          <span className="st-dim">Page {page} of {Math.ceil(total / PAGE)}</span>
          {page * PAGE < total ? <Link href={href(page + 1)}>Next</Link> : <span />}
        </nav>
      ) : null}

      {can(staff.role, "lead.import") ? (
        <details className="st-card st-details">
          <summary>Import leads</summary>
          <ImportForm />
        </details>
      ) : null}
    </>
  );
}
