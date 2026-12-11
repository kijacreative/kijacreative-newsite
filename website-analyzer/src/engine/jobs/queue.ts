import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { newId } from "../core/ids";
import { auditJobs, jobSteps, type AuditLevel, type JobStatus, type StepStatus } from "../db/schema";
import { eng, rowsOf } from "../db/util";
import type { JobPlan, JobProgress, StepOutcome } from "./types";

/**
 * Durable DB-backed queue. Steps are claimed with a lease (FOR UPDATE SKIP LOCKED), so many
 * workers can run safely and a crashed worker's step is reclaimed when its lease expires.
 * Nothing here runs inside a web request: the app enqueues, a worker executes.
 */

const TERMINAL: StepStatus[] = ["succeeded", "unavailable", "skipped", "failed", "cancelled"];
/** A dependency in one of these states lets its dependents run. */
const SATISFIED: StepStatus[] = ["succeeded", "unavailable", "skipped"];
const iso = (d: Date) => d.toISOString();

export type EnqueueArgs = {
  organizationId: string;
  websiteId: string;
  level: AuditLevel;
  origin: "public" | "studio" | "api" | "batch" | "monitor" | "embed";
  requestedBy: string;
  plan: JobPlan;
  prospectId?: string;
  campaignId?: string;
  monitorId?: string;
  params?: Record<string, unknown>;
  budgetUsdCap?: number;
  idempotencyKey?: string;
  requesterIpHash?: string;
  cachedFromJobId?: string;
  /** sha256 of the visitor's scan token (self-serve scans only). */
  publicTokenHash?: string;
};

export async function enqueueJob(db: Db, a: EnqueueArgs, now: Date = new Date()): Promise<{ jobId: string; deduped: boolean }> {
  const e = eng(db);
  if (a.idempotencyKey) {
    const [existing] = await e.select({ id: auditJobs.id }).from(auditJobs).where(and(eq(auditJobs.organizationId, a.organizationId), eq(auditJobs.idempotencyKey, a.idempotencyKey))).limit(1);
    if (existing) return { jobId: existing.id, deduped: true };
  }
  const keys = new Set(a.plan.steps.map((s) => s.key));
  if (keys.size !== a.plan.steps.length) throw new Error("Job plan has duplicate step keys");
  for (const s of a.plan.steps) for (const d of s.dependsOn) if (!keys.has(d)) throw new Error(`Step ${s.key} depends on unknown step ${d}`);

  const jobId = newId("job");
  await e.transaction(async (tx) => {
    await tx.insert(auditJobs).values({
      id: jobId,
      organizationId: a.organizationId,
      websiteId: a.websiteId,
      prospectId: a.prospectId,
      campaignId: a.campaignId,
      monitorId: a.monitorId,
      level: a.level,
      origin: a.origin,
      requestedBy: a.requestedBy,
      params: a.params ?? {},
      budgetUsdCap: a.budgetUsdCap ?? 0,
      idempotencyKey: a.idempotencyKey,
      requesterIpHash: a.requesterIpHash,
      cachedFromJobId: a.cachedFromJobId,
      publicTokenHash: a.publicTokenHash,
      createdAt: now,
    });
    if (a.plan.steps.length) {
      await tx.insert(jobSteps).values(
        a.plan.steps.map((s) => ({
          id: newId("step"),
          jobId,
          organizationId: a.organizationId,
          key: s.key,
          label: s.label,
          siteKey: s.siteKey,
          provider: s.provider,
          weight: s.weight,
          maxAttempts: s.maxAttempts ?? 2,
          dependsOn: s.dependsOn,
          params: s.params ?? {},
          runAfter: now,
        })),
      );
    }
  });
  return { jobId, deduped: false };
}

export type ClaimedStep = {
  id: string;
  jobId: string;
  organizationId: string;
  key: string;
  label: string;
  siteKey: string;
  provider: string | null;
  attempt: number;
  maxAttempts: number;
  params: Record<string, unknown>;
};

