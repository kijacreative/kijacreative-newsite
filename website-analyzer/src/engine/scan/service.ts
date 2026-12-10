import { and, desc, eq, gt, isNotNull, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { hashToken, newId, newToken } from "../core/ids";
import { auditJobs, jobSteps, websites } from "../db/schema";
import { eng } from "../db/util";
import { enqueueJob, jobProgress } from "../jobs/queue";
import { loadBudgetSettings } from "../jobs/budget";
import type { JobPlan } from "../jobs/types";
import { loadReport } from "../reports/store";
import { toPublic, type ReportDocument } from "../reports/types";
import { ensurePublicOrg } from "./org";
import { takeSlot } from "./rate-limit";
import { normaliseScanUrl } from "./url";

/**
 * The self-serve Quick Scan: a visitor gives a website address and gets their own result.
 *
 * - Free to run: no paid provider is asked for, so no budget is spent.
 * - The visitor's only key is the token in their link. Only its hash is stored. The result
 *   expires after SCAN_TTL_DAYS and the page is never indexed.
 * - A recent result for the same site is reused and labelled with its age, so a popular site
 *   cannot be made to run the crawler over and over.
 * - Limits per visitor and per day, and an administrator's kill switch, protect the sites we
 *   read and our own capacity.
 */

export const SCAN_TTL_DAYS = 7;
export const CACHE_HOURS = 24;
export const LIMITS = { perVisitorPerHour: 5, perVisitorPerDay: 15, globalPerDay: 400 } as const;
/** The switch an administrator flips to pause self-serve scans without a deploy. */
export const PUBLIC_SCAN_SWITCH = "public_scans";

export const quickScanPlan = (): JobPlan => ({
  level: "quick",
  estimatedUsd: 0,
  steps: [{ key: "scan:subject", label: "Reading your website", siteKey: "subject", weight: 1, dependsOn: [], maxAttempts: 2, estimatedUsd: 0 }],
});

export type StartScanResult =
  | { ok: true; token: string; cached: boolean }
  | { ok: false; code: "invalid_url" | "rate_limited" | "paused"; message: string; retryAfterSec?: number };

export async function startQuickScan(db: Db, args: { url: unknown; visitorHash: string; now: Date }): Promise<StartScanResult> {
  const parsed = normaliseScanUrl(args.url);
  if (!parsed.ok) return { ok: false, code: "invalid_url", message: parsed.message };

  const organizationId = await ensurePublicOrg(db);
  const budget = await loadBudgetSettings(db, organizationId);
  if (budget.killSwitches[PUBLIC_SCAN_SWITCH] || budget.killSwitches.all) {
    return { ok: false, code: "paused", message: "Website analysis is paused for a short while. Please try again later." };
  }

  const checks = [
    { key: `scan:visitor-hour:${args.visitorHash}`, limit: LIMITS.perVisitorPerHour, windowMs: 3_600_000 },
    { key: `scan:visitor-day:${args.visitorHash}`, limit: LIMITS.perVisitorPerDay, windowMs: 86_400_000 },
    { key: "scan:all-day", limit: LIMITS.globalPerDay, windowMs: 86_400_000 },
  ];
  for (const c of checks) {
    const r = await takeSlot(db, { ...c, now: args.now });
    if (!r.allowed) {
      return { ok: false, code: "rate_limited", message: c.key === "scan:all-day" ? "We have reached the number of analyses we can run today. Please try again tomorrow." : "You have run several analyses already. Please try again a little later.", retryAfterSec: r.retryAfterSec };
    }
  }

  const e = eng(db);
  // One website row per host, reused by every later scan of that host.
  await e.insert(websites).values({ id: newId("website"), organizationId, url: parsed.url, host: parsed.host, domain: parsed.domain, role: "subject" }).onConflictDoNothing();
  const [site] = await e.select().from(websites).where(and(eq(websites.organizationId, organizationId), eq(websites.host, parsed.host))).limit(1);
  if (!site) throw new Error("Could not record the website.");

  const token = newToken();
  const publicTokenHash = hashToken(token);

  // A recent finished result for the same site is reused rather than crawling again. Only an
  // original crawl counts: a reused row is stamped with the time it was handed out, so counting
  // it would restart the clock and keep an old report alive for as long as the site is asked for.
  const since = new Date(args.now.getTime() - CACHE_HOURS * 3_600_000);
  const [recent] = await e
    .select({ id: auditJobs.id, resultReportId: auditJobs.resultReportId })
    .from(auditJobs)
    .where(and(eq(auditJobs.websiteId, site.id), eq(auditJobs.origin, "public"), eq(auditJobs.status, "succeeded"), isNotNull(auditJobs.resultReportId), isNull(auditJobs.cachedFromJobId), gt(auditJobs.finishedAt, since)))
    .orderBy(desc(auditJobs.finishedAt))
    .limit(1);
  if (recent?.resultReportId) {
    await e.insert(auditJobs).values({
      id: newId("job"),
      organizationId,
      websiteId: site.id,
      level: "quick",
      status: "succeeded",
      origin: "public",
      requestedBy: "public",
      requesterIpHash: args.visitorHash,
      cachedFromJobId: recent.id,
      resultReportId: recent.resultReportId,
      publicTokenHash,
      createdAt: args.now,
      startedAt: args.now,
      finishedAt: args.now,
    });
    return { ok: true, token, cached: true };
  }

  await enqueueJob(
    db,
    { organizationId, websiteId: site.id, level: "quick", origin: "public", requestedBy: "public", plan: quickScanPlan(), requesterIpHash: args.visitorHash, publicTokenHash, budgetUsdCap: 0 },
    args.now,
  );
  return { ok: true, token, cached: false };
}

export type ScanState = "queued" | "running" | "done" | "failed" | "expired";
export type ScanStatus = {
  state: ScanState;
  /** What is happening now, in words, taken from the running step. */
  message: string | null;
  steps: Array<{ label: string; status: string; message: string | null }>;
  /** Set when the result was reused: when the original analysis finished. */
  cachedFrom: string | null;
  /** Plain-language reason when the scan could not be completed. */
  failure: string | null;
  createdAt: string;
  expiresAt: string;
};

export async function getScanStatus(db: Db, token: unknown, now: Date): Promise<ScanStatus | null> {
  if (typeof token !== "string" || token.length < 16 || token.length > 128 || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  const e = eng(db);
  const [job] = await e.select().from(auditJobs).where(eq(auditJobs.publicTokenHash, hashToken(token))).limit(1);
  if (!job) return null;
  const expiresAt = new Date(job.createdAt.getTime() + SCAN_TTL_DAYS * 86_400_000);
  const base = { createdAt: job.createdAt.toISOString(), expiresAt: expiresAt.toISOString() };
  if (expiresAt.getTime() <= now.getTime()) return { state: "expired", message: null, steps: [], cachedFrom: null, failure: null, ...base };

  let cachedFrom: string | null = null;
  if (job.cachedFromJobId) {
    const [src] = await e.select({ finishedAt: auditJobs.finishedAt }).from(auditJobs).where(eq(auditJobs.id, job.cachedFromJobId)).limit(1);
    cachedFrom = src?.finishedAt?.toISOString() ?? null;
  }
  const progress = await jobProgress(db, job.id);
  const steps = (progress?.steps ?? []).map((s) => ({ label: s.label, status: s.status, message: s.message }));
  const live = steps.find((s) => s.status === "running" || s.status === "leased");

  if (job.status === "succeeded" || job.status === "partial") {
    return job.resultReportId
      ? { state: "done", message: null, steps, cachedFrom, failure: null, ...base }
      : { state: "failed", message: null, steps, cachedFrom, failure: "The analysis finished without a report.", ...base };
  }
  if (job.status === "failed" || job.status === "cancelled") {
    const failed = await e.select({ message: jobSteps.message }).from(jobSteps).where(and(eq(jobSteps.jobId, job.id), eq(jobSteps.status, "failed"))).limit(1);
    return { state: "failed", message: null, steps, cachedFrom, failure: failed[0]?.message ?? job.error ?? "The analysis could not be completed.", ...base };
  }
  return { state: job.status === "running" || live ? "running" : "queued", message: live?.message ?? null, steps, cachedFrom, failure: null, ...base };
}

/** The visitor's report, or null when the token is unknown, expired, or the scan has not produced one. */
export async function loadScanReport(db: Db, token: unknown, now: Date): Promise<{ report: ReportDocument; cachedFrom: string | null; expiresAt: string } | null> {
  const status = await getScanStatus(db, token, now);
  if (!status || status.state !== "done" || typeof token !== "string") return null;
  const [job] = await eng(db).select({ resultReportId: auditJobs.resultReportId }).from(auditJobs).where(eq(auditJobs.publicTokenHash, hashToken(token))).limit(1);
  if (!job?.resultReportId) return null;
  const stored = await loadReport(db, job.resultReportId);
  if (!stored || (stored.status !== "published" && stored.status !== "approved")) return null;
  return { report: toPublic(stored.document), cachedFrom: status.cachedFrom, expiresAt: status.expiresAt };
}
