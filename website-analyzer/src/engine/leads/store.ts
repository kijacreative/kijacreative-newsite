import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { newId, newToken } from "../core/ids";
import { appendAudit } from "../db/audit-log";
import { eng } from "../db/util";
import { importBatches, prospectEvents, prospects, suppressions, type ProspectStatus, type Role } from "../db/schema";
import type { IndustryId } from "../core/evidence-kinds";
import { toCsv } from "./csv";
import { dedupeKeys, leadKeyFor, normalizeName, normalizeWebsite, phoneDigits, suppressionHash, type DedupeKeys } from "./normalize";
import { industryFromLabel, type ParsedImport } from "./parse";

/**
 * Lead storage: import with duplicate detection and stable ids, suppression, review workflow, notes, filters and export.
 * Nothing in here contacts anyone. Raw email addresses are never stored: an email in an import is used once to check
 * suppression and is then dropped.
 */

export type ProspectSource = "csv" | "json" | "urls" | "manual" | "discovery" | "public_scan" | "lcc";
export type ImportOptions = { organizationId: string; actor: string; format: "csv" | "json" | "urls" | "discovery"; filename?: string; source?: ProspectSource; tags?: string[]; now?: Date };
export type ImportSummary = { batchId: string; rows: number; created: number; duplicates: number; rejected: number; suppressed: number; errors: Array<{ row: number; message: string }>; truncated: boolean };

type Row = typeof prospects.$inferSelect;

export async function importLeads(db: Db, parsed: ParsedImport, opts: ImportOptions): Promise<ImportSummary> {
  const now = opts.now ?? new Date();
  const batchId = newId("batch");
  const errors = [...parsed.errors];
  let created = 0;
  let duplicates = 0;
  let suppressedCount = 0;

  await eng(db).transaction(async (tx) => {
    await tx.insert(importBatches).values({ id: batchId, organizationId: opts.organizationId, filename: opts.filename ?? null, format: opts.format, rows: parsed.rows.length + parsed.errors.length, createdBy: opts.actor, createdAt: now });

    const existing = await tx.select({ id: prospects.id, leadKey: prospects.leadKey, keys: prospects.dedupeKeys }).from(prospects).where(eq(prospects.organizationId, opts.organizationId));
    const byLead = new Map<string, string>();
    const byDomain = new Map<string, string>();
    const byName = new Map<string, string>();
    const byPhone = new Map<string, string>();
    const index = (id: string, leadKey: string, k: DedupeKeys) => {
      byLead.set(leadKey, id);
      if (k.domain) byDomain.set(k.domain, id);
      if (k.nameState) byName.set(k.nameState, id);
      if (k.phone) byPhone.set(k.phone, id);
    };
    for (const e of existing) index(e.id, e.leadKey, e.keys);

    const suppressedHashes = new Set(
      (await tx.select({ kind: suppressions.kind, h: suppressions.valueHash }).from(suppressions).where(eq(suppressions.organizationId, opts.organizationId))).map((s) => `${s.kind}:${s.h}`),
    );

    for (const { row, lead } of parsed.rows) {
      let domain: string | null = null;
      let websiteUrl: string | null = null;
      if (lead.website) {
        const n = normalizeWebsite(lead.website);
        if (!n.ok) {
          errors.push({ row, message: n.reason });
          continue;
        }
        domain = n.domain;
        websiteUrl = n.url;
      }
      const name = (lead.name ?? domain ?? "").trim();
      if (!name) {
        errors.push({ row, message: "Row has neither a name nor a usable website." });
        continue;
      }
      const keys = dedupeKeys({ name, website: websiteUrl, city: lead.city, region: lead.region, phone: lead.phone }, domain);
      const leadKey = leadKeyFor(opts.organizationId, keys, name);

      const dupId = byLead.get(leadKey) ?? (keys.domain && byDomain.get(keys.domain)) ?? (keys.nameState && byName.get(keys.nameState)) ?? (keys.phone && byPhone.get(keys.phone)) ?? null;
      if (dupId) {
        duplicates += 1;
        await tx.insert(prospectEvents).values({ id: newId("event"), organizationId: opts.organizationId, prospectId: dupId, type: "import_duplicate", actor: opts.actor, data: { batchId, row }, at: now });
        continue;
      }

      const isSuppressed =
        (!!domain && suppressedHashes.has(`domain:${suppressionHash(opts.organizationId, "domain", domain)}`)) ||
        (!!lead.email && suppressedHashes.has(`email_hash:${suppressionHash(opts.organizationId, "email_hash", lead.email)}`)) ||
        (!!lead.phone && !!phoneDigits(lead.phone) && suppressedHashes.has(`phone_hash:${suppressionHash(opts.organizationId, "phone_hash", lead.phone)}`));

      const id = newId("prospect");
      await tx.insert(prospects).values({
        id,
        organizationId: opts.organizationId,
        leadKey,
        name: name.slice(0, 300),
        websiteUrl,
        domain,
        industry: industryFromLabel(lead.industry) ?? null,
        city: lead.city ?? null,
        region: lead.region ?? null,
        country: lead.country ?? null,
        phoneDigits: phoneDigits(lead.phone),
        source: opts.source ?? (opts.format === "discovery" ? "discovery" : opts.format),
        importBatchId: batchId,
        status: isSuppressed ? "suppressed" : "new",
        tags: [...new Set([...(opts.tags ?? []), ...(lead.tags ?? [])])].slice(0, 20),
        dedupeKeys: keys,
        suppressed: isSuppressed,
        suppressionReason: isSuppressed ? "On the suppression list at import" : null,
        campaignRef: newToken(12),
        createdAt: now,
        updatedAt: now,
      });
      await tx.insert(prospectEvents).values({ id: newId("event"), organizationId: opts.organizationId, prospectId: id, type: "created", actor: opts.actor, data: { batchId, row, suppressed: isSuppressed }, at: now });
      index(id, leadKey, keys);
      created += 1;
      if (isSuppressed) suppressedCount += 1;
    }

    await tx
      .update(importBatches)
      .set({ created, duplicates, rejected: errors.length, errors: errors.slice(0, 200) })
      .where(eq(importBatches.id, batchId));
  });

  await appendAudit(db, { organizationId: opts.organizationId, actor: opts.actor, action: "leads.import", targetType: "import_batch", targetId: batchId, data: { format: opts.format, rows: parsed.rows.length, created, duplicates, rejected: errors.length, suppressed: suppressedCount } }, now);
  return { batchId, rows: parsed.rows.length + parsed.errors.length, created, duplicates, rejected: errors.length, suppressed: suppressedCount, errors: errors.slice(0, 200), truncated: parsed.truncated };
}

