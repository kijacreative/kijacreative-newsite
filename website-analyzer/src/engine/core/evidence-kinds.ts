/**
 * Evidence contracts. The crawler and providers PRODUCE these payloads; the
 * scoring rules, comparison engine and report builders CONSUME them. Both sides
 * import the types from here, so a shape change is a compile error everywhere.
 *
 * Every payload is plain JSON (no Dates, Maps or class instances) because it is
 * stored in a jsonb column and replayed later to re-score under a new
 * methodology without re-measuring.
 */
import type { Provenance } from "./provenance";

export type Device = "mobile" | "desktop";

export const EK = {
  // site-level, one per snapshot
  CLASSIFICATION: "site.classification",
  ROBOTS: "crawl.robots",
  SITEMAPS: "crawl.sitemaps",
  HTTPS: "crawl.https",
  SECURITY_HEADERS: "crawl.security_headers",
  LINK_CHECK: "crawl.link_check",
  REDIRECTS: "crawl.redirects",
  CRAWL_SUMMARY: "crawl.summary",
  // page-level, one per crawled page
  PAGE: "page.signals",
  RENDER_PARITY: "page.render_parity",
  // performance and accessibility
  LAB_PERF: "perf.lab",
  FIELD_PERF: "perf.field",
  A11Y: "a11y.axe",
  // search
  SERP: "search.serp",
  RANKED_KEYWORDS: "search.ranked_keywords",
  KEYWORD_METRICS: "search.keyword_metrics",
  BACKLINKS: "search.backlinks",
  LOCAL_LISTING: "search.local_listing",
  FIRST_PARTY_SEARCH: "search.first_party",
  // answer engines and generative engines
  AEO_QUESTION: "aeo.question",
  AI_ANSWER: "geo.answer",
  // visual and journey
  SCREENSHOT: "visual.screenshot",
  DESIGN_ASSESSMENT: "visual.assessment",
  JOURNEY: "journey.analysis",
  // analyst and operator
  ANALYST_NOTE: "analyst.note",
} as const;
export type EvidenceKind = (typeof EK)[keyof typeof EK];

/* ------------------------------ site level ------------------------------ */

export type IndustryId =
  | "restaurants_hospitality"
  | "ecommerce_apparel"
  | "fitness_wellness"
  | "professional_services"
  | "home_services"
  | "automotive"
  | "medical_dental"
  | "retail"
  | "manufacturing"
  | "nonprofit"
  | "personal_brand"
  | "b2b"
  | "general";

export type ClassificationSignal = { signal: string; detail: string; url?: string; weight: number };
export type IndustryClassification = {
  industry: IndustryId;
  subcategory?: string;
  confidence: number; //            0..1, from the deterministic signal tally
  candidates: Array<{ industry: IndustryId; score: number }>;
  evidence: ClassificationSignal[]; //  why: the signals that tipped it
  method: "rules" | "rules+ai" | "operator";
  businessModel: "local_physical" | "local_service" | "national_ecommerce" | "regional" | "online_service" | "unknown";
  geoMarket?: { city?: string; region?: string; country?: string; radiusKm?: number };
  operatorCorrection?: { by: string; at: string; from: IndustryId; note?: string };
};

export type RobotsEvidence = {
  url: string;
  status: number | null;
  present: boolean;
  allowsAllCrawlersOnHome: boolean;
  blocksOurBot: boolean;
  disallowedAllForStar: boolean;
  sitemapUrls: string[];
  crawlDelaySeconds?: number;
  aiCrawlerRules: Array<{ agent: string; blocked: boolean }>; // GPTBot, Google-Extended, PerplexityBot, ClaudeBot, CCBot
  rawBytes: number;
};

export type SitemapEvidence = {
  discovered: Array<{ url: string; source: "robots" | "default" }>;
  fetched: Array<{ url: string; status: number; urlCount: number; isIndex: boolean; valid: boolean; error?: string }>;
  totalUrls: number;
  urlsByType: Partial<Record<PageType, number>>;
  sample: string[]; //                 capped sample of listed URLs
  lastmodCoverage: number; //          share of URLs carrying lastmod, 0..1
  listsNoindexOrRedirecting: number; // among sampled URLs that we verified
  verifiedSampleSize: number;
};

export type HttpsEvidence = {
  httpRedirectsToHttps: boolean | null;
  hstsHeader: boolean;
  certificateValid: boolean | null; // null when it could not be determined
  mixedContentPages: string[];
  wwwCanonicalisation: "consistent" | "split" | "unknown";
};

