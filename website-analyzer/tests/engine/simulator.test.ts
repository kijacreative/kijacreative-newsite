import { describe, expect, it } from "vitest";
import { DEFAULT_SCENARIOS, baselineMonthlyRevenue, breakEvenMonths, firstYearGain, simulateRevenue } from "@/engine/simulator/revenue";
import { MIN_ESTABLISHMENT_COVERAGE, businessPotentialGap } from "@/engine/simulator/potential-gap";

const own = (value: number) => ({ value, source: "user_entered" as const });
const ecom = { model: "ecommerce", monthlySessions: own(10000), conversionRate: own(0.02), averageOrderValue: own(50) };

describe("revenue simulator", () => {
  it("refuses to run without baselines and names what is missing instead of inventing numbers", () => {
    const r = simulateRevenue({ model: "ecommerce", monthlySessions: own(10000) });
    expect(r.status).toBe("unavailable");
    if (r.status === "unavailable") {
      expect(r.missing).toEqual(["conversion rate", "average order value"]);
      expect(r.reason).toMatch(/We do not guess/);
    }
  });

  it("rejects invalid inputs without throwing", () => {
    expect(simulateRevenue({ model: "ecommerce", monthlySessions: own(-5), conversionRate: own(0.02), averageOrderValue: own(50) }).status).toBe("unavailable");
    expect(simulateRevenue("nonsense").status).toBe("unavailable");
    expect(simulateRevenue({ ...ecom, conversionRate: own(3) }).status).toBe("unavailable");
  });

  it("will not build a scenario on a third-party estimate of conversion or value, but allows one for traffic, labelled", () => {
    const est = { value: 0.02, source: "third_party_estimate" as const };
    expect(simulateRevenue({ ...ecom, conversionRate: est }).status).toBe("unavailable");
    const traffic = simulateRevenue({ ...ecom, monthlySessions: { value: 10000, source: "third_party_estimate" } });
    expect(traffic.status).toBe("ok");
    if (traffic.status === "ok") {
      expect(traffic.view.scenarios.every((s) => s.assumptions.some((a) => /third-party estimate/.test(a)))).toBe(true);
      expect(traffic.view.inputs[0].source).toBe("third_party_estimate");
    }
  });

  it("computes the documented formula exactly", () => {
    // baseline: 10000 * 0.02 * 50 = 10000 per month
    expect(baselineMonthlyRevenue(ecom as never)).toBe(10000);
    const r = simulateRevenue(ecom);
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.baselineMonthlyRevenue).toBe(10000);
    const cons = r.view.scenarios.find((s) => s.id === "conservative")!;
    // 10000*1.03 * 0.02*1.05 * 50*1 = 10815 -> uplift 815
    expect(cons.monthlyUplift).toBe(815);
    // linear ramp over 6 months: months 1-5 contribute 1/6..5/6, months 6-12 full = (15/6 + 7) = 9.5 months equivalent
    expect(cons.annualUplift).toBeCloseTo(815 * 9.5, 1);
  });

  it("orders scenarios and shows assumptions, formulas and a disclaimer that denies guarantees", () => {
    const r = simulateRevenue(ecom);
    if (r.status !== "ok") throw new Error("expected ok");
    const m = Object.fromEntries(r.view.scenarios.map((s) => [s.id, s.monthlyUplift as number]));
    expect(m.conservative).toBeLessThan(m.moderate);
    expect(m.moderate).toBeLessThan(m.aggressive);
    expect(r.view.formulas.join(" ")).toMatch(/sessions x conversion rate x average order value/);
    expect(r.view.disclaimer).toMatch(/not forecasts/);
    expect(r.view.disclaimer).toMatch(/guarantees/);
    for (const s of r.view.scenarios) expect(s.assumptions.length).toBeGreaterThanOrEqual(4);
  });

  it("applies margin when supplied and says revenue otherwise", () => {
    const withMargin = simulateRevenue({ ...ecom, grossMargin: own(0.4) });
    const without = simulateRevenue(ecom);
    if (withMargin.status !== "ok" || without.status !== "ok") throw new Error("expected ok");
    const a = withMargin.view.scenarios[0].monthlyUplift as number;
    const b = without.view.scenarios[0].monthlyUplift as number;
    expect(a).toBeCloseTo(b * 0.4, 1);
    expect(without.view.scenarios[0].assumptions.join(" ")).toMatch(/revenue, not profit/);
    expect(withMargin.view.scenarios[0].assumptions.join(" ")).toMatch(/gross profit/);
  });

  it("supports a lead generation model with its own required inputs", () => {
    const missing = simulateRevenue({ model: "lead_gen", monthlySessions: own(2000), conversionRate: own(0.03) });
    expect(missing.status === "unavailable" && missing.missing).toEqual(["lead to customer rate", "average customer value"]);
    const ok = simulateRevenue({ model: "lead_gen", monthlySessions: own(2000), conversionRate: own(0.03), leadToCustomerRate: own(0.2), averageCustomerValue: own(1500) });
    expect(ok.status === "ok" && ok.baselineMonthlyRevenue).toBe(2000 * 0.03 * 0.2 * 1500);
  });

  it("break-even honours the ramp and returns null when it is not reached or no investment was given", () => {
    expect(breakEvenMonths(1000, 0, 6)).toBeNull();
    expect(breakEvenMonths(0, 5000, 6)).toBeNull();
    expect(breakEvenMonths(-10, 5000, 6)).toBeNull();
    // ramp 1: gain 1000/month, cost 3000 -> month 3
    expect(breakEvenMonths(1000, 3000, 1)).toBe(3);
    // ramp 6 delays it: cumulative 167+333+500+667+833+1000=3500 by month 6
    expect(breakEvenMonths(1000, 3000, 6)).toBe(6);
    expect(breakEvenMonths(1, 1e6, 6)).toBeNull();
    expect(firstYearGain(600, 1)).toBe(7200);
  });

  it("only reports break-even when the user supplied an investment", () => {
    const none = simulateRevenue(ecom);
    const some = simulateRevenue({ ...ecom, upfrontInvestment: own(3000) });
    if (none.status !== "ok" || some.status !== "ok") throw new Error("expected ok");
    expect(none.view.scenarios.every((s) => s.breakEvenMonths === null)).toBe(true);
    expect(some.view.scenarios.find((s) => s.id === "moderate")!.breakEvenMonths).not.toBeNull();
  });

  it("uses administrator-supplied scenarios and prints them", () => {
    const r = simulateRevenue(ecom, { rampMonths: 3, scenarios: { ...DEFAULT_SCENARIOS.scenarios, conservative: { sessions: 0, conversion: 0.5, value: 0 } } });
    if (r.status !== "ok") throw new Error("expected ok");
    expect(r.view.scenarios[0].monthlyUplift).toBe(5000);
    expect(r.view.scenarios[0].assumptions.join(" ")).toMatch(/50%/);
    expect(r.view.scenarios[0].assumptions.join(" ")).toMatch(/over 3 months/);
  });
});

