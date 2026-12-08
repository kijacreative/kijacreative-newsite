import { and, desc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { hashToken, newId, newToken } from "../core/ids";
import { eng } from "../db/util";
import { reports, reportShares } from "../db/schema";
import { toPublic, type ReportDocument } from "./types";

/**
 * Stored reports and the links that expose them.
 *
 * - A stored report is a frozen snapshot: it never changes when the engine improves.
 * - Internal sales material is kept apart from the document (in `internalNotes`), so no
 *   code path that reads `document` can leak it.
 * - A link carries an unguessable token. Only its hash is stored. Every link expires, can be
 *   revoked, and may cap its views. A report is reachable only after a person approved it.
 * - Every refusal looks the same to the visitor, so a link cannot be probed.
 */

export const MIN_LINK_DAYS = 1;
export const MAX_LINK_DAYS = 90;
export const DEFAULT_LINK_DAYS = 14;

type Internal = NonNullable<ReportDocument["internal"]>;

export type SaveReportInput = {
  organizationId: string;
  doc: ReportDocument;
  createdBy: string;
  jobId?: string;
  snapshotId?: string;
};

export type StoredReport = {
  id: string;
  organizationId: string;
  status: "draft" | "in_review" | "approved" | "published" | "retired";
  title: string;
  methodologyVersion: string;
  createdAt: Date;
  publishedAt: Date | null;
  approvedBy: string | null;
  approvedAt: Date | null;
  document: ReportDocument;
};

/** Saves a report as a draft. The internal section is split out of the stored document. */
export async function saveReport(db: Db, input: SaveReportInput): Promise<{ id: string }> {
  const { internal, ...publicPart } = input.doc;
  const id = newId("report");
  await eng(db)
    .insert(reports)
    .values({
      id,
      organizationId: input.organizationId,
      ...(input.jobId ? { jobId: input.jobId } : {}),
      ...(input.snapshotId ? { snapshotId: input.snapshotId } : {}),
      type: input.doc.type,
      title: input.doc.headline.title,
      status: "draft",
      methodologyVersion: input.doc.methodology.version,
      document: { ...publicPart, id } satisfies Omit<ReportDocument, "internal">,
      internalNotes: internal ? JSON.stringify(internal) : null,
      createdBy: input.createdBy,
    });
  return { id };
}

/** Loads a report. The internal section is attached only when the caller asks for it (staff views). */
export async function loadReport(db: Db, id: string, opts: { includeInternal?: boolean } = {}): Promise<StoredReport | null> {
  const rows = await eng(db).select().from(reports).where(eq(reports.id, id)).limit(1);
  const row = rows[0];
  if (!row) return null;
  const document = row.document as ReportDocument;
  if (opts.includeInternal && row.internalNotes) {
    try {
      document.internal = JSON.parse(row.internalNotes) as Internal;
    } catch {
      // Unreadable notes are left out rather than shown as text.
    }
  }
  return {
    id: row.id,
    organizationId: row.organizationId,
    status: row.status,
    title: row.title,
    methodologyVersion: row.methodologyVersion,
    createdAt: row.createdAt,
    publishedAt: row.publishedAt,
    approvedBy: row.approvedBy,
    approvedAt: row.approvedAt,
    document,
  };
}

export class ReportStateError extends Error {}

/**
 * A person reviewed the report and approved it. Nothing is shareable before this.
 * The organization is required so that an id taken from a form can never reach another organization's report.
 */
export async function approveReport(db: Db, id: string, organizationId: string, by: string, now: Date): Promise<void> {
  const res = await eng(db)
    .update(reports)
    .set({ status: "approved", approvedBy: by, approvedAt: now })
    .where(and(eq(reports.id, id), eq(reports.organizationId, organizationId), or(eq(reports.status, "draft"), eq(reports.status, "in_review"))))
    .returning({ id: reports.id });
  if (!res.length) throw new ReportStateError("Only a draft or in-review report can be approved.");
}

export async function publishReport(db: Db, id: string, organizationId: string, now: Date): Promise<void> {
  const res = await eng(db)
    .update(reports)
    .set({ status: "published", publishedAt: now })
    .where(and(eq(reports.id, id), eq(reports.organizationId, organizationId), eq(reports.status, "approved")))
    .returning({ id: reports.id });
  if (!res.length) throw new ReportStateError("Only an approved report can be published.");
}

/** Takes a report out of circulation. Every link to it stops working at once. */
export async function retireReport(db: Db, id: string, organizationId: string): Promise<void> {
  const res = await eng(db).update(reports).set({ status: "retired" }).where(and(eq(reports.id, id), eq(reports.organizationId, organizationId))).returning({ id: reports.id });
  if (!res.length) throw new ReportStateError("That report does not exist.");
}

export type CreateShareInput = {
  organizationId: string;
  reportId: string;
  createdBy: string;
  now: Date;
  days?: number;
  maxViews?: number;
  kind?: "report_link" | "campaign_link" | "scan_result";
  prospectId?: string;
  campaignId?: string;
};

/** Makes a link. The token is returned once and cannot be recovered afterwards. */
export async function createShare(db: Db, input: CreateShareInput): Promise<{ token: string; id: string; expiresAt: Date }> {
  const report = await loadReport(db, input.reportId);
  if (!report || report.organizationId !== input.organizationId) throw new ReportStateError("That report does not exist.");
  if (report.status !== "approved" && report.status !== "published") throw new ReportStateError("A report must be approved by a person before it can be shared.");
  if (input.maxViews !== undefined && (!Number.isInteger(input.maxViews) || input.maxViews < 1)) throw new ReportStateError("The view limit must be a whole number of at least 1.");

  const days = Math.min(MAX_LINK_DAYS, Math.max(MIN_LINK_DAYS, Math.floor(input.days ?? DEFAULT_LINK_DAYS)));
  const expiresAt = new Date(input.now.getTime() + days * 86_400_000);
  const token = newToken();
  const id = newId("share");
  await eng(db)
    .insert(reportShares)
    .values({
      id,
      organizationId: input.organizationId,
      reportId: input.reportId,
      tokenHash: hashToken(token),
      kind: input.kind ?? "report_link",
      expiresAt,
      createdBy: input.createdBy,
      ...(input.maxViews !== undefined ? { maxViews: input.maxViews } : {}),
      ...(input.prospectId ? { prospectId: input.prospectId } : {}),
      ...(input.campaignId ? { campaignId: input.campaignId } : {}),
    });
  return { token, id, expiresAt };
}

/** Revokes one link. Returns the report the link belongs to, so callers record that, not what a form claimed. Null if nothing was revoked. */
export async function revokeShare(db: Db, id: string, organizationId: string, now: Date): Promise<{ reportId: string } | null> {
  const res = await eng(db)
    .update(reportShares)
    .set({ revokedAt: now })
    .where(and(eq(reportShares.id, id), eq(reportShares.organizationId, organizationId), isNull(reportShares.revokedAt)))
    .returning({ id: reportShares.id, reportId: reportShares.reportId });
  return res[0] ? { reportId: res[0].reportId } : null;
}

export async function listShares(db: Db, reportId: string) {
  return eng(db)
    .select({
      id: reportShares.id,
      kind: reportShares.kind,
      expiresAt: reportShares.expiresAt,
      revokedAt: reportShares.revokedAt,
      maxViews: reportShares.maxViews,
      viewCount: reportShares.viewCount,
      lastViewedAt: reportShares.lastViewedAt,
      createdAt: reportShares.createdAt,
    })
    .from(reportShares)
    .where(eq(reportShares.reportId, reportId))
    .orderBy(desc(reportShares.createdAt));
}

export type ShareResolution =
  | { ok: true; report: ReportDocument; expiresAt: Date; shareId: string }
  /** The reason is for logs and tests only. A visitor is always shown the same message. */
  | { ok: false; reason: "not_found" | "expired" | "revoked" | "exhausted" | "unavailable" };

/**
 * Resolves a token to a public report and counts the view. The count is taken in the same
 * statement that checks the limits, so two simultaneous visits cannot both take the last view.
 */
export async function resolveShare(db: Db, token: string, now: Date): Promise<ShareResolution> {
  if (typeof token !== "string" || token.length < 16 || token.length > 128 || !/^[A-Za-z0-9_-]+$/.test(token)) return { ok: false, reason: "not_found" };
  const e = eng(db);
  const hash = hashToken(token);

  const rows = await e
    .select({ share: reportShares, status: reports.status, document: reports.document })
    .from(reportShares)
    .innerJoin(reports, eq(reports.id, reportShares.reportId))
    .where(eq(reportShares.tokenHash, hash))
    .limit(1);
  const found = rows[0];
  if (!found) return { ok: false, reason: "not_found" };
  const { share } = found;
  if (share.revokedAt) return { ok: false, reason: "revoked" };
  if (share.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: "expired" };
  if (found.status !== "approved" && found.status !== "published") return { ok: false, reason: "unavailable" };

  const counted = await e
    .update(reportShares)
    .set({ viewCount: sql`${reportShares.viewCount} + 1`, lastViewedAt: now })
    .where(
      and(
        eq(reportShares.id, share.id),
        isNull(reportShares.revokedAt),
        gt(reportShares.expiresAt, now),
        or(isNull(reportShares.maxViews), lt(reportShares.viewCount, reportShares.maxViews)),
      ),
    )
    .returning({ id: reportShares.id });
  if (!counted.length) return { ok: false, reason: "exhausted" };

  return { ok: true, report: toPublic(found.document as ReportDocument), expiresAt: share.expiresAt, shareId: share.id };
}
