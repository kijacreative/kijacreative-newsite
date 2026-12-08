"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { appendAudit } from "@/engine/db/audit-log";
import { getEngineDb } from "@/engine/db/runtime";
import { approveReport, createShare, loadReport, MAX_LINK_DAYS, MIN_LINK_DAYS, publishReport, ReportStateError, retireReport, revokeShare } from "@/engine/reports/store";
import { BASE_URL } from "@/lib/site";
import type { FormState } from "../../../_lib/form-state";
import { withNotice } from "../../../_lib/notices";
import { actorFor } from "../../../_server/staff";

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const idOf = (formData: FormData, key = "id") => {
  const v = formData.get(key);
  return typeof v === "string" && ID.test(v) ? v : null;
};
const refresh = (id: string) => {
  revalidatePath("/studio/reports");
  revalidatePath(`/studio/reports/${id}`);
  revalidatePath("/studio");
};
const fail = (e: unknown): FormState => (e instanceof ReportStateError ? { error: e.message } : { error: "Something went wrong. Nothing was changed." });

/** A report built on demonstration data is for explaining the method. It never goes out as a client link. */
const DEMO_BLOCK = "This report contains demonstration data, not measurements of a real site. It cannot be published or shared.";

export async function approveReportAction(_p: FormState, formData: FormData): Promise<FormState> {
  const who = await actorFor("report.approve");
  if (!who.ok) return { error: who.error };
  const id = idOf(formData);
  if (!id) return { error: "That report does not exist." };
  const db = await getEngineDb();
  try {
    const now = new Date();
    await approveReport(db, id, who.staff.organizationId, who.staff.id, now);
    await appendAudit(db, { organizationId: who.staff.organizationId, actor: who.staff.id, action: "report.approve", targetType: "report", targetId: id }, now);
    refresh(id);
  } catch (e) {
    return fail(e);
  }
  // Outside the try block: redirect() works by throwing. The page shows the confirmation, because this form
  // is no longer offered once the report is approved.
  redirect(withNotice(`/studio/reports/${id}`, "report_approved"));
}

export async function publishReportAction(_p: FormState, formData: FormData): Promise<FormState> {
  const who = await actorFor("report.publish");
  if (!who.ok) return { error: who.error };
  const id = idOf(formData);
  if (!id) return { error: "That report does not exist." };
  const db = await getEngineDb();
  try {
    const report = await loadReport(db, id);
    if (!report || report.organizationId !== who.staff.organizationId) return { error: "That report does not exist." };
    if (!report.document.isLive) return { error: DEMO_BLOCK };
    const now = new Date();
    await publishReport(db, id, who.staff.organizationId, now);
    await appendAudit(db, { organizationId: who.staff.organizationId, actor: who.staff.id, action: "report.publish", targetType: "report", targetId: id }, now);
    refresh(id);
  } catch (e) {
    return fail(e);
  }
  redirect(withNotice(`/studio/reports/${id}`, "report_published"));
}

export async function retireReportAction(_p: FormState, formData: FormData): Promise<FormState> {
  const who = await actorFor("report.retire");
  if (!who.ok) return { error: who.error };
  const id = idOf(formData);
  if (!id) return { error: "That report does not exist." };
  const db = await getEngineDb();
  try {
    const now = new Date();
    await retireReport(db, id, who.staff.organizationId);
    await appendAudit(db, { organizationId: who.staff.organizationId, actor: who.staff.id, action: "report.retire", targetType: "report", targetId: id }, now);
    refresh(id);
  } catch (e) {
    return fail(e);
  }
  redirect(withNotice(`/studio/reports/${id}`, "report_retired"));
}

export async function createShareAction(_p: FormState, formData: FormData): Promise<FormState> {
  const who = await actorFor("report.share");
  if (!who.ok) return { error: who.error };
  const id = idOf(formData);
  if (!id) return { error: "That report does not exist." };

  const days = Number(formData.get("days"));
  if (!Number.isInteger(days) || days < MIN_LINK_DAYS || days > MAX_LINK_DAYS) return { error: `Choose between ${MIN_LINK_DAYS} and ${MAX_LINK_DAYS} days.` };
  const rawViews = String(formData.get("maxViews") ?? "").trim();
  const maxViews = rawViews === "" ? undefined : Number(rawViews);
  if (maxViews !== undefined && (!Number.isInteger(maxViews) || maxViews < 1 || maxViews > 10_000)) return { error: "The view limit must be a whole number from 1 to 10,000, or left empty." };

  const db = await getEngineDb();
  try {
    const report = await loadReport(db, id);
    if (!report || report.organizationId !== who.staff.organizationId) return { error: "That report does not exist." };
    if (!report.document.isLive) return { error: DEMO_BLOCK };
    const now = new Date();
    const share = await createShare(db, { organizationId: who.staff.organizationId, reportId: id, createdBy: who.staff.id, now, days, ...(maxViews !== undefined ? { maxViews } : {}) });
    // The audit entry names the link, never the token, so the log cannot be used to open a report.
    await appendAudit(db, { organizationId: who.staff.organizationId, actor: who.staff.id, action: "report.share.create", targetType: "report", targetId: id, data: { shareId: share.id, days, maxViews: maxViews ?? null } }, now);
    refresh(id);
    return { ok: `Link created. It expires ${share.expiresAt.toISOString().slice(0, 10)}. Sending it is up to you; this product sends nothing.`, link: `${BASE_URL}/r/${share.token}` };
  } catch (e) {
    return fail(e);
  }
}

export async function revokeShareAction(_p: FormState, formData: FormData): Promise<FormState> {
  const who = await actorFor("report.share");
  if (!who.ok) return { error: who.error };
  const shareId = idOf(formData, "shareId");
  if (!shareId) return { error: "That link does not exist." };
  const db = await getEngineDb();
  const now = new Date();
  // The report comes from the link itself. A form field naming some other report must not be able to steer the audit entry.
  const revoked = await revokeShare(db, shareId, who.staff.organizationId, now);
  if (!revoked) return { error: "That link does not exist or was already revoked." };
  const reportId = revoked.reportId;
  await appendAudit(db, { organizationId: who.staff.organizationId, actor: who.staff.id, action: "report.share.revoke", targetType: "report", targetId: reportId, data: { shareId } }, now);
  refresh(reportId);
  redirect(withNotice(`/studio/reports/${reportId}`, "link_revoked"));
}
