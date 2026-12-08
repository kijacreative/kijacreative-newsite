import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { CRM_PRODUCT_TAG, CRM_SOURCE_LABEL } from "../brand";
import { newId, sha256 } from "../core/ids";
import { appendAudit } from "../db/audit-log";
import { campaigns, crmIntegrations, crmSyncLog, prospects, webhookEvents } from "../db/schema";
import { eng } from "../db/util";
import { redactSecrets } from "../providers/http";
import { loadBudgetSettings } from "../jobs/budget";
import { addSuppression, isSuppressed, transitionProspect } from "../leads/store";
import type { CrmClient, CrmContactInput, CrmFieldKey } from "./types";

/**
 * CRM hand-off. Safety properties enforced here, in order:
 *  1. The integration must exist and be enabled, and the "crm_push" kill switch must be off.
 *  2. Only a lead a human approved can be pushed. Suppressed leads never are, checked again at push time.
 *  3. A lead is only tagged for an approved workflow when its campaign is active AND names that workflow.
 *  4. Idempotent: the same lead, campaign and snapshot pushed twice has the effect of one push.
 *  5. Credentials never reach this module: the client carries them.
 * The engine creates or updates a contact record. It never sends a message.
 */

export type PushArgs = {
  organizationId: string;
  prospectId: string;
  actor: string;
  campaignKey?: string;
  /** Provided by an authorised person at push time for CRM matching. Used for the suppression check and the request. Never stored. */
  contact?: { email?: string; phone?: string };
  snapshotId?: string;
  reportUrl?: string;
  scoreBand?: string;
  weaknesses?: string[];
  gapPriority?: string;
  now?: Date;
};

export type PushResult =
  | { status: "sent"; contactId: string; created: boolean; enrolled: boolean }
  | { status: "duplicate"; contactId: string | null }
  | { status: "skipped"; reason: "no_integration" | "disabled" | "kill_switch" | "not_found" | "suppressed" | "not_approved" | "campaign_inactive" }
  | { status: "failed"; message: string; retryable: boolean };

const SOURCE_LABEL = CRM_SOURCE_LABEL;

export const idempotencyKeyFor = (p: { integrationId: string; prospectId: string; campaignId: string | null; snapshotId?: string }) =>
  sha256(`crm|${p.integrationId}|${p.prospectId}|${p.campaignId ?? "-"}|${p.snapshotId ?? "-"}|contact_upsert`);

