/**
 * Builders for the SEO, technical and authority rule tests. A "perfect" site is built once per call so
 * tests can break exactly one thing and see exactly one rule react.
 */
import { EvidenceBundle } from "@/engine/core/evidence";
import {
  EK,
  type Evidence,
  type EvidenceKind,
  type EvidencePayloads,
  type JsonLdItem,
  type PageSignals,
  type PageType,
  type SerpObservation,
} from "@/engine/core/evidence-kinds";
import type { RuleContext, RuleDef, RuleOutcome, SiteContext } from "@/engine/scoring/types";
import { FIXTURE_NOW, ev, labEv, makeA11y, makeField, makePage, pageEv, site } from "./evidence";

export const SITE_URL = "https://example.test";
export const urlOf = (path: string) => `${SITE_URL}${path}`;
export const pathOfUrl = (url: string) => url.replace(SITE_URL, "") || "/";

/** A shop with a physical store: commerce signals, local presence and a street address are all expected. */
export const perfectSite = (over: Partial<SiteContext> = {}): SiteContext => site({ industry: "retail", businessModel: "local_physical", ...over });

type Spec = { path: string; type: PageType; label: string; words: number; sample?: string };

export const PAGE_SPECS: Spec[] = [
  { path: "/", type: "home", label: "Organic cotton basics and everyday essentials", words: 420 },
  { path: "/products/classic-tee", type: "product", label: "Classic organic cotton tee in natural", words: 180 },
  { path: "/products/linen-shirt", type: "product", label: "Relaxed linen shirt for warm weather", words: 180 },
  { path: "/products/denim-jacket", type: "product", label: "Washed denim jacket with soft lining", words: 180 },
  { path: "/collections/all", type: "collection", label: "Shop all organic cotton clothing", words: 160 },
  { path: "/blog/care-guide", type: "article", label: "How to care for organic cotton clothing", words: 900 },
  {
    path: "/about",
    type: "about",
    label: "Our story and the people behind Example Store",
    words: 420,
    sample: "Example Store was founded in 2015 by Jane Smith, who wanted honest basics made to last. Meet the team who design, cut and ship every order from our Austin studio.",
  },
  { path: "/contact", type: "contact", label: "Contact the Example Store team in Austin", words: 120 },
  { path: "/policies/privacy-policy", type: "policy", label: "Privacy policy and how we use your data", words: 500 },
  { path: "/policies/shipping-policy", type: "policy", label: "Shipping policy, rates and delivery times", words: 500 },
  { path: "/policies/refund-policy", type: "policy", label: "Returns and refund policy for all orders", words: 500 },
  { path: "/cart", type: "cart", label: "Your shopping cart", words: 60 },
];

const NAV = PAGE_SPECS.map((s) => ({ href: urlOf(s.path), text: s.label }));

const ORGANIZATION: JsonLdItem = { type: ["Organization"], name: "Example Store", url: SITE_URL, props: ["name", "url", "logo"], image: true };
const LOCAL_BUSINESS: JsonLdItem = {
  type: ["Store", "LocalBusiness"],
  name: "Example Store",
  props: ["name", "address", "telephone"],
  address: { street: "100 Main St", locality: "Austin", region: "TX", postalCode: "78701", country: "US" },
  telephone: "+1 512 555 0100",
  openingHours: true,
};
const PRODUCT: JsonLdItem = {
  type: ["Product"],
  name: "Classic organic cotton tee",
  props: ["name", "image", "offers", "aggregateRating", "sku"],
  image: true,
  sku: true,
  offers: [{ price: "29.00", priceCurrency: "USD", availability: "https://schema.org/InStock" }],
  aggregateRating: { ratingValue: "4.8", reviewCount: "120" },
};
const ARTICLE: JsonLdItem = { type: ["Article"], name: "How to care for organic cotton clothing", props: ["headline", "image", "datePublished", "author"], image: true };