describe("business potential gap", () => {
  const score = (overall: number | null) => ({ overall, coverage: 0.9 });

  it("withholds the metric instead of estimating size when too few signals were observed", () => {
    const r = businessPotentialGap({ locationCount: 2 }, score(40));
    expect(r.status).toBe("unavailable");
    expect(r.coverage).toBeLessThan(MIN_ESTABLISHMENT_COVERAGE);
    if (r.status === "unavailable") expect(r.reason).toMatch(/do not estimate size/);
  });

  it("withholds the metric when the growth score itself was withheld", () => {
    expect(businessPotentialGap({ reviewCount: 800, referringDomains: 400 }, score(null)).status).toBe("unavailable");
  });

  it("ranks an established business with weak execution above an equally weak small one and above an established strong one", () => {
    const established = { reviewCount: 600, referringDomains: 300, yearsInBusiness: 20 };
    const small = { reviewCount: 8, referringDomains: 5, yearsInBusiness: 1 };
    const a = businessPotentialGap(established, score(35));
    const b = businessPotentialGap(small, score(35));
    const c = businessPotentialGap(established, score(90));
    if (a.status !== "ok" || b.status !== "ok" || c.status !== "ok") throw new Error("expected ok");
    expect(a.index).toBeGreaterThan(b.index);
    expect(a.index).toBeGreaterThan(c.index);
    expect(a.priority).toBe("high");
    expect(c.priority).toBe("low");
  });

  it("explains itself, states it is not a revenue estimate and treats missing signals as unmeasured", () => {
    const r = businessPotentialGap({ reviewCount: 120, referringDomains: 40 }, score(55));
    if (r.status !== "ok") throw new Error("expected ok");
    expect(r.explanation).toMatch(/not a revenue estimate/);
    expect(r.explanation).toMatch(/never contacts anyone/);
    expect(r.signals.find((s) => s.key === "yearsInBusiness")).toMatchObject({ measured: false, value: null });
    expect(r.index).toBeGreaterThan(0);
    expect(r.index).toBeLessThanOrEqual(100);
  });

  it("is deterministic", () => {
    const s = { reviewCount: 120, referringDomains: 40, catalogueSize: 60 };
    expect(businessPotentialGap(s, score(55))).toEqual(businessPotentialGap(s, score(55)));
  });
});