/* ------------------------------------ workflow ------------------------------------ */

export const TRANSITIONS: Record<ProspectStatus, ProspectStatus[]> = {
  new: ["reviewing", "approved", "suppressed", "lost"],
  reviewing: ["new", "approved", "suppressed", "lost"],
  approved: ["reviewing", "queued", "suppressed", "lost"],
  queued: ["approved", "in_crm", "suppressed", "lost"],
  in_crm: ["won", "lost", "suppressed"],
  won: [],
  lost: ["reviewing"],
  suppressed: [],
};
/** Moving a lead to approved or beyond is a human decision. Viewers can read but not decide. */
const DECIDERS: Role[] = ["sales", "analyst", "creative_director", "admin", "owner"];

export class LeadWorkflowError extends Error {}

export async function transitionProspect(db: Db, a: { organizationId: string; prospectId: string; to: ProspectStatus; actor: string; actorRole: Role | "system"; note?: string; now?: Date }): Promise<void> {
  const now = a.now ?? new Date();
  const [p] = await eng(db).select().from(prospects).where(and(eq(prospects.organizationId, a.organizationId), eq(prospects.id, a.prospectId))).limit(1);
  if (!p) throw new LeadWorkflowError("Lead not found.");
  if (p.suppressed && a.to !== "suppressed") throw new LeadWorkflowError("This lead is on the suppression list and cannot move forward.");
  if (!TRANSITIONS[p.status].includes(a.to)) throw new LeadWorkflowError(`A lead cannot move from ${p.status} to ${a.to}.`);
  if (a.to === "in_crm" && a.actorRole !== "system") throw new LeadWorkflowError("Only a completed CRM sync marks a lead as in the CRM.");
  if (a.actorRole !== "system" && !DECIDERS.includes(a.actorRole)) throw new LeadWorkflowError("Your role cannot change lead status.");
  const approving = a.to === "approved";
  await eng(db)
    .update(prospects)
    .set({ status: a.to, updatedAt: now, ...(approving ? { approvedBy: a.actor, approvedAt: now } : {}), ...(a.to === "reviewing" || a.to === "new" ? { approvedBy: null, approvedAt: null } : {}), ...(a.to === "suppressed" ? { suppressed: true } : {}) })
    .where(eq(prospects.id, p.id));
  await eng(db).insert(prospectEvents).values({ id: newId("event"), organizationId: a.organizationId, prospectId: p.id, type: "status", actor: a.actor, data: { from: p.status, to: a.to, ...(a.note ? { note: a.note.slice(0, 1000) } : {}) }, at: now });
  await appendAudit(db, { organizationId: a.organizationId, actor: a.actor, action: "lead.status", targetType: "prospect", targetId: p.id, data: { from: p.status, to: a.to } }, now);
}

