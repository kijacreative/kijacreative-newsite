import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { can } from "@/engine/auth/permissions";
import { getEngineDb } from "@/engine/db/runtime";
import { prospectHistory, TRANSITIONS } from "@/engine/leads/store";
import { getProspect, userNames } from "@/engine/studio/queries";
import { ActionForm } from "../../../../_components/ActionForm";
import { Notice } from "../../../../_components/Notice";
import { Badge, fmtDate } from "../../../../_components/bits";
import { requireStaff } from "../../../../_server/staff";
import { addLeadNoteAction, decideLeadAction, suppressLeadAction } from "../actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Lead" };

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const LABEL: Record<string, string> = { reviewing: "Move to review", new: "Send back to new", approved: "Approve", queued: "Queue for the CRM", won: "Mark won", lost: "Mark lost" };
const HELP: Record<string, string> = { approved: "Records that a person approved this business for outreach. Nothing is sent.", queued: "Marks it ready for a CRM hand-off. Nothing is sent until a person turns on a live workflow." };

function describe(e: { type: string; data: Record<string, unknown> }): string {
  const d = e.data;
  if (e.type === "status") return `Status ${String(d.from)} to ${String(d.to)}${d.note ? `: ${String(d.note)}` : ""}`;
  if (e.type === "note") return String(d.text ?? "");
  if (e.type === "suppressed") return "Suppressed";
  if (e.type === "assigned") return d.assigneeId ? "Assigned" : "Unassigned";
  return e.type.replace(/_/g, " ");
}

export default async function LeadPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ done?: string | string[] }> }) {
  await connection();
  const staff = await requireStaff();
  const { id } = await params;
  const { done } = await searchParams;
  if (!ID.test(id)) notFound();
  const db = await getEngineDb();
  const lead = await getProspect(db, staff.organizationId, id);
  if (!lead) notFound();
  const history = await prospectHistory(db, staff.organizationId, id, 50);
  const names = await userNames(db, staff.organizationId, [lead.approvedBy, ...history.map((h) => h.actor)]);
  const who = (a: string | null) => (a ? (names.get(a) ?? (a.startsWith("system:") || a === "system" ? "System" : a === "recipient" ? "The business" : "A former user")) : "");
  const next = (TRANSITIONS[lead.status] ?? []).filter((s) => s !== "in_crm" && s !== "suppressed");
  const deciding = can(staff.role, "lead.decide") && !lead.suppressed;

  return (
    <>
      <p className="st-crumbs"><Link href="/studio/leads">Leads</Link> / </p>
      <h1 className="st-h1">{lead.name}</h1>
      <Notice code={done} />
      <p className="st-meta">
        <Badge tone={lead.suppressed ? "bad" : "info"}>{lead.status.replace("_", " ")}</Badge>
        <span className="st-dim">{lead.source} · id {lead.leadKey}</span>
      </p>

      <section className="st-card" aria-labelledby="about">
        <h2 id="about" className="st-h2">About</h2>
        <dl className="st-facts">
          <div><dt>Website</dt><dd>{lead.websiteUrl ?? "none"}</dd></div>
          <div><dt>Place</dt><dd>{[lead.city, lead.region, lead.country].filter(Boolean).join(", ") || "unknown"}</dd></div>
          <div><dt>Industry</dt><dd>{lead.industry?.replace(/_/g, " ") ?? "not classified"}</dd></div>
          <div><dt>Opportunity gap</dt><dd>{lead.gapScore === null ? "Not measured yet" : `${Math.round(lead.gapScore)} (confidence ${lead.gapConfidence === null ? "unknown" : Math.round(lead.gapConfidence * 100) + "%"})`}</dd></div>
          <div><dt>Tags</dt><dd>{lead.tags.length ? lead.tags.join(", ") : "none"}</dd></div>
          {lead.approvedBy ? <div><dt>Approved</dt><dd>{who(lead.approvedBy)} on {fmtDate(lead.approvedAt)}</dd></div> : null}
          {lead.suppressed ? <div><dt>Suppressed</dt><dd>{lead.suppressionReason ?? "Yes"}</dd></div> : null}
        </dl>
        <p className="st-fine">No phone number or email address is kept or shown here.</p>
      </section>

      <section className="st-card" aria-labelledby="decide">
        <h2 id="decide" className="st-h2">Decision</h2>
        {lead.suppressed ? <p>This business is on the suppression list. It will not be exported, pushed to the CRM or contacted.</p> : null}
        {deciding && next.length ? (
          <>
            <div className="st-actions">
              {next.map((to) => (
                <ActionForm key={to} action={decideLeadAction} submit={LABEL[to] ?? to} tone={to === "approved" ? "primary" : "quiet"}>
                  <input type="hidden" name="id" value={id} />
                  <input type="hidden" name="to" value={to} />
                </ActionForm>
              ))}
            </div>
            {next.some((to) => HELP[to]) ? (
              <ul className="st-fine st-list">
                {next.filter((to) => HELP[to]).map((to) => <li key={to}><strong>{LABEL[to]}.</strong> {HELP[to]}</li>)}
              </ul>
            ) : null}
          </>
        ) : !lead.suppressed ? (
          <p className="st-dim">{can(staff.role, "lead.decide") ? "No further moves from here." : "Your role can read leads but not decide on them. Sales and above can."}</p>
        ) : null}
        {can(staff.role, "lead.suppress") && !lead.suppressed ? (
          <ActionForm action={suppressLeadAction} submit="Suppress this business" tone="danger" confirm="Suppress this business? It is added to the suppression list and cannot be contacted or exported.">
            <input type="hidden" name="id" value={id} />
            <label className="st-field"><span>Reason (kept in the record)</span><input name="reason" maxLength={300} placeholder="Asked not to be contacted" /></label>
          </ActionForm>
        ) : null}
      </section>

      <section className="st-card" aria-labelledby="notes">
        <h2 id="notes" className="st-h2">Notes and history</h2>
        {can(staff.role, "lead.note") ? (
          <ActionForm action={addLeadNoteAction} submit="Add note" resetOnSuccess>
            <input type="hidden" name="id" value={id} />
            <label className="st-field"><span>Note</span><textarea name="text" rows={3} maxLength={4000} required /></label>
          </ActionForm>
        ) : null}
        {history.length ? (
          <ol className="st-timeline">
            {history.map((h) => (
              <li key={h.id}>
                <span className="st-dim">{fmtDate(h.at)} · {who(h.actor)}</span>
                <span>{describe(h)}</span>
              </li>
            ))}
          </ol>
        ) : <p className="st-dim">Nothing recorded yet.</p>}
      </section>
    </>
  );
}