function perfectPage(s: Spec): PageSignals {
  const url = urlOf(s.path);
  const title = `${s.label} | Example Store`;
  const desc = `${s.label}. Honest basics made from organic cotton, with free returns within 30 days and shipping from Austin, Texas.`;
  const isProduct = s.type === "product";
  const isHome = s.type === "home";
  const items: JsonLdItem[] = isHome ? [ORGANIZATION, LOCAL_BUSINESS] : isProduct ? [PRODUCT] : s.type === "article" ? [ARTICLE] : [];
  return makePage({
    url,
    pageType: s.type,
    title,
    titleLength: title.length,
    metaDescription: desc,
    metaDescriptionLength: desc.length,
    canonical: url,
    canonicalIsSelf: true,
    lang: "en-US",
    hreflang: ["en-US", "x-default"],
    og: { title, description: desc, image: `${SITE_URL}/og.jpg`, type: "website" },
    h1s: [s.label],
    h2s: ["Details", "Care and fit"],
    h3Count: 2,
    headingOrderSkips: 0,
    wordCount: s.words,
    textSample: s.sample ?? "Plain page text used by the fixtures.",
    contentSignature: `sig-${s.path}`,
    images: { total: 8, missingAlt: 0, emptyAlt: 1, lazy: 5, withDimensions: 8, modernFormat: 8, aboveFoldLazy: 0, sampleSrcs: [] },
    links: { internalCount: NAV.length, externalCount: 3, nofollowCount: 0, genericAnchorCount: 0, emptyAnchorCount: 0, internal: NAV, external: [], navLinkCount: 8, footerLinkCount: 6 },
    structuredData: { blocks: items.length, parseErrors: 0, items, microdata: false, rdfa: false },
    commerce: {
      addToCartControls: isProduct ? 1 : 0,
      priceVisible: isProduct,
      visiblePrices: isProduct ? ["$29.00"] : [],
      variantSelectors: isProduct ? 2 : 0,
      sizeGuideLink: isProduct,
      shippingMention: isProduct || s.type === "cart",
      returnsMention: isProduct || s.type === "cart",
      reviewWidgetHosts: isProduct || isHome ? ["judge.me"] : [],
      wishlist: false,
      productGridItems: s.type === "collection" ? 24 : 0,
      paginationLinks: 0,
      filterControls: 0,
      stockIndicators: isProduct,
      paymentBadges: isProduct || isHome || s.type === "cart" ? ["visa", "mastercard", "paypal"] : [],
      guestCheckoutHint: s.type === "cart" ? true : null,
    },
    contact: {
      tel: ["+1 512 555 0100"],
      email: ["hello@example.test"],
      addressText: "100 Main St, Austin, TX 78701",
      hoursText: "Mon to Sat 10am to 6pm",
      mapEmbed: s.type === "contact",
      contactFormPresent: s.type === "contact",
      bookingLinks: [],
    },
    social: isHome
      ? { facebook: "https://www.facebook.com/examplestore", instagram: "https://www.instagram.com/examplestore", youtube: "https://www.youtube.com/@examplestore" }
      : {},
    tech: {
      platform: "shopify",
      scriptCount: 8,
      renderBlockingScripts: 1,
      stylesheetCount: 2,
      inlineStyleBytes: 2_000,
      thirdPartyHosts: ["cdn.shopify.com", "judge.me"],
      iframeHosts: [],
      preloadedFonts: 1,
      responseHeaders: { contentEncoding: "br", cacheControl: "max-age=0", server: "nginx", contentLength: 40_000 },
      ttfbMs: 300,
    },
  });
}

export function serpObs(over: Partial<SerpObservation> = {}): SerpObservation {
  return {
    query: "example store",
    intent: "branded",
    engine: "google",
    location: "US-TX",
    language: "en",
    device: "mobile",
    depth: 20,
    fetchedAt: FIXTURE_NOW,
    items: [{ rank: 1, type: "organic", url: urlOf("/"), domain: "example.test" }],
    features: [],
    subject: { rank: 1, url: urlOf("/"), inSampledDepth: true },
    note: "Absence within the sampled depth does not mean the page is not indexed.",
    ...over,
  };
}

const serpEv = (over: Partial<SerpObservation> = {}) => ev(EK.SERP, serpObs(over));

