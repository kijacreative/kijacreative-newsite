import type { SiteScore } from "../scoring/types";

/**
 * Business Potential Gap: a separate lead-prioritisation metric. It is NOT part of the KIJA Digital Growth Score.
 *
 * Idea: established businesses with weak digital execution are the best-fit prospects. Establishment is inferred only
 * from signals actually observed (review volume, catalogue size, years in business, locations, referring domains).
 * We never estimate revenue, employee counts or demographics. Missing signals are reported as unmeasured, and with too
 * little coverage the metric is withheld rather than guessed.
 */

export type EstablishmentSignals = {
  /** Public review count from a licensed source. */
  reviewCount?: number;
  /** Years since a stated founding year on the site (for example "since 1998"). */
  yearsInBusiness?: number;
  /** Distinct product or service pages found by the crawl, when it reached the end of the catalogue. */
  catalogueSize?: number;
  locationCount?: number;
  /** Referring domains from a licensed backlink source. */
  referringDomains?: number;
};

type SignalDef = { key: keyof EstablishmentSignals; label: string; weight: number; /** value at which the signal counts as fully established */ full: number; log: boolean };
export const SIGNALS: SignalDef[] = [
  { key: "reviewCount", label: "Public review volume", weight: 0.3, full: 500, log: true },
  { key: "yearsInBusiness", label: "Years in business (stated on the site)", weight: 0.2, full: 15, log: false },
  { key: "catalogueSize", label: "Catalogue breadth", weight: 0.2, full: 200, log: true },
  { key: "locationCount", label: "Physical locations", weight: 0.1, full: 5, log: false },
  { key: "referringDomains", label: "Referring websites", weight: 0.2, full: 300, log: true },
];

export const MIN_ESTABLISHMENT_COVERAGE = 0.4;
export const PRIORITY_THRESHOLDS = { high: 55, medium: 30 } as const;

export type PotentialGap =
  | { status: "unavailable"; reason: string; coverage: number; signals: SignalReading[] }
  | {
      status: "ok";
      /** 0..100. Higher means a more established business with a larger digital gap. */
      index: number;
      priority: "high" | "medium" | "low";
      establishment: number;
      digitalGap: number;
      coverage: number;
      signals: SignalReading[];
      explanation: string;
    };

export type SignalReading = { key: keyof EstablishmentSignals; label: string; measured: boolean; value: number | null; contribution: number | null };

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const norm = (v: number, d: SignalDef) => clamp01(d.log ? Math.log10(1 + Math.max(0, v)) / Math.log10(1 + d.full) : Math.max(0, v) / d.full);

export function businessPotentialGap(signals: EstablishmentSignals, score: Pick<SiteScore, "overall" | "coverage">): PotentialGap {
  const readings: SignalReading[] = SIGNALS.map((d) => {
    const v = signals[d.key];
    const measured = typeof v === "number" && Number.isFinite(v) && v >= 0;
    return { key: d.key, label: d.label, measured, value: measured ? (v as number) : null, contribution: measured ? norm(v as number, d) : null };
  });
  const totalWeight = SIGNALS.reduce((s, d) => s + d.weight, 0);
  const measuredWeight = SIGNALS.reduce((s, d, i) => s + (readings[i].measured ? d.weight : 0), 0);
  const coverage = measuredWeight / totalWeight;

  if (score.overall === null) return { status: "unavailable", reason: "The Growth Score was withheld for lack of coverage, so the digital gap cannot be stated.", coverage, signals: readings };
  if (coverage < MIN_ESTABLISHMENT_COVERAGE) {
    return { status: "unavailable", reason: `Too few signs of how established the business is could be observed (${Math.round(coverage * 100)}% of the signals), so no priority is stated. We do not estimate size.`, coverage, signals: readings };
  }
  const establishment = SIGNALS.reduce((s, d, i) => s + (readings[i].measured ? d.weight * (readings[i].contribution as number) : 0), 0) / measuredWeight;
  const digitalGap = clamp01(1 - score.overall / 100);
  // The gap leads: a near-perfect site has nothing to sell into however large it is. Establishment is softened with a square
  // root so that a smaller but real business is not ignored, while a larger one ranks ahead at the same gap.
  const index = Math.round(100 * digitalGap * Math.sqrt(establishment));
  const priority = index >= PRIORITY_THRESHOLDS.high ? "high" : index >= PRIORITY_THRESHOLDS.medium ? "medium" : "low";
  const parts = readings.filter((r) => r.measured).map((r) => `${r.label}: ${r.value}`);
  return {
    status: "ok",
    index,
    priority,
    establishment: Math.round(establishment * 100) / 100,
    digitalGap: Math.round(digitalGap * 100) / 100,
    coverage,
    signals: readings,
    explanation: `Index = 100 x digital gap x square root of establishment. Establishment ${Math.round(establishment * 100)}% from observed signals (${parts.join("; ")}); digital gap ${Math.round(digitalGap * 100)}% from the Growth Score of ${score.overall}. For ordering leads only. It is not a revenue estimate and it never contacts anyone.`,
  };
}
