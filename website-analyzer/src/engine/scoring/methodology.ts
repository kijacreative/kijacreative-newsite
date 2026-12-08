import type { CategoryId, Methodology } from "./types";

/** Bump the version on ANY change to weights, bands, thresholds, or rule semantics. Old reports keep their version. */
export const METHODOLOGY_VERSION = "kgs-1.1.0";
// kgs-1.1.0: corrections found by reviewing the first pilot report. Broken-link, trust-page, variant-selection,
// checkout-trust, lazy-hero and server-response-time rules changed what they count, the hero-delivery check is
// compared only between sites read the same way, and comparison scores need enough shared checks to be published.

export const BASE_WEIGHTS: Record<CategoryId, number> = {
  seo: 25,
  technical: 15,
  aeo: 10,
  geo: 10,
  design: 15,
  conversion: 15,
  authority: 10,
};

export const METHODOLOGY: Methodology = {
  version: METHODOLOGY_VERSION,
  name: "KIJA Digital Growth Score",
  baseWeights: BASE_WEIGHTS,
  categoryLabels: {
    seo: "Search visibility",
    technical: "Technical health",
    aeo: "Answer readiness",
    geo: "AI discovery",
    design: "Design and brand",
    conversion: "Conversion and journey",
    authority: "Authority and trust",
  },
  // Proprietary descriptive bands. These are not Google ratings and carry no ranking meaning.
  bands: [
    { min: 90, id: "exceptional", label: "Exceptional" },
    { min: 80, id: "strong", label: "Strong" },
    { min: 65, id: "competitive", label: "Competitive but improvable" },
    { min: 50, id: "significant_opportunities", label: "Significant opportunities" },
    { min: 0, id: "substantial_weaknesses", label: "Substantial digital weaknesses" },
  ],
  minCategoryCoverage: 0.5,
  minOverallCoverage: 0.6,
  confidenceLabels: { high: 0.75, medium: 0.5 },
};