/** Everything a healthy local shop would have, so every rule in the three categories scores at or near 1. */
export function perfectRecords(): Evidence[] {
  const records: Evidence[] = PAGE_SPECS.map((s) => pageEv(JSON.parse(JSON.stringify(perfectPage(s))) as PageSignals));
  records.push(labEv("mobile"), labEv("desktop"));
  records.push(ev(EK.FIELD_PERF, makeField()));
  records.push(ev(EK.A11Y, makeA11y("mobile")), ev(EK.A11Y, makeA11y("desktop")));
  records.push(
    ev(EK.RENDER_PARITY, {
      url: urlOf("/"), device: "mobile", initialWordCount: 410, renderedWordCount: 420, initialH1: 1, renderedH1: 1, initialInternalLinks: 40, renderedInternalLinks: 41,
      initialProductGrid: 0, renderedProductGrid: 0, contentOnlyAfterJs: 0.02, titleChangedByJs: false, metaChangedByJs: false, canonicalChangedByJs: false, structuredDataAddedByJs: false,
    }),
  );
  records.push(ev(EK.HTTPS, { httpRedirectsToHttps: true, hstsHeader: true, certificateValid: true, mixedContentPages: [], wwwCanonicalisation: "consistent" }));
  records.push(
    ev(EK.SECURITY_HEADERS, {
      url: urlOf("/"),
      headers: { "content-security-policy": true, "x-content-type-options": true, "x-frame-options": true, "referrer-policy": true, "permissions-policy": true, "strict-transport-security": true },
    }),
  );
  records.push(ev(EK.LINK_CHECK, { checked: 60, broken: [], skippedAsUnsafeOrExternalLimit: 0, method: "HEAD+GET fallback, internal links, capped sample" }));
  records.push(
    ev(EK.REDIRECTS, {
      chains: [{ from: "http://example.test/", hops: [{ url: urlOf("/"), status: 301 }], final: urlOf("/"), loop: false }],
      longest: 1,
      tempRedirectsInternal: 0,
    }),
  );
  records.push(
    ev(EK.CRAWL_SUMMARY, {
      seed: urlOf("/"), pagesFetched: PAGE_SPECS.length, pagesPlanned: PAGE_SPECS.length, pageTypes: { home: 1, product: 3 }, skippedByRobots: 0, blockedBySite: [], errors: 0,
      startedAt: FIXTURE_NOW, finishedAt: FIXTURE_NOW, userAgent: "KijaBot/1.0", limits: { maxPages: 60, maxBytesPerPage: 2_000_000, delayMs: 500, timeoutMs: 15_000 }, truncated: false,
    }),
  );
  records.push(
    ev(EK.ROBOTS, {
      url: urlOf("/robots.txt"), status: 200, present: true, allowsAllCrawlersOnHome: true, blocksOurBot: false, disallowedAllForStar: false,
      sitemapUrls: [urlOf("/sitemap.xml")], aiCrawlerRules: [], rawBytes: 400,
    }),
  );
  records.push(
    ev(EK.SITEMAPS, {
      discovered: [{ url: urlOf("/sitemap.xml"), source: "robots" }],
      fetched: [{ url: urlOf("/sitemap.xml"), status: 200, urlCount: 120, isIndex: false, valid: true }],
      totalUrls: 120, urlsByType: { product: 80 }, sample: [], lastmodCoverage: 0.95, listsNoindexOrRedirecting: 0, verifiedSampleSize: 20,
    }),
  );
  records.push(
    serpEv(),
    serpEv({ query: "organic cotton t shirts", intent: "commercial", items: [{ rank: 2, type: "organic", url: urlOf("/collections/all"), domain: "example.test" }], subject: { rank: 2, url: urlOf("/collections/all"), inSampledDepth: true } }),
    serpEv({ query: "best linen shirts for summer", intent: "commercial", items: [{ rank: 1, type: "organic", url: urlOf("/products/linen-shirt"), domain: "example.test" }], subject: { rank: 1, url: urlOf("/products/linen-shirt"), inSampledDepth: true } }),
    serpEv({ query: "how to wash organic cotton", intent: "informational", items: [{ rank: 3, type: "organic", url: urlOf("/blog/care-guide"), domain: "example.test" }], subject: { rank: 3, url: urlOf("/blog/care-guide"), inSampledDepth: true } }),
    serpEv({
      query: "clothing store near me",
      intent: "local",
      features: ["local_pack"],
      items: [
        { rank: 1, type: "local_pack", title: "Example Store", domain: "example.test" },
        { rank: 2, type: "local_pack", title: "Another Shop" },
        { rank: 4, type: "organic", url: urlOf("/"), domain: "example.test" },
      ],
      subject: { rank: 4, url: urlOf("/"), inSampledDepth: true },
    }),
  );
  records.push(
    ev(EK.KEYWORD_METRICS, {
      location: "US-TX",
      items: [
        { keyword: "organic cotton t shirts", volume: 1900 },
        { keyword: "best linen shirts for summer", volume: 880 },
        { keyword: "how to wash organic cotton", volume: 320 },
      ],
    }),
  );
  records.push(
    ev(EK.RANKED_KEYWORDS, {
      target: "example.test", location: "US-TX", total: 500, top3: 60, top10: 150, top20: 300, brandedShare: 0.2,
      items: [{ keyword: "example store", rank: 1, branded: true }],
    }),
  );
  records.push(ev(EK.BACKLINKS, { target: "example.test", referringDomains: 600, backlinks: 5000, spamShare: 0.02, label: "third_party_estimate" }));
  records.push(
    ev(
      EK.LOCAL_LISTING,
      { found: true, nameMatches: true, hasWebsiteLink: true, ratingBand: "above_4_5", reviewCountBand: "above_500", claimedOrComplete: true, category: "Clothing store" },
      { provenance: { mode: "live", provider: "google-places", collectedAt: FIXTURE_NOW, location: "Austin, TX" } },
    ),
  );
  return records;
}

