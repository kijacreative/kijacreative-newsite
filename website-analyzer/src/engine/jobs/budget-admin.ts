import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { appendAudit } from "../db/audit-log";
import { settings } from "../db/schema";
import { eng } from "../db/util";
import { CLOSED_BUDGET, loadBudgetSettings, type BudgetSettings } from "./budget";

/**
 * Changing budgets and kill switches. Validated, merged with what is stored, and always written to the audit log with
 * the before and after, because this is where money and public exposure are decided.
 *
 * Nothing here opens paid spending by default: a missing row is the closed budget, and a switch can only be named from
 * the list below, so a typo cannot silently do nothing.
 */

export const MAX_DAILY_USD = 10_000;
export const MAX_SCAN_USD = 1_000;

export const KILL_SWITCHES = [
  { key: "all", label: "Everything", help: "Stops public scans and every paid call." },
  { key: "public_scans", label: "Public scans", help: "The free scan on the website and in the embed answers that it is paused." },
  { key: "global_paid", label: "All paid services", help: "Any call that costs money is refused. Free measurements still run." },
  { key: "serp", label: "Search results", help: "Rankings and search-result lookups." },
  { key: "keywords", label: "Keyword data", help: "Keyword volume and ranked keywords." },
  { key: "backlinks", label: "Backlinks", help: "Backlink summaries." },
  { key: "ai_visibility", label: "AI answers", help: "Questions put to AI assistants and AI search." },
  { key: "llm", label: "Writing assistance", help: "Claude used to classify, interpret or draft." },
  { key: "places", label: "Business listings", help: "Google Places lookups." },
  { key: "discovery", label: "Competitor discovery", help: "Finding comparable businesses." },
  { key: "lighthouse", label: "Lab speed tests", help: "Lighthouse runs." },
  { key: "psi", label: "PageSpeed Insights", help: "Google's hosted speed test." },
  { key: "crm_push", label: "CRM hand-off", help: "Creating or updating contacts in GoHighLevel." },
] as const;
export type KillSwitchKey = (typeof KILL_SWITCHES)[number]["key"];
const KNOWN = new Set<string>(KILL_SWITCHES.map((s) => s.key));

export class SettingsError extends Error {}

export type BudgetPatch = {
  dailyUsdCap?: number;
  perScanUsdCap?: Partial<Record<"quick" | "competitive" | "growth", number>>;
  /** true switches a capability off, false switches it back on. Keys not mentioned are left as they are. */
  killSwitches?: Record<string, boolean>;
};

const isMoney = (n: unknown, max: number): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= max;
const cents = (n: number) => Math.round(n * 100) / 100;

export function applyPatch(current: BudgetSettings, patch: BudgetPatch): BudgetSettings {
  const next: BudgetSettings = { dailyUsdCap: current.dailyUsdCap, perScanUsdCap: { ...current.perScanUsdCap }, killSwitches: { ...current.killSwitches } };
  if (patch.dailyUsdCap !== undefined) {
    if (!isMoney(patch.dailyUsdCap, MAX_DAILY_USD)) throw new SettingsError(`The daily budget must be between 0 and ${MAX_DAILY_USD}.`);
    next.dailyUsdCap = cents(patch.dailyUsdCap);
  }
  for (const [level, value] of Object.entries(patch.perScanUsdCap ?? {})) {
    if (level !== "quick" && level !== "competitive" && level !== "growth") throw new SettingsError(`Unknown analysis level: ${level}.`);
    if (value === undefined) continue;
    if (!isMoney(value, MAX_SCAN_USD)) throw new SettingsError(`A per-analysis budget must be between 0 and ${MAX_SCAN_USD}.`);
    next.perScanUsdCap[level] = cents(value);
  }
  for (const [key, on] of Object.entries(patch.killSwitches ?? {})) {
    if (!KNOWN.has(key)) throw new SettingsError(`Unknown switch: ${key}.`);
    if (typeof on !== "boolean") throw new SettingsError("A switch is on or off.");
    if (on) next.killSwitches[key] = true;
    else delete next.killSwitches[key];
  }
  // A cap that can never be reached because the daily limit is lower is almost certainly a typing mistake.
  for (const [level, cap] of Object.entries(next.perScanUsdCap)) {
    if (next.dailyUsdCap > 0 && cap > next.dailyUsdCap) throw new SettingsError(`The ${level} budget per analysis cannot be more than the daily budget.`);
  }
  return next;
}

/** Applies a validated change and records who made it. Returns what is now stored. */
export async function saveBudgetSettings(db: Db, args: { organizationId: string; actor: string; patch: BudgetPatch; now?: Date }): Promise<BudgetSettings> {
  const now = args.now ?? new Date();
  const before = await loadBudgetSettings(db, args.organizationId);
  const after = applyPatch(before, args.patch);
  await eng(db)
    .insert(settings)
    .values({ organizationId: args.organizationId, dailyUsdCap: after.dailyUsdCap, perScanUsdCap: after.perScanUsdCap, killSwitches: after.killSwitches, updatedBy: args.actor, updatedAt: now })
    .onConflictDoUpdate({ target: settings.organizationId, set: { dailyUsdCap: after.dailyUsdCap, perScanUsdCap: after.perScanUsdCap, killSwitches: after.killSwitches, updatedBy: args.actor, updatedAt: now } });
  await appendAudit(db, { organizationId: args.organizationId, actor: args.actor, action: "settings.budget", targetType: "settings", targetId: args.organizationId, data: { before, after } }, now);
  return after;
}

/**
 * Applies the same switch changes to several organizations in one transaction: every one of them or none. The studio
 * and the public scan keep separate settings, and a switch that reached only one of them would not be a switch.
 * Returns what the first organization now holds.
 */
export async function saveKillSwitchChanges(db: Db, args: { organizationIds: string[]; actor: string; changes: Record<string, boolean>; now?: Date }): Promise<BudgetSettings> {
  return eng(db).transaction(async (tx) => {
    let first: BudgetSettings | undefined;
    for (const organizationId of args.organizationIds) {
      const after = await saveBudgetSettings(tx as unknown as Db, { organizationId, actor: args.actor, patch: { killSwitches: args.changes }, ...(args.now ? { now: args.now } : {}) });
      first ??= after;
    }
    return first ?? CLOSED_BUDGET;
  });
}

export async function settingsView(db: Db, organizationId: string): Promise<{ budget: BudgetSettings; configured: boolean; updatedBy: string | null; updatedAt: Date | null }> {
  const [row] = await eng(db).select({ updatedBy: settings.updatedBy, updatedAt: settings.updatedAt }).from(settings).where(eq(settings.organizationId, organizationId)).limit(1);
  return { budget: row ? await loadBudgetSettings(db, organizationId) : CLOSED_BUDGET, configured: Boolean(row), updatedBy: row?.updatedBy ?? null, updatedAt: row?.updatedAt ?? null };
}

/** True when any paid capability could currently run: a spend cap above zero and the global switch off. */
export const paidServicesOpen = (b: BudgetSettings) => !b.killSwitches.all && !b.killSwitches.global_paid && b.dailyUsdCap > 0 && Object.values(b.perScanUsdCap).some((v) => v > 0);
