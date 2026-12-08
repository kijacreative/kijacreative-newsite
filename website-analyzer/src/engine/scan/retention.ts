import { and, eq, inArray, like, lt, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { auditJobs, businesses, organizations, rateLimits, reports, websites } from "../db/schema";
import { eng } from "../db/util";
import { PUBLIC_ORG_SLUG } from "./org";
import { SCAN_TTL_DAYS } from "./service";

/**
 * Deleting what a public scan left behind.
 *
 * A visitor's result link stops working after SCAN_TTL_DAYS. That only closes the door: the rows are
 * still in the database. This removes them for good once they are older than PUBLIC_RETENTION_DAYS,
 * so what the privacy page says is what happens.
 *
 * Gone after the cutoff: the finished or failed job and whatever was stored under it (steps, snapshot, and any
 * evidence, page or score rows), the stored report and its share links, the website address that was entered
 * (once no job refers to it), the business row, and the spent scan rate-limit counters. Spend records stay,
 * with the link to the job cleared, so the usage report still adds up and holds no address.
 *
 * A job that is still queued or running is never touched.
 */
export const PUBLIC_RETENTION_DAYS = 30;

const TERMINAL = ["succeeded", "partial", "failed", "cancelled"] as const;
const CHUNK = 500;
const chunks = <T>(xs: T[]): T[][] => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK));

export type PurgeResult = { jobs: number; reports: number; websites: number; businesses: number; rateLimitWindows: number };
const NOTHING: PurgeResult = { jobs: 0, reports: 0, websites: 0, businesses: 0, rateLimitWindows: 0 };

export async function purgeExpiredScans(db: Db, now: Date, days: number = PUBLIC_RETENTION_DAYS): Promise<PurgeResult> {
  // Never earlier than the day the visitor's own link expires.
  const keepDays = Math.max(SCAN_TTL_DAYS, Math.floor(Number.isFinite(days) ? days : PUBLIC_RETENTION_DAYS));
  const cutoff = new Date(now.getTime() - keepDays * 86_400_000);
  const e = eng(db);

  const [org] = await e.select({ id: organizations.id }).from(organizations).where(eq(organizations.slug, PUBLIC_ORG_SLUG)).limit(1);
  if (!org) return { ...NOTHING };
  const orgId = org.id;

  return e.transaction(async (tx) => {
    const old = await tx
      .select({ id: auditJobs.id })
      .from(auditJobs)
      .where(and(eq(auditJobs.organizationId, orgId), lt(auditJobs.createdAt, cutoff), inArray(auditJobs.status, [...TERMINAL])));
    const jobIds = old.map((j) => j.id);

    let reportCount = 0;
    let jobCount = 0;
    const reportIds: string[] = [];
    for (const part of chunks(jobIds)) {
      const gone = await tx.select({ id: reports.id }).from(reports).where(and(eq(reports.organizationId, orgId), inArray(reports.jobId, part)));
      reportIds.push(...gone.map((r) => r.id));
    }
    // Share links go with their report (cascade).
    for (const part of chunks(reportIds)) {
      reportCount += (await tx.delete(reports).where(and(eq(reports.organizationId, orgId), inArray(reports.id, part))).returning({ id: reports.id })).length;
    }
    // A reused result is its own job row pointing at the same report; it goes with the report it showed.
    for (const part of chunks(jobIds)) {
      jobCount += (await tx.delete(auditJobs).where(and(eq(auditJobs.organizationId, orgId), inArray(auditJobs.id, part))).returning({ id: auditJobs.id })).length;
    }
    for (const part of chunks(reportIds)) {
      jobCount += (await tx.delete(auditJobs).where(and(eq(auditJobs.organizationId, orgId), inArray(auditJobs.resultReportId, part))).returning({ id: auditJobs.id })).length;
    }

    const orphanSites = await tx
      .delete(websites)
      .where(and(eq(websites.organizationId, orgId), sql`NOT EXISTS (SELECT 1 FROM gi_audit_jobs j WHERE j.website_id = ${websites.id})`))
      .returning({ id: websites.id });
    const orphanBusinesses = await tx
      .delete(businesses)
      .where(and(eq(businesses.organizationId, orgId), sql`NOT EXISTS (SELECT 1 FROM gi_websites w WHERE w.business_id = ${businesses.id})`))
      .returning({ id: businesses.id });

    // Counters older than the longest window in use (one day for scans, 15 minutes for sign-in) can never matter again.
    // Other keys are left alone.
    const windows = await tx
      .delete(rateLimits)
      .where(and(or(like(rateLimits.key, "scan:%"), like(rateLimits.key, "login:%")), lt(rateLimits.windowStart, new Date(now.getTime() - 2 * 86_400_000))))
      .returning({ key: rateLimits.key });

    return { jobs: jobCount, reports: reportCount, websites: orphanSites.length, businesses: orphanBusinesses.length, rateLimitWindows: windows.length };
  });
}