export async function pushProspectToCrm(db: Db, a: PushArgs, client: CrmClient): Promise<PushResult> {
  const now = a.now ?? new Date();
  const e = eng(db);

  const [integration] = await e.select().from(crmIntegrations).where(and(eq(crmIntegrations.organizationId, a.organizationId), eq(crmIntegrations.provider, client.provider as "gohighlevel"))).limit(1);
  if (!integration) return { status: "skipped", reason: "no_integration" };
  if (!integration.enabled) return { status: "skipped", reason: "disabled" };
  const switches = (await loadBudgetSettings(db, a.organizationId)).killSwitches;
  if (switches["crm_push"] || switches["all"]) return { status: "skipped", reason: "kill_switch" };

  const [p] = await e.select().from(prospects).where(and(eq(prospects.organizationId, a.organizationId), eq(prospects.id, a.prospectId))).limit(1);
  if (!p) return { status: "skipped", reason: "not_found" };
  if (p.suppressed || p.status === "suppressed") return { status: "skipped", reason: "suppressed" };
  if (!["approved", "queued"].includes(p.status) || !p.approvedBy) return { status: "skipped", reason: "not_approved" };
  if (await isSuppressed(db, a.organizationId, { domain: p.domain, email: a.contact?.email, phone: a.contact?.phone ?? p.phoneDigits })) return { status: "skipped", reason: "suppressed" };

  let campaign: typeof campaigns.$inferSelect | undefined;
  if (a.campaignKey) {
    [campaign] = await e.select().from(campaigns).where(and(eq(campaigns.organizationId, a.organizationId), eq(campaigns.key, a.campaignKey))).limit(1);
    if (!campaign || campaign.status !== "active") return { status: "skipped", reason: "campaign_inactive" };
  }

  const key = idempotencyKeyFor({ integrationId: integration.id, prospectId: p.id, campaignId: campaign?.id ?? null, snapshotId: a.snapshotId });
  const logId = newId("event");
  const claimed = await e
    .insert(crmSyncLog)
    .values({ id: logId, organizationId: a.organizationId, integrationId: integration.id, prospectId: p.id, direction: "out", action: "contact_upsert", idempotencyKey: key, status: "pending", at: now })
    .onConflictDoNothing()
    .returning({ id: crmSyncLog.id });
  let activeLogId = logId;
  if (!claimed.length) {
    const [existing] = await e.select().from(crmSyncLog).where(and(eq(crmSyncLog.integrationId, integration.id), eq(crmSyncLog.idempotencyKey, key))).limit(1);
    if (existing.status !== "failed") return { status: "duplicate", contactId: existing.summary?.startsWith("contact:") ? existing.summary.slice(8) : null };
    // A failed attempt may be retried: take it over.
    await e.update(crmSyncLog).set({ status: "pending", error: null, at: now }).where(eq(crmSyncLog.id, existing.id));
    activeLogId = existing.id;
  }

  const enrolling = !!campaign?.crmWorkflowRef;
  const attribution = campaign?.attribution ?? {};
  const customFields: Partial<Record<CrmFieldKey, string | number>> = {
    lead_key: p.leadKey,
    ...(p.growthScore !== null ? { growth_score: Math.round(p.growthScore) } : {}),
    ...(a.scoreBand ? { score_band: a.scoreBand } : {}),
    ...(p.industry ? { industry: p.industry } : {}),
    ...(a.weaknesses?.length ? { top_weaknesses: a.weaknesses.slice(0, 5).join("; ").slice(0, 500) } : {}),
    ...(a.reportUrl ? { report_url: a.reportUrl } : {}),
    ...(p.campaignRef ? { campaign_ref: p.campaignRef } : {}),
    ...(attribution.utmSource ? { utm_source: attribution.utmSource } : {}),
    ...(attribution.utmMedium ? { utm_medium: attribution.utmMedium } : {}),
    ...(attribution.utmCampaign ? { utm_campaign: attribution.utmCampaign } : {}),
    ...(a.gapPriority ? { gap_priority: a.gapPriority } : {}),
  };
  const input: CrmContactInput = {
    name: p.name,
    companyName: p.name,
    ...(p.websiteUrl ? { website: p.websiteUrl } : {}),
    tags: [CRM_PRODUCT_TAG, ...(p.industry ? [`industry:${p.industry}`] : []), ...(campaign ? [`campaign:${campaign.key}`] : []), ...(enrolling ? [campaign!.crmWorkflowRef!] : [])],
    customFields: customFields as Record<string, string | number>,
    source: SOURCE_LABEL,
    ...(a.contact?.email ? { email: a.contact.email } : {}),
    ...(a.contact?.phone ? { phone: a.contact.phone } : {}),
  };

  const res = await client.upsertContact(input);
  if (res.status !== "ok") {
    const message = redactSecrets(res.message);
    const retryable = res.status === "error" ? res.retryable : res.reason === "timeout" || res.reason === "quota_exhausted";
    await e.update(crmSyncLog).set({ status: "failed", error: message.slice(0, 500) }).where(eq(crmSyncLog.id, activeLogId));
    await appendAudit(db, { organizationId: a.organizationId, actor: a.actor, action: "crm.push_failed", targetType: "prospect", targetId: p.id, data: { provider: client.provider, retryable } }, now);
    return { status: "failed", message, retryable };
  }

  await e.update(crmSyncLog).set({ status: "sent", summary: `contact:${res.data.contactId}`, requestHash: sha256(JSON.stringify({ ...input, email: undefined, phone: undefined })) }).where(eq(crmSyncLog.id, activeLogId));
  await e.update(crmIntegrations).set({ lastSyncAt: now }).where(eq(crmIntegrations.id, integration.id));
  if (p.status === "approved") await transitionProspect(db, { organizationId: a.organizationId, prospectId: p.id, to: "queued", actor: a.actor, actorRole: "system", now });
  await transitionProspect(db, { organizationId: a.organizationId, prospectId: p.id, to: "in_crm", actor: client.provider, actorRole: "system", now });
  await appendAudit(db, { organizationId: a.organizationId, actor: a.actor, action: "crm.push", targetType: "prospect", targetId: p.id, data: { provider: client.provider, created: res.data.created, enrolled: enrolling, campaign: campaign?.key ?? null } }, now);
  return { status: "sent", contactId: res.data.contactId, created: res.data.created, enrolled: enrolling };
}

