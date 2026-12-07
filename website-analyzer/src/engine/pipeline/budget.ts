import { CLOSED_BUDGET, decideSpend } from "../jobs/budget";
import type { BudgetGate } from "../providers/types";

/**
 * The gate command-line tools and tests use when no budget has been configured. It applies the
 * same pure policy as the real gate with every cap at zero: free capabilities (the crawler, local
 * browser audits) are allowed, anything that would cost money is refused with a clear reason, and
 * nothing is recorded because no paid call can have happened.
 */
export function closedBudgetGate(level: "quick" | "competitive" | "growth" = "competitive"): BudgetGate {
  return {
    async reserve(req) {
      const d = decideSpend(CLOSED_BUDGET, { spentTodayUsd: 0, spentJobUsd: 0, reservedUsd: 0 }, req, level);
      return d.ok ? { ok: true, release() {} } : d;
    },
    async record() {
      /* free calls are not tracked in a command-line run */
    },
  };
}
