/**
 * The report view model. A published report stores one of these as a frozen JSON
 * document, so it never changes when the engine does. UI components render this
 * and nothing else: they do not query the database and do not recompute scores.
 *
 * Rules the builder and the UI both follow:
 *  - A number is shown only if it was measured. `null` renders as "not measured", with the reason.
 *  - Every figure carries its data mode. Demo, manual, cached and estimated data are labelled.
 *  - Nothing in `internal` ever appears in a public render. `internal` is stripped by `toPublic()`.
 *  - Text that came from a third party (page text, AI answers) is stored as plain text and rendered as text.
 */
import type { DataMode } from "../core/provenance";
import type { DesignCriterionId, IndustryId, PageType } from "../core/evidence-kinds";
import type { CategoryId, GroupId, ScoreBand, Severity } from "../scoring/types";

export const REPORT_SCHEMA_VERSION = 1;

export type Notice = {
  level: "info" | "caution" | "limitation";
  /** Short, plain language. */
  text: string;
  /** Where in the report it applies, for example "search", "ai", "performance". */
  area?: string;
};

export type ReportAudience = "public" | "client" | "internal";

export type SubjectView = {
  name: string;
  url: string;
  domain: string;
  industry: { id: IndustryId; label: string; confidence: number; basis: string[]; correctedByOperator: boolean };
  businessModel: string;
  /** One neutral sentence describing what was analysed. */
  description: string;
  platform?: string;
  logoShotKey?: string;
};

export type ScopeView = {
  level: "quick" | "competitive" | "growth";
  levelLabel: string;
  analysedAt: string;
  pagesAnalysed: number;
  pagesBlocked: number;
  competitorsCompared: number;
  /** For example: "Mobile: Lighthouse 13.7.0, simulated slow 4G, 4x CPU. Desktop: Lighthouse desktop preset." */
  testConditions: string[];
  /** Cached results carry their age and are labelled. */
  cachedFrom?: { analysedAt: string; ageDays: number };
};

export type CategoryView = {
  id: CategoryId;
  label: string;
  weight: number;
  score: number | null;
  coverage: number;
  /** Checks of this category that were measured, and those that apply to the business (measured or not), so a label can count checks. */
  measuredChecks: number;
  applicableChecks: number;
  confidence: number | null;
  suppressedReason: string | null;
  /** The best one-line reading of this category, built deterministically from its rules. */
  reading: string;
};

export type ScoreView = {
  overall: number | null;
  band: ScoreBand | null;
  coverage: number;
  confidence: number | null;
  confidenceLabel: "high" | "medium" | "low" | null;
  partial: boolean;
  suppressedReason: string | null;
  categories: CategoryView[];
  /** Three separate readings, never blended into one number. */
  readings: Array<{ id: GroupId; label: string; score: number | null; coverage: number; description: string }>;
  methodologyVersion: string;
  profileLabel: string;
};

export type EvidenceRefView = {
  id: string;
  kind: string;
  label: string;
  url?: string;
  mode: DataMode;
  provider: string;
  collectedAt: string;
  /** Short plain-text excerpt: a title, a measured value, a query. Never raw HTML. */
  excerpt?: string;
};

export type FindingView = {
  ruleId: string;
  title: string;
  category: CategoryId;
  group: GroupId;
  severity: Severity;
  status: "scored" | "unavailable" | "not_applicable";
  score: number | null;
  measuredLabel: string | null;
  reason: string | null;
  recommendation: string | null;
  affectedUrls: string[];
  evidenceIds: string[];
  confidence: number | null;
  dataModes: DataMode[];
  methodology: string;
  source: string;
};

/* ------------------------------ comparison ------------------------------ */

export type PeerClass = "direct" | "search" | "aspirational";