export type SecurityHeadersEvidence = {
  url: string;
  headers: Record<"content-security-policy" | "x-content-type-options" | "x-frame-options" | "referrer-policy" | "permissions-policy" | "strict-transport-security", boolean>;
};

export type LinkCheckEvidence = {
  checked: number;
  broken: Array<{ from: string; href: string; status: number | null; error?: string }>;
  skippedAsUnsafeOrExternalLimit: number;
  method: "HEAD+GET fallback, internal links, capped sample";
};

export type RedirectEvidence = {
  chains: Array<{ from: string; hops: Array<{ url: string; status: number }>; final: string; loop: boolean }>;
  longest: number;
  tempRedirectsInternal: number;
};

export type CrawlSummary = {
  seed: string;
  pagesFetched: number;
  pagesPlanned: number;
  pageTypes: Partial<Record<PageType, number>>;
  skippedByRobots: number;
  blockedBySite: Array<{ url: string; status: number }>; //   403/429 with bot-protection signatures; never bypassed
  errors: number;
  startedAt: string;
  finishedAt: string;
  userAgent: string;
  limits: { maxPages: number; maxBytesPerPage: number; delayMs: number; timeoutMs: number };
  truncated: boolean;
};

/* ------------------------------ page level ------------------------------ */

export type PageType =
  | "home"
  | "product"
  | "collection"
  | "article"
  | "about"
  | "contact"
  | "faq"
  | "policy"
  | "cart"
  | "checkout"
  | "location"
  | "service"
  | "menu"
  | "booking"
  | "search"
  | "other";

export type JsonLdItem = {
  type: string[]; //     flattened @type values
  /** A trimmed projection; the full block is not retained. */
  name?: string;
  url?: string;
  props: string[]; //    property names present, for completeness checks
  offers?: Array<{ price?: string; priceCurrency?: string; availability?: string; hasShipping?: boolean; hasReturnPolicy?: boolean }>;
  aggregateRating?: { ratingValue?: string; reviewCount?: string };
  sameAs?: string[];
  address?: { street?: string; locality?: string; region?: string; postalCode?: string; country?: string };
  telephone?: string;
  openingHours?: boolean;
  geo?: boolean;
  /** Words in the item's own description property. */
  descriptionWords?: number;
  faq?: number; //       question count on a FAQPage
  brand?: string;
  sku?: boolean;
  gtin?: boolean;
  image?: boolean;
  description?: boolean;
};

