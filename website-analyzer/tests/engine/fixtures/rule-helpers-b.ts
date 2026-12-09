/**
 * Extra fixtures for the AEO, GEO, design and conversion rule tests.
 * Lives under tests/ and is never imported by application code.
 */
import {
  DESIGN_CRITERIA,
  EK,
  type AeoQuestion,
  type AiAnswer,
  type DesignAssessmentEvidence,
  type DesignCriterion,
  type DesignCriterionId,
  type Evidence,
  type JourneyEvidence,
  type PageSignals,
  type RobotsEvidence,
  type SitemapEvidence,
} from "@/engine/core/evidence-kinds";
import { AEO_RULES } from "@/engine/rules/aeo";
import { CONVERSION_RULES } from "@/engine/rules/conversion";
import { DESIGN_RULES } from "@/engine/rules/design";
import { GEO_RULES } from "@/engine/rules/geo";
import { evaluateRule } from "@/engine/scoring/engine";
import { BASE_WEIGHTS } from "@/engine/scoring/methodology";
import type { IndustryProfile, RuleContext, RuleDef, RuleOutcome, SiteContext } from "@/engine/scoring/types";
import { FIXTURE_NOW, bundleOf, ev, makePage, pageEv, site } from "./evidence";

export const ALL_RULES: RuleDef[] = [...AEO_RULES, ...GEO_RULES, ...DESIGN_RULES, ...CONVERSION_RULES];
export const byId = (id: string): RuleDef => {
  const r = ALL_RULES.find((x) => x.id === id);
  if (!r) throw new Error(`No rule ${id}`);
  return r;
};

/* ------------------------------ contexts and evaluation ------------------------------ */

export const ctxOf = (records: Evidence[] = [], siteOver: Partial<SiteContext> = {}): RuleContext => ({ bundle: bundleOf(...records), site: site(siteOver), now: FIXTURE_NOW });

/** A restaurant-style local business with no commerce signals. */
export const restaurantSite: Partial<SiteContext> = { industry: "restaurants_hospitality", businessModel: "local_physical", label: "Corner Bistro", domain: "cornerbistro.test" };
/** A local service business. */
export const serviceSite: Partial<SiteContext> = { industry: "home_services", businessModel: "local_service", label: "Acme Plumbing", domain: "acmeplumbing.test" };

/** Applicability first, then evaluate, exactly as the engine does. */
export function outcomeOf(rule: RuleDef, ctx: RuleContext): RuleOutcome {
  const app = rule.applicability?.(ctx);
  if (app && !app.applies) return { status: "not_applicable", reason: app.reason };
  return rule.evaluate(ctx);
}

export type Scored = Extract<RuleOutcome, { status: "scored" }>;
export function scoredOf(rule: RuleDef, ctx: RuleContext): Scored {
  const o = outcomeOf(rule, ctx);
  if (o.status !== "scored") throw new Error(`${rule.id} expected scored, got ${o.status}: ${"reason" in o ? o.reason : ""}`);
  return o;
}

const neutralProfile: IndustryProfile = { id: "general", label: "t", version: "1", categoryWeights: { ...BASE_WEIGHTS }, rationale: "test" };
export const resultOf = (rule: RuleDef, ctx: RuleContext) => evaluateRule(rule, ctx, neutralProfile);

/** Every string anywhere inside a value. */
export function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, out));
  else if (value && typeof value === "object") Object.values(value as Record<string, unknown>).forEach((v) => collectStrings(v, out));
  return out;
}
/** Em dash, en dash, figure dash and horizontal bar. */
export const EM_DASH = String.fromCharCode(0x2014);
export const EN_DASH = String.fromCharCode(0x2013);
export const FIGURE_DASH = String.fromCharCode(0x2012);
export const HORIZONTAL_BAR = String.fromCharCode(0x2015);
export const DASH_PATTERN = new RegExp(`[${FIGURE_DASH}${EN_DASH}${EM_DASH}${HORIZONTAL_BAR}]`);

