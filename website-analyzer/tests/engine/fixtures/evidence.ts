/**
 * Test fixtures for rules and reports. These live under tests/ and are never
 * imported by application code. They use provenance mode "live" on purpose so
 * normal scoring paths are exercised; the demo-data guard has its own tests.
 */
import { EvidenceBundle } from "@/engine/core/evidence";
import { EK, type A11yEvidence, type Evidence, type EvidenceKind, type EvidencePayloads, type FieldPerf, type LabPerf, type PageSignals } from "@/engine/core/evidence-kinds";
import type { Provenance } from "@/engine/core/provenance";
import type { SiteContext } from "@/engine/scoring/types";

export const FIXTURE_NOW = "2026-12-07T12:00:00.000Z";
export const liveProv = (provider = "fixture", over: Partial<Provenance> = {}): Provenance => ({ mode: "live", provider, collectedAt: FIXTURE_NOW, ...over });

let counter = 0;
export function ev<K extends EvidenceKind>(kind: K, payload: EvidencePayloads[K], over: Partial<Evidence<K>> = {}): Evidence<K> {
  counter += 1;
  return { id: `evd_fx${counter}`, kind, siteKey: "subject", payload, provenance: liveProv(), ...over } as Evidence<K>;
}

export const site = (over: Partial<SiteContext> = {}): SiteContext => ({
  siteKey: "subject",
  label: "Example Store",
  domain: "example.test",
  industry: "ecommerce_apparel",
  businessModel: "national_ecommerce",
  ...over,
});

/** A blank, neutral page: nothing present, nothing broken. Override what a test cares about. */
export function makePage(over: Partial<PageSignals> & { url?: string } = {}): PageSignals {
  const url = over.url ?? "https://example.test/";
  return {
    url,
    finalUrl: url,
    status: 200,
    pageType: "other",
    pageTypeBasis: "fixture",
    contentType: "text/html",
    htmlBytes: 40_000,
    fetchedAt: FIXTURE_NOW,
    redirected: false,
    titleLength: 0,
    metaDescriptionLength: 0,
    canonicalIsSelf: null,
    noindex: false,
    hreflang: [],
    hasViewportMeta: true,
    og: {},
    favicon: true,
    h1s: [],
    h2s: [],
    h3Count: 0,
    headingOrderSkips: 0,
    wordCount: 0,
    textSample: "",
    contentSignature: `sig-${url}`,
    images: { total: 0, missingAlt: 0, emptyAlt: 0, lazy: 0, withDimensions: 0, modernFormat: 0, aboveFoldLazy: 0, sampleSrcs: [] },
    links: { internalCount: 0, externalCount: 0, nofollowCount: 0, genericAnchorCount: 0, emptyAnchorCount: 0, internal: [], external: [], navLinkCount: 0, footerLinkCount: 0 },
    structuredData: { blocks: 0, parseErrors: 0, items: [], microdata: false, rdfa: false },
    commerce: {
      addToCartControls: 0, priceVisible: false, visiblePrices: [], variantSelectors: 0, sizeGuideLink: false, shippingMention: false, returnsMention: false,
      reviewWidgetHosts: [], wishlist: false, productGridItems: 0, paginationLinks: 0, filterControls: 0, stockIndicators: false, paymentBadges: [], guestCheckoutHint: null,
    },
    contact: { tel: [], email: [], mapEmbed: false, contactFormPresent: false, bookingLinks: [] },
    social: {},
    forms: { count: 0, emailCapture: false, search: false, login: false, fieldCounts: [] },
    tech: { scriptCount: 0, renderBlockingScripts: 0, stylesheetCount: 0, inlineStyleBytes: 0, thirdPartyHosts: [], iframeHosts: [], preloadedFonts: 0, responseHeaders: {} },
    injection: { suspicious: false, patterns: [] },
    ...over,
  };
}

export const pageEv = (over: Partial<PageSignals> & { url?: string } = {}, siteKey = "subject") => {
  const p = makePage(over);
  return ev(EK.PAGE, p, { url: p.url, siteKey });
};

export function makeLab(device: "mobile" | "desktop", over: Partial<LabPerf> = {}): LabPerf {
  return {
    url: "https://example.test/",
    device,
    source: "lighthouse-local",
    lighthouseVersion: "13.7.0",
    runs: 3,
    aggregate: "median",
    conditions: { formFactor: device, throttling: device === "mobile" ? "simulated slow 4G, 4x CPU" : "none" },
    scores: { performance: 90, accessibility: 95, bestPractices: 95, seo: 95 },
    metrics: { fcpMs: 1200, lcpMs: 2000, tbtMs: 100, cls: 0.02, speedIndexMs: 1800, ttfbMs: 300, inpMs: null },
    transfer: { totalBytes: 1_200_000, jsBytes: 250_000, cssBytes: 60_000, imageBytes: 700_000, fontBytes: 80_000, requests: 40, thirdPartyBytes: 90_000, thirdPartyHosts: [] },
    audits: {
      renderBlockingMs: 100, unusedJsBytes: 40_000, unusedCssBytes: 10_000, unoptimisedImagesBytes: 20_000, offscreenImagesBytes: 0, nextGenFormatBytes: 0,
      textCompressionBytes: 0, cachePolicyBytes: 0, mainThreadMs: 900, domSize: 900, layoutShiftCulprits: 0, usesHttp2: true,
    },
    opportunities: [],
    ...over,
  };
}
export const labEv = (device: "mobile" | "desktop", over: Partial<LabPerf> = {}, siteKey = "subject") => ev(EK.LAB_PERF, makeLab(device, over), { siteKey, url: "https://example.test/" });

export const fieldMetric = (p75: number | null, category: "good" | "needs-improvement" | "poor" | null) => ({ p75, good: null, needsImprovement: null, poor: null, category });
export function makeField(over: Partial<FieldPerf> = {}): FieldPerf {
  return {
    scope: "origin",
    target: "https://example.test",
    formFactor: "PHONE",
    period: { firstDate: "2026-11-01", lastDate: "2026-11-28" },
    metrics: { lcp: fieldMetric(2000, "good"), inp: fieldMetric(150, "good"), cls: fieldMetric(0.05, "good"), fcp: fieldMetric(1500, "good"), ttfb: fieldMetric(500, "good") },
    passesCoreWebVitals: true,
    ...over,
  };
}

export const makeA11y = (device: "mobile" | "desktop", over: Partial<A11yEvidence> = {}): A11yEvidence => ({
  url: "https://example.test/",
  device,
  engine: "axe-core",
  engineVersion: "4.14.1",
  violations: [],
  passes: 30,
  incomplete: 2,
  inapplicable: 20,
  note: "Automated testing finds a subset of accessibility issues. It is not proof of WCAG conformance.",
  ...over,
});

export const bundleOf = (...records: Evidence[]) => new EvidenceBundle(records);
