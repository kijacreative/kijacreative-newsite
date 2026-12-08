import { topTerms, type BusinessProfile } from "./profile";
import type { RelevanceResult } from "./relevance";

export type PeerClass = "direct" | "search" | "aspirational";
export type CandidateOrigin = "auto" | "operator" | "analyst";

/** Marketplaces, platforms and directories show up in results but are not like-for-like peers. */
const AGGREGATORS = new Set(
  "amazon.com etsy.com ebay.com walmart.com target.com teepublic.com redbubble.com zazzle.com society6.com spreadshirt.com printful.com cafepress.com aliexpress.com temu.com shein.com wish.com pinterest.com facebook.com instagram.com tiktok.com youtube.com x.com twitter.com reddit.com quora.com yelp.com tripadvisor.com wikipedia.org linkedin.com medium.com nytimes.com forbes.com bing.com google.com yahoo.com bbb.org angi.com thumbtack.com homeadvisor.com healthgrades.com zocdoc.com opentable.com doordash.com ubereats.com grubhub.com".split(" "),
);
/** Large national or global operators. Never a "direct" peer of a small business without a stated justification. */
const LARGE_BRANDS = new Set(
  "bootbarn.com tractorsupply.com homedepot.com lowes.com nike.com adidas.com gap.com oldnavy.com hm.com zara.com uniqlo.com levi.com wrangler.com cavenders.com sheplers.com basspro.com cabelas.com dickssportinggoods.com costco.com kohls.com macys.com nordstrom.com jcpenney.com".split(" "),
);
export const isAggregator = (domain: string) => AGGREGATORS.has(domain.toLowerCase());
export const isLargeBrand = (domain: string) => LARGE_BRANDS.has(domain.toLowerCase());

export const SCALE_RATIO_LIMIT = 8;
export type SizeComparison = { ratio: number; basis: "all_urls" | "non_product_urls" };
/**
 * Candidate site size relative to the subject, from sitemap URL counts. Null when either is unknown.
 * Some hosted platforms keep every product page out of the sitemap. When either sitemap does that, the totals
 * are not comparable (one lists a catalogue, the other does not), so both are counted without product pages.
 */
export function sizeRatio(subject: BusinessProfile, cand: BusinessProfile): SizeComparison | null {
  if (!subject.sitemapUrls || !cand.sitemapUrls) return null;
  if (subject.productsOutsideSitemap || cand.productsOutsideSitemap) {
    const s = subject.sitemapUrls - (subject.productCount ?? 0);
    const c = cand.sitemapUrls - (cand.productCount ?? 0);
    return s > 0 && c > 0 ? { ratio: c / s, basis: "non_product_urls" } : null;
  }
  return { ratio: cand.sitemapUrls / subject.sitemapUrls, basis: "all_urls" };
}
export function scaleMismatch(subject: BusinessProfile, cand: BusinessProfile): { mismatch: boolean; why?: string } {
  if (isLargeBrand(cand.domain)) return { mismatch: true, why: "a large national retailer or brand" };
  const size = sizeRatio(subject, cand);
  // Strictly beyond the limit: a ratio sitting exactly on it is borderline, and borderline is not a reason to exclude.
  if (size && (size.ratio > SCALE_RATIO_LIMIT || size.ratio < 1 / SCALE_RATIO_LIMIT)) {
    const bigger = size.ratio >= 1;
    const n = Math.round(bigger ? size.ratio : 1 / size.ratio);
    return { mismatch: true, why: `its sitemap lists about ${n} times as ${bigger ? "many" : "few"} pages${size.basis === "non_product_urls" ? " (product pages left out of both counts)" : ""}` };
  }
  return { mismatch: false };
}

const KIDS_WORDS = ["kids", "youth", "baby"];
const ADULT_WORDS = ["men", "mens", "women", "womens", "family", "families"];
/** A store whose own words place it with children (baby, kids, youth) and with no adult range beside them. */
const sellsToChildrenOnly = (p: BusinessProfile) => p.audience.some((w) => KIDS_WORDS.includes(w)) && !p.audience.some((w) => ADULT_WORDS.includes(w));
/** One store is for children's wear and the other is not: the buyer and the product differ, whatever else matches. */
export function customerMismatch(subject: BusinessProfile, cand: BusinessProfile): { mismatch: boolean; why?: string } {
  const a = sellsToChildrenOnly(subject);
  const b = sellsToChildrenOnly(cand);
  if (a === b) return { mismatch: false };
  return { mismatch: true, why: b ? "it sells baby and children's wear, so its customer is a parent buying for a child" : "it sells to adults, and the business being compared sells baby and children's wear" };
}

