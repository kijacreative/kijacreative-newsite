import { failed, unavailable, type ProviderResult } from "../core/provenance";
import type { BudgetCapability, ProviderContext } from "./types";

export type BudgetSpec = { provider: string; operation: string; capability: BudgetCapability; estimatedUsd: number; units?: number };
export type BudgetedRun<T> = { result: ProviderResult<T>; costUsd: number; estimated: boolean; units?: number };

/**
 * The one way a provider makes a call that can cost money or be switched off:
 * reserve, run, record, release. A refusal is returned as `unavailable` so the report
 * says "not run: budget" instead of silently skipping or, worse, inventing data.
 */
export async function withBudget<T>(ctx: ProviderContext, spec: BudgetSpec, run: () => Promise<BudgetedRun<T>>): Promise<ProviderResult<T>> {
  const decision = await ctx.budget.reserve({ provider: spec.provider, operation: spec.operation, capability: spec.capability, estimatedUsd: spec.estimatedUsd, units: spec.units });
  if (!decision.ok) {
    const reason = decision.reason === "kill_switch" || decision.reason === "disabled" ? "disabled" : "budget_exceeded";
    return unavailable(spec.provider, reason, decision.message);
  }
  try {
    const out = await run();
    await ctx.budget.record({
      provider: spec.provider,
      operation: spec.operation,
      units: out.units ?? spec.units,
      costUsd: out.costUsd,
      estimated: out.estimated,
      outcome: out.result.status === "ok" ? "ok" : out.result.status === "unavailable" ? "unavailable" : "error",
    });
    return out.result;
  } catch (e) {
    await ctx.budget.record({ provider: spec.provider, operation: spec.operation, units: spec.units, costUsd: 0, estimated: true, outcome: "error" });
    return failed(spec.provider, (e as Error).message, true);
  } finally {
    decision.release();
  }
}
