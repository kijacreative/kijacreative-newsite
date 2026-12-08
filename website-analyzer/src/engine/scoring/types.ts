import type { EvidenceBundle } from "../core/evidence";
import type { EvidenceKind, IndustryId } from "../core/evidence-kinds";
import type { DataMode } from "../core/provenance";

/** The seven scored categories, in display order. Weights live in the methodology and industry profiles. */
export const CATEGORY_IDS = ["seo", "technical", "aeo", "geo", "design", "conversion", "authority"] as const;
export type CategoryId = (typeof CATEGORY_IDS)[number];

/**
 * Three separate readings that are shown side by side and never blended:
 * readiness (is the site well built), visibility (are we observed in search and AI),
 * commercial (does the site help someone buy or enquire).
 */
export const GROUP_IDS = ["readiness", "visibility", "commercial"] as const;
export type GroupId = (typeof GROUP_IDS)[number];

export type Severity = "info" | "low" | "medium" | "high" | "critical";
export type Impact = "minor" | "moderate" | "major";

export type BusinessModel = "local_physical" | "local_service" | "national_ecommerce" | "regional" | "online_service" | "unknown";

export type SiteContext = {
  siteKey: string;
  label: string;
  domain: string;
  industry: IndustryId;
  businessModel: BusinessModel;
  platform?: string;
};

export type RuleContext = { bundle: EvidenceBundle; site: SiteContext; now: string };

export type Applicability = { applies: true } | { applies: false; reason: string };

export type RuleOutcome =
  | {
      status: "scored";
      /** 0..1, where 1 is the best the rule can express. */
      score: number;
      /** The raw measured value, for display and audit. */
      measured: string | number | boolean | null;
      /** A human sentence: "Title is 112 characters; Google typically shows about 60". */
      measuredLabel: string;
      evidenceIds: string[];
      affectedUrls: string[];
      /** 0..1, how much we trust this measurement. */
      confidence: number;
      /** Test conditions that must match for two results to be compared like for like. */
      conditions?: string;
    }
  | { status: "unavailable"; reason: string }
  | { status: "not_applicable"; reason: string };

export type RuleDef = {
  /** Stable, dotted: "seo.title.length". Never reused for a different meaning. */
  id: string;
  version: number;
  category: CategoryId;
  group: GroupId;
  title: string;
  /** Relative weight inside its category. Must be > 0. */
  weight: number;
  impact: Impact;
  /**
   * Names the underlying signal. A signal family may belong to ONE category only,
   * which is how the registry guarantees SEO, AEO and GEO never double count.
   */
  signalFamily: string;
  /** Published verbatim on the methodology page. */
  methodology: string;
  /** Where the standard comes from: an official guide, a spec, or "Kija heuristic". */
  source: string;
  /** Evidence kinds the rule reads. Used to explain what is missing when unavailable. */
  needs: EvidenceKind[];
  /** Key for like-for-like comparison. Defaults to id. */
  comparabilityKey?: string;
  applicability?: (ctx: RuleContext) => Applicability;
  evaluate: (ctx: RuleContext) => RuleOutcome;
  /** What to do about it. Receives the scored outcome. */
  recommend: (o: Extract<RuleOutcome, { status: "scored" }>) => string;
};

export type RuleResult = {
  ruleId: string;
  ruleVersion: number;
  category: CategoryId;
  group: GroupId;
  title: string;
  /** Effective weight after the industry profile multiplier. */
  weight: number;
  signalFamily: string;
  status: "scored" | "unavailable" | "not_applicable";
  score: number | null;
  points: number | null;
  measured: string | number | boolean | null;
  measuredLabel: string | null;
  methodology: string;
  source: string;
  evidenceIds: string[];
  affectedUrls: string[];
  timestamp: string;
  confidence: number | null;
  applicable: boolean;
  applicabilityReason: string | null;
  severity: Severity;
  recommendation: string | null;
  reason: string | null;
  conditions: string;
  comparabilityKey: string;
  dataModes: DataMode[];
};

export type ScoreBand = { min: number; id: "exceptional" | "strong" | "competitive" | "significant_opportunities" | "substantial_weaknesses"; label: string };

export type IndustryProfile = {
  id: IndustryId;
  label: string;
  version: string;
  /** Category weights, summing to 100. */
  categoryWeights: Record<CategoryId, number>;
  /** Multipliers applied to a rule's weight, keyed by rule id. 0 is not allowed; use disabledRules. */
  ruleWeightMultipliers?: Record<string, number>;
  /** Rules that do not apply to this industry: reported as not applicable, never as zero. */
  disabledRules?: Record<string, string>;
  /** Why a rule is up- or down-weighted for this industry. Published on the methodology page. */
  ruleNotes?: Record<string, string>;
  /** Plain-language reason for the weighting, published on the methodology page. */
  rationale: string;
};

export type Methodology = {
  version: string;
  name: string;
  /** Default category weights when no profile is supplied. */
  baseWeights: Record<CategoryId, number>;
  categoryLabels: Record<CategoryId, string>;
  bands: ScoreBand[];
  /** A category with less measured coverage than this shows no score. */
  minCategoryCoverage: number;
  /** An overall score needs at least this coverage across the weighted categories. */
  minOverallCoverage: number;
  /** Rounded confidence labels. */
  confidenceLabels: { high: number; medium: number };
};

export type CategoryScore = {
  id: CategoryId;
  label: string;
  /** Profile weight for this category. */
  weight: number;
  /** 0..100, or null when there is too little measured coverage. */
  score: number | null;
  coverage: number;
  confidence: number | null;
  scoredCount: number;
  unavailableCount: number;
  notApplicableCount: number;
  suppressedReason: string | null;
};

export type GroupScore = { id: GroupId; score: number | null; coverage: number; scoredCount: number; unavailableCount: number };

export type SiteScore = {
  methodologyVersion: string;
  profileId: IndustryId;
  profileVersion: string;
  computedAt: string;
  siteKey: string;
  /** 0..100 integer, or null when coverage is too low to publish one. */
  overall: number | null;
  band: ScoreBand | null;
  partial: boolean;
  overallSuppressedReason: string | null;
  coverage: number;
  confidence: number | null;
  confidenceLabel: "high" | "medium" | "low" | null;
  categories: CategoryScore[];
  groups: GroupScore[];
  rules: RuleResult[];
  /** True only when every scored rule rests on live or cached measurements, not demo data. */
  isLive: boolean;
  dataModes: DataMode[];
};
