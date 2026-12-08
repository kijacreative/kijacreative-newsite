import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { can } from "@/engine/auth/permissions";
import { getEngineDb } from "@/engine/db/runtime";
import { paidServicesOpen, settingsView } from "@/engine/jobs/budget-admin";
import { findPublicOrg } from "@/engine/scan/org";
import { recentAudit, studioOverview } from "@/engine/studio/queries";
import { Badge, describeAction, fmtDate, fmtUsd } from "../../_components/bits";
import { requireStaff } from "../../_server/staff";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Overview" };

export default async function OverviewPage() {
  await connection();
  const staff = await requireStaff();
  const db = await getEngineDb();
  const now = new Date();
  const publicOrganizationId = await findPublicOrg(db);
  const [overview, own, pub] = await Promise.all([
    studioOverview(db, { organizationId: staff.organizationId, publicOrganizationId, now }),
    settingsView(db, staff.organizationId),
    publicOrganizationId ? settingsView(db, publicOrganizationId) : null,
  ]);
  const waitingReports = overview.reports.draft + overview.reports.in_review;
  const waitingLeads = (overview.leads.new ?? 0) + (overview.leads.reviewing ?? 0);
  const publicPaused = Boolean(pub?.budget.killSwitches.public_scans || pub?.budget.killSwitches.all);
  const audit = can(staff.role, "audit.view") ? await recentAudit(db, staff.organizationId, 15) : [];

  return (
    <>
      <h1 className="st-h1">Overview</h1>

      <section aria-labelledby="attention" className="st-grid st-grid--3">
        <h2 id="attention" className="st-sr">Needs attention</h2>
        <Link className="st-tile" href="/studio/reports?status=draft">
          <span className="st-tile__n">{waitingReports}</span>
          <span className="st-tile__l">{waitingReports === 1 ? "report waiting" : "reports waiting"} for approval</span>
        </Link>
        <Link className="st-tile" href="/studio/leads?status=new">
          <span className="st-tile__n">{waitingLeads}</span>
          <span className="st-tile__l">{waitingLeads === 1 ? "lead" : "leads"} waiting for review</span>
        </Link>
        <Link className="st-tile" href="/studio/reports?status=published">
          <span className="st-tile__n">{overview.activeLinks}</span>
          <span className="st-tile__l">report {overview.activeLinks === 1 ? "link" : "links"} live right now</span>
        </Link>
      </section>

      <section className="st-card" aria-labelledby="state">
        <h2 id="state" className="st-h2">What is switched on</h2>
        <dl className="st-facts">
          <div><dt>Free public scan</dt><dd>{publicPaused ? <Badge tone="bad">Paused</Badge> : <Badge tone="good">Running</Badge>} <span className="st-dim">{overview.publicScans24h.total} in the last 24 hours ({overview.publicScans24h.succeeded} finished, {overview.publicScans24h.failed} failed)</span></dd></div>
          <div><dt>Paid services</dt><dd>{paidServicesOpen(own.budget) ? <Badge tone="warn">Open, within caps</Badge> : <Badge tone="dim">Closed</Badge>} {can(staff.role, "usage.view") ? <span className="st-dim">{fmtUsd(overview.spentTodayUsd)} spent today{own.budget.dailyUsdCap > 0 ? ` of ${fmtUsd(own.budget.dailyUsdCap)}` : ""}</span> : null}</dd></div>
          <div><dt>Contact with businesses</dt><dd><Badge tone="info">Never automatic</Badge> <span className="st-dim">Approving a lead or report records a decision. Nothing is sent.</span></dd></div>
        </dl>
        {can(staff.role, "usage.view") ? <p><Link href="/studio/usage">Budgets and switches</Link></p> : null}
      </section>

      <section className="st-grid st-grid--2">
        <div className="st-card" aria-labelledby="rep">
          <h2 id="rep" className="st-h2">Reports</h2>
          <ul className="st-counts">
            {(["draft", "in_review", "approved", "published", "retired"] as const).map((s) => (
              <li key={s}><Link href={`/studio/reports?status=${s}`}>{s.replace("_", " ")}</Link><span>{overview.reports[s]}</span></li>
            ))}
          </ul>
        </div>
        <div className="st-card" aria-labelledby="led">
          <h2 id="led" className="st-h2">Leads</h2>
          {Object.keys(overview.leads).length ? (
            <ul className="st-counts">
              {Object.entries(overview.leads).map(([s, n]) => (
                <li key={s}><Link href={`/studio/leads?status=${s}`}>{s.replace("_", " ")}</Link><span>{n}</span></li>
              ))}
            </ul>
          ) : (
            <p className="st-dim">No leads yet. <Link href="/studio/leads">Import a list</Link>.</p>
          )}
        </div>
      </section>

      {audit.length ? (
        <section className="st-card" aria-labelledby="act">
          <h2 id="act" className="st-h2">Recent activity</h2>
          <div className="st-tablewrap">
            <table className="st-table">
              <caption className="st-sr">The most recent recorded actions</caption>
              <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">Action</th></tr></thead>
              <tbody>
                {audit.map((a) => (
                  <tr key={a.seq}>
                    <td>{fmtDate(a.at)}</td>
                    <td>{a.actorName ?? a.actor}</td>
                    <td>{describeAction(a.action)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </>
  );
}
