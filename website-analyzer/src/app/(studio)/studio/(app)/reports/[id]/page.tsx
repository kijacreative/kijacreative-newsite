import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { can } from "@/engine/auth/permissions";
import { getEngineDb } from "@/engine/db/runtime";
import { DEFAULT_LINK_DAYS, listShares, loadReport, MAX_LINK_DAYS } from "@/engine/reports/store";
import { userNames } from "@/engine/studio/queries";
import { ActionForm } from "../../../../_components/ActionForm";
import { Notice } from "../../../../_components/Notice";
import { Badge, fmtDate, ReportBadge } from "../../../../_components/bits";
import { requireStaff } from "../../../../_server/staff";
import { approveReportAction, createShareAction, publishReportAction, retireReportAction, revokeShareAction } from "../actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Report" };

const ID = /^[A-Za-z0-9_-]{1,80}$/;

export default async function ReportPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ done?: string | string[] }> }) {
  await connection();
  const staff = await requireStaff();
  const { id } = await params;
  const { done } = await searchParams;
  if (!ID.test(id)) notFound();
  const db = await getEngineDb();
  // The internal sales brief is only attached when the role may see it.
  const report = await loadReport(db, id, { includeInternal: can(staff.role, "report.view_internal") });
  // Another organization's report looks exactly like one that does not exist.
  if (!report || report.organizationId !== staff.organizationId) notFound();

  const doc = report.document;
  const shares = await listShares(db, id);
  const names = await userNames(db, staff.organizationId, [report.approvedBy]);
  const approver = report.approvedBy ? (names.get(report.approvedBy) ?? (report.approvedBy.startsWith("system:") ? "the system" : "a former user")) : null;
  const now = new Date().getTime();
  const canShare = can(staff.role, "report.share") && (report.status === "approved" || report.status === "published") && doc.isLive;
  const demo = !doc.isLive;

  return (
    <>
      <p className="st-crumbs"><Link href="/studio/reports">Reports</Link> / </p>
      <h1 className="st-h1">{report.title}</h1>
      <Notice code={done} />
      <p className="st-meta">
        <ReportBadge status={report.status} />
        {demo ? <Badge tone="bad">Contains demonstration data</Badge> : <Badge tone="good">Live measurements</Badge>}
        <span className="st-dim">Created {fmtDate(report.createdAt)} · method {report.methodologyVersion}</span>
      </p>
      {demo ? <p className="st-note st-note--bad">Some figures in this report are fixtures, not measurements of a real site. It cannot be published or shared.</p> : null}

      <section className="st-card" aria-labelledby="preview">
        <h2 id="preview" className="st-h2">What the client sees</h2>
        <p>The preview is the stored report itself, with nothing internal. What you approve is exactly this.</p>
        <p><Link className="st-btn st-btn--quiet" href={`/studio/reports/${id}/preview`}>Open the preview</Link></p>
        {doc.limitations?.length ? (
          <>
            <h3 className="st-h3">What this report says it could not measure</h3>
            <ul className="st-list">{doc.limitations.slice(0, 8).map((l, i) => <li key={i}>{l}</li>)}</ul>
          </>
        ) : null}
      </section>

      <section className="st-card" aria-labelledby="decide">
        <h2 id="decide" className="st-h2">Decision</h2>
        <p className="st-dim">Approving records that a person read the report and stands behind it. Nothing is sent to anyone by approving, publishing or creating a link.</p>
        <div className="st-actions">
          {(report.status === "draft" || report.status === "in_review") && can(staff.role, "report.approve") ? (
            <ActionForm action={approveReportAction} submit="Approve this report" tone="primary" confirm="Approve this report? You are saying you have read it and it is fit to show a client.">
              <input type="hidden" name="id" value={id} />
            </ActionForm>
          ) : null}
          {report.status === "approved" && can(staff.role, "report.publish") ? (
            <ActionForm action={publishReportAction} submit="Publish" tone="primary">
              <input type="hidden" name="id" value={id} />
            </ActionForm>
          ) : null}
          {report.status !== "retired" && can(staff.role, "report.retire") ? (
            <ActionForm action={retireReportAction} submit="Retire and stop every link" tone="danger" confirm="Retire this report? Every link to it stops working immediately. This cannot be undone.">
              <input type="hidden" name="id" value={id} />
            </ActionForm>
          ) : null}
        </div>
        {report.status === "draft" || report.status === "in_review" ? (
          !can(staff.role, "report.approve") ? <p className="st-dim">Your role can read this report but not approve it. An analyst or above can.</p> : null
        ) : (
          <p className="st-dim">Approved by {approver ?? "unknown"} on {fmtDate(report.approvedAt)}{report.publishedAt ? `, published ${fmtDate(report.publishedAt)}` : ""}.</p>
        )}
      </section>

      <section className="st-card" aria-labelledby="links">
        <h2 id="links" className="st-h2">Links</h2>
        <p className="st-dim">A link opens this report without an account. It expires, can be limited to a number of views, and can be revoked. Reports are never listed publicly or indexed.</p>
        {canShare ? (
          <ActionForm action={createShareAction} submit="Create a link" tone="primary">
            <input type="hidden" name="id" value={id} />
            <div className="st-inline">
              <label className="st-field">
                <span>Expires after (days)</span>
                <input name="days" type="number" min={1} max={MAX_LINK_DAYS} step={1} defaultValue={DEFAULT_LINK_DAYS} required />
              </label>
              <label className="st-field">
                <span>View limit (optional)</span>
                <input name="maxViews" type="number" min={1} max={10000} step={1} inputMode="numeric" placeholder="No limit" />
              </label>
            </div>
          </ActionForm>
        ) : (
          <p className="st-note">{report.status === "draft" || report.status === "in_review" ? "A report must be approved before a link can be created." : report.status === "retired" ? "This report is retired. It cannot be shared." : demo ? "Reports with demonstration data cannot be shared." : "Your role cannot create links. Sales and above can."}</p>
        )}

        {shares.length ? (
          <div className="st-tablewrap">
            <table className="st-table">
              <caption className="st-sr">Links for this report</caption>
              <thead><tr><th scope="col">Created</th><th scope="col">State</th><th scope="col">Expires</th><th scope="col">Views</th><th scope="col"><span className="st-sr">Action</span></th></tr></thead>
              <tbody>
                {shares.map((s) => {
                  const live = !s.revokedAt && s.expiresAt.getTime() > now && (s.maxViews === null || s.viewCount < s.maxViews);
                  const state = s.revokedAt ? "Revoked" : s.expiresAt.getTime() <= now ? "Expired" : s.maxViews !== null && s.viewCount >= s.maxViews ? "Used up" : "Live";
                  return (
                    <tr key={s.id}>
                      <td>{fmtDate(s.createdAt)}</td>
                      <td><Badge tone={live ? "good" : "dim"}>{state}</Badge></td>
                      <td>{fmtDate(s.expiresAt)}</td>
                      <td>{s.viewCount}{s.maxViews !== null ? ` of ${s.maxViews}` : ""}{s.lastViewedAt ? <span className="st-dim"> · last {fmtDate(s.lastViewedAt)}</span> : null}</td>
                      <td>
                        {live && can(staff.role, "report.share") ? (
                          <ActionForm action={revokeShareAction} submit="Revoke" tone="quiet" confirm="Revoke this link? Anyone holding it will no longer be able to open the report.">
                            <input type="hidden" name="id" value={id} />
                            <input type="hidden" name="shareId" value={s.id} />
                          </ActionForm>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
        <p className="st-fine">A link cannot be shown again after it is created, because only a one-way fingerprint of it is stored. Create a new one if it is lost.</p>
      </section>

      {doc.internal ? (
        <section className="st-card" aria-labelledby="brief">
          <h2 id="brief" className="st-h2">Internal brief</h2>
          <p className="st-note">For Kija only. This never appears in the client&apos;s report or in any link.</p>
          <div className="st-grid st-grid--2">
            <BriefList title="Strengths to acknowledge" items={doc.internal.strengths} />
            <BriefList title="Weaknesses to raise" items={doc.internal.weaknesses} />
            <BriefList title="Talking points" items={doc.internal.talkingPoints} />
            <BriefList title="Discovery questions" items={doc.internal.discoveryQuestions} />
          </div>
          {doc.internal.notes ? <p>{doc.internal.notes}</p> : null}
        </section>
      ) : null}
    </>
  );
}

function BriefList({ title, items }: { title: string; items: string[] }) {
  if (!items?.length) return null;
  return (
    <div>
      <h3 className="st-h3">{title}</h3>
      <ul className="st-list">{items.map((t, i) => <li key={i}>{t}</li>)}</ul>
    </div>
  );
}
