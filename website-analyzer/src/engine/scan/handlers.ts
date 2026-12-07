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

/** What a visitor is told when the site cannot be read, in words that do not blame them. */
function crawlFailureText(reason: string | undefined): string {
  return reason ? `We could not read this website: ${reason}` : "We could not read any pages on this website.";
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
      return { status: "failed", retryable: false, message: crawlFailureText(subject.crawl.failure?.message) };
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
    await approveReport(d.db, id, "system:public-scan", now);
    await publishReport(d.db, id, now);
    await e.update(auditJobs).set({ resultReportId: id }).where(eq(auditJobs.id, rt.jobId));
    await e.update(websites).set({ lastAuditedAt: now }).where(eq(websites.id, site.id));
    return { status: "succeeded", message: "Report ready" };
  };
}