export type CompetitorView = {
  key: string;
  name: string;
  url: string;
  domain: string;
  class: PeerClass;
  relevance: number;
  /** product 30, geography 20, business model 20, customer and pricing 15, search intent 15 */
  /** `score` is null for a factor that could not be measured: it is shown as not measured and left out of the total. */
  breakdown: Array<{ id: string; label: string; weight: number; score: number | null; note: string }>;
  /** Share of the factor weight that could be measured (0..1). Below 0.6 the match is partial. */
  relevanceCoverage?: number;
  /** True only when search results were sampled, which is what the "search competitor" label rests on. */
  searchMeasured?: boolean;
  /** Why this business was chosen as a peer, in plain language. */
  rationale: string;
  sources: Array<{ url: string; title?: string; retrievedAt: string }>;
  strongestComparable: boolean;
  /** Present when we could not measure this peer well enough to compare it fairly. */
  notComparableReason?: string;
  origin: "auto" | "operator" | "analyst";
};

export type RadarSeries = { key: string; label: string; role: "subject" | "peer"; values: Record<CategoryId, number | null> };

export type HeatmapView = {
  rows: Array<{ id: string; label: string; category: CategoryId; weight: number }>;
  cols: Array<{ key: string; label: string; role: "subject" | "peer" }>;
  /** cells[row][col], 0..1 or null where not measured on that site. */
  cells: Array<Array<{ score: number | null; label: string | null }>>;
};

export type RankedBar = { key: string; label: string; role: "subject" | "peer"; value: number | null; band: ScoreBand | null; rank: number | null };

export type ComparisonView = {
  /** Distinct things observed among the shared checks: what the tallies count. */
  sharedChecks: number;
  /** Shared checks as scored, counting a thing seen from two categories twice, which is what the category scores use. */
  sharedRules: number;
  /** Checks that look at the same thing from a second category: scored there, counted once in tallies. */
  twinChecks: Array<{ title: string; category: CategoryId; sameAs: string; sameAsCategory: CategoryId }>;
  /** How much of each category the comparison could use, so "not compared" is told apart from "not measured". */
  categoryComparison: Array<{ id: CategoryId; sharedChecks: number; applicableChecks: number; compared: boolean; /** The analysed site has its own score for the category, so a missing comparison is "not compared", not "not measured". */ subjectScored: boolean; limitedBy: string | null }>;
  subjectChecks: number;
  radar: RadarSeries[];
  bars: RankedBar[];
  heatmap: HeatmapView;
  /** Plain statements, each backed by a row: where the subject leads, trails, ties. */
  /**
   * `subjectResult` and `bestPeerResult` are what was measured on each side, in words. `delta` is in score
   * units (0 to 1): positive when the subject is ahead, negative when it is behind.
   */
  leads: Array<{ ruleId: string; title: string; category: CategoryId; subjectResult: string; bestPeerResult: string; bestPeerKey: string; bestPeerName: string; delta: number }>;
  trails: Array<{ ruleId: string; title: string; category: CategoryId; subjectResult: string; bestPeerResult: string; bestPeerKey: string; bestPeerName: string; delta: number }>;
  ties: number;
  excluded: Array<{ title: string; reason: string }>;
  notComparable: Array<{ key: string; label: string; reason: string }>;
  strongestPeerKey: string | null;
  /** Share of the weighted checks the shared set covers, and whether it is enough to publish an overall figure per site. */
  sharedCoverage?: number;
  overallPublishable?: boolean;
  /** Always shown with the comparison. */
  fairnessNote: string;
};

export type OpportunityPoint = {
  key: string;
  title: string;
  category: CategoryId;
  relevance: number;
  differentiation: number;
  impact: number;
  feasibility: number;
  priority: number;
  basis: string;
};

/* ------------------------- search, AI, visual, journey ------------------------- */

