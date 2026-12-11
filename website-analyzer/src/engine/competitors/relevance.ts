import type { BusinessModel } from "../scoring/types";
import { topTerms, type BusinessProfile } from "./profile";

/**
 * Competitor Relevance Score: how comparable another business is, independent of how well it performs.
 * Product or service similarity 30, geographic market 20, business model 20, customer and pricing
 * positioning 15, search intent overlap 15. National ecommerce shifts weight from geography to the others.
 * A component that could not be measured is left out and the rest are renormalised, and the result says so.
 */

export type RelevanceWeights = { product: number; geography: number; model: number; customer: number; intent: number };
export const DEFAULT_WEIGHTS: RelevanceWeights = { product: 30, geography: 20, model: 20, customer: 15, intent: 15 };
export const NATIONAL_ECOMMERCE_WEIGHTS: RelevanceWeights = { product: 35, geography: 5, model: 20, customer: 20, intent: 20 };

export function weightsFor(subject: BusinessProfile): RelevanceWeights {
  return subject.businessModel === "national_ecommerce" ? NATIONAL_ECOMMERCE_WEIGHTS : DEFAULT_WEIGHTS;
}

export type RelevanceComponent = { id: keyof RelevanceWeights; label: string; weight: number; score: number | null; note: string };
export type RelevanceResult = {
  /** 0..1, two decimals. */
  total: number;
  components: RelevanceComponent[];
  /** Share of the weight that could be measured. Below 0.6 the result is flagged low confidence. */
  coverage: number;
  lowConfidence: boolean;
  intentMeasured: boolean;
};

export type SerpOverlap = { appearances: number; queriesSampled: number } | null;

function cosine(a: Record<string, number>, b: Record<string, number>): { score: number; shared: string[] } {
  let dot = 0, na = 0, nb = 0;
  for (const v of Object.values(a)) na += v * v;
  for (const v of Object.values(b)) nb += v * v;
  const shared: Array<[string, number]> = [];
  for (const [k, v] of Object.entries(a)) {
    const w = b[k];
    if (w) {
      dot += v * w;
      shared.push([k, Math.min(v, w)]);
    }
  }
  const score = na && nb ? dot / Math.sqrt(na * nb) : 0;
  return { score, shared: shared.sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).map(([k]) => k) };
}

const MODEL_COMPAT: Partial<Record<BusinessModel, Partial<Record<BusinessModel, number>>>> = {
  national_ecommerce: { national_ecommerce: 1, regional: 0.5, online_service: 0.3, local_physical: 0.1, local_service: 0 },
  regional: { regional: 1, local_physical: 0.5, national_ecommerce: 0.5, local_service: 0.4, online_service: 0.2 },
  local_physical: { local_physical: 1, regional: 0.5, local_service: 0.6, national_ecommerce: 0.1, online_service: 0 },
  local_service: { local_service: 1, local_physical: 0.6, regional: 0.4, online_service: 0.3, national_ecommerce: 0 },
  online_service: { online_service: 1, national_ecommerce: 0.3, local_service: 0.3, regional: 0.2, local_physical: 0 },
};

function jaccard(a: string[], b: string[]): number {
  if (!a.length && !b.length) return 0;
  const A = new Set(a), B = new Set(b);
  const inter = [...A].filter((x) => B.has(x)).length;
  return inter / (A.size + B.size - inter);
}

