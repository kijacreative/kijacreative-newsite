import { z } from "zod";
import type { RevenueScenarioView } from "../reports/types";

/**
 * Revenue Opportunity Simulator.
 *
 * Rules this module enforces in code, not just in copy:
 *  - No baseline is ever invented. Without the required inputs the result is "unavailable" and says which are missing.
 *  - Every input carries its origin: user_entered, first_party (connected analytics or store data) or third_party_estimate.
 *    Conversion rate and value baselines must be user_entered or first_party. Only traffic may be a third-party estimate,
 *    and then every scenario says so.
 *  - Scenario uplifts are labelled assumptions, adjustable by an administrator. They are scenarios, not forecasts.
 *  - The formulas are returned alongside the numbers so anyone can reproduce them.
 */

export const INPUT_SOURCES = ["user_entered", "first_party", "third_party_estimate"] as const;
export type InputSource = (typeof INPUT_SOURCES)[number];
export type SimInput = { value: number; source: InputSource };

const simInput = (min: number, max: number) => z.object({ value: z.number().finite().min(min).max(max), source: z.enum(INPUT_SOURCES) });

export const SimInputsSchema = z.object({
  model: z.enum(["ecommerce", "lead_gen"]),
  monthlySessions: simInput(1, 1e9).optional(),
  /** Orders per session (ecommerce) or leads per session (lead_gen), as a fraction. */
  conversionRate: simInput(0.00001, 1).optional(),
  averageOrderValue: simInput(0.01, 1e7).optional(),
  leadToCustomerRate: simInput(0.00001, 1).optional(),
  averageCustomerValue: simInput(0.01, 1e8).optional(),
  /** One-time cost of the work, entered by the user. Never filled from internal pricing. */
  upfrontInvestment: simInput(0, 1e9).optional(),
  grossMargin: simInput(0.01, 1).optional(),
  currency: z.string().length(1).default("$"),
});
export type SimInputs = z.infer<typeof SimInputsSchema>;

export type ScenarioId = "conservative" | "moderate" | "aggressive";
/** Relative improvements applied to the baseline. 0.1 means +10%. */
export type ScenarioAssumption = { sessions: number; conversion: number; value: number };
export type ScenarioConfig = { rampMonths: number; scenarios: Record<ScenarioId, ScenarioAssumption> };

/** Starting assumptions. They are not benchmarks. An administrator can change them and the report always prints them. */
export const DEFAULT_SCENARIOS: ScenarioConfig = {
  rampMonths: 6,
  scenarios: {
    conservative: { sessions: 0.03, conversion: 0.05, value: 0 },
    moderate: { sessions: 0.08, conversion: 0.1, value: 0.02 },
    aggressive: { sessions: 0.15, conversion: 0.2, value: 0.05 },
  },
};

const LABEL: Record<ScenarioId, string> = { conservative: "Conservative", moderate: "Moderate", aggressive: "Aggressive" };
const SOURCE_LABEL: Record<InputSource, string> = { user_entered: "Entered by you", first_party: "From your own analytics or store data", third_party_estimate: "Third-party estimate" };

export type RevenueResult =
  | { status: "ok"; view: RevenueScenarioView; baselineMonthlyRevenue: number }
  | { status: "unavailable"; missing: string[]; reason: string };

const REQUIRED: Record<SimInputs["model"], Array<[keyof SimInputs, string]>> = {
  ecommerce: [["monthlySessions", "monthly sessions"], ["conversionRate", "conversion rate"], ["averageOrderValue", "average order value"]],
  lead_gen: [["monthlySessions", "monthly sessions"], ["conversionRate", "enquiry rate"], ["leadToCustomerRate", "lead to customer rate"], ["averageCustomerValue", "average customer value"]],
};

const round = (n: number) => Math.round(n * 100) / 100;
const pct = (n: number) => `${round(n * 100)}%`;
const money = (c: string, n: number) => `${c}${Math.round(n).toLocaleString("en-US")}`;

export function baselineMonthlyRevenue(i: SimInputs, f: { sessions?: number; conversion?: number; value?: number } = {}): number {
  const s = (i.monthlySessions?.value ?? 0) * (1 + (f.sessions ?? 0));
  const c = (i.conversionRate?.value ?? 0) * (1 + (f.conversion ?? 0));
  if (i.model === "ecommerce") return s * c * ((i.averageOrderValue?.value ?? 0) * (1 + (f.value ?? 0)));
  return s * c * (i.leadToCustomerRate?.value ?? 0) * ((i.averageCustomerValue?.value ?? 0) * (1 + (f.value ?? 0)));
}

/** Cumulative gain with a linear ramp to full effect. Returns the first month the gain covers the investment, within 60 months. */
export function breakEvenMonths(monthlyGain: number, upfront: number, rampMonths: number): number | null {
  if (!(monthlyGain > 0) || !(upfront > 0)) return null;
  let cumulative = 0;
  for (let m = 1; m <= 60; m += 1) {
    cumulative += monthlyGain * Math.min(1, m / Math.max(1, rampMonths));
    if (cumulative >= upfront) return m;
  }
  return null;
}

