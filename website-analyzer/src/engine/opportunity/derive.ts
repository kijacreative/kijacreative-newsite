import type { Comparison } from "../scoring/compare";
import { SAME_OBSERVATION } from "../scoring/observations";
import type { CategoryId, IndustryProfile, RuleResult, SiteScore } from "../scoring/types";
import type { OpportunityPoint, RecommendationView, RoadmapBucketId } from "../reports/types";
import { effortFor, FEASIBILITY, isPlatformControlled, type Effort } from "./effort";

/**
 * Turns scored checks and the like-for-like comparison into prioritised opportunities and a roadmap.
 * Deterministic and explainable: every number has its working in `basis`. No revenue, ranking or
 * conversion claims are made here; benefits are described qualitatively and success is a re-test.
 */

export type ServicePackageConfig = { key: string; name: string; publicDescription: string; addresses: { categories: CategoryId[]; ruleIds: string[] }; active: boolean };

export type DeriveInput = {
  score: SiteScore;
  profile: IndustryProfile;
  comparison?: Comparison;
  subjectKey: string;
  peerLabels: Record<string, string>;
  packages: ServicePackageConfig[];
  effortOverrides?: Record<string, Effort>;
  /** Set when the site runs on a hosted storefront, so fixes to what the platform controls are marked as depending on it. */
  hostedStorefront?: { platform: string };
};

export type Opportunity = OpportunityPoint & {
  group: RuleResult["group"];
  ruleIds: string[];
  evidenceIds: string[];
  effort: Effort;
  pointsAtStake: number;
  worst: RuleResult;
  /** A plain sentence about how like-for-like peers do on this check. Null when no peer was compared. */
  peerNote: string | null;
  /** True when the fix lives in something a hosted platform controls, so the effort holds only if the platform allows it. */
  platformDependent: boolean;
};

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Below this a check is considered good enough not to generate an opportunity. */
export const OPPORTUNITY_THRESHOLD = 0.85;
/** A swing of this many points on the 100-point score is treated as the maximum impact. */
export const FULL_IMPACT_POINTS = 4;

export function deriveOpportunities(input: DeriveInput): Opportunity[] {
  const { score, profile, comparison } = input;
  const scoredCats = score.categories.filter((c) => c.score !== null);
  const catWeightTotal = scoredCats.reduce((s, c) => s + c.weight, 0) || 1;
  const catShare = (id: CategoryId) => (scoredCats.find((c) => c.id === id) ? (profile.categoryWeights[id] / catWeightTotal) * 100 : 0);
  const catRuleWeight = new Map<CategoryId, number>();
  for (const r of score.rules) if (r.status === "scored") catRuleWeight.set(r.category, (catRuleWeight.get(r.category) ?? 0) + r.weight);
  const maxCatWeight = Math.max(...Object.values(profile.categoryWeights));

  const rowByRule = new Map(comparison?.rows.map((r) => [r.ruleId, r] as const));
  const families = new Map<string, RuleResult[]>();
  for (const r of score.rules) {
    if (r.status !== "scored" || (r.score as number) >= OPPORTUNITY_THRESHOLD) continue;
    const list = families.get(r.signalFamily);
    if (list) list.push(r);
    else families.set(r.signalFamily, [r]);
  }

  // The same observation can be scored by two checks in different categories (reviews shown, payment badges shown,
  // contact details). It is one thing to fix, so it is one opportunity and its stake is counted once, not summed.
  const pointsOf = (list: RuleResult[]) => list.reduce((s, r) => s + (1 - (r.score as number)) * (r.weight / (catRuleWeight.get(r.category) ?? 1)) * catShare(r.category), 0);
  const mergedStake = new Map<string, number>();
  for (const group of SAME_OBSERVATION) {
    const present = group.filter((f) => families.has(f));
    if (present.length < 2) continue;
    const keep = present[0];
    const all = present.flatMap((f) => families.get(f) as RuleResult[]);
    mergedStake.set(keep, Math.max(...present.map((f) => pointsOf(families.get(f) as RuleResult[]))));
    for (const f of present.slice(1)) families.delete(f);
    families.set(keep, all);
  }

  const out: Opportunity[] = [];
  for (const [family, rules] of families) {
    const worst = [...rules].sort((a, b) => (a.score as number) - (b.score as number) || (a.ruleId < b.ruleId ? -1 : 1))[0];
    const pointsAtStake = mergedStake.get(family) ?? pointsOf(rules);
    const impact = clamp01(pointsAtStake / FULL_IMPACT_POINTS);

    const effort = effortFor(worst.ruleId, worst.category, input.effortOverrides);
    // On a hosted storefront a fix to something the platform controls is not ours to schedule, so it ranks lower and says so.
    const platformDependent = !!input.hostedStorefront && rules.some((r) => isPlatformControlled(r.ruleId));
    const feasibility = platformDependent ? Math.min(FEASIBILITY[effort], 0.4) : FEASIBILITY[effort];

    // Differentiation: open space (peers weak too) and catch-up (peers ahead), from like-for-like rows only.
    let differentiation = 0.5;
    let diffBasis = "No peer comparison was available for this check, so differentiation is neutral.";
    let peerNote: string | null = null;
    const rows = rules.map((r) => rowByRule.get(r.ruleId)).filter((r): r is NonNullable<typeof r> => !!r);
    if (rows.length) {
      const peerScores: number[] = [];
      let bestPeer = 0;
      let subjectScore = 0;
      for (const row of rows) {
        const peers = Object.entries(row.cells).filter(([k]) => k !== input.subjectKey).map(([, c]) => c.score);
        peerScores.push(...peers);
        bestPeer = Math.max(bestPeer, ...peers);
        subjectScore = Math.max(subjectScore, row.cells[input.subjectKey]?.score ?? 0);
      }
      const meanPeer = peerScores.reduce((a, b) => a + b, 0) / (peerScores.length || 1);
      // Two ways a check can set the business apart: open space (even the peers do it badly, so doing it well
      // stands out) and catch-up (a peer is clearly ahead, so closing the gap removes a visible disadvantage).
      differentiation = clamp01(Math.max(1 - meanPeer, bestPeer - subjectScore));
      const bestPct = Math.round(bestPeer * 100);
      // When nobody in the comparison does it, say that, rather than "the best peer reaches 0% against 0% here".
      diffBasis =
        bestPct <= 5
          ? `None of the compared businesses does this well either (the best scores ${bestPct}%, this business ${Math.round(subjectScore * 100)}%), so doing it would set the business apart.`
          : `Peers average ${Math.round(meanPeer * 100)}% on this check and the best peer reaches ${bestPct}% against ${Math.round(subjectScore * 100)}% here.`;
      peerNote = diffBasis;
    }

    // Relevance to this kind of business: the category's weight in the industry profile and any rule emphasis.
    const mult = Math.max(...rules.map((r) => profile.ruleWeightMultipliers?.[r.ruleId] ?? 1));
    const relevance = clamp01((0.4 + 0.6 * (profile.categoryWeights[worst.category] / maxCatWeight)) * Math.min(1.25, mult));

    const priority = round2(0.35 * impact + 0.25 * feasibility + 0.2 * differentiation + 0.2 * relevance);
    out.push({
      key: family,
      title: worst.title,
      category: worst.category,
      group: worst.group,
      relevance: round2(relevance),
      differentiation: round2(differentiation),
      impact: round2(impact),
      feasibility,
      priority,
      basis: `About ${pointsAtStake.toFixed(1)} points of the measured part of the score are at stake; ${effort} effort${platformDependent ? `, if ${input.hostedStorefront?.platform} allows the change` : ""}. ${diffBasis}`,
      ruleIds: rules.map((r) => r.ruleId).sort(),
      evidenceIds: [...new Set(rules.flatMap((r) => r.evidenceIds))].sort(),
      effort,
      pointsAtStake: round2(pointsAtStake),
      worst,
      peerNote,
      platformDependent,
    });
  }
  return out.sort((a, b) => b.priority - a.priority || (a.key < b.key ? -1 : 1));
}