export async function assignProspect(db: Db, a: { organizationId: string; prospectId: string; assigneeId: string | null; actor: string; now?: Date }): Promise<void> {
  const now = a.now ?? new Date();
  const res = await eng(db).update(prospects).set({ assigneeId: a.assigneeId, updatedAt: now }).where(and(eq(prospects.organizationId, a.organizationId), eq(prospects.id, a.prospectId))).returning({ id: prospects.id });
  if (!res.length) throw new LeadWorkflowError("Lead not found.");
  await eng(db).insert(prospectEvents).values({ id: newId("event"), organizationId: a.organizationId, prospectId: a.prospectId, type: "assigned", actor: a.actor, data: { assigneeId: a.assigneeId }, at: now });
}

export async function addNote(db: Db, a: { organizationId: string; prospectId: string; actor: string; text: string; now?: Date }): Promise<void> {
  const text = a.text.trim();
  if (!text) throw new LeadWorkflowError("A note cannot be empty.");
  const [p] = await eng(db).select({ id: prospects.id }).from(prospects).where(and(eq(prospects.organizationId, a.organizationId), eq(prospects.id, a.prospectId))).limit(1);
  if (!p) throw new LeadWorkflowError("Lead not found.");
  await eng(db).insert(prospectEvents).values({ id: newId("event"), organizationId: a.organizationId, prospectId: a.prospectId, type: "note", actor: a.actor, data: { text: text.slice(0, 4000) }, at: a.now ?? new Date() });
}

export async function prospectHistory(db: Db, organizationId: string, prospectId: string, limit = 100) {
  return eng(db).select().from(prospectEvents).where(and(eq(prospectEvents.organizationId, organizationId), eq(prospectEvents.prospectId, prospectId))).orderBy(desc(prospectEvents.at)).limit(Math.min(limit, 500));
}

/* ----------------------------------- suppression ----------------------------------- */

export type SuppressionTarget = { kind: "email_hash" | "domain" | "phone_hash"; value: string };

/** Records the suppression by hash and immediately suppresses any matching leads. Returns how many leads were affected. */
export async function addSuppression(db: Db, a: { organizationId: string; target: SuppressionTarget; reason: string; source: string; actor: string; now?: Date }): Promise<{ affected: number }> {
  const now = a.now ?? new Date();
  const h = suppressionHash(a.organizationId, a.target.kind, a.target.value);
  await eng(db).insert(suppressions).values({ organizationId: a.organizationId, kind: a.target.kind, valueHash: h, reason: a.reason.slice(0, 500), source: a.source, at: now }).onConflictDoNothing();
  let affected = 0;
  if (a.target.kind !== "email_hash") {
    const match = a.target.kind === "domain" ? eq(prospects.domain, a.target.value.trim().toLowerCase().replace(/^www\./, "")) : eq(prospects.phoneDigits, phoneDigits(a.target.value) ?? "\u0000");
    const rows = await eng(db)
      .update(prospects)
      .set({ suppressed: true, status: "suppressed", suppressionReason: a.reason.slice(0, 500), updatedAt: now })
      .where(and(eq(prospects.organizationId, a.organizationId), match))
      .returning({ id: prospects.id });
    affected = rows.length;
    for (const r of rows) await eng(db).insert(prospectEvents).values({ id: newId("event"), organizationId: a.organizationId, prospectId: r.id, type: "suppressed", actor: a.actor, data: { source: a.source }, at: now });
  }
  await appendAudit(db, { organizationId: a.organizationId, actor: a.actor, action: "suppression.add", targetType: a.target.kind, targetId: h.slice(0, 16), data: { source: a.source, affected } }, now);
  return { affected };
}

export async function isSuppressed(db: Db, organizationId: string, t: { domain?: string | null; email?: string | null; phone?: string | null }): Promise<boolean> {
  const hashes: Array<[SuppressionTarget["kind"], string]> = [];
  if (t.domain) hashes.push(["domain", suppressionHash(organizationId, "domain", t.domain)]);
  if (t.email) hashes.push(["email_hash", suppressionHash(organizationId, "email_hash", t.email)]);
  if (t.phone && phoneDigits(t.phone)) hashes.push(["phone_hash", suppressionHash(organizationId, "phone_hash", t.phone)]);
  if (!hashes.length) return false;
  const rows = await eng(db)
    .select({ kind: suppressions.kind })
    .from(suppressions)
    .where(and(eq(suppressions.organizationId, organizationId), or(...hashes.map(([k, h]) => and(eq(suppressions.kind, k), eq(suppressions.valueHash, h))))))
    .limit(1);
  return rows.length > 0;
}

