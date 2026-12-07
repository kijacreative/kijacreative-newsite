import type { BudgetGate } from "../providers/types";

/**
 * A gate that refuses every paid reservation and records nothing. It is what command-line tools
 * and tests use when no budget has been configured: free capabilities (the crawler, local browser
 * audits) never ask the gate, and anything that would cost money is refused with a clear reason.
 */
export function closedBudgetGate(): BudgetGate {
  return {
    async reserve() {
      return { ok: false, reason: "disabled", message: "No budget is configured. Paid providers are off until an administrator sets a spending cap." };
    },
    async record() {
      /* nothing to record: no paid call can have happened */
    },
  };
}
