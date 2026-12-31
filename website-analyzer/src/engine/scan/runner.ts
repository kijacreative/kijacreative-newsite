import type { Db } from "@/lib/db";
import { runOneStep, type WorkerDeps } from "../jobs/worker";
import { createSafeFetcher, type SafeFetcher } from "../net";
import type { ProviderSet } from "../pipeline/analyze-site";
import { closedBudgetGate } from "../pipeline/budget";
import { scanSubjectHandler } from "./handlers";

/**
 * Wires the scan handler to the durable queue. The same deps serve two callers: the worker
 * process (a long-running loop) and the web app, which drains the queue for a short while after
 * accepting a scan so the product works with no separate worker. Either way the work is stored
 * in the database, so a step cut short by a restart is picked up again when its lease expires.
 */
export function createScanWorker(db: Db, opts: { owner: string; fetcher?: SafeFetcher; providers?: ProviderSet; now?: () => Date }): WorkerDeps {
  const now = opts.now ?? (() => new Date());
  const fetcher = opts.fetcher ?? createSafeFetcher();
  return {
    db,
    owner: opts.owner,
    now,
    handlers: { scan: scanSubjectHandler({ db, fetcher, ...(opts.providers ? { providers: opts.providers } : {}), now }) },
    // The public worker never spends. Its gate is closed in code, so no database budget row can open it: no paid
    // provider is wired here, and the free checks it does run pass the closed gate because they cost nothing.
    providerContext: (step, signal) => ({
      signal,
      budget: closedBudgetGate("quick"),
      now: () => now().toISOString(),
    }),
  };
}

/** Runs queued steps until none is ready or the time budget is spent. Returns how many ran. */
export async function drainQueue(deps: WorkerDeps, opts: { budgetMs: number }): Promise<number> {
  const deadline = Date.now() + opts.budgetMs;
  let ran = 0;
  while (Date.now() < deadline) {
    const r = await runOneStep({ ...deps, stepTimeoutMs: Math.max(5_000, deadline - Date.now()) });
    if (!r.ran) break;
    ran += 1;
  }
  return ran;
}