/* ------------------------------ page building blocks ------------------------------ */

const base = makePage();
export const commerce = (over: Partial<PageSignals["commerce"]> = {}): PageSignals["commerce"] => ({ ...base.commerce, ...over });
export const contact = (over: Partial<PageSignals["contact"]> = {}): PageSignals["contact"] => ({ ...base.contact, ...over });
export const forms = (over: Partial<PageSignals["forms"]> = {}): PageSignals["forms"] => ({ ...base.forms, ...over });
export const images = (over: Partial<PageSignals["images"]> = {}): PageSignals["images"] => ({ ...base.images, ...over });
export const structured = (items: PageSignals["structuredData"]["items"]): PageSignals["structuredData"] => ({ blocks: items.length, parseErrors: 0, items, microdata: false, rdfa: false });

export const U = (path: string) => `https://example.test${path}`;

export const strongProduct = (n = 1, over: Partial<PageSignals> = {}) =>
  pageEv({
    url: U(`/products/item-${n}`),
    pageType: "product",
    title: "Organic Tee | Example Store",
    wordCount: 320,
    hasViewportMeta: true,
    textSample: "Organic cotton tee in a relaxed fit. Free shipping over $50. 30 day returns. Sizing: true to size, the model is wearing a medium. In stock.",
    images: images({ total: 5 }),
    commerce: commerce({
      addToCartControls: 1, priceVisible: true, visiblePrices: ["$29.00"], variantSelectors: 2, sizeGuideLink: true, shippingMention: true,
      returnsMention: true, reviewWidgetHosts: ["judge.me"], stockIndicators: true, descriptionWords: 180,
    }),
    structuredData: structured([
      { type: ["Product"], props: [], offers: [{ price: "29.00", priceCurrency: "USD", availability: "InStock", hasShipping: true, hasReturnPolicy: true }], aggregateRating: { ratingValue: "4.8", reviewCount: "50" } },
    ]),
    ...over,
  });

export const weakProduct = (n = 1, over: Partial<PageSignals> = {}) =>
  pageEv({
    url: U(`/products/bare-${n}`),
    pageType: "product",
    title: "Item",
    wordCount: 20,
    hasViewportMeta: false,
    textSample: "A thing.",
    images: images({ total: 1 }),
    commerce: commerce({ descriptionWords: 4 }),
    ...over,
  });

export const policyPage = (over: Partial<PageSignals> = {}) =>
  pageEv({ url: U("/policies/shipping-returns"), pageType: "policy", title: "Shipping and returns | Example Store", wordCount: 400, commerce: commerce({ shippingMention: true, returnsMention: true }), ...over });

export const strongHome = (over: Partial<PageSignals> = {}) =>
  pageEv({
    url: U("/"),
    pageType: "home",
    title: "Example Store | Organic cotton clothing",
    og: { image: U("/og.png") },
    wordCount: 600,
    textSample: "Example Store sells organic cotton clothing for women. We ship across the United States from our studio in Portland. Free returns within 30 days.",
    images: images({ total: 6 }),
    ...over,
  });

/* ------------------------------ AEO ------------------------------ */

export const question = (over: Partial<AeoQuestion> = {}): AeoQuestion => ({
  question: "What is the return policy?",
  basis: "intent_template",
  answeredOnSite: true,
  answerUrl: U("/returns"),
  answerQuality: "direct",
  missing: [],
  improvement: "Keep it up",
  ...over,
});
export const questionEv = (over: Partial<AeoQuestion> = {}) => ev(EK.AEO_QUESTION, question(over), { url: over.answerUrl });

/* ------------------------------ GEO ------------------------------ */