/* -------------------------------------- roadmap -------------------------------------- */

export const BUCKET_LABELS: Record<RoadmapBucketId, { label: string; description: string }> = {
  immediate: { label: "Immediate corrections", description: "Small fixes with clear evidence that can be done first." },
  website_brand: { label: "Website and brand improvements", description: "Changes to how the site looks, is built and presents the brand." },
  search: { label: "Search and discovery", description: "Making the business easier to find in search and in AI answers." },
  conversion: { label: "Conversion improvements", description: "Removing friction between a visit and a purchase or enquiry." },
  long_term: { label: "Longer-term growth", description: "Authority and reputation work that builds over months." },
};

export function bucketFor(o: Pick<Opportunity, "category" | "effort"> & { worst: Pick<RuleResult, "severity"> } & { platformDependent?: boolean }): RoadmapBucketId {
  if (!o.platformDependent && o.effort === "small" && ["medium", "high", "critical"].includes(o.worst.severity)) return "immediate";
  switch (o.category) {
    case "seo":
    case "aeo":
    case "geo":
      return o.effort === "small" && !o.platformDependent ? "immediate" : "search";
    case "conversion":
      return "conversion";
    case "design":
    case "technical":
      return "website_brand";
    case "authority":
      return "long_term";
  }
}

const WHY: Record<CategoryId, string> = {
  seo: "Search engines and customers use this to decide whether a page matches what someone is looking for.",
  technical: "Slow or broken pages frustrate visitors and can make the site harder for search engines to read.",
  aeo: "People increasingly ask direct questions. Pages that answer them plainly are easier to quote and easier to use.",
  geo: "AI assistants name a small set of businesses when asked for recommendations. Being described accurately and cited is what puts a business in that set.",
  design: "First impressions decide whether a visitor stays long enough to see what is on offer.",
  conversion: "Each missing detail on the path to buying or enquiring is a reason for a visitor to leave.",
  authority: "Customers and search engines look for signs that a business is real, established and trusted.",
};
const BENEFIT: Record<CategoryId, string> = {
  seo: "Clearer search listings and pages that match more of the searches that matter.",
  technical: "A faster, more reliable site that is easier for people and crawlers to use.",
  aeo: "More of the questions customers ask are answered directly on the site.",
  geo: "A better chance of being described accurately and cited when people ask AI tools.",
  design: "A clearer, more distinctive first impression and a stronger sense of brand.",
  conversion: "A smoother path from interest to purchase or enquiry.",
  authority: "Stronger signals that the business is established and trustworthy.",
};