/* ------------------------------ mutation helpers ------------------------------ */

export function mapKind<K extends EvidenceKind>(records: Evidence[], kind: K, fn: (payload: EvidencePayloads[K], rec: Evidence<K>) => EvidencePayloads[K]): Evidence[] {
  return records.map((r) => (r.kind === kind ? ({ ...r, payload: fn(r.payload as EvidencePayloads[K], r as Evidence<K>) } as Evidence) : r));
}

/** Patch the pages whose path matches (an array of paths, or a predicate). The record url follows the payload. */
export function patchPages(records: Evidence[], which: string[] | ((p: PageSignals) => boolean), patch: Partial<PageSignals> | ((p: PageSignals) => Partial<PageSignals>)): Evidence[] {
  const match = Array.isArray(which) ? (p: PageSignals) => which.includes(pathOfUrl(p.url)) : which;
  return records.map((r) => {
    if (r.kind !== EK.PAGE) return r;
    const p = r.payload as PageSignals;
    if (!match(p)) return r;
    const next = { ...p, ...(typeof patch === "function" ? patch(p) : patch) };
    return { ...r, payload: next, url: next.url } as Evidence;
  });
}

export const withoutKinds = (records: Evidence[], ...kinds: EvidenceKind[]) => records.filter((r) => !kinds.includes(r.kind));
export const onlyKinds = (records: Evidence[], ...kinds: EvidenceKind[]) => records.filter((r) => kinds.includes(r.kind));

/** Replace the provenance of every record of the given kinds (for example to mark them demo). */
export function withProvenance(records: Evidence[], kinds: EvidenceKind[], mode: "demo" | "manual" | "estimate" | "cached"): Evidence[] {
  return records.map((r) => (kinds.includes(r.kind) ? { ...r, provenance: { ...r.provenance, mode } } : r));
}

export const bundleFrom = (records: Evidence[]) => new EvidenceBundle(records);

/** Runs a rule the way the engine would (applicability first) but lets exceptions surface to the test. */
export function runRule(rule: RuleDef, records: Evidence[], siteOver: Partial<SiteContext> = {}): RuleOutcome {
  const ctx: RuleContext = { bundle: bundleFrom(records), site: perfectSite(siteOver), now: FIXTURE_NOW };
  const app = rule.applicability?.(ctx);
  if (app && !app.applies) return { status: "not_applicable", reason: app.reason };
  return rule.evaluate(ctx);
}

export type ScoredOutcomeT = Extract<RuleOutcome, { status: "scored" }>;
export function scoredOf(outcome: RuleOutcome): ScoredOutcomeT {
  if (outcome.status !== "scored") throw new Error(`expected a scored outcome, got ${outcome.status}: ${"reason" in outcome ? outcome.reason : ""}`);
  return outcome;
}

/** A synthetic scored outcome, for calling recommend() directly. */
export const syntheticOutcome = (score: number, over: Partial<ScoredOutcomeT> = {}): ScoredOutcomeT => ({
  status: "scored",
  score,
  measured: 1,
  measuredLabel: "synthetic outcome",
  evidenceIds: [],
  affectedUrls: [],
  confidence: 1,
  ...over,
});