export function scoreRelevance(subject: BusinessProfile, cand: BusinessProfile, opts: { serp?: SerpOverlap; weights?: RelevanceWeights } = {}): RelevanceResult {
  const w = opts.weights ?? weightsFor(subject);
  const comps: RelevanceComponent[] = [];

  // Product or service similarity.
  const cos = cosine(subject.terms, cand.terms);
  const sameIndustry = subject.industry === cand.industry && subject.industry !== "general";
  const product = Math.min(1, 0.8 * cos.score + (sameIndustry ? 0.2 : 0));
  comps.push({
    id: "product",
    label: "Product or service similarity",
    weight: w.product,
    score: Object.keys(cand.terms).length ? product : null,
    note: cos.shared.length ? `Shared vocabulary: ${cos.shared.slice(0, 5).join(", ")}${sameIndustry ? "; same industry" : ""}` : "No shared product vocabulary was found",
  });

  // Geographic market.
  let geo: number | null = null;
  let geoNote = "Location could not be determined for one of the businesses";
  if (subject.businessModel === "national_ecommerce" && cand.businessModel === "national_ecommerce") {
    geo = 1;
    geoNote = "Both sell nationally online, so location does not separate them";
  } else if (subject.geo && cand.geo) {
    const sameCity = !!subject.geo.city && subject.geo.city.toLowerCase() === cand.geo.city?.toLowerCase();
    const sameRegion = !!subject.geo.region && subject.geo.region.toLowerCase() === cand.geo.region?.toLowerCase();
    const sameCountry = !!subject.geo.country && subject.geo.country.toLowerCase() === cand.geo.country?.toLowerCase();
    geo = sameCity && sameRegion ? 1 : sameRegion ? 0.7 : sameCountry ? 0.4 : 0;
    geoNote = sameCity ? "Same city" : sameRegion ? "Same state or region" : sameCountry ? "Same country" : "Different markets";
  }
  comps.push({ id: "geography", label: "Geographic market", weight: w.geography, score: geo, note: geoNote });

  // Business model.
  const compat = MODEL_COMPAT[subject.businessModel]?.[cand.businessModel];
  comps.push({
    id: "model",
    label: "Business model",
    weight: w.model,
    score: subject.businessModel === "unknown" || cand.businessModel === "unknown" ? null : (compat ?? 0),
    note: subject.businessModel === cand.businessModel ? `Both are ${subject.businessModel.replace(/_/g, " ")}` : `${subject.businessModel.replace(/_/g, " ")} versus ${cand.businessModel.replace(/_/g, " ")}`,
  });

  // Customer and pricing positioning.
  let price: number | null = null;
  let priceNote = "";
  if (subject.priceMedian && cand.priceMedian) {
    const r = Math.max(subject.priceMedian, cand.priceMedian) / Math.min(subject.priceMedian, cand.priceMedian);
    price = r <= 1.25 ? 1 : r <= 2 ? 0.7 : r <= 3 ? 0.4 : 0.1;
    priceNote = `Typical price ${subject.priceMedian.toFixed(0)} versus ${cand.priceMedian.toFixed(0)}`;
  }
  // Positioning words that were not found on a site are missing evidence, not evidence of a difference.
  const aud = subject.audience.length && cand.audience.length ? jaccard(subject.audience, cand.audience) : null;
  const customer = price !== null && aud !== null ? 0.6 * price + 0.4 * aud : (price ?? aud);
  comps.push({
    id: "customer",
    label: "Customer and pricing positioning",
    weight: w.customer,
    score: customer,
    note: [priceNote, aud !== null ? `Positioning overlap ${Math.round(aud * 100)}%` : ""].filter(Boolean).join("; ") || "Pricing and positioning were not visible on the site",
  });

  // Search intent overlap, from observed results only.
  const serp = opts.serp ?? null;
  const intent = serp && serp.queriesSampled > 0 ? Math.min(1, serp.appearances / Math.max(1, Math.ceil(serp.queriesSampled * 0.5))) : null;
  comps.push({
    id: "intent",
    label: "Search intent overlap",
    weight: w.intent,
    score: intent,
    note: serp && serp.queriesSampled > 0 ? `Appeared in ${serp.appearances} of ${serp.queriesSampled} sampled searches` : "Search results were not sampled, so this was not measured",
  });

  const measured = comps.filter((c) => c.score !== null);
  const totalW = comps.reduce((s, c) => s + c.weight, 0);
  const measuredW = measured.reduce((s, c) => s + c.weight, 0);
  const total = measuredW > 0 ? measured.reduce((s, c) => s + c.weight * (c.score as number), 0) / measuredW : 0;
  const coverage = totalW > 0 ? measuredW / totalW : 0;
  return { total: Math.round(total * 100) / 100, components: comps, coverage, lowConfidence: coverage < 0.6, intentMeasured: intent !== null };
}

export { topTerms };