export type SearchView = {
  provider: string;
  mode: DataMode;
  queries: Array<{
    query: string;
    intent: string;
    location: string;
    device: "mobile" | "desktop";
    depth: number;
    fetchedAt: string;
    subjectRank: number | null;
    /** Who showed up in the sampled results, top few, including the subject if present. */
    topResults: Array<{ rank: number; domain: string; title?: string; isSubject: boolean; isTrackedPeer: boolean }>;
    features: string[];
  }>;
  /** Invisible Customer Test: discovery scenarios where a genuine customer would search. */
  invisibleCustomer?: Array<{
    scenario: string;
    query: string;
    branded: boolean;
    subjectFound: boolean;
    appearedInstead: string[];
    note: string;
  }>;
  summary: { sampled: number; subjectPresent: number; brandedPresent: number; nonBrandedPresent: number; nonBrandedSampled: number };
  caveat: string;
};

export type AiView = {
  platforms: Array<{
    platform: string;
    mode: string;
    provider: string;
    prompts: number;
    mentionRate: number | null;
    recommendRate: number | null;
    citationRate: number | null;
  }>;
  answers: Array<{
    platform: string;
    mode: string;
    prompt: string;
    geo?: string;
    timestamp: string;
    /** Plain text, capped. Third-party content, rendered as text only. */
    excerpt: string;
    mentioned: boolean;
    recommended: boolean;
    cited: boolean;
    named: string[];
    citedDomains: string[];
  }>;
  shareOfVoice: Array<{ name: string; isSubject: boolean; mentions: number }>;
  caveat: string;
};

export type ScreenshotView = { key: string; device: "mobile" | "desktop"; siteKey: string; siteLabel: string; url: string; width: number; height: number; capturedAt: string };

export type VisualView = {
  screenshots: ScreenshotView[];
  rubric: Array<{
    criterion: DesignCriterionId;
    label: string;
    kind: "measured" | "judged";
    scores: Array<{ siteKey: string; score: number | null; assessor: string }>;
    subjectRationale: string | null;
    region?: { screenshotKey: string; x: number; y: number; w: number; h: number };
  }>;
  reviewedByHuman: boolean;
  reviewer?: string;
  /** The proposal section, written from the evidence above. */
  brandCouldWorkHarder: Array<{ heading: string; body: string; evidenceRegion?: { screenshotKey: string; x: number; y: number; w: number; h: number } }>;
  note: string;
};

export type JourneyView = {
  businessType: string;
  scenarios: Array<{
    scenario: string;
    device: "mobile" | "desktop";
    steps: Array<{ step: string; reached: boolean | null; observations: string[]; friction: string[]; screenshotKey?: string; url?: string }>;
    stoppedBefore: string;
  }>;
  note: string;
};

export type PerformanceView = {
  lab: Array<{
    device: "mobile" | "desktop";
    siteKey: string;
    siteLabel: string;
    performance: number | null;
    lcpMs: number | null;
    cls: number | null;
    tbtMs: number | null;
    fcpMs: number | null;
    ttfbMs: number | null;
    transferKb: number | null;
    conditions: string;
  }>;
  field: Array<{ siteKey: string; siteLabel: string; scope: "url" | "origin"; formFactor: string; lcpMs: number | null; inpMs: number | null; cls: number | null; passes: boolean | null }> | "unavailable";
  fieldNote: string;
  labNote: string;
  accessibilityNote: string;
};

/* --------------------------- recommendations, revenue --------------------------- */

export type RoadmapBucketId = "immediate" | "website_brand" | "search" | "conversion" | "long_term";

export type RecommendationView = {
  id: string;
  bucket: RoadmapBucketId;
  title: string;
  whatIsWrong: string;
  evidence: Array<{ evidenceId: string; excerpt: string }>;
  whyItMatters: string;
  competitorComparison: string | null;
  solution: string;
  effort: "small" | "medium" | "large";
  expectedBenefit: string;
  confidence: number;
  successMeasure: string;
  /** Public description of the service that addresses it. Never prices. */
  servicePackage?: { key: string; name: string; description: string };
  targetedFix: boolean;
};