export type PeerClassification = { class: PeerClass | "excluded"; reason: string; needsJustification: boolean };

/** Most references to stronger brands in one comparison. */
export const MAX_ASPIRATIONAL = 2;
export const DIRECT_MIN_RELEVANCE = 0.55;
export const SEARCH_MIN_RELEVANCE = 0.35;

export function classifyPeer(args: { subject: BusinessProfile; cand: BusinessProfile; relevance: RelevanceResult; intentOverlap: number | null; requested?: PeerClass }): PeerClassification {
  const { subject, cand, relevance } = args;
  if (isAggregator(cand.domain)) return { class: "excluded", reason: "A marketplace, platform or directory, not a business to compare like for like", needsJustification: false };
  const scale = scaleMismatch(subject, cand);
  const product = relevance.components.find((c) => c.id === "product")?.score ?? 0;
  const searchOverlap = (args.intentOverlap ?? 0) >= 0.3;

  if (args.requested === "aspirational") return { class: "aspirational", reason: "Marked as an aspirational reference by an analyst or operator", needsJustification: true };

  const customer = customerMismatch(subject, cand);
  if (customer.mismatch) return { class: "excluded", reason: `Not a like-for-like peer: ${customer.why}`, needsJustification: false };
  if (scale.mismatch) {
    if (searchOverlap) return { class: "search", reason: `Appears in the same searches but is not a like-for-like peer: ${scale.why}`, needsJustification: false };
    return { class: "excluded", reason: `Not a like-for-like peer: ${scale.why}`, needsJustification: false };
  }
  if (relevance.total >= DIRECT_MIN_RELEVANCE && (subject.industry === cand.industry || product >= 0.25)) {
    return { class: "direct", reason: `Comparable products, market and business model (relevance ${relevance.total.toFixed(2)})`, needsJustification: false };
  }
  if (searchOverlap || relevance.total >= SEARCH_MIN_RELEVANCE) {
    return { class: "search", reason: searchOverlap ? "Competes for the same searches but is less similar as a business" : `Relevance ${relevance.total.toFixed(2)}, below the ${DIRECT_MIN_RELEVANCE.toFixed(2)} needed for a direct peer`, needsJustification: false };
  }
  // Say what drove the number, so a person can judge the call and override it with a written reason if they disagree.
  const drivers = relevance.components
    .filter((c) => c.score !== null && c.weight >= 15)
    .sort((a, b) => b.weight * (1 - (b.score as number)) - a.weight * (1 - (a.score as number)))
    .slice(0, 2)
    // The product note lists the words the two have in common, which is evidence of overlap, not a reason for a low score.
    .map((c) => (c.id === "product" ? `only ${Math.round((c.score as number) * 100)}% of the product vocabulary in common` : c.note.split(";")[0].trim()))
    .filter((n, i, all) => n.length > 0 && all.indexOf(n) === i);
  const because = drivers.length ? `: ${drivers.join("; ")}` : "";
  return { class: "excluded", reason: `Not similar enough to compare fairly (relevance ${relevance.total.toFixed(2)}${because})`, needsJustification: false };
}

export type ScoredCandidate = {
  profile: BusinessProfile;
  relevance: RelevanceResult;
  classification: PeerClassification;
  /** Quick-scan growth score, if the candidate could be measured. */
  growthScore: number | null;
  origin: CandidateOrigin;
  sources: Array<{ url: string; title?: string; retrievedAt: string; kind: string }>;
  /** Free text from the person who added it, required for aspirational or scale-mismatched picks. */
  justification?: string;
};

export type SelectedPeer = ScoredCandidate & { class: PeerClass; rationale: string; strongestComparable: boolean };
export type RejectedCandidate = { domain: string; name: string; reason: string };

