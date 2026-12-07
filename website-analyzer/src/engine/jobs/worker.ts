import type { Db } from "@/lib/db";
import { claimStep, failExhaustedLeases, finishStep, markRunning, extendLease, type ClaimedStep } from "./queue";
import type { StepHandler, StepOutcome, StepRuntime } from "./types";
import type { ProviderContext } from "../providers/types";

export type HandlerMap = Record<string, StepHandler>;

/** Step keys look like "crawl:subject" or "lighthouse:mobile:c_ab12". The prefix before the first colon picks the handler. */
export const handlerKeyOf = (stepKey: string) => stepKey.split(":")[0];

export type WorkerDeps = {
  db: Db;
  handlers: HandlerMap;
  owner: string;
  leaseMs?: number;
  /** Builds the provider context (budget gate, signal) for one step. */
  providerContext: (step: ClaimedStep, signal: AbortSignal) => ProviderContext;
  /** Hard cap for a single step regardless of handler behaviour. */
  stepTimeoutMs?: number;
  now?: () => Date;
};

export async function runOneStep(d: WorkerDeps): Promise<{ ran: boolean; stepKey?: string; outcome?: StepOutcome }> {
  const now = d.now ?? (() => new Date());
  const leaseMs = d.leaseMs ?? 120_000;
  await failExhaustedLeases(d.db, now());
  const step = await claimStep(d.db, { owner: d.owner, leaseMs, now: now() });
  if (!step) return { ran: false };

  const handler = d.handlers[handlerKeyOf(step.key)];
  if (!handler) {
    const outcome: StepOutcome = { status: "failed", retryable: false, message: `No handler is registered for "${handlerKeyOf(step.key)}".` };
    await finishStep(d.db, step, outcome, now());
    return { ran: true, stepKey: step.key, outcome };
  }

  await markRunning(d.db, step.id);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), d.stepTimeoutMs ?? 10 * 60_000);
  const heartbeat = setInterval(() => void extendLease(d.db, step.id, d.owner, leaseMs, now()), Math.max(1000, Math.floor(leaseMs / 3)));
  const rt: StepRuntime = { jobId: step.jobId, stepId: step.id, organizationId: step.organizationId, siteKey: step.siteKey, params: step.params, provider: d.providerContext(step, controller.signal) };
  let outcome: StepOutcome;
  try {
    outcome = await handler(rt);
  } catch (e) {
    // A handler that throws never fabricates data: the step fails with the real reason, retryable once.
    outcome = { status: "failed", retryable: !controller.signal.aborted, message: controller.signal.aborted ? "The step exceeded its time limit." : `Unexpected error: ${(e as Error).message}` };
  } finally {
    clearTimeout(timeout);
    clearInterval(heartbeat);
  }
  await finishStep(d.db, step, outcome, now());
  return { ran: true, stepKey: step.key, outcome };
}

/** Runs until the signal aborts. Used by the worker CLI. Sleeps only when the queue is empty. */
export async function runWorkerLoop(d: WorkerDeps, opts: { signal: AbortSignal; idleMs?: number }): Promise<void> {
  const idle = opts.idleMs ?? 2000;
  while (!opts.signal.aborted) {
    const r = await runOneStep(d);
    if (!r.ran) await new Promise((res) => setTimeout(res, idle));
  }
}