export type RevenueScenarioView = {
  /** Every input and where it came from. Without user_entered or first_party baselines this section is not produced. */
  inputs: Array<{ label: string; value: string; source: "user_entered" | "first_party" | "third_party_estimate" }>;
  scenarios: Array<{ id: "conservative" | "moderate" | "aggressive"; label: string; assumptions: string[]; monthlyUplift: number | null; annualUplift: number | null; breakEvenMonths: number | null }>;
  formulas: string[];
  disclaimer: string;
};

export type BeforeAfterView = {
  /** True when the "after" side is a prototype and not a deployed staging site. Always shown. */
  prototype: boolean;
  afterLabel: string;
  prelaunch: Array<{ id: string; label: string; before: number | null; after: number | null; delta: number | null; note: string }>;
  /** Visibility cannot be claimed for an unlaunched site. This explains what is and is not measured. */
  postLaunchNote: string;
  screenshots: ScreenshotView[];
  scores: { before: number | null; after: number | null };
};

/* ----------------------------------- document ----------------------------------- */

export type ReportDocument = {
  schema: typeof REPORT_SCHEMA_VERSION;
  id: string;
  type: "public" | "competitive" | "proposal" | "before_after" | "monitoring";
  audience: ReportAudience;
  generatedAt: string;
  methodology: { version: string; name: string; url: string; weights: Array<{ id: CategoryId; label: string; weight: number }>; bands: ScoreBand[]; profileRationale: string };
  /** False if any measurement is demo data. The UI shows a persistent banner when false. */
  isLive: boolean;
  dataModes: DataMode[];
  notices: Notice[];
  subject: SubjectView;
  scope: ScopeView;
  score: ScoreView;
  headline: { title: string; summary: string; strengths: string[]; opportunities: string[] };
  competitors: CompetitorView[];
  comparison?: ComparisonView;
  opportunityMap?: OpportunityPoint[];
  findings: FindingView[];
  evidence: EvidenceRefView[];
  search?: SearchView;
  ai?: AiView;
  performance?: PerformanceView;
  visual?: VisualView;
  journey?: JourneyView;
  roadmap?: Array<{ bucket: RoadmapBucketId; label: string; description: string; items: RecommendationView[] }>;
  revenue?: RevenueScenarioView;
  beforeAfter?: BeforeAfterView;
  /** Honest list of what could not be measured and why. Rendered in the appendix and summarised near the top. */
  limitations: string[];
  /** Never rendered publicly. Sales brief, talking points, internal notes. */
  internal?: {
    talkingPoints: string[];
    discoveryQuestions: string[];
    weaknesses: string[];
    strengths: string[];
    notes?: string;
  };
};

/** Removes everything that must not leave the building. The one function every public render path calls. */
export function toPublic(doc: ReportDocument): ReportDocument {
  const { internal: _internal, ...rest } = doc;
  void _internal;
  return { ...rest, audience: "public", roadmap: doc.roadmap?.map((b) => ({ ...b, items: b.items.map((i) => ({ ...i })) })) };
}

/**
 * What a client may be sent: everything but the internal sales brief. Unlike `toPublic` the audience stays "client",
 * for a report that goes to one named business and is not published.
 */
export function toClient(doc: ReportDocument): ReportDocument {
  const { internal: _internal, ...rest } = doc;
  void _internal;
  return { ...rest, audience: doc.audience === "internal" ? "client" : doc.audience };
}

/** Pre-launch score categories shown in before/after. Page-type labels for the evidence ledger. */
export const PAGE_TYPE_LABELS: Record<PageType, string> = {
  home: "Home page",
  product: "Product page",
  collection: "Collection page",
  article: "Article",
  about: "About page",
  contact: "Contact page",
  faq: "FAQ",
  policy: "Policy page",
  cart: "Cart",
  checkout: "Checkout",
  location: "Location page",
  service: "Service page",
  menu: "Menu",
  booking: "Booking page",
  search: "Search",
  other: "Page",
};
