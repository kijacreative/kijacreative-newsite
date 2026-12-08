import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { newId } from "../core/ids";
import { auditJobs, auditSnapshots, websites } from "../db/schema";
import { eng } from "../db/util";
import { setStepMessage } from "../jobs/queue";
import type { StepHandler } from "../jobs/types";
import type { SafeFetcher } from "../net";
import { analyzeSite, type ProviderSet } from "../pipeline/analyze-site";
import { buildReport } from "../reports/build";
import { DEFAULT_SERVICE_PACKAGES } from "../reports/packages";
import { approveReport, publishReport, saveReport } from "../reports/store";

export type ScanDeps = {
  db: Db;
  fetcher: SafeFetcher;
  /** Optional measurement providers. A missing one shows up in the report as a gap, never as a number. */
  providers?: ProviderSet;
  now?: () => Date;
};

/**
 * What a visitor is told when the site cannot be read, in plain words that do not blame them.
 * The technical detail stays in the engine's own records; the visitor gets the cause and what to do.
 */
export function crawlFailureText(failure: { reason: string; message: string } | undefined): string {
  switch (failure?.reason) {
    case "dns_error":
      return "We could not find a website at that address. Check the spelling, or that the site is live.";
    case "blocked_by_robots":
      return "The site's robots.txt asks automated tools not to read it, and we respect that, so we did not analyse it.";
    case "blocked_by_site":
      return "The site refused our visit, for example with a bot check. We do not try to get around that, so we could not analyse it.";
    case "blocked_by_policy":
      return "That address points somewhere we are not able to visit.";
    case "timeout":
      return "The website took too long to respond.";
    case "too_many_redirects":
      return "The address sends visitors around in a loop, so we could not reach a page.";
    case "network_error":
      return "We could not connect to the website. It may be down, or its security certificate may not be valid.";
    default:
      return "We could not read any pages on this website.";
  }
}

/**
 * Reads one website, scores it, and stores the finished report. The report is stored as
 * approved by the system because the visitor asked for it and only the visitor's own link
 * opens it. Reports about other businesses never take this path: they wait for a person.
 */
export function scanSubjectHandler(d: ScanDeps): StepHandler {
  const clock = d.now ?? (() => new Date());
  return async (rt) => {
    const e = eng(d.db);
    const [job] = await e.select().from(auditJobs).where(eq(auditJobs.id, rt.jobId)).limit(1);
    if (!job) return { status: "failed", retryable: false, message: "The scan no longer exists." };
    const [site] = await e.select().from(websites).where(eq(websites.id, job.websiteId)).limit(1);
    if (!site) return { status: "failed", retryable: false, message: "The website record is missing." };

    let lastWrite = 0;
    const subject = await analyzeSite({
      siteKey: "subject",
      role: "subject",
      url: site.url,
      fetcher: d.fetcher,
      ...(d.providers ? { providers: d.providers } : {}),
      providerContext: rt.provider,
      depth: "quick",
      onProgress: (p) => {
        // Real progress from the crawler, written at most about twice a second.
        const t = Date.now();
        if (t - lastWrite < 500 && p.done < p.total) return;
        lastWrite = t;
        void setStepMessage(d.db, rt.stepId, p.total > 0 ? `Read ${p.done} of ${p.total} pages` : "Reading your website");
      },
    });

    if (subject.crawl.blocked || subject.crawl.pageCount === 0) {
      return { status: "failed", retryable: false, message: crawlFailureText(subject.crawl.failure) };
    }

    const now = clock();
    const report = buildReport({
      type: "public",
      audience: "public",
      level: "quick",
      subject,
      peers: [],
      packages: DEFAULT_SERVICE_PACKAGES,
      now: now.toISOString(),
      methodologyUrl: "/methodology",
      notices: [],
    });

    await e.insert(auditSnapshots).values({
      id: newId("snapshot"),
      organizationId: rt.organizationId,
      jobId: rt.jobId,
      websiteId: site.id,
      siteKey: "subject",
      kind: "subject",
      level: "quick",
      methodologyVersion: report.methodology.version,
      score: subject.score,
      overall: subject.score.overall,
      band: subject.score.band?.label ?? null,
      coverage: subject.score.coverage,
      confidence: subject.score.confidence,
      isLive: report.isLive,
      dataModes: report.dataModes,
      startedAt: new Date(subject.startedAt),
      finishedAt: now,
    });

    const { id } = await saveReport(d.db, { organizationId: rt.organizationId, doc: report, createdBy: "system:public-scan", jobId: rt.jobId });
    await approveReport(d.db, id, rt.organizationId, "system:public-scan", now);
    await publishReport(d.db, id, rt.organizationId, now);
    await e.update(auditJobs).set({ resultReportId: id }).where(eq(auditJobs.id, rt.jobId));
    await e.update(websites).set({ lastAuditedAt: now }).where(eq(websites.id, site.id));
    return { status: "succeeded", message: "Report ready" };
  };
}