/** First-year gain with the same ramp: months of full effect = 12 - (ramp / 2) when ramp <= 12. */
export function firstYearGain(monthlyGain: number, rampMonths: number): number {
  let total = 0;
  for (let m = 1; m <= 12; m += 1) total += monthlyGain * Math.min(1, m / Math.max(1, rampMonths));
  return total;
}

export function simulateRevenue(raw: unknown, config: ScenarioConfig = DEFAULT_SCENARIOS): RevenueResult {
  const parsed = SimInputsSchema.safeParse(raw);
  if (!parsed.success) {
    return { status: "unavailable", missing: [], reason: `Inputs were not valid: ${parsed.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ")}` };
  }
  const i = parsed.data;
  const missing = REQUIRED[i.model].filter(([k]) => !i[k]).map(([, label]) => label);
  if (missing.length) {
    return { status: "unavailable", missing, reason: `No scenario can be shown without ${missing.join(", ")}. These must come from you or from your own analytics. We do not guess them.` };
  }
  // Only traffic may be a third-party estimate. Rates and values must come from the business itself.
  const mustBeOwn = REQUIRED[i.model].filter(([k]) => k !== "monthlySessions");
  const estimated = mustBeOwn.filter(([k]) => (i[k] as SimInput).source === "third_party_estimate").map(([, label]) => label);
  if (estimated.length) {
    return { status: "unavailable", missing: estimated, reason: `${estimated.join(", ")} cannot rest on a third-party estimate. Enter your own figure or connect your analytics.` };
  }

  const base = baselineMonthlyRevenue(i);
  const trafficEstimated = i.monthlySessions!.source === "third_party_estimate";
  const margin = i.grossMargin?.value;
  const upfront = i.upfrontInvestment?.value;

  const inputs: RevenueScenarioView["inputs"] = [];
  const add = (label: string, value: string, k: SimInput | undefined) => k && inputs.push({ label, value, source: k.source });
  add("Monthly sessions", Math.round(i.monthlySessions!.value).toLocaleString("en-US"), i.monthlySessions);
  add(i.model === "ecommerce" ? "Conversion rate (orders per session)" : "Enquiry rate (leads per session)", pct(i.conversionRate!.value), i.conversionRate);
  if (i.model === "ecommerce") add("Average order value", money(i.currency, i.averageOrderValue!.value), i.averageOrderValue);
  else {
    add("Lead to customer rate", pct(i.leadToCustomerRate!.value), i.leadToCustomerRate);
    add("Average customer value", money(i.currency, i.averageCustomerValue!.value), i.averageCustomerValue);
  }
  add("Gross margin", margin !== undefined ? pct(margin) : "", i.grossMargin);
  add("Upfront investment", upfront !== undefined ? money(i.currency, upfront) : "", i.upfrontInvestment);

  const scenarios = (Object.keys(config.scenarios) as ScenarioId[]).map((id) => {
    const a = config.scenarios[id];
    const gainRevenue = baselineMonthlyRevenue(i, a) - base;
    const gain = margin !== undefined ? gainRevenue * margin : gainRevenue;
    const assumptions = [
      `Sessions ${a.sessions >= 0 ? "+" : ""}${pct(a.sessions)}`,
      `Conversion rate ${a.conversion >= 0 ? "+" : ""}${pct(a.conversion)}`,
      `Order or customer value ${a.value >= 0 ? "+" : ""}${pct(a.value)}`,
      `Effect builds linearly over ${config.rampMonths} months`,
      margin !== undefined ? "Shown as gross profit using your margin" : "Shown as revenue, not profit",
    ];
    if (trafficEstimated) assumptions.push("Traffic baseline is a third-party estimate, so every figure here is an estimate");
    return {
      id,
      label: LABEL[id],
      assumptions,
      monthlyUplift: round(gain),
      annualUplift: round(firstYearGain(gain, config.rampMonths)),
      breakEvenMonths: upfront ? breakEvenMonths(gain, upfront, config.rampMonths) : null,
    };
  });

  const formulas =
    i.model === "ecommerce"
      ? ["Monthly revenue = sessions x conversion rate x average order value", "Scenario revenue = same formula with each input raised by the scenario percentage", "Monthly uplift = scenario revenue - baseline revenue" + (margin !== undefined ? ", multiplied by gross margin" : "")]
      : ["Monthly revenue = sessions x enquiry rate x lead to customer rate x average customer value", "Scenario revenue = same formula with each input raised by the scenario percentage", "Monthly uplift = scenario revenue - baseline revenue" + (margin !== undefined ? ", multiplied by gross margin" : "")];
  formulas.push("First-year uplift = sum over 12 months of monthly uplift x min(1, month / ramp months)", "Break-even month = first month the running total reaches the upfront investment, within 60 months");

  return {
    status: "ok",
    baselineMonthlyRevenue: round(base),
    view: {
      inputs: inputs.filter((x) => x.value !== ""),
      scenarios,
      formulas,
      disclaimer:
        "These are scenarios built from the inputs above and adjustable assumptions. They are not forecasts, estimates of your results or guarantees. Actual results depend on factors this analysis cannot measure. " +
        `Inputs: ${[...new Set(inputs.map((x) => SOURCE_LABEL[x.source]))].join("; ")}.`,
    },
  };
}