export const mention = (over: Partial<AiAnswer["mentions"][number]> = {}): AiAnswer["mentions"][number] => ({
  entity: "Example Store",
  domain: "example.test",
  position: 1,
  recommended: true,
  accurate: null,
  isSubject: true,
  ...over,
});
export const aiAnswer = (over: Partial<AiAnswer> = {}): AiAnswer => ({
  platform: "chatgpt",
  mode: "api_simulated",
  provider: "openai",
  prompt: "best organic clothing stores",
  promptIntent: "discovery",
  geo: "US",
  timestamp: FIXTURE_NOW,
  repeatIndex: 0,
  answerText: "Example Store is a good option.",
  citations: [],
  mentions: [mention()],
  ...over,
});
export const aiEv = (over: Partial<AiAnswer> = {}) => ev(EK.AI_ANSWER, aiAnswer(over));
/** Distinct prompts so a set of answers counts as that many prompt units. */
export const prompts = (n: number, intent: AiAnswer["promptIntent"] = "discovery", over: (i: number) => Partial<AiAnswer> = () => ({})) =>
  Array.from({ length: n }, (_, i) => aiEv({ prompt: `prompt ${intent} ${i}`, promptIntent: intent, ...over(i) }));

export const AI_AGENTS = ["GPTBot", "Google-Extended", "PerplexityBot", "ClaudeBot", "CCBot"];
export const robots = (blocked: string[] = [], over: Partial<RobotsEvidence> = {}): RobotsEvidence => ({
  url: U("/robots.txt"),
  status: 200,
  present: true,
  allowsAllCrawlersOnHome: true,
  blocksOurBot: false,
  disallowedAllForStar: false,
  sitemapUrls: [],
  aiCrawlerRules: AI_AGENTS.map((agent) => ({ agent, blocked: blocked.includes(agent) })),
  rawBytes: 120,
  ...over,
});
export const robotsEv = (blocked: string[] = [], over: Partial<RobotsEvidence> = {}) => ev(EK.ROBOTS, robots(blocked, over));

export const sitemap = (over: Partial<SitemapEvidence> = {}): SitemapEvidence => ({
  discovered: [], fetched: [], totalUrls: 0, urlsByType: {}, sample: [], lastmodCoverage: 0, listsNoindexOrRedirecting: 0, verifiedSampleSize: 0, ...over,
});
export const sitemapEv = (over: Partial<SitemapEvidence> = {}) => ev(EK.SITEMAPS, sitemap(over));

/* ------------------------------ design and journey ------------------------------ */

export const designCrit = (id: DesignCriterionId, score: DesignCriterion["score"], over: Partial<DesignCriterion> = {}): DesignCriterion => ({
  id,
  kind: "judged",
  score,
  rationale: `Assessor note for ${id}`,
  assessor: "creative_director",
  confidence: 0.9,
  ...over,
});

export const assessment = (score: DesignCriterion["score"], over: Partial<DesignAssessmentEvidence> = {}, critOver: Partial<DesignCriterion> = {}): DesignAssessmentEvidence => ({
  rubricVersion: "rubric-1",
  device: "both",
  url: U("/"),
  criteria: DESIGN_CRITERIA.map((id) => designCrit(id, score, critOver)),
  audit: [],
  reviewed: true,
  ...over,
});
export const assessmentEv = (score: DesignCriterion["score"], over: Partial<DesignAssessmentEvidence> = {}, critOver: Partial<DesignCriterion> = {}) =>
  ev(EK.DESIGN_ASSESSMENT, assessment(score, over, critOver), { url: over.url ?? U("/") });

export const journey = (over: Partial<JourneyEvidence> = {}): JourneyEvidence => ({
  businessType: "ecommerce",
  scenario: "Find a product and add it to the cart",
  device: "mobile",
  steps: [
    { step: "Open a collection", reached: true, url: U("/collections/all"), observations: [], friction: [] },
    { step: "Open a product", reached: true, url: U("/products/item-1"), observations: [], friction: [] },
    { step: "Add to cart", reached: true, url: U("/cart"), observations: [], friction: [] },
  ],
  frictionCount: 0,
  stoppedBefore: "payment",
  ...over,
});
export const journeyEv = (over: Partial<JourneyEvidence> = {}) => ev(EK.JOURNEY, journey(over));