export type PageSignals = {
  url: string;
  finalUrl: string;
  status: number;
  pageType: PageType;
  pageTypeBasis: string; //                  why we typed it so (url pattern, schema type, template hint)
  contentType?: string;
  htmlBytes: number;
  /** True when the page was cut at the read limit: the end of it, usually the footer, was not read. */
  htmlTruncated?: boolean;
  fetchedAt: string;
  redirected: boolean;

  // head
  title?: string;
  titleLength: number;
  metaDescription?: string;
  metaDescriptionLength: number;
  canonical?: string;
  canonicalIsSelf: boolean | null;
  robotsMeta?: string;
  xRobotsTag?: string;
  noindex: boolean;
  lang?: string;
  hreflang: string[];
  hasViewportMeta: boolean;
  og: { title?: string; description?: string; image?: string; type?: string; url?: string };
  twitterCard?: string;
  favicon: boolean;

  // content
  h1s: string[];
  h2s: string[];
  h3Count: number;
  /** H3 heading text (capped), so questions laid out as H3s can be read, not estimated from a count. */
  h3s?: string[];
  /**
   * Labels of accordion triggers (button[aria-expanded], summary, dt) that read as questions, which is how most
   * stores lay out an FAQ without using headings. Absent in analyses saved before this was read.
   */
  accordionQuestions?: string[];
  headingOrderSkips: number;
  wordCount: number;
  /** Sanitized visible text sample, capped at 1200 chars. Untrusted: render as text only. */
  textSample: string;
  /** Title-cased phrases used for intent matching, derived deterministically. */
  contentSignature: string; //               sha256 of normalised main text, for duplicate detection
  duplicateOf?: string;

  // images
  images: {
    total: number;
    missingAlt: number;
    emptyAlt: number;
    lazy: number;
    withDimensions: number;
    modernFormat: number; //                 webp/avif share count
    aboveFoldLazy: number;
    sampleSrcs: string[];
  };

  // links
  links: {
    internalCount: number;
    externalCount: number;
    nofollowCount: number;
    genericAnchorCount: number; //           "click here", "read more"
    emptyAnchorCount: number;
    internal: Array<{ href: string; text: string }>; //  capped
    external: Array<{ href: string; text: string; rel?: string }>; // capped
    navLinkCount: number;
    footerLinkCount: number;
  };

  structuredData: { blocks: number; parseErrors: number; items: JsonLdItem[]; microdata: boolean; rdfa: boolean };

  // commerce (empty or false for non-commerce pages, never undefined)
  commerce: {
    addToCartControls: number;
    priceVisible: boolean;
    visiblePrices: string[]; //             capped
    variantSelectors: number; //            size/colour pickers
    sizeGuideLink: boolean;
    shippingMention: boolean;
    returnsMention: boolean;
    reviewWidgetHosts: string[];
    wishlist: boolean;
    productGridItems: number; //            on collection pages
    paginationLinks: number;
    filterControls: number;
    stockIndicators: boolean;
    /** Words in the product description itself (its element, a labelled Description section, or Product markup), not the whole page. Absent when none was found. */
    descriptionWords?: number;
    paymentBadges: string[];
    guestCheckoutHint: boolean | null;
  };

  // local / contact
  contact: {
    tel: string[];
    email: string[];
    addressText?: string;
    hoursText?: string;
    mapEmbed: boolean;
    contactFormPresent: boolean;
    bookingLinks: string[];
  };
  social: Partial<Record<"facebook" | "instagram" | "tiktok" | "youtube" | "x" | "pinterest" | "linkedin" | "yelp", string>>;

  // forms and journeys (observed only; never submitted)
  forms: { count: number; emailCapture: boolean; search: boolean; login: boolean; fieldCounts: number[]; /** Forms that add an item to the cart or pick among options. Left out of fieldCounts. */ productFormCount?: number };

  // technical hints from initial HTML
  tech: {
    platform?: string; //                   shopify, wix, squarespace, wordpress, woocommerce, webflow, bigcommerce, godaddy, custom
    platformBasis?: string;
    scriptCount: number;
    renderBlockingScripts: number;
    stylesheetCount: number;
    inlineStyleBytes: number;
    thirdPartyHosts: string[];
    iframeHosts: string[];
    preloadedFonts: number;
    responseHeaders: { contentEncoding?: string; cacheControl?: string; server?: string; contentLength?: number };
    ttfbMs?: number;
  };

  /** Prompt-injection screening result for the page text. Flagged text is never forwarded to an LLM unquoted. */
  injection: { suspicious: boolean; patterns: string[] };
};

export type RenderParity = {
  url: string;
  device: Device;
  initialWordCount: number;
  renderedWordCount: number;
  initialH1: number;
  renderedH1: number;
  initialInternalLinks: number;
  renderedInternalLinks: number;
  initialProductGrid: number;
  renderedProductGrid: number;
  contentOnlyAfterJs: number; //           0..1, share of words missing from initial HTML
  titleChangedByJs: boolean;
  metaChangedByJs: boolean;
  canonicalChangedByJs: boolean;
  structuredDataAddedByJs: boolean;
};

/* ------------------------- performance, accessibility ------------------------- */

export type LabPerf = {
  url: string;
  device: Device;
  source: "lighthouse-local" | "psi";
  lighthouseVersion: string;
  runs: number;
  aggregate: "median" | "single";
  conditions: { formFactor: Device; throttling: string; cpuSlowdown?: number; network?: string; userAgent?: string };
  scores: { performance: number | null; accessibility: number | null; bestPractices: number | null; seo: number | null }; // 0..100
  metrics: { fcpMs: number | null; lcpMs: number | null; tbtMs: number | null; cls: number | null; speedIndexMs: number | null; ttfbMs: number | null; inpMs: number | null };
  lcpElement?: { selector?: string; kind?: "image" | "text" | "video" | "other"; url?: string };
  transfer: { totalBytes: number | null; jsBytes: number | null; cssBytes: number | null; imageBytes: number | null; fontBytes: number | null; requests: number | null; thirdPartyBytes: number | null; thirdPartyHosts: string[]; /** Bytes by third-party host (largest first, capped), from the request log. Absent when the log was not available. */ thirdPartyByHost?: Record<string, number> };
  audits: {
    renderBlockingMs: number | null;
    unusedJsBytes: number | null;
    unusedCssBytes: number | null;
    unoptimisedImagesBytes: number | null;
    offscreenImagesBytes: number | null;
    nextGenFormatBytes: number | null;
    textCompressionBytes: number | null;
    cachePolicyBytes: number | null;
    mainThreadMs: number | null;
    domSize: number | null;
    layoutShiftCulprits: number | null;
    usesHttp2: boolean | null;
  };
  /** Top opportunities as reported by the engine, kept for evidence display. */
  opportunities: Array<{ id: string; title: string; savingsMs?: number; savingsBytes?: number }>;
};

