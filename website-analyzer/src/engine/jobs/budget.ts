import { and, eq, gte, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { newId } from "../core/ids";
import type { BudgetCapability, BudgetDecision, BudgetGate } from "../providers/types";
import { auditJobs, settings, usageLogs } from "../db/schema";

/**
 * Cost control. The default is deliberately closed: with no caps configured,
 * every paid call is refused. A paid capability only runs after an admin sets a
 * per-scan cap AND a daily cap above zero. Free calls (estimated cost 0) are
 * never blocked by caps, only by kill switches.
 */

export type BudgetSettings = {
  dailyUsdCap: number;
  perScanUsdCap: Record<"quick" | "competitive" | "growth", number>;
  killSwitches: Record<string, boolean>;
};
export const CLOSED_BUDGET: BudgetSettings = { dailyUsdCap: 0, perScanUsdCap: { quick: 0, competitive: 0, growth: 0 }, killSwitches: {} };

export type SpendState = { spentTodayUsd: number; spentJobUsd: number; reservedUsd: number };

export type Refusal = Extract<BudgetDecision, { ok: false }>;

/** Pure policy. Same inputs, same answer. */
export function decideSpend(
  cfg: BudgetSettings,
  state: SpendState,
  req: { capability: BudgetCapability; estimatedUsd: number },
  level: "quick" | "competitive" | "growth",
): { ok: true } | Refusal {
  if (cfg.killSwitches[req.capability]) return { ok: false, reason: "kill_switch", message: `The ${req.capability} capability is switched off by an administrator.` };
  if (req.estimatedUsd <= 0) return { ok: true };
  // "Everything" is the emergency stop. It must refuse every paid call, exactly as the screen that sets it says.
  if (cfg.killSwitches.all) return { ok: false, reason: "kill_switch", message: "Everything is switched off by an administrator." };
  if (cfg.killSwitches.global_paid) return { ok: false, reason: "kill_switch", message: "All paid services are switched off by an administrator." };
  const jobCap = cfg.perScanUsdCap[level] ?? 0;
  if (jobCap <= 0 || cfg.dailyUsdCap <= 0) {
    return { ok: false, reason: "disabled", message: "Paid services are not enabled. An administrator must set a per-scan and a daily budget first." };
  }
  if (state.spentJobUsd + state.reservedUsd + req.estimatedUsd > jobCap) return { ok: false, reason: "scan_cap", message: `This scan has reached its budget of $${jobCap.toFixed(2)}.` };
  if (state.spentTodayUsd + state.reservedUsd + req.estimatedUsd > cfg.dailyUsdCap) return { ok: false, reason: "daily_cap", message: `The daily budget of $${cfg.dailyUsdCap.toFixed(2)} has been reached.` };
  return { ok: true };
}

export async function loadBudgetSettings(db: Db, organizationId: string): Promise<BudgetSettings> {
  const [row] = await db.select().from(settings).where(eq(settings.organizationId, organizationId)).limit(1);
  if (!row) return CLOSED_BUDGET;
  return { dailyUsdCap: row.dailyUsdCap, perScanUsdCap: row.perScanUsdCap, killSwitches: row.killSwitches };
}

export const startOfUtcDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/**
 * DB-backed gate for one job. Reservations are held in memory until released or recorded.
 * Two workers reserving at the same instant could overshoot a cap by at most one call's
 * estimate each, which is acceptable for a spend guard and documented in the ops guide.
 */
export function createBudgetGate(db: Db, args: { organizationId: string; jobId: string | null; level: "quick" | "competitive" | "growth"; now?: () => Date }): BudgetGate {
  const clock = args.now ?? (() => new Date());
  let reserved = 0;

  const state = async (): Promise<SpendState> => {
    const day = startOfUtcDay(clock());
    const [today] = await db
      .select({ total: sql<number>`coalesce(sum(${usageLogs.costUsd}), 0)::float` })
      .from(usageLogs)
      .where(and(eq(usageLogs.organizationId, args.organizationId), gte(usageLogs.at, day)));
    let spentJob = 0;
    if (args.jobId) {
      const [job] = await db.select({ spent: auditJobs.spentUsd }).from(auditJobs).where(eq(auditJobs.id, args.jobId)).limit(1);
      spentJob = job?.spent ?? 0;
    }
    return { spentTodayUsd: today?.total ?? 0, spentJobUsd: spentJob, reservedUsd: reserved };
  };

  return {
    async reserve({ provider, operation, capability, estimatedUsd, units }) {
      const cfg = await loadBudgetSettings(db, args.organizationId);
      const d = decideSpend(cfg, await state(), { capability, estimatedUsd }, args.level);
      if (!d.ok) {
        await db.insert(usageLogs).values({ id: newId("usage"), organizationId: args.organizationId, jobId: args.jobId, provider, operation, units: units ?? 0, costUsd: 0, estimated: true, outcome: "blocked_by_budget", at: clock() });
        return d;
      }
      reserved += estimatedUsd;
      let released = false;
      return {
        ok: true,
        release: () => {
          if (released) return;
          released = true;
          reserved = Math.max(0, reserved - estimatedUsd);
        },
      };
    },
    async record({ provider, operation, units, costUsd, estimated, outcome }) {
      await db.insert(usageLogs).values({ id: newId("usage"), organizationId: args.organizationId, jobId: args.jobId, provider, operation, units: units ?? 0, costUsd, estimated, outcome, at: clock() });
      if (args.jobId && costUsd > 0) {
        await db.update(auditJobs).set({ spentUsd: sql`${auditJobs.spentUsd} + ${costUsd}` }).where(eq(auditJobs.id, args.jobId));
      }
    },
  };
}

/** Usage report for the studio: spend by provider and day. Derived from the ledger, never estimated twice. */
export async function usageSummary(db: Db, organizationId: string, since: Date) {
  return db
    .select({ provider: usageLogs.provider, outcome: usageLogs.outcome, calls: sql<number>`count(*)::int`, costUsd: sql<number>`coalesce(sum(${usageLogs.costUsd}),0)::float` })
    .from(usageLogs)
    .where(and(eq(usageLogs.organizationId, organizationId), gte(usageLogs.at, since)))
    .groupBy(usageLogs.provider, usageLogs.outcome);
}
