import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { auditJobs, auditLog, prospects, reportShares, reports, usageLogs, users } from "../db/schema";
import { eng } from "../db/util";
import { startOfUtcDay } from "../jobs/budget";

/** Read-only queries behind the studio screens. Every one is scoped to an organization. */

export type ReportStatus = "draft" | "in_review" | "approved" | "published" | "retired";
export const REPORT_STATUSES: ReportStatus[] = ["draft", "in_review", "approved", "published", "retired"];

export async function listReports(db: Db, organizationId: string, f: { status?: ReportStatus; limit?: number; offset?: number } = {}) {
  const where = f.status ? and(eq(reports.organizationId, organizationId), eq(reports.status, f.status)) : eq(reports.organizationId, organizationId);
  const rows = await eng(db)
    .select({
      id: reports.id,
      title: reports.title,
      type: reports.type,
      status: reports.status,
      createdAt: reports.createdAt,
      createdBy: reports.createdBy,
      approvedBy: reports.approvedBy,
      approvedAt: reports.approvedAt,
      publishedAt: reports.publishedAt,
      // The outer table is named explicitly: inside a single-table select drizzle drops the qualifier from `${reports.id}`,
      // which would silently compare the share's own id with itself.
      activeShares: sql<number>`(select count(*)::int from gi_report_shares s where s.report_id = "gi_reports"."id" and s.revoked_at is null and s.expires_at > now())`,
    })
    .from(reports)
    .where(where)
    .orderBy(desc(reports.createdAt))
    .limit(Math.min(Math.max(f.limit ?? 50, 1), 200))
    .offset(Math.max(f.offset ?? 0, 0));
  const [{ n }] = await eng(db).select({ n: sql<number>`count(*)::int` }).from(reports).where(where);
  return { rows, total: n };
}

export type Overview = {
  reports: Record<ReportStatus, number>;
  leads: Record<string, number>;
  publicScans24h: { total: number; succeeded: number; failed: number };
  spentTodayUsd: number;
  activeLinks: number;
};

export async function studioOverview(db: Db, args: { organizationId: string; publicOrganizationId: string | null; now: Date }): Promise<Overview> {
  const e = eng(db);
  const reportRows = await e.select({ status: reports.status, n: sql<number>`count(*)::int` }).from(reports).where(eq(reports.organizationId, args.organizationId)).groupBy(reports.status);
  const leadRows = await e.select({ status: prospects.status, n: sql<number>`count(*)::int` }).from(prospects).where(and(eq(prospects.organizationId, args.organizationId), eq(prospects.suppressed, false))).groupBy(prospects.status);
  const day = new Date(args.now.getTime() - 86_400_000);
  const scanRows = args.publicOrganizationId
    ? await e.select({ status: auditJobs.status, n: sql<number>`count(*)::int` }).from(auditJobs).where(and(eq(auditJobs.organizationId, args.publicOrganizationId), gte(auditJobs.createdAt, day))).groupBy(auditJobs.status)
    : [];
  const [spend] = await e
    .select({ usd: sql<number>`coalesce(sum(${usageLogs.costUsd}),0)::float` })
    .from(usageLogs)
    .where(and(eq(usageLogs.organizationId, args.organizationId), gte(usageLogs.at, startOfUtcDay(args.now))));
  const [links] = await e
    .select({ n: sql<number>`count(*)::int` })
    .from(reportShares)
    .where(and(eq(reportShares.organizationId, args.organizationId), sql`${reportShares.revokedAt} is null`, sql`${reportShares.expiresAt} > ${args.now}`));

  const reportCounts = Object.fromEntries(REPORT_STATUSES.map((s) => [s, 0])) as Record<ReportStatus, number>;
  for (const r of reportRows) reportCounts[r.status] = r.n;
  const scanCount = (statuses: string[]) => scanRows.filter((r) => statuses.includes(r.status)).reduce((a, r) => a + r.n, 0);
  return {
    reports: reportCounts,
    leads: Object.fromEntries(leadRows.map((r) => [r.status, r.n])),
    publicScans24h: { total: scanCount(["queued", "running", "succeeded", "partial", "failed", "cancelled"]), succeeded: scanCount(["succeeded", "partial"]), failed: scanCount(["failed"]) },
    spentTodayUsd: spend?.usd ?? 0,
    activeLinks: links?.n ?? 0,
  };
}

export async function recentAudit(db: Db, organizationId: string, limit = 25) {
  return eng(db)
    .select({ seq: auditLog.seq, at: auditLog.at, actor: auditLog.actor, actorName: users.name, action: auditLog.action, targetType: auditLog.targetType, targetId: auditLog.targetId })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actor))
    .where(eq(auditLog.organizationId, organizationId))
    .orderBy(desc(auditLog.seq))
    .limit(Math.min(Math.max(limit, 1), 100));
}

/** Display names for user ids, so a screen can say who approved a report instead of showing an id. */
export async function userNames(db: Db, organizationId: string, ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((i): i is string => Boolean(i)))];
  if (!wanted.length) return new Map();
  const rows = await eng(db).select({ id: users.id, name: users.name }).from(users).where(and(eq(users.organizationId, organizationId), inArray(users.id, wanted)));
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function getProspect(db: Db, organizationId: string, id: string) {
  const [row] = await eng(db).select().from(prospects).where(and(eq(prospects.organizationId, organizationId), eq(prospects.id, id))).limit(1);
  return row ?? null;
}