export type SelectionResult = { selected: SelectedPeer[]; rejected: RejectedCandidate[]; strongestKey: string | null; notes: string[] };

/** "Search competitor" claims an observation of shared searches, so it is used only when search results were sampled. */
export function peerClassLabel(cls: PeerClass, intentMeasured: boolean): string {
  return cls === "direct" ? "Direct peer" : cls === "search" ? (intentMeasured ? "Search competitor" : "Partly similar business") : "Aspirational reference";
}

export function explainSelection(subject: BusinessProfile, c: ScoredCandidate, cls: PeerClass): string {
  const shared = topTerms({ ...subject, terms: Object.fromEntries(Object.entries(subject.terms).filter(([k]) => c.profile.terms[k])) }, 4);
  const parts: string[] = [];
  const label = peerClassLabel(cls, c.relevance.intentMeasured);
  parts.push(`${label}: ${c.classification.reason}.`);
  // "long" next to "long sleeve" reads as noise: keep a term only when no longer shared term contains it.
  const distinct = shared.filter((t) => !shared.some((o) => o !== t && o.length > t.length && o.split(" ").includes(t)));
  if (distinct.length) parts.push(`Both feature ${distinct.join(", ")}.`);
  const geo = c.relevance.components.find((x) => x.id === "geography");
  if (geo?.score !== null && geo?.note) parts.push(`${geo.note}.`);
  const cust = c.relevance.components.find((x) => x.id === "customer");
  if (cust?.score !== null && cust?.note && /price/i.test(cust.note)) parts.push(`${cust.note.split(";")[0]}.`);
  if (cls === "aspirational" && c.justification) parts.push(`Included because: ${c.justification}`);
  if (c.relevance.lowConfidence) parts.push("Some comparison factors could not be measured, so this match is less certain.");
  return parts.join(" ");
}

const medianOf = (xs: number[]) => {
  const v = [...xs].sort((a, b) => a - b);
  return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null;
};

/**
 * Chooses three to five comparison businesses. Relevance decides who is eligible; performance never does.
 * A comparison made only of businesses that outperform the subject would be misleading, so when every
 * selected direct peer outscores the subject, a comparable direct peer at or below the shortlist median
 * is swapped in if one exists. The strongest comparable performer is then flagged separately.
 */