/** Unsubscribe by the opaque campaign reference carried in a link. No personal data is involved. */
export async function suppressByCampaignRef(db: Db, ref: string, reason = "Unsubscribed via link", now = new Date()): Promise<boolean> {
  if (!ref || ref.length < 8) return false;
  const [p] = await eng(db).select().from(prospects).where(eq(prospects.campaignRef, ref)).limit(1);
  if (!p) return false;
  if (p.domain) await addSuppression(db, { organizationId: p.organizationId, target: { kind: "domain", value: p.domain }, reason, source: "unsubscribe_link", actor: "recipient", now });
  else {
    await eng(db).update(prospects).set({ suppressed: true, status: "suppressed", suppressionReason: reason, updatedAt: now }).where(eq(prospects.id, p.id));
  }
  return true;
}

/* ------------------------------------- queries ------------------------------------- */

export type ProspectFilters = {
  status?: ProspectStatus | ProspectStatus[];
  industry?: IndustryId;
  assigneeId?: string | "unassigned";
  tag?: string;
  q?: string;
  minGap?: number;
  includeSuppressed?: boolean;
  sort?: "gap" | "recent" | "name";
  limit?: number;
  offset?: number;
};

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

function whereFor(organizationId: string, f: ProspectFilters): SQL {
  const parts: SQL[] = [eq(prospects.organizationId, organizationId)];
  if (!f.includeSuppressed) parts.push(eq(prospects.suppressed, false));
  if (f.status) parts.push(Array.isArray(f.status) ? inArray(prospects.status, f.status) : eq(prospects.status, f.status));
  if (f.industry) parts.push(eq(prospects.industry, f.industry));
  if (f.assigneeId === "unassigned") parts.push(sql`${prospects.assigneeId} IS NULL`);
  else if (f.assigneeId) parts.push(eq(prospects.assigneeId, f.assigneeId));
  if (f.tag) parts.push(sql`${f.tag} = ANY(${prospects.tags})`);
  if (typeof f.minGap === "number") parts.push(sql`${prospects.gapScore} >= ${f.minGap}`);
  if (f.q?.trim()) {
    const like = `%${escapeLike(f.q.trim().slice(0, 100))}%`;
    parts.push(or(ilike(prospects.name, like), ilike(prospects.domain, like), ilike(prospects.city, like))!);
  }
  return and(...parts)!;
}

export async function listProspects(db: Db, organizationId: string, f: ProspectFilters = {}): Promise<{ rows: Row[]; total: number }> {
  const where = whereFor(organizationId, f);
  const order = f.sort === "name" ? [asc(prospects.name)] : f.sort === "recent" ? [desc(prospects.createdAt)] : [sql`${prospects.gapScore} DESC NULLS LAST`, asc(prospects.name)];
  const rows = await eng(db).select().from(prospects).where(where).orderBy(...order).limit(Math.min(f.limit ?? 50, 200)).offset(Math.max(f.offset ?? 0, 0));
  const [{ n }] = await eng(db).select({ n: sql<number>`count(*)::int` }).from(prospects).where(where);
  return { rows, total: n };
}

const EXPORT_MAX_ROWS = 20_000;

/** CSV for hand-off or review. Suppressed leads are never exported. No phone numbers or emails are included. */
export async function exportProspectsCsv(db: Db, organizationId: string, f: ProspectFilters = {}): Promise<string> {
  const rows: Row[] = [];
  for (let offset = 0; offset < EXPORT_MAX_ROWS; offset += 200) {
    const page = await listProspects(db, organizationId, { ...f, includeSuppressed: false, limit: 200, offset });
    rows.push(...page.rows);
    if (page.rows.length < 200) break;
  }
  const header = ["lead_key", "name", "website", "domain", "industry", "city", "region", "country", "status", "tags", "growth_score", "business_attractiveness", "gap_score", "gap_confidence"];
  return toCsv(header, rows.map((r) => [r.leadKey, r.name, r.websiteUrl, r.domain, r.industry, r.city, r.region, r.country, r.status, r.tags, r.growthScore, r.attractiveness, r.gapScore, r.gapConfidence]));
}

export { normalizeName };