/* ----------------------------------- inbound webhooks ----------------------------------- */

export type WebhookArgs = { organizationId: string; source: string; rawBody: string; signatureValid: boolean; now?: Date };
export type WebhookResult = { status: "rejected" | "duplicate" | "processed" | "ignored"; action?: string };

type Payload = { type?: unknown; webhookId?: unknown; id?: unknown; contactId?: unknown; dnd?: unknown; status?: unknown };

/**
 * Inbound CRM events. Opt-outs and do-not-disturb flags become suppressions immediately. Won and lost opportunity
 * statuses update the lead. Unknown event types are recorded and ignored. A request whose signature failed is recorded
 * under a body-derived id, so a forged event can never use up the id of a genuine one.
 */
export async function handleCrmWebhook(db: Db, a: WebhookArgs): Promise<WebhookResult> {
  const now = a.now ?? new Date();
  const e = eng(db);
  const payloadHash = sha256(a.rawBody);
  let payload: Payload = {};
  try {
    const parsed = JSON.parse(a.rawBody);
    if (parsed && typeof parsed === "object") payload = parsed as Payload;
  } catch {
    /* handled below as unparseable */
  }
  const claimedId = typeof payload.webhookId === "string" ? payload.webhookId : typeof payload.id === "string" ? payload.id : payloadHash;
  const eventId = a.signatureValid ? claimedId.slice(0, 200) : `invalid:${payloadHash}`;

  const claimed = await e
    .insert(webhookEvents)
    .values({ id: newId("webhook"), organizationId: a.organizationId, source: a.source, eventId, signatureValid: a.signatureValid, payloadHash, status: a.signatureValid ? "received" : "rejected", error: a.signatureValid ? null : "Signature check failed", receivedAt: now })
    .onConflictDoNothing()
    .returning({ id: webhookEvents.id });
  if (!a.signatureValid) return { status: "rejected" };
  if (!claimed.length) return { status: "duplicate" };

  const finish = async (status: "processed" | "rejected", error?: string) => e.update(webhookEvents).set({ status, error: error ?? null, processedAt: now }).where(and(eq(webhookEvents.organizationId, a.organizationId), eq(webhookEvents.source, a.source), eq(webhookEvents.eventId, eventId)));

  const type = typeof payload.type === "string" ? payload.type : "";
  const contactId = typeof payload.contactId === "string" ? payload.contactId : typeof payload.id === "string" && type.startsWith("Contact") ? payload.id : null;
  const findProspect = async () => {
    if (!contactId) return null;
    const [row] = await e
      .select({ prospectId: crmSyncLog.prospectId })
      .from(crmSyncLog)
      .where(and(eq(crmSyncLog.organizationId, a.organizationId), eq(crmSyncLog.action, "contact_upsert"), eq(crmSyncLog.status, "sent"), sql`${crmSyncLog.summary} = ${`contact:${contactId}`}`))
      .limit(1);
    if (!row?.prospectId) return null;
    const [p] = await e.select().from(prospects).where(eq(prospects.id, row.prospectId)).limit(1);
    return p ?? null;
  };

  if (type === "ContactDndUpdate" && payload.dnd === true) {
    const p = await findProspect();
    if (!p) {
      await finish("processed");
      return { status: "ignored", action: "dnd_unmatched" };
    }
    if (p.domain) await addSuppression(db, { organizationId: a.organizationId, target: { kind: "domain", value: p.domain }, reason: "Do not disturb set in the CRM", source: a.source, actor: a.source, now });
    else await e.update(prospects).set({ suppressed: true, status: "suppressed", suppressionReason: "Do not disturb set in the CRM", updatedAt: now }).where(eq(prospects.id, p.id));
    await finish("processed");
    return { status: "processed", action: "suppressed" };
  }

  if (type === "OpportunityStatusUpdate" && (payload.status === "won" || payload.status === "lost")) {
    const p = await findProspect();
    if (p && !p.suppressed) {
      try {
        await transitionProspect(db, { organizationId: a.organizationId, prospectId: p.id, to: payload.status, actor: a.source, actorRole: "system", now });
      } catch {
        /* a transition that is not allowed from the current status is not an error worth failing the webhook for */
      }
    }
    await finish("processed");
    return { status: "processed", action: `opportunity_${payload.status}` };
  }

  await finish("processed");
  return { status: "ignored", action: type || "unknown" };
}