const pct = (n: number) => `${Math.round(n * 100)}%`;

export type Roadmap = { buckets: Array<{ bucket: RoadmapBucketId; label: string; description: string; items: Array<Omit<RecommendationView, "id">> }>; fullRebuildJustified: boolean; rebuildNote: string };

/** A rebuild is recommended only when design, technical health and conversion are all weak AND the overall score is very low. */
export function fullRebuildJustified(score: SiteScore): boolean {
  const s = (id: CategoryId) => score.categories.find((c) => c.id === id)?.score;
  const [d, t, c] = [s("design"), s("technical"), s("conversion")];
  return typeof d === "number" && typeof t === "number" && typeof c === "number" && d < 40 && t < 40 && c < 40 && (score.overall ?? 100) < 45;
}

export function buildRoadmap(input: DeriveInput, opps: Opportunity[]): Roadmap {
  const rebuild = fullRebuildJustified(input.score);
  const items = opps.map((o): { bucket: RoadmapBucketId; rec: Omit<RecommendationView, "id"> } => {
    const w = o.worst;
    // The comparison quoted is the one for the check this card is about (its worst-scoring check); when that check was not
    // compared, the weakest compared check of the same observation, never whichever row happens to come first.
    const rowsOfCard = (input.comparison?.rows ?? []).filter((r) => o.ruleIds.includes(r.ruleId) && r.cells[input.subjectKey]);
    const row =
      rowsOfCard.find((r) => r.ruleId === w.ruleId) ??
      [...rowsOfCard].sort((a, b) => a.cells[input.subjectKey].score - b.cells[input.subjectKey].score || (a.ruleId < b.ruleId ? -1 : 1))[0];
    let competitorComparison: string | null = null;
    if (row) {
      const peers = Object.entries(row.cells).filter(([k]) => k !== input.subjectKey).sort((a, b) => b[1].score - a[1].score);
      const best = peers[0];
      if (best) {
        const mine = row.cells[input.subjectKey];
        competitorComparison =
          best[1].score - mine.score > 0.05
            ? `${input.peerLabels[best[0]] ?? best[0]} scores ${pct(best[1].score)} on this check (${best[1].measuredLabel}) against ${pct(mine.score)} here.`
            : `Comparable peers score about the same (${pct(best[1].score)} at best), so this is an opening to stand out rather than catch up.`;
      }
    }
    const pkg = input.packages.find((p) => p.active && (p.addresses.ruleIds.some((id) => o.ruleIds.includes(id)) || p.addresses.categories.includes(o.category)));
    // How sure we are of this one measurement. Overall coverage describes the score, not a single finding,
    // so it is not multiplied in: "0 of 10 product pages show a review widget" is not doubtful because
    // speed could not be measured elsewhere.
    const conf = w.confidence ?? 0;
    return {
      bucket: bucketFor(o),
      rec: {
        bucket: bucketFor(o),
        title: o.title,
        whatIsWrong: w.measuredLabel ?? o.title,
        evidence: o.evidenceIds.slice(0, 4).map((evidenceId) => ({ evidenceId, excerpt: w.measuredLabel ?? "" })),
        whyItMatters: WHY[o.category],
        competitorComparison,
        solution: `${o.platformDependent ? `This sits in what the ${input.hostedStorefront?.platform} platform controls, so ask the provider whether it can be changed before planning work. ` : ""}${w.recommendation ?? "Review this check and address the gap shown."}`,
        effort: o.effort,
        expectedBenefit: BENEFIT[o.category],
        confidence: round2(conf),
        successMeasure: `Re-test: "${o.title}" reaches at least ${pct(OPPORTUNITY_THRESHOLD)} (currently ${pct(w.score as number)}).`,
        servicePackage: pkg ? { key: pkg.key, name: pkg.name, description: pkg.publicDescription } : undefined,
        targetedFix: !rebuild,
      },
    };
  });

  const order: RoadmapBucketId[] = ["immediate", "website_brand", "search", "conversion", "long_term"];
  return {
    buckets: order.map((b) => ({ bucket: b, ...BUCKET_LABELS[b], items: items.filter((i) => i.bucket === b).map((i) => i.rec) })).filter((b) => b.items.length),
    fullRebuildJustified: rebuild,
    rebuildNote: rebuild
      ? "Design, technical health and conversion are all weak and the overall score is very low, so a rebuild is worth considering alongside targeted fixes."
      : "The evidence supports targeted improvements. Nothing here requires replacing the whole website.",
  };
}

export function toOpportunityPoints(opps: Opportunity[]): OpportunityPoint[] {
  return opps.map(({ key, title, category, relevance, differentiation, impact, feasibility, priority, basis }) => ({ key, title, category, relevance, differentiation, impact, feasibility, priority, basis }));
}