/** Claims one runnable step, honouring dependencies, run_after, and the per-organization concurrent job limit. */
export async function claimStep(db: Db, args: { owner: string; leaseMs: number; now?: Date }): Promise<ClaimedStep | null> {
  const now = args.now ?? new Date();
  const expires = new Date(now.getTime() + args.leaseMs);
  const res = await eng(db).execute(sql`
    UPDATE gi_job_steps SET
      status = 'leased', lease_owner = ${args.owner}, lease_expires_at = ${iso(expires)}::timestamptz,
      attempt = attempt + 1, started_at = COALESCE(started_at, ${iso(now)}::timestamptz)
    WHERE id = (
      SELECT s.id FROM gi_job_steps s JOIN gi_audit_jobs j ON j.id = s.job_id
      WHERE (s.status = 'pending' OR (s.status IN ('leased','running') AND s.lease_expires_at < ${iso(now)}::timestamptz AND s.attempt < s.max_attempts))
        AND s.run_after <= ${iso(now)}::timestamptz
        AND j.status IN ('queued','running')
        AND NOT EXISTS (
          SELECT 1 FROM gi_job_steps d
          WHERE d.job_id = s.job_id AND d.key = ANY(s.depends_on) AND d.status NOT IN ('succeeded','unavailable','skipped')
        )
        AND (
          j.status = 'running'
          OR (SELECT count(*) FROM gi_audit_jobs r WHERE r.organization_id = j.organization_id AND r.status = 'running')
             < COALESCE((SELECT max_concurrent_jobs FROM gi_settings g WHERE g.organization_id = j.organization_id), 2)
        )
      ORDER BY j.created_at ASC, s.run_after ASC
      FOR UPDATE OF s SKIP LOCKED
      LIMIT 1
    )
    RETURNING id, job_id, organization_id, key, label, site_key, provider, attempt, max_attempts, params
  `);
  const row = rowsOf<{ id: string; job_id: string; organization_id: string; key: string; label: string; site_key: string; provider: string | null; attempt: number; max_attempts: number; params: Record<string, unknown> }>(res)[0];
  if (!row) return null;
  await eng(db).update(auditJobs).set({ status: "running", startedAt: now }).where(and(eq(auditJobs.id, row.job_id), inArray(auditJobs.status, ["queued"])));
  return { id: row.id, jobId: row.job_id, organizationId: row.organization_id, key: row.key, label: row.label, siteKey: row.site_key, provider: row.provider, attempt: row.attempt, maxAttempts: row.max_attempts, params: row.params };
}

export async function markRunning(db: Db, stepId: string) {
  await eng(db).update(jobSteps).set({ status: "running" }).where(and(eq(jobSteps.id, stepId), eq(jobSteps.status, "leased")));
}

export async function extendLease(db: Db, stepId: string, owner: string, leaseMs: number, now: Date = new Date()) {
  await eng(db).update(jobSteps).set({ leaseExpiresAt: new Date(now.getTime() + leaseMs) }).where(and(eq(jobSteps.id, stepId), eq(jobSteps.leaseOwner, owner)));
}

const BACKOFF_MS = 30_000;

export async function finishStep(db: Db, step: Pick<ClaimedStep, "id" | "jobId" | "attempt" | "maxAttempts">, outcome: StepOutcome, now: Date = new Date()): Promise<void> {
  const e = eng(db);
  const cost = "costUsd" in outcome && outcome.costUsd ? outcome.costUsd : 0;
  if (outcome.status === "failed" && outcome.retryable && step.attempt < step.maxAttempts) {
    await e
      .update(jobSteps)
      .set({ status: "pending", leaseOwner: null, leaseExpiresAt: null, runAfter: new Date(now.getTime() + BACKOFF_MS * 2 ** (step.attempt - 1)), message: outcome.message, costUsd: sql`${jobSteps.costUsd} + ${cost}` })
      .where(eq(jobSteps.id, step.id));
    return;
  }
  const status: StepStatus = outcome.status;
  await e
    .update(jobSteps)
    .set({ status, leaseOwner: null, leaseExpiresAt: null, finishedAt: now, message: "message" in outcome ? (outcome.message ?? null) : null, costUsd: sql`${jobSteps.costUsd} + ${cost}` })
    .where(eq(jobSteps.id, step.id));
  await settleJob(db, step.jobId, now);
}