export type FieldMetric = { p75: number | null; good: number | null; needsImprovement: number | null; poor: number | null; category: "good" | "needs-improvement" | "poor" | null };
export type FieldPerf = {
  scope: "url" | "origin";
  target: string;
  formFactor: "PHONE" | "DESKTOP" | "ALL";
  period: { firstDate: string; lastDate: string };
  metrics: { lcp: FieldMetric; inp: FieldMetric; cls: FieldMetric; fcp: FieldMetric; ttfb: FieldMetric };
  passesCoreWebVitals: boolean | null;
};

export type A11yEvidence = {
  url: string;
  device: Device;
  engine: "axe-core";
  engineVersion: string;
  violations: Array<{ id: string; impact: "minor" | "moderate" | "serious" | "critical" | null; help: string; helpUrl?: string; nodes: number; wcag: string[]; sampleSelectors: string[] }>;
  passes: number;
  incomplete: number;
  inapplicable: number;
  note: "Automated testing finds a subset of accessibility issues. It is not proof of WCAG conformance.";
};

/* ----------------------------------- search ----------------------------------- */

export type SerpItem = { rank: number; type: "organic" | "local_pack" | "shopping" | "ai_overview" | "featured_snippet" | "people_also_ask" | "video" | "image" | "other"; url?: string; domain?: string; title?: string; snippet?: string };
export type SerpObservation = {
  query: string;
  intent?: "branded" | "navigational" | "commercial" | "informational" | "local" | "transactional";
  engine: "google";
  location: string;
  language: string;
  device: Device;
  depth: number; //                      how many organic results were sampled
  fetchedAt: string;
  items: SerpItem[];
  features: string[];
  subject: { rank: number | null; url?: string; inSampledDepth: boolean };
  /** Absence from the sampled depth is NOT evidence of non-indexation. */
  note: "Absence within the sampled depth does not mean the page is not indexed.";
};

export type RankedKeywords = {
  target: string;
  location: string;
  total: number;
  top3: number;
  top10: number;
  top20: number;
  brandedShare: number | null;
  items: Array<{ keyword: string; rank: number; url?: string; volume?: number | null; branded?: boolean }>;
};
export type KeywordMetrics = { items: Array<{ keyword: string; volume: number | null; cpc?: number | null; competition?: number | null; intent?: string }>; location: string };
export type BacklinkSummary = { target: string; referringDomains: number | null; backlinks: number | null; rank?: number | null; topAnchors?: string[]; spamShare?: number | null; label: "third_party_estimate" };
export type LocalListing = {
  /** Licence: only place_id and derived booleans may be persisted for Google Places. */
  placeId?: string;
  found: boolean;
  nameMatches?: boolean;
  hasWebsiteLink?: boolean;
  ratingBand?: "none" | "under_4" | "4_to_4_5" | "above_4_5";
  reviewCountBand?: "none" | "under_25" | "25_to_100" | "100_to_500" | "above_500";
  claimedOrComplete?: boolean | null;
  category?: string;
};
export type FirstPartySearch = { source: "gsc" | "ga4"; period: { start: string; end: string }; clicks?: number; impressions?: number; ctr?: number; avgPosition?: number; topQueries?: Array<{ query: string; clicks: number; impressions: number; position: number }>; sessions?: number; conversions?: number };

/* --------------------------- answer engines (AEO/GEO) --------------------------- */

export type AeoQuestion = {
  question: string;
  basis: "page_content" | "people_also_ask" | "intent_template" | "analyst";
  answeredOnSite: boolean;
  answerUrl?: string;
  answerQuality: "direct" | "partial" | "buried" | "none";
  competitorAnswersBetter?: { domain: string; url?: string } | null;
  missing: string[];
  improvement: string;
};

export type AiPlatform = "google_ai_overview" | "google_ai_mode" | "chatgpt" | "perplexity" | "copilot" | "gemini" | "claude" | "other";
export type AiObservationMode =
  | "api_simulated" //        provider API called by us; may differ from what consumers see
  | "consumer_observed" //    captured from the consumer product surface, with its own provenance
  | "web_search_analyst" //   an analyst researched with a search tool and recorded what was found
  | "manual_import"; //       imported from a person's own test log