export function selectPeers(subject: BusinessProfile, candidates: ScoredCandidate[], opts: { subjectScore?: number | null; min?: number; max?: number } = {}): SelectionResult {
  const min = opts.min ?? 3;
  const max = opts.max ?? 5;
  const notes: string[] = [];
  const rejected: RejectedCandidate[] = [];
  const seen = new Set<string>();
  const pool: ScoredCandidate[] = [];
  for (const c of [...candidates].sort((a, b) => b.relevance.total - a.relevance.total || (a.profile.domain < b.profile.domain ? -1 : 1))) {
    if (c.profile.domain === subject.domain || seen.has(c.profile.domain)) continue;
    seen.add(c.profile.domain);
    if (c.classification.class === "excluded") {
      rejected.push({ domain: c.profile.domain, name: c.profile.name, reason: c.classification.reason });
      continue;
    }
    if (c.classification.needsJustification && (c.justification ?? "").trim().length < 20) {
      rejected.push({ domain: c.profile.domain, name: c.profile.name, reason: "An aspirational reference needs a written justification of at least 20 characters" });
      continue;
    }
    pool.push(c);
  }

  const direct = pool.filter((c) => c.classification.class === "direct");
  const search = pool.filter((c) => c.classification.class === "search");
  const aspirational = pool.filter((c) => c.classification.class === "aspirational");

  const reserve = { search: search.length ? 1 : 0, aspirational: aspirational.length ? 1 : 0 };
  // Direct peers get every slot not held for the one search and one aspirational reference, but never fewer than min when available.
  const directSlots = Math.max(Math.min(direct.length, min), max - reserve.search - reserve.aspirational);
  let pickedDirect = direct.slice(0, Math.min(directSlots, max));

  // Representativeness: do not let the comparison be only outperformers.
  const subjectScore = opts.subjectScore ?? null;
  const measuredDirect = direct.filter((c) => c.growthScore !== null);
  if (subjectScore !== null && pickedDirect.length >= 2 && pickedDirect.every((c) => c.growthScore !== null && (c.growthScore as number) > subjectScore)) {
    const med = medianOf(measuredDirect.map((c) => c.growthScore as number));
    const swapIn = direct.filter((c) => !pickedDirect.includes(c) && c.growthScore !== null && med !== null && (c.growthScore as number) <= med && c.relevance.total >= 0.5)
      .sort((a, b) => b.relevance.total - a.relevance.total)[0];
    if (swapIn) {
      const out = pickedDirect[pickedDirect.length - 1];
      pickedDirect = [...pickedDirect.slice(0, -1), swapIn];
      notes.push(`${swapIn.profile.name} replaced ${out.profile.name} so the comparison includes a representative peer and not only businesses that outscore ${subject.name}.`);
    } else {
      notes.push("Every selected direct peer scores above the subject, and no comparable peer scoring lower was available. Read the comparison with that in mind.");
    }
  }

  const picked: Array<[ScoredCandidate, PeerClass]> = [
    ...pickedDirect.map((c) => [c, "direct"] as [ScoredCandidate, PeerClass]),
    ...search.slice(0, reserve.search).map((c) => [c, "search"] as [ScoredCandidate, PeerClass]),
    ...aspirational.slice(0, reserve.aspirational).map((c) => [c, "aspirational"] as [ScoredCandidate, PeerClass]),
  ].slice(0, max);

  // Free slots go to the next most relevant candidates rather than staying empty, but references to
  // stronger brands are capped so the comparison stays mostly like for like.
  const countOf = (k: PeerClass) => picked.filter(([, cls]) => cls === k).length;
  const cappedOut = new Set<ScoredCandidate>();
  for (const c of pool) {
    if (picked.length >= max) break;
    if (picked.some(([p]) => p === c)) continue;
    const cls = c.classification.class as PeerClass;
    if (cls === "aspirational" && countOf("aspirational") >= MAX_ASPIRATIONAL) {
      cappedOut.add(c);
      continue;
    }
    picked.push([c, cls]);
  }

  for (const c of pool) {
    if (picked.some(([p]) => p === c)) continue;
    rejected.push({
      domain: c.profile.domain,
      name: c.profile.name,
      reason: cappedOut.has(c)
        ? `Comparable, but at most ${MAX_ASPIRATIONAL} aspirational references are used so the comparison stays mostly like for like; lower relevance than those selected`
        : `Comparable, but the comparison is limited to ${max} businesses; lower relevance than those selected`,
    });
  }

  const reviewed = seen.size - (seen.has(subject.domain) ? 1 : 0);
  const directCount = picked.filter(([, k]) => k === "direct").length;
  const referenceNames = picked.filter(([, k]) => k === "aspirational").map(([c]) => c.profile.name);
  if (directCount === 0 && picked.length > 0) {
    notes.push(
      `None of the ${reviewed} business${reviewed === 1 ? "" : "es"} reviewed met the bar for a direct peer: similar products, customer and size, with a relevance of ${DIRECT_MIN_RELEVANCE.toFixed(2)} or more. The comparison uses the closest of them, each labelled by how it differs.${referenceNames.length ? ` ${referenceNames.join(" and ")} ${referenceNames.length === 1 ? "is" : "are"} marked as aspirational: a gap to ${referenceNames.length === 1 ? "it" : "them"} shows what a more established brand does, not a like-for-like shortfall.` : ""}`,
    );
  } else if (directCount < min) {
    notes.push(`Only ${directCount} of the ${reviewed} businesses reviewed met the bar for a direct peer. The rest of the comparison set is labelled by how each differs, not called comparable.`);
  }

  const strongest = picked
    .filter(([c, k]) => k === "direct" && c.relevance.total >= DIRECT_MIN_RELEVANCE && c.growthScore !== null)
    .sort((a, b) => (b[0].growthScore as number) - (a[0].growthScore as number))[0]?.[0];

  const selected: SelectedPeer[] = picked.map(([c, cls]) => ({ ...c, class: cls, rationale: explainSelection(subject, c, cls), strongestComparable: c === strongest }));
  return { selected, rejected, strongestKey: strongest?.profile.domain ?? null, notes };
}