/** Skips dependents of permanently failed steps, then derives the job status from its steps. */
export async function settleJob(db: Db, jobId: string, now: Date = new Date()): Promise<JobStatus> {
  const e = eng(db);
  for (let i = 0; i < 10; i++) {
    const steps = await e.select().from(jobSteps).where(eq(jobSteps.jobId, jobId));
    const byKey = new Map(steps.map((s) => [s.key, s]));
    const blocked = steps.filter((s) => s.status === "pending" && s.dependsOn.some((d) => ["failed", "cancelled"].includes(byKey.get(d)?.status ?? "")));
    if (!blocked.length) break;
    for (const s of blocked) {
      const dep = s.dependsOn.find((d) => ["failed", "cancelled"].includes(byKey.get(d)?.status ?? ""));
      await e.update(jobSteps).set({ status: "skipped", finishedAt: now, message: `Skipped because "${byKey.get(dep!)?.label ?? dep}" did not complete.` }).where(eq(jobSteps.id, s.id));
    }
  }
  const steps = await e.select().from(jobSteps).where(eq(jobSteps.jobId, jobId));
  const [job] = await e.select({ status: auditJobs.status }).from(auditJobs).where(eq(auditJobs.id, jobId)).limit(1);
  if (!job || job.status === "cancelled") return job?.status ?? "cancelled";
  if (steps.some((s) => !TERMINAL.includes(s.status))) return job.status;

  const done = steps.filter((s) => s.status === "succeeded").length;
  const degraded = steps.some((s) => ["unavailable", "failed", "skipped", "cancelled"].includes(s.status));
  const status: JobStatus = steps.length === 0 || done === 0 ? "failed" : degraded ? "partial" : "succeeded";
  const firstFailure = steps.find((s) => s.status === "failed");
  await e.update(auditJobs).set({ status, finishedAt: now, error: status === "failed" ? (firstFailure?.message ?? "No step completed") : null }).where(eq(auditJobs.id, jobId));
  return status;
}

/** Real progress: the weighted share of steps that reached a final state. No animation, no estimate. */
export async function jobProgress(db: Db, jobId: string): Promise<JobProgress | null> {
  const e = eng(db);
  const [job] = await e.select({ status: auditJobs.status }).from(auditJobs).where(eq(auditJobs.id, jobId)).limit(1);
  if (!job) return null;
  const steps = await e.select().from(jobSteps).where(eq(jobSteps.jobId, jobId)).orderBy(asc(jobSteps.key));
  const total = steps.reduce((s, x) => s + x.weight, 0);
  const done = steps.filter((s) => TERMINAL.includes(s.status)).reduce((s, x) => s + x.weight, 0);
  const running = steps.find((s) => s.status === "running" || s.status === "leased");
  const runnable = steps.find((s) => s.status === "pending" && s.dependsOn.every((d) => SATISFIED.includes(steps.find((x) => x.key === d)?.status as StepStatus)));
  const finished = TERMINAL.includes(job.status as StepStatus) || ["succeeded", "partial", "failed", "cancelled"].includes(job.status);
  return {
    jobId,
    status: job.status,
    fraction: finished ? 1 : total > 0 ? done / total : 0,
    steps: steps.map((s) => ({ key: s.key, label: s.label, status: s.status, message: s.message })),
    current: (running ?? runnable)?.label ?? null,
  };
}

export async function cancelJob(db: Db, jobId: string, now: Date = new Date()): Promise<void> {
  const e = eng(db);
  await e.update(auditJobs).set({ status: "cancelled", finishedAt: now }).where(and(eq(auditJobs.id, jobId), inArray(auditJobs.status, ["queued", "running"])));
  await e.update(jobSteps).set({ status: "cancelled", finishedAt: now, message: "Cancelled" }).where(and(eq(jobSteps.jobId, jobId), inArray(jobSteps.status, ["pending"])));
}

/** Steps whose lease expired on their last allowed attempt can never run again: fail them so the job can settle. */
export async function failExhaustedLeases(db: Db, now: Date = new Date()): Promise<number> {
  const res = await eng(db).execute(sql`
    UPDATE gi_job_steps SET status = 'failed', finished_at = ${iso(now)}::timestamptz, lease_owner = NULL,
      message = 'The worker stopped before this step finished and no retries remain.'
    WHERE status IN ('leased','running') AND lease_expires_at < ${iso(now)}::timestamptz AND attempt >= max_attempts
    RETURNING job_id
  `);
  const jobs = [...new Set(rowsOf<{ job_id: string }>(res).map((r) => r.job_id))];
  for (const j of jobs) await settleJob(db, j, now);
  return jobs.length;
}

/** Writes a running step's progress in plain words, such as "Read 7 pages". Only a running step is touched. */
export async function setStepMessage(db: Db, stepId: string, message: string): Promise<void> {
  await eng(db).update(jobSteps).set({ message: message.slice(0, 240) }).where(and(eq(jobSteps.id, stepId), eq(jobSteps.status, "running")));
}
