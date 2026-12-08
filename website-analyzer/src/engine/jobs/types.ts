import type { AuditLevel, StepStatus } from "../db/schema";
import type { ProviderContext } from "../providers/types";

/**
 * A job is a plan of steps. Steps run in a worker, never inside one serverless
 * request, so a deep audit survives timeouts and restarts. Progress shown to a
 * visitor is computed from completed steps only: there are no animated fake bars.
 */

export type StepSpec = {
  key: string;
  label: string;
  /** "subject" or a competitor id. */
  siteKey: string;
  provider?: string;
  weight: number;
  dependsOn: string[];
  maxAttempts?: number;
  params?: Record<string, unknown>;
  /** Estimated paid cost, checked against the budget before the plan is accepted. */
  estimatedUsd?: number;
};

export type JobPlan = { level: AuditLevel; steps: StepSpec[]; estimatedUsd: number };

export type StepOutcome =
  | { status: "succeeded"; costUsd?: number; message?: string }
  | { status: "unavailable"; message: string; costUsd?: number }
  | { status: "skipped"; message: string }
  | { status: "failed"; message: string; retryable: boolean; costUsd?: number };

export type StepRuntime = {
  jobId: string;
  stepId: string;
  organizationId: string;
  siteKey: string;
  params: Record<string, unknown>;
  provider: ProviderContext;
};

export type StepHandler = (rt: StepRuntime) => Promise<StepOutcome>;

export type JobProgress = {
  jobId: string;
  status: string;
  /** 0..1 from step weights, counting succeeded, unavailable and skipped steps as done. */
  fraction: number;
  steps: Array<{ key: string; label: string; status: StepStatus; message: string | null }>;
  /** The step currently running, in words. */
  current: string | null;
};