export type AiAnswer = {
  platform: AiPlatform;
  mode: AiObservationMode;
  provider: string;
  model?: string;
  prompt: string;
  promptIntent: "discovery" | "comparison" | "brand" | "product" | "local";
  geo?: string;
  timestamp: string;
  repeatIndex: number;
  /** Untrusted third-party text. Capped, rendered as text only. */
  answerText: string;
  citations: Array<{ url: string; domain: string; title?: string }>;
  mentions: Array<{ entity: string; domain?: string; position: number | null; recommended: boolean; accurate: boolean | null; isSubject: boolean }>;
};

/* ------------------------------- visual, journey ------------------------------- */

export type ScreenshotEvidence = {
  device: Device;
  url: string;
  storageKey: string;
  width: number;
  height: number;
  fullPage: boolean;
  capturedAt: string;
  sha256: string;
  bytes: number;
  viewport: { width: number; height: number; deviceScaleFactor: number };
};

export const DESIGN_CRITERIA = [
  "first_impression_clarity",
  "brand_distinctiveness",
  "typography_hierarchy",
  "colour_and_contrast",
  "imagery_quality",
  "layout_and_spacing",
  "navigation_clarity",
  "mobile_experience",
  "trust_signals",
  "calls_to_action",
  "product_presentation",
  "storytelling",
  "consistency",
  "content_scannability",
  "visual_polish",
  "brand_to_audience_fit",
] as const;
export type DesignCriterionId = (typeof DESIGN_CRITERIA)[number];

export type DesignCriterion = {
  id: DesignCriterionId;
  kind: "measured" | "judged";
  score: 0 | 1 | 2 | 3 | 4 | null; //     null = could not assess
  rationale: string;
  region?: { screenshotKey: string; x: number; y: number; w: number; h: number };
  assessor: "measured" | "ai" | "analyst" | "creative_director";
  confidence: number;
};
export type DesignAssessmentEvidence = {
  rubricVersion: string;
  device: Device | "both";
  url: string;
  criteria: DesignCriterion[];
  audit: Array<{ at: string; by: string; action: "created" | "overridden" | "approved"; criterion?: DesignCriterionId; from?: number | null; to?: number | null; note?: string }>;
  reviewed: boolean;
};

export type JourneyStep = { step: string; reached: boolean | null; url?: string; observations: string[]; friction: string[]; screenshotKey?: string };
export type JourneyEvidence = {
  businessType: string;
  scenario: string;
  device: Device;
  steps: JourneyStep[];
  frictionCount: number;
  /** Observed only. Forms are never submitted, orders never placed, accounts never created. */
  stoppedBefore: "form_submission" | "payment" | "account_creation" | "none";
};

export type AnalystNote = { topic: string; text: string; sources: Array<{ url: string; title?: string; retrievedAt: string }>; analyst: string };

/* -------------------------------- payload map -------------------------------- */

export interface EvidencePayloads {
  [EK.CLASSIFICATION]: IndustryClassification;
  [EK.ROBOTS]: RobotsEvidence;
  [EK.SITEMAPS]: SitemapEvidence;
  [EK.HTTPS]: HttpsEvidence;
  [EK.SECURITY_HEADERS]: SecurityHeadersEvidence;
  [EK.LINK_CHECK]: LinkCheckEvidence;
  [EK.REDIRECTS]: RedirectEvidence;
  [EK.CRAWL_SUMMARY]: CrawlSummary;
  [EK.PAGE]: PageSignals;
  [EK.RENDER_PARITY]: RenderParity;
  [EK.LAB_PERF]: LabPerf;
  [EK.FIELD_PERF]: FieldPerf;
  [EK.A11Y]: A11yEvidence;
  [EK.SERP]: SerpObservation;
  [EK.RANKED_KEYWORDS]: RankedKeywords;
  [EK.KEYWORD_METRICS]: KeywordMetrics;
  [EK.BACKLINKS]: BacklinkSummary;
  [EK.LOCAL_LISTING]: LocalListing;
  [EK.FIRST_PARTY_SEARCH]: FirstPartySearch;
  [EK.AEO_QUESTION]: AeoQuestion;
  [EK.AI_ANSWER]: AiAnswer;
  [EK.SCREENSHOT]: ScreenshotEvidence;
  [EK.DESIGN_ASSESSMENT]: DesignAssessmentEvidence;
  [EK.JOURNEY]: JourneyEvidence;
  [EK.ANALYST_NOTE]: AnalystNote;
}

/** One stored evidence record, as scoring and reports see it. */
export type Evidence<K extends EvidenceKind = EvidenceKind> = {
  id: string;
  kind: K;
  /** Which site this belongs to: the subject or a competitor id. */
  siteKey: string;
  /** Affected URL, when the record is about one URL. */
  url?: string;
  payload: EvidencePayloads[K];
  provenance: Provenance;
};
