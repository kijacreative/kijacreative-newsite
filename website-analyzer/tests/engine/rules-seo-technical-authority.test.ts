import { describe, expect, it } from "vitest";
import { EK, type A11yEvidence, type Evidence, type JsonLdItem, type LabPerf } from "@/engine/core/evidence-kinds";
import { SEO_RULES } from "@/engine/rules/seo";
import { TECHNICAL_RULES } from "@/engine/rules/technical";
import { AUTHORITY_RULES } from "@/engine/rules/authority";
import { scoreSite, validateRegistry } from "@/engine/scoring/engine";
import { BASE_WEIGHTS } from "@/engine/scoring/methodology";
import type { IndustryProfile, RuleDef, RuleOutcome, SiteContext } from "@/engine/scoring/types";
import { FIXTURE_NOW, ev, fieldMetric, labEv, makeA11y, makeField, makeLab, pageEv } from "./fixtures/evidence";
import {
  bundleFrom,
  mapKind,
  onlyKinds,
  patchPages,
  perfectRecords,
  perfectSite,
  runRule,
  scoredOf,
  serpObs,
  syntheticOutcome,
  urlOf,
  withProvenance,
  withoutKinds,
} from "./fixtures/rule-helpers";

const ALL: RuleDef[] = [...SEO_RULES, ...TECHNICAL_RULES, ...AUTHORITY_RULES];
const byId = Object.fromEntries(ALL.map((r) => [r.id, r])) as Record<string, RuleDef>;
const rule = (id: string): RuleDef => {
  const r = byId[id];
  if (!r) throw new Error(`unknown rule ${id}`);
  return r;
};
const DASHES = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);
const profile: IndustryProfile = { id: "retail", label: "test", version: "1", categoryWeights: { ...BASE_WEIGHTS }, rationale: "test" };
const U = urlOf;

const PRODUCTS = ["/products/classic-tee", "/products/linen-shirt", "/products/denim-jacket"];
const everyPage = () => true;

/* ------------------------------ the poor evidence table ------------------------------ */

type Poor = { mutate: (r: Evidence[]) => Evidence[]; max: number; affected?: string[]; site?: Partial<SiteContext>; label?: RegExp };

const LAB_POOR: Array<{ key: string; field: keyof LabPerf["metrics"]; bad: number }> = [
  { key: "lcp", field: "lcpMs", bad: 5000 },
  { key: "cls", field: "cls", bad: 0.4 },
  { key: "tbt", field: "tbtMs", bad: 900 },
  { key: "fcp", field: "fcpMs", bad: 4000 },
  { key: "ttfb", field: "ttfbMs", bad: 2500 },
];

const labPoor = (device: "mobile" | "desktop", field: keyof LabPerf["metrics"], bad: number): Poor => ({
  mutate: (r) => mapKind(r, EK.LAB_PERF, (p) => (p.device === device ? { ...p, metrics: { ...p.metrics, [field]: bad } as LabPerf["metrics"] } : p)),
  max: 0.2,
  affected: [U("/")],
  label: /Simulated/,
});

const goodProduct: JsonLdItem = {
  type: ["Product"],
  name: "Classic organic cotton tee",
  props: ["name", "image", "offers"],
  image: true,
  offers: [{ price: "29.00", priceCurrency: "USD", availability: "https://schema.org/InStock" }],
};

const violation = (id: string, impact: "critical" | "serious" | "moderate" | "minor"): A11yEvidence["violations"][number] => ({
  id,
  impact,
  help: `Fix ${id}`,
  nodes: 4,
  wcag: ["1.4.3"],
  sampleSelectors: [],
});

const POOR: Record<string, Poor> = {
  /* ---- SEO ---- */
  "seo.title.length": {
    mutate: (r) => {
      let out = patchPages(r, ["/"], { title: undefined, titleLength: 0 });
      out = patchPages(out, ["/about"], { title: "x".repeat(120), titleLength: 120 });
      return patchPages(out, PRODUCTS, { title: "Tee", titleLength: 8 });
    },
    max: 0.6,
    affected: ["/", "/about", ...PRODUCTS].map(U),
    label: /1 page has no title.*over 65 characters/,
  },
  "seo.title.unique": {
    mutate: (r) => patchPages(r, [...PRODUCTS, "/collections/all"], { title: "Shop our range | Example Store", titleLength: 30 }),
    max: 0.7,
    affected: [...PRODUCTS, "/collections/all"].map(U),
    label: /share a title/,
  },
  "seo.meta.length": {
    mutate: (r) => {
      let out = patchPages(r, ["/", "/about"], { metaDescription: undefined, metaDescriptionLength: 0 });
      out = patchPages(out, PRODUCTS, { metaDescription: "y".repeat(400), metaDescriptionLength: 400 });
      return out;
    },
    max: 0.6,
    affected: ["/", "/about", ...PRODUCTS].map(U),
  },
  "seo.meta.unique": {
    mutate: (r) => patchPages(r, everyPage, { metaDescription: "The same description is used on every page of this site.", metaDescriptionLength: 56 }),
    max: 0.1,
    affected: PAGE_PATHS_WITHOUT_CART().map(U),
  },
  "seo.headings.h1": {
    mutate: (r) => patchPages(patchPages(r, PRODUCTS, { h1s: [] }), ["/"], { h1s: ["First", "Second"] }),
    max: 0.7,
    affected: ["/", ...PRODUCTS].map(U),
  },
  "seo.headings.hierarchy": {
    mutate: (r) => patchPages(r, ["/", "/about", "/blog/care-guide", "/collections/all"], { headingOrderSkips: 3 }),
    max: 0.65,
    affected: ["/", "/about", "/blog/care-guide", "/collections/all"].map(U),
  },
  "seo.canonical.self": {
    mutate: (r) => patchPages(patchPages(r, ["/"], { canonical: undefined, canonicalIsSelf: null }), PRODUCTS, { canonical: U("/collections/all"), canonicalIsSelf: false }),
    max: 0.8,
    affected: ["/", ...PRODUCTS].map(U),
  },
  "seo.indexability.noindex": {
    mutate: (r) => patchPages(r, PRODUCTS, { noindex: true }),
    max: 0.4,
    affected: PRODUCTS.map(U),
    label: /3 of 3 product pages/,
  },
  "seo.links.anchor-quality": {
    mutate: (r) => patchPages(r, PRODUCTS, (p) => ({ links: { ...p.links, genericAnchorCount: 10 } })),
    max: 0.4,
    affected: PRODUCTS.map(U),
  },
  "seo.links.orphan-depth": {
    mutate: (r) =>
      patchPages(r, everyPage, (p) => ({
        links: { ...p.links, internal: p.links.internal.filter((l) => l.href === U("/") || l.href === U("/about")), internalCount: 2 },
      })),
    max: 0.2,
    affected: ["/products/classic-tee", "/products/linen-shirt", "/products/denim-jacket", "/collections/all", "/blog/care-guide", "/contact", "/policies/privacy-policy", "/policies/shipping-policy", "/policies/refund-policy"].map(U),
    label: /no link from any other crawled page/,
  },
  "seo.content.duplicates": {
    mutate: (r) => patchPages(r, PRODUCTS, { contentSignature: "identical-signature" }),
    max: 0.45,
    affected: PRODUCTS.map(U),
  },
  "seo.content.depth": {
    mutate: (r) => patchPages(patchPages(r, PRODUCTS, { wordCount: 10 }), ["/"], { wordCount: 30 }),
    max: 0.5,
    affected: ["/", ...PRODUCTS].map(U),
    label: /read as thin/,
  },
  "seo.schema.validity": {
    mutate: (r) =>
      patchPages(r, PRODUCTS, {
        structuredData: { blocks: 1, parseErrors: 0, microdata: false, rdfa: false, items: [{ type: ["Product"], name: "Tee", props: ["name", "offers"], offers: [{ price: "29.00" }] }] },
      }),
    max: 0.75,
    affected: PRODUCTS.map(U),
    label: /Product\.offers\.priceCurrency/,
  },
  "seo.images.alt": {
    mutate: (r) => patchPages(r, ["/", "/about", ...PRODUCTS], (p) => ({ images: { ...p.images, missingAlt: 6 } })),
    max: 0.6,
    affected: ["/", "/about", ...PRODUCTS].map(U),
  },
  "seo.sitemap.quality": {
    mutate: (r) =>
      mapKind(r, EK.SITEMAPS, () => ({
        discovered: [{ url: U("/sitemap.xml"), source: "robots" as const }],
        fetched: [{ url: U("/sitemap.xml"), status: 404, urlCount: 0, isIndex: false, valid: false }],
        totalUrls: 0,
        urlsByType: {},
        sample: [],
        lastmodCoverage: 0,
        listsNoindexOrRedirecting: 10,
        verifiedSampleSize: 20,
      })),
    max: 0.05,
    affected: [U("/sitemap.xml")],
  },
  "seo.robots.sanity": {
    mutate: (r) => mapKind(r, EK.ROBOTS, (p) => ({ ...p, disallowedAllForStar: true, allowsAllCrawlersOnHome: false })),
    max: 0.01,
    affected: [U("/robots.txt")],
    label: /disallows the whole site/,
  },
  "seo.hreflang.sanity": {
    mutate: (r) => patchPages(r, everyPage, { hreflang: ["english", "fr_FR"] }),
    max: 0.25,
    affected: PAGE_PATHS_WITHOUT_CART().map(U),
  },
  "seo.social.opengraph": {
    mutate: (r) => patchPages(r, ["/"], { og: {} }),
    max: 0.01,
    affected: [U("/")],
    label: /missing og:title, og:description, og:image/,
  },
  "seo.serp.branded": {
    mutate: (r) => mapKind(r, EK.SERP, (o) => (o.intent === "branded" ? { ...o, items: [], subject: { rank: null, inSampledDepth: false } } : o)),
    max: 0.01,
    label: /Not found in the top 20 sampled results/,
  },
  "seo.serp.nonbranded": {
    mutate: (r) => mapKind(r, EK.SERP, (o) => (o.intent === "commercial" || o.intent === "informational" ? { ...o, items: [], subject: { rank: null, inSampledDepth: false } } : o)),
    max: 0.01,
    label: /not found in the sampled results/,
  },
  "seo.keywords.breadth": {
    mutate: (r) => mapKind(r, EK.RANKED_KEYWORDS, (k) => ({ ...k, total: 8, top3: 1, top10: 2, top20: 3, brandedShare: 0.9 })),
    max: 0.01,
    label: /Most visibility comes from branded searches/,
  },
  "seo.local.pack": {
    mutate: (r) =>
      mapKind(r, EK.SERP, (o) =>
        o.intent === "local" ? { ...o, items: [{ rank: 1, type: "local_pack" as const, title: "Rival Cafe" }], subject: { rank: null, inSampledDepth: false } } : o,
      ),
    max: 0.01,
    label: /not found in the local pack/,
  },

  /* ---- technical: lab per device ---- */
  ...Object.fromEntries(LAB_POOR.flatMap((m) => (["mobile", "desktop"] as const).map((d) => [`technical.lab.${d}.${m.key}`, labPoor(d, m.field, m.bad)] as const))),

  /* ---- technical: field ---- */
  "technical.field.lcp": { mutate: (r) => mapKind(r, EK.FIELD_PERF, (f) => ({ ...f, metrics: { ...f.metrics, lcp: fieldMetric(6000, "poor") } })), max: 0.01, label: /does not pass/ },
  "technical.field.inp": { mutate: (r) => mapKind(r, EK.FIELD_PERF, (f) => ({ ...f, metrics: { ...f.metrics, inp: fieldMetric(900, "poor") } })), max: 0.01, label: /does not pass/ },
  "technical.field.cls": { mutate: (r) => mapKind(r, EK.FIELD_PERF, (f) => ({ ...f, metrics: { ...f.metrics, cls: fieldMetric(0.5, "poor") } })), max: 0.01, label: /does not pass/ },

  /* ---- technical: payload and delivery ---- */
  "technical.payload.total-weight": {
    mutate: (r) => mapKind(r, EK.LAB_PERF, (p) => ({ ...p, transfer: { ...p.transfer, totalBytes: 6_000_000 } })),
    max: 0.01,
    affected: [U("/")],
  },
  "technical.payload.js-weight": {
    mutate: (r) => mapKind(r, EK.LAB_PERF, (p) => ({ ...p, transfer: { ...p.transfer, jsBytes: 2_000_000 } })),
    max: 0.01,
    affected: [U("/")],
  },
  "technical.payload.render-blocking": {
    mutate: (r) =>
      patchPages(
        mapKind(r, EK.LAB_PERF, (p) => ({ ...p, audits: { ...p.audits, renderBlockingMs: 3000 } })),
        ["/products/classic-tee"],
        (p) => ({ tech: { ...p.tech, renderBlockingScripts: 5 } }),
      ),
    max: 0.01,
    affected: [U("/products/classic-tee")],
  },
  "technical.images.delivery": {
    mutate: (r) =>
      patchPages(
        mapKind(r, EK.LAB_PERF, (p) => ({ ...p, audits: { ...p.audits, unoptimisedImagesBytes: 900_000, offscreenImagesBytes: 500_000 } })),
        ["/"],
        (p) => ({ images: { ...p.images, modernFormat: 0 } }),
      ),
    max: 0.01,
    affected: [U("/")],
  },
  "technical.fonts.loading": {
    mutate: (r) =>
      patchPages(
        mapKind(r, EK.LAB_PERF, (p) => ({ ...p, transfer: { ...p.transfer, fontBytes: 500_000 } })),
        ["/"],
        (p) => ({ tech: { ...p.tech, preloadedFonts: 0 } }),
      ),
    max: 0.01,
    affected: [U("/")],
  },
  "technical.delivery.compression": {
    mutate: (r) =>
      patchPages(
        mapKind(r, EK.LAB_PERF, (p) => ({ ...p, audits: { ...p.audits, textCompressionBytes: 400_000 } })),
        PRODUCTS,
        (p) => ({ tech: { ...p.tech, responseHeaders: { ...p.tech.responseHeaders, contentEncoding: undefined } } }),
      ),
    max: 0.3,
    affected: PRODUCTS.map(U),
  },
  "technical.delivery.cache-policy": {
    mutate: (r) => mapKind(r, EK.LAB_PERF, (p) => ({ ...p, audits: { ...p.audits, cachePolicyBytes: 2_000_000 } })),
    max: 0.01,
    affected: [U("/")],
  },
  "technical.thirdparty.weight": {
    mutate: (r) => mapKind(r, EK.LAB_PERF, (p) => ({ ...p, transfer: { ...p.transfer, thirdPartyBytes: 1_500_000, thirdPartyHosts: Array.from({ length: 30 }, (_, i) => `h${i}.example.net`) } })),
    max: 0.01,
    affected: [U("/")],
  },
  "technical.delivery.http2": {
    mutate: (r) => mapKind(r, EK.LAB_PERF, (p) => ({ ...p, audits: { ...p.audits, usesHttp2: false } })),
    max: 0.35,
    affected: [U("/")],
  },

  /* ---- technical: reliability ---- */
  "technical.https.enforced": {
    mutate: (r) => mapKind(r, EK.HTTPS, (h) => ({ ...h, httpRedirectsToHttps: false, wwwCanonicalisation: "split" as const })),
    max: 0.35,
    label: /not redirected/,
  },
  "technical.https.mixed-content": {
    mutate: (r) => mapKind(r, EK.HTTPS, (h) => ({ ...h, mixedContentPages: ["/", "/about", "/contact", "/cart"].map(U) })),
    max: 0.01,
    affected: ["/", "/about", "/contact", "/cart"].map(U),
  },
  "technical.https.hsts": { mutate: (r) => mapKind(r, EK.HTTPS, (h) => ({ ...h, hstsHeader: false })), max: 0.01 },
  "technical.links.broken": {
    mutate: (r) =>
      mapKind(r, EK.LINK_CHECK, (l) => ({ ...l, broken: Array.from({ length: 10 }, (_, i) => ({ from: U("/"), href: U(`/old-${i}`), status: 404 })) })),
    max: 0.01,
    affected: Array.from({ length: 10 }, (_, i) => U(`/old-${i}`)),
  },
  "technical.redirects.chains": {
    mutate: (r) =>
      mapKind(r, EK.REDIRECTS, () => ({
        chains: [
          { from: U("/loop"), hops: [{ url: U("/loop"), status: 301 }], final: U("/loop"), loop: true },
          { from: U("/four"), hops: [1, 2, 3, 4].map((n) => ({ url: U(`/four-${n}`), status: 301 })), final: U("/four-4"), loop: false },
          { from: U("/three"), hops: [1, 2, 3].map((n) => ({ url: U(`/three-${n}`), status: 301 })), final: U("/three-3"), loop: false },
        ],
        longest: 4,
        tempRedirectsInternal: 5,
      })),
    max: 0.3,
    affected: [U("/loop"), U("/four"), U("/three")],
  },
  "technical.mobile.viewport": {
    mutate: (r) => patchPages(r, ["/products/classic-tee", "/about", "/cart"], { hasViewportMeta: false }),
    max: 0.8,
    affected: ["/products/classic-tee", "/about", "/cart"].map(U),
  },
  "technical.mobile.lazy-hero": {
    mutate: (r) => patchPages(r, ["/", ...PRODUCTS.slice(0, 3)], (p) => ({ images: { ...p.images, aboveFoldLazy: 2 } })),
    max: 0.7,
    affected: ["/", ...PRODUCTS].map(U),
  },
  "technical.a11y.automated": {
    mutate: (r) =>
      mapKind(r, EK.A11Y, (a) => ({
        ...a,
        violations: [violation("color-contrast", "critical"), violation("label", "critical"), violation("image-alt", "serious"), violation("link-name", "serious"), violation("button-name", "serious")],
      })),
    max: 0.35,
    affected: [U("/")],
    label: /not proof of WCAG conformance/,
  },
  "technical.render.parity": {
    mutate: (r) => mapKind(r, EK.RENDER_PARITY, (p) => ({ ...p, contentOnlyAfterJs: 0.8 })),
    max: 0.01,
    affected: [U("/")],
  },
  "technical.crawl.access": {
    mutate: (r) => [...mapKind(r, EK.CRAWL_SUMMARY, (c) => ({ ...c, errors: 6 })), pageEv({ url: U("/broken-a"), status: 503 }), pageEv({ url: U("/broken-b"), status: 502 })],
    max: 0.01,
    affected: [U("/broken-a"), U("/broken-b")],
  },

  /* ---- authority ---- */
  "authority.trust.pages": {
    mutate: (r) => {
      const keep = ["/", ...PRODUCTS];
      const slim = r.filter((x) => x.kind !== EK.PAGE || keep.includes((x.url ?? "").replace(U(""), "") || "/"));
      return patchPages(slim, everyPage, (p) => ({ links: { ...p.links, internal: [], internalCount: 0 } }));
    },
    max: 0.01,
    label: /not found: about page, contact page, privacy policy, shipping information, returns or refund policy/,
  },
  "authority.contact.completeness": {
    mutate: (r) =>
      patchPages(r, everyPage, (p) => ({
        contact: { ...p.contact, tel: [], email: [], contactFormPresent: false, addressText: undefined },
        links: { ...p.links, internal: p.links.internal.filter((l) => !/contact|support/i.test(`${l.href} ${l.text}`)), external: [] as typeof p.links.external },
      })).filter((x) => x.kind !== EK.PAGE || !/\/contact/.test(x.url ?? "")),
    max: 0.01,
    label: /missing: phone number.*email address, contact form or contact link/,
  },
  "authority.reviews.signals": {
    mutate: (r) => patchPages(r, PRODUCTS, (p) => ({ commerce: { ...p.commerce, reviewWidgetHosts: [] } })),
    max: 0.01,
    affected: PRODUCTS.map(U),
    label: /no visible review widget/,
  },
  "authority.social.profiles": { mutate: (r) => patchPages(r, everyPage, { social: {} }), max: 0.01, affected: [U("/")] },
  "authority.local.listing": { mutate: (r) => mapKind(r, EK.LOCAL_LISTING, () => ({ found: false })), max: 0.01, label: /No matching business listing was found by the lookup/ },
  "authority.backlinks.profile": {
    mutate: (r) => mapKind(r, EK.BACKLINKS, (b) => ({ ...b, referringDomains: 2, backlinks: 3 })),
    max: 0.15,
    label: /Third-party estimate/,
  },
  "authority.security.headers": {
    mutate: (r) =>
      mapKind(r, EK.SECURITY_HEADERS, (h) => ({
        ...h,
        headers: { "content-security-policy": false, "x-content-type-options": false, "x-frame-options": false, "referrer-policy": false, "permissions-policy": false, "strict-transport-security": true },
      })),
    max: 0.01,
    affected: [U("/")],
  },
  "authority.badges.payment-trust": {
    mutate: (r) => patchPages(r, everyPage, (p) => ({ commerce: { ...p.commerce, paymentBadges: [] } })),
    max: 0.01,
    affected: [...PRODUCTS, "/cart"].map(U),
  },
  "authority.brand.story": {
    mutate: (r) => patchPages(r, ["/about"], { wordCount: 40, textSample: "Welcome." }),
    max: 0.01,
    affected: [U("/about")],
  },
};

function PAGE_PATHS_WITHOUT_CART(): string[] {
  return ["/", ...PRODUCTS, "/collections/all", "/blog/care-guide", "/about", "/contact", "/policies/privacy-policy", "/policies/shipping-policy", "/policies/refund-policy"];
}

/* ------------------------------ helpers over outcomes ------------------------------ */

/** Every human-readable string an outcome carries, including what the rule would recommend. */
function outcomeStrings(r: RuleDef, o: RuleOutcome): string[] {
  if (o.status !== "scored") return [o.reason];
  return [o.measuredLabel, o.conditions ?? "", r.recommend(o), String(o.measured ?? "")];
}

const unavailableReason = (o: RuleOutcome): string => (o.status === "unavailable" || o.status === "not_applicable" ? o.reason : "");

/* ============================ registry and metadata ============================ */

describe("registry", () => {
  it("passes validateRegistry with no duplicate ids or signal families shared across categories", () => {
    expect(() => validateRegistry(ALL)).not.toThrow();
    expect(new Set(ALL.map((r) => r.id)).size).toBe(ALL.length);
  });

  it("ids are prefixed with their category and families are namespaced by category", () => {
    const familyPrefix = { seo: "seo:", technical: "tech:", authority: "auth:" } as const;
    for (const r of SEO_RULES) expect(r.category).toBe("seo");
    for (const r of TECHNICAL_RULES) expect(r.category).toBe("technical");
    for (const r of AUTHORITY_RULES) expect(r.category).toBe("authority");
    for (const r of ALL) {
      expect(r.id.startsWith(`${r.category}.`), r.id).toBe(true);
      expect(r.id).toMatch(/^[a-z]+(\.[a-z0-9-]+){2,3}$/);
      expect(r.signalFamily.startsWith(familyPrefix[r.category as keyof typeof familyPrefix]), r.id).toBe(true);
    }
  });

  it("has the planned number of rules per category", () => {
    expect(SEO_RULES.length).toBe(22);
    expect(TECHNICAL_RULES.length).toBe(32);
    expect(AUTHORITY_RULES.length).toBe(9);
  });

  it("every rule has a title, methodology, source, evidence needs, a positive weight and a version", () => {
    for (const r of ALL) {
      expect(r.title.trim().length, r.id).toBeGreaterThan(5);
      expect(r.methodology.trim().length, r.id).toBeGreaterThan(80);
      expect(r.source.trim().length, r.id).toBeGreaterThan(5);
      expect(r.needs.length, r.id).toBeGreaterThan(0);
      expect(r.weight, r.id).toBeGreaterThan(0);
      expect(r.version, r.id).toBeGreaterThanOrEqual(1);
      expect(["readiness", "visibility"], r.id).toContain(r.group);
    }
  });

  it("observed search rules are in the visibility group and the rest are readiness", () => {
    const visibility = ALL.filter((r) => r.group === "visibility").map((r) => r.id).sort();
    expect(visibility).toEqual(["authority.local.listing", "seo.keywords.breadth", "seo.local.pack", "seo.serp.branded", "seo.serp.nonbranded"]);
  });

  it("every rule recommends one concrete sentence for a score below 1", () => {
    for (const r of ALL) {
      for (const synthetic of [syntheticOutcome(0), syntheticOutcome(0.5, { affectedUrls: [U("/a"), U("/b")] }), syntheticOutcome(0.9, { measured: "text" }), syntheticOutcome(0.3, { measured: false })]) {
        const text = r.recommend(synthetic);
        expect(typeof text, r.id).toBe("string");
        expect(text.trim().length, r.id).toBeGreaterThan(30);
        expect(text, r.id).not.toMatch(/guarantee[sd]?\s+(?:to\s+)?(?:rank|top|first|#1|revenue|sales|traffic)/i);
        expect(text, r.id).not.toMatch(/\b(?:skyrocket|dominate|boost your)\b/i);
        expect(text, r.id).not.toMatch(/[.!?]\s+[A-Z]/); // one sentence
        expect(text.trim().endsWith("."), r.id).toBe(true);
      }
    }
  });

  it("every poor case in the table belongs to a real rule and every rule has one", () => {
    expect(Object.keys(POOR).sort()).toEqual(ALL.map((r) => r.id).sort());
  });
});

/* ============================ perfect, poor, missing ============================ */

describe("perfect evidence scores 1 for every rule", () => {
  it.each(ALL.map((r) => [r.id]))("%s", (id) => {
    const r = rule(id);
    const o = scoredOf(runRule(r, perfectRecords()));
    expect(o.score).toBeGreaterThanOrEqual(0.95);
    expect(o.affectedUrls).toEqual([]);
    expect(o.measuredLabel.trim().length).toBeGreaterThan(10);
    expect(o.evidenceIds.length).toBeGreaterThan(0);
    expect(o.confidence).toBeGreaterThan(0);
    expect(o.confidence).toBeLessThanOrEqual(1);
  });

  it("every evidence id a rule cites exists in the bundle it read", () => {
    const records = perfectRecords();
    const known = new Set(records.map((x) => x.id));
    for (const r of ALL) {
      const o = scoredOf(runRule(r, records));
      for (const id of o.evidenceIds) expect(known.has(id), `${r.id} cites unknown ${id}`).toBe(true);
    }
  });
});

describe("sparse and awkward real-world evidence", () => {
  const sparse = (): Evidence[] => [
    pageEv({ url: U("/") }),
    pageEv({ url: U("/shop"), pageType: "collection" }),
    pageEv({ url: U("/p/1"), pageType: "product", wordCount: 5 }),
    labEv("mobile", {
      metrics: { fcpMs: null, lcpMs: null, tbtMs: null, cls: null, speedIndexMs: null, ttfbMs: null, inpMs: null },
      transfer: { totalBytes: null, jsBytes: null, cssBytes: null, imageBytes: null, fontBytes: null, requests: null, thirdPartyBytes: null, thirdPartyHosts: [] },
      audits: {
        renderBlockingMs: null, unusedJsBytes: null, unusedCssBytes: null, unoptimisedImagesBytes: null, offscreenImagesBytes: null, nextGenFormatBytes: null,
        textCompressionBytes: null, cachePolicyBytes: null, mainThreadMs: null, domSize: null, layoutShiftCulprits: null, usesHttp2: null,
      },
    }),
    ev(EK.FIELD_PERF, makeField({ metrics: { lcp: fieldMetric(null, null), inp: fieldMetric(null, null), cls: fieldMetric(null, null), fcp: fieldMetric(null, null), ttfb: fieldMetric(null, null) } })),
    ev(EK.A11Y, makeA11y("mobile", { violations: [{ id: "x", impact: null, help: "x", nodes: 0, wcag: [], sampleSelectors: [] }] })),
    ev(EK.SERP, serpObs({ items: [], subject: { rank: null, inSampledDepth: false } })),
    ev(EK.RANKED_KEYWORDS, { target: "example.test", location: "US", total: 0, top3: 0, top10: 0, top20: 0, brandedShare: null, items: [] }),
    ev(EK.BACKLINKS, { target: "example.test", referringDomains: 0, backlinks: null, label: "third_party_estimate" }),
    ev(EK.LOCAL_LISTING, { found: true }),
    ev(EK.HTTPS, { httpRedirectsToHttps: null, hstsHeader: false, certificateValid: null, mixedContentPages: [], wwwCanonicalisation: "unknown" }),
    ev(EK.LINK_CHECK, { checked: 0, broken: [], skippedAsUnsafeOrExternalLimit: 0, method: "HEAD+GET fallback, internal links, capped sample" }),
    ev(EK.REDIRECTS, { chains: [], longest: 0, tempRedirectsInternal: 0 }),
  ];

  it("never throws, and every scored outcome is finite, in range and cites evidence", () => {
    const records = sparse();
    for (const r of ALL) {
      const o = runRule(r, records);
      if (o.status === "scored") {
        expect(Number.isFinite(o.score), r.id).toBe(true);
        expect(o.score, r.id).toBeGreaterThanOrEqual(0);
        expect(o.score, r.id).toBeLessThanOrEqual(1);
        expect(o.confidence, r.id).toBeGreaterThanOrEqual(0);
        expect(o.confidence, r.id).toBeLessThanOrEqual(1);
        expect(o.evidenceIds.length, r.id).toBeGreaterThan(0);
        expect(o.measuredLabel, r.id).not.toMatch(/NaN|undefined|Infinity/);
      } else {
        expect(unavailableReason(o).length, r.id).toBeGreaterThan(10);
        expect(unavailableReason(o), r.id).not.toMatch(/NaN|undefined/);
      }
    }
  });

  it("null lab metrics make lab rules unavailable instead of scoring zero", () => {
    for (const r of TECHNICAL_RULES.filter((x) => x.id.startsWith("technical.lab.mobile."))) expect(runRule(r, sparse()).status, r.id).toBe("unavailable");
  });

  it("an empty ranked keyword result for a domain is reported as a finding with the provider's scope, not as missing data", () => {
    const o = scoredOf(runRule(rule("seo.keywords.breadth"), sparse()));
    expect(o.score).toBe(0);
    expect(o.measuredLabel).toMatch(/No ranked keywords were returned/);
    expect(o.confidence).toBeLessThanOrEqual(0.6);
  });
});

describe("poor evidence scores clearly lower and names the failing URLs", () => {
  it.each(ALL.map((r) => [r.id]))("%s", (id) => {
    const r = rule(id);
    const c = POOR[id];
    const o = scoredOf(runRule(r, c.mutate(perfectRecords()), c.site));
    expect(o.score).toBeLessThanOrEqual(c.max);
    expect(o.score).toBeGreaterThanOrEqual(0);
    if (c.affected) expect([...o.affectedUrls].sort()).toEqual([...c.affected].sort());
    if (c.label) expect(o.measuredLabel).toMatch(c.label);
    expect(o.affectedUrls.length).toBeLessThanOrEqual(20);
    expect(r.recommend(o).trim().length).toBeGreaterThan(30);
    expect(r.recommend(o)).not.toMatch(/[.!?]\s+[A-Z]/);
  });
});

describe("missing evidence is unavailable, never zero", () => {
  it.each(ALL.map((r) => [r.id]))("%s", (id) => {
    const r = rule(id);
    const o = runRule(r, withoutKinds(perfectRecords(), ...r.needs));
    expect(o.status).toBe("unavailable");
    expect(unavailableReason(o).trim().length).toBeGreaterThan(15);
  });

  it("an empty bundle leaves every rule unscored and the three categories without a score", () => {
    const s = scoreSite({ rules: ALL, bundle: bundleFrom([]), site: perfectSite(), profile, now: FIXTURE_NOW });
    expect(s.rules.every((x) => x.status === "unavailable")).toBe(true);
    expect(s.rules.every((x) => x.score === null)).toBe(true);
    for (const id of ["seo", "technical", "authority"]) expect(s.categories.find((c) => c.id === id)?.score).toBeNull();
  });
});

describe("text rules: no em or en dashes in anything a rule can show", () => {
  it("rule definitions and every outcome string are free of dash characters", () => {
    const offenders: string[] = [];
    const check = (where: string, s: string) => {
      if (DASHES.test(s)) offenders.push(`${where}: ${s.slice(0, 60)}`);
    };
    for (const r of ALL) {
      [r.id, r.title, r.methodology, r.source, r.signalFamily].forEach((s) => check(`${r.id} def`, s));
      const perfect = perfectRecords();
      const outcomes: RuleOutcome[] = [runRule(r, perfect), runRule(r, POOR[r.id].mutate(perfectRecords()), POOR[r.id].site), runRule(r, withoutKinds(perfect, ...r.needs))];
      outcomes.forEach((o, i) => outcomeStrings(r, o).forEach((s) => check(`${r.id} outcome ${i}`, s)));
      [syntheticOutcome(0), syntheticOutcome(0.5, { affectedUrls: [U("/a")] })].forEach((o) => check(`${r.id} synthetic`, r.recommend(o)));
    }
    expect(offenders).toEqual([]);
  });
});

/* ============================ not applicable cases ============================ */

describe("not applicable, with a reason, where the rule does not fit the business", () => {
  it("hreflang does not apply when no page declares it", () => {
    const o = runRule(rule("seo.hreflang.sanity"), patchPages(perfectRecords(), everyPage, { hreflang: [] }));
    expect(o.status).toBe("not_applicable");
    expect(unavailableReason(o)).toMatch(/hreflang/);
  });

  it("local pack is not applicable for an online business with no local queries, but unavailable for a local business", () => {
    const noLocal = perfectRecords().filter((x) => !(x.kind === EK.SERP && (x.payload as { intent?: string }).intent === "local"));
    expect(runRule(rule("seo.local.pack"), noLocal, { businessModel: "national_ecommerce" }).status).toBe("not_applicable");
    expect(runRule(rule("seo.local.pack"), noLocal, { businessModel: "local_physical" }).status).toBe("unavailable");
  });

  it("local pack is not applicable when no sampled local query displayed a pack", () => {
    const noPack = mapKind(perfectRecords(), EK.SERP, (o) => (o.intent === "local" ? { ...o, features: [], items: [] } : o));
    const o = runRule(rule("seo.local.pack"), noPack);
    expect(o.status).toBe("not_applicable");
    expect(unavailableReason(o)).toMatch(/local pack/);
  });

  it("images alt does not apply to a site with no images", () => {
    const o = runRule(rule("seo.images.alt"), patchPages(perfectRecords(), everyPage, (p) => ({ images: { ...p.images, total: 0, missingAlt: 0 } })));
    expect(o.status).toBe("not_applicable");
  });

  it("local listing does not apply to an online-only business with no matching listing, but applies once one is found", () => {
    const notFound = mapKind(perfectRecords(), EK.LOCAL_LISTING, () => ({ found: false }));
    expect(runRule(rule("authority.local.listing"), notFound, { businessModel: "national_ecommerce" }).status).toBe("not_applicable");
    expect(runRule(rule("authority.local.listing"), perfectRecords(), { businessModel: "national_ecommerce" }).status).toBe("scored");
    expect(runRule(rule("authority.local.listing"), notFound, { businessModel: "local_service" }).status).toBe("scored");
  });

  it("payment badges do not apply without commerce signals", () => {
    const nonCommerce = perfectRecords().filter((x) => x.kind !== EK.PAGE || ["/", "/about", "/contact"].includes((x.url ?? "").replace(U(""), "") || "/"));
    const stripped = patchPages(nonCommerce, everyPage, (p) => ({ commerce: { ...p.commerce, addToCartControls: 0, priceVisible: false } }));
    const o = runRule(rule("authority.badges.payment-trust"), stripped, { businessModel: "local_service" });
    expect(o.status).toBe("not_applicable");
    expect(unavailableReason(o)).toMatch(/commerce/);
  });

  it("payment badges are unavailable, not zero, when no cart or checkout was read and none shows on the product pages", () => {
    const productsOnly = patchPages(
      perfectRecords().filter((x) => x.kind !== EK.PAGE || PAGE_PATHS_WITHOUT_CART().some((path) => (x.url ?? "") === U(path) || (x.url ?? "").replace(U(""), "") === path)),
      everyPage,
      (p) => ({ commerce: { ...p.commerce, paymentBadges: [] } }),
    );
    const o = runRule(rule("authority.badges.payment-trust"), productsOnly, {});
    expect(o.status).toBe("unavailable");
    expect(unavailableReason(o)).toMatch(/cart and checkout were not examined/);
    // A badge that is visible still counts, and the label names only the kind of page that was read.
    const withBadge = patchPages(productsOnly, PRODUCTS, (p) => ({ commerce: { ...p.commerce, paymentBadges: ["visa", "paypal"] } }));
    const scored = scoredOf(runRule(rule("authority.badges.payment-trust"), withBadge, {}));
    expect(scored.measuredLabel).toMatch(/product pages? show payment or trust badges/);
    expect(scored.measuredLabel).not.toMatch(/cart or checkout/);
  });

  it("shipping and returns pages are only required of businesses that sell online", () => {
    const keep = ["/", "/about", "/contact", "/policies/privacy-policy"];
    const slim = perfectRecords().filter((x) => x.kind !== EK.PAGE || keep.includes((x.url ?? "").replace(U(""), "") || "/"));
    const stripped = patchPages(slim, everyPage, (p) => ({ commerce: { ...p.commerce, addToCartControls: 0, priceVisible: false }, links: { ...p.links, internal: p.links.internal.filter((l) => !/shipping|refund/.test(l.href)) } }));
    const service = scoredOf(runRule(rule("authority.trust.pages"), stripped, { businessModel: "local_service" }));
    expect(service.score).toBe(1);
    expect(service.measuredLabel).toMatch(/3 of 3/);
    const shop = scoredOf(runRule(rule("authority.trust.pages"), stripped, { businessModel: "national_ecommerce" }));
    expect(shop.score).toBeCloseTo(3 / 5, 5);
  });

  it("brand story is unavailable, not penalised twice, when no about page was crawled", () => {
    const noAbout = perfectRecords().filter((x) => !(x.kind === EK.PAGE && (x.url ?? "").endsWith("/about")));
    expect(runRule(rule("authority.brand.story"), noAbout).status).toBe("unavailable");
  });
});

/* ============================ technical specifics ============================ */

describe("lab performance", () => {
  const lcpMobile = rule("technical.lab.mobile.lcp");
  const lcpWith = (ms: number, device: "mobile" | "desktop" = "mobile") => [labEv(device, { metrics: { ...makeLab(device).metrics, lcpMs: ms } })];
  const lcp = (ms: number) => scoredOf(runRule(lcpMobile, lcpWith(ms)));

  it("LCP boundaries follow Google's thresholds: good at exactly 2500 ms, needs improvement up to exactly 4000 ms, poor above", () => {
    const good = lcp(2500);
    expect(good.score).toBe(1);
    expect(good.measuredLabel).toMatch(/rates good/);

    const justOver = lcp(2501);
    expect(justOver.score).toBeLessThan(1);
    expect(justOver.measuredLabel).toMatch(/needs improvement/);

    const edge = lcp(4000);
    expect(edge.score).toBeCloseTo(0.5, 5);
    expect(edge.measuredLabel).toMatch(/needs improvement/);

    const poor = lcp(4001);
    expect(poor.score).toBeLessThan(0.5);
    expect(poor.measuredLabel).toMatch(/rates poor/);
    expect(lcp(5500).score).toBe(0);
    expect(lcp(9000).score).toBe(0);
  });

  it("desktop LCP uses the same boundaries", () => {
    const d = (ms: number) => scoredOf(runRule(rule("technical.lab.desktop.lcp"), lcpWith(ms, "desktop")));
    expect(d(2500).score).toBe(1);
    expect(d(4000).score).toBeCloseTo(0.5, 5);
    expect(d(4001).measuredLabel).toMatch(/rates poor/);
  });

  it("CLS, TBT, FCP and TTFB boundaries match the published thresholds", () => {
    const at = (id: string, device: "mobile" | "desktop", field: keyof LabPerf["metrics"], value: number) =>
      scoredOf(runRule(rule(id), [labEv(device, { metrics: { ...makeLab(device).metrics, [field]: value } as LabPerf["metrics"] })]));
    expect(at("technical.lab.mobile.cls", "mobile", "cls", 0.1).score).toBe(1);
    expect(at("technical.lab.mobile.cls", "mobile", "cls", 0.25).score).toBeCloseTo(0.5, 5);
    expect(at("technical.lab.mobile.tbt", "mobile", "tbtMs", 200).score).toBe(1);
    expect(at("technical.lab.mobile.tbt", "mobile", "tbtMs", 600).score).toBeCloseTo(0.5, 5);
    expect(at("technical.lab.desktop.fcp", "desktop", "fcpMs", 1800).score).toBe(1);
    expect(at("technical.lab.desktop.fcp", "desktop", "fcpMs", 3000).score).toBeCloseTo(0.5, 5);
    expect(at("technical.lab.desktop.ttfb", "desktop", "ttfbMs", 800).score).toBe(1);
    expect(at("technical.lab.desktop.ttfb", "desktop", "ttfbMs", 1800).score).toBeCloseTo(0.5, 5);
  });

  it("uses the median across tested URLs and says so", () => {
    const records = [2000, 3000, 9000].map((ms) => labEv("mobile", { metrics: { ...makeLab("mobile").metrics, lcpMs: ms } }));
    const o = scoredOf(runRule(lcpMobile, records));
    expect(o.measured).toBe(3000);
    expect(o.measuredLabel).toMatch(/median of 3 tested URLs/);
    expect(lcpMobile.methodology).toMatch(/median/);
  });

  it("mobile and desktop rules carry different conditions strings, and mobile matches the documented format", () => {
    const records = perfectRecords();
    for (const m of ["lcp", "cls", "tbt", "fcp", "ttfb"]) {
      const mobile = scoredOf(runRule(rule(`technical.lab.mobile.${m}`), records));
      const desktop = scoredOf(runRule(rule(`technical.lab.desktop.${m}`), records));
      expect(mobile.conditions).not.toBe(desktop.conditions);
    }
    expect(scoredOf(runRule(lcpMobile, records)).conditions).toBe("mobile|lighthouse 13.7.0|simulated slow 4G, 4x CPU");
  });

  it("mobile rules are unavailable without mobile tests even when desktop tests exist", () => {
    const o = runRule(lcpMobile, onlyKinds(perfectRecords(), EK.LAB_PERF).filter((x) => (x.payload as { device: string }).device === "desktop"));
    expect(o.status).toBe("unavailable");
    expect(unavailableReason(o)).toMatch(/mobile/);
  });

  it("describes lab results as a simulation of page experience and never as a search ranking measurement", () => {
    for (const r of TECHNICAL_RULES.filter((x) => x.id.startsWith("technical.lab."))) {
      expect(r.methodology, r.id).toMatch(/simulat/i);
      expect(r.methodology, r.id).toMatch(/page experience/i);
      const o = scoredOf(runRule(r, perfectRecords()));
      expect(o.measuredLabel, r.id).toMatch(/simulated/i);
    }
    const banned = /ranking factor|ranking signal|rank higher|improve (?:your )?rankings|boost (?:your )?rank|ranking measurement/i;
    for (const r of TECHNICAL_RULES) {
      expect(r.methodology, r.id).not.toMatch(banned);
      expect(r.recommend(syntheticOutcome(0.2)), r.id).not.toMatch(banned);
      const o = runRule(r, perfectRecords());
      if (o.status === "scored") expect(o.measuredLabel, r.id).not.toMatch(banned);
    }
  });
});

describe("field data", () => {
  const FIELD_IDS = ["technical.field.lcp", "technical.field.inp", "technical.field.cls"];

  it("is unavailable, with a plain reason that is not a failure, when the site has no CrUX data", () => {
    for (const id of FIELD_IDS) {
      const o = runRule(rule(id), withoutKinds(perfectRecords(), EK.FIELD_PERF));
      expect(o.status, id).toBe("unavailable");
      expect(unavailableReason(o), id).toMatch(/No field data was available for this run/);
      expect(unavailableReason(o), id).toMatch(/not a failure/);
    }
  });

  it("is unavailable when a record exists but has no p75 for that metric", () => {
    const records = mapKind(perfectRecords(), EK.FIELD_PERF, (f) => ({ ...f, metrics: { ...f.metrics, inp: fieldMetric(null, null) } }));
    expect(runRule(rule("technical.field.inp"), records).status).toBe("unavailable");
    expect(runRule(rule("technical.field.lcp"), records).status).toBe("scored");
  });

  it("states whether the data describes the origin or a single page, and prefers the origin", () => {
    const origin = scoredOf(runRule(rule("technical.field.lcp"), [ev(EK.FIELD_PERF, makeField())]));
    expect(origin.measuredLabel).toMatch(/origin level/);
    const page = scoredOf(runRule(rule("technical.field.lcp"), [ev(EK.FIELD_PERF, makeField({ scope: "url", target: "https://example.test/products/classic-tee" }))]));
    expect(page.measuredLabel).toMatch(/page level/);
    const both = scoredOf(
      runRule(rule("technical.field.lcp"), [
        ev(EK.FIELD_PERF, makeField({ scope: "url", target: "https://example.test/", metrics: { ...makeField().metrics, lcp: fieldMetric(5000, "poor") } })),
        ev(EK.FIELD_PERF, makeField()),
      ]),
    );
    expect(both.measuredLabel).toMatch(/origin level/);
    expect(both.measured).toBe(2000);
  });

  it("passes at exactly the good threshold and records the field conditions", () => {
    const at = (lcp: number) => scoredOf(runRule(rule("technical.field.lcp"), [ev(EK.FIELD_PERF, makeField({ metrics: { ...makeField().metrics, lcp: fieldMetric(lcp, "good") } }))]));
    expect(at(2500).score).toBe(1);
    expect(at(2500).measuredLabel).toMatch(/passes/);
    expect(at(4000).score).toBeCloseTo(0.5, 5);
    expect(at(4001).measuredLabel).toMatch(/does not pass/);
    expect(at(2500).conditions).toBe("field|crux|origin|PHONE|2026-11-01 to 2026-11-28");
  });
});

describe("third-party weight sets aside what the platform itself serves, for every platform alike", () => {
  const thirdParty = rule("technical.thirdparty.weight");
  const lab = (byHost: Record<string, number> | undefined, hosts: string[]) =>
    mapKind(perfectRecords(), EK.LAB_PERF, (p) => ({
      ...p,
      transfer: { ...p.transfer, thirdPartyBytes: Object.values(byHost ?? { x: 640_000 }).reduce((a, n) => a + n, 0), thirdPartyHosts: hosts, ...(byHost ? { thirdPartyByHost: byHost } : {}) },
    }));
  const outcome = (records: Evidence[], platform?: string) => scoredOf(runRule(thirdParty, records, platform ? { platform } : {}));

  const dashery = { "assets.teepublic.com": 210_000, "images.teepublic.com": 170_000, "res.cloudinary.com": 140_000, "app.consentkit.example": 44_000, "api.consentkit.example": 31_000 };
  const shopify = { "cdn.shopify.com": 700_000, "shop.app": 90_000, "connect.facebook.net": 70_000, "www.googletagmanager.com": 8_000 };

  it("does not charge a hosted store for the platform's own hosts, and names what was set aside and what remains", () => {
    const o = outcome(lab(dashery, Object.keys(dashery)), "dashery");
    expect(o.measuredLabel).toMatch(/Third-party code transfers 75 KB .*from 2 hosts, mostly app\.consentkit\.example, api\.consentkit\.example/);
    expect(o.measuredLabel).toMatch(/520 KB from 3 hosts run by the dashery platform itself \(assets\.teepublic\.com, images\.teepublic\.com, res\.cloudinary\.com\) is not counted/);
    expect(o.score).toBeGreaterThan(outcome(lab(dashery, Object.keys(dashery))).score);
    expect(thirdParty.recommend(o)).toMatch(/^Review what loads from app\.consentkit\.example, api\.consentkit\.example: /);
  });

  it("applies the same lens to Shopify as to Dashery, and to no site without a listed platform", () => {
    const hosts = Object.keys(shopify);
    const withPlatform = outcome(lab(shopify, hosts), "shopify");
    expect(withPlatform.measuredLabel).toMatch(/from 2 hosts, mostly connect\.facebook\.net/);
    expect(withPlatform.measuredLabel).toMatch(/from 2 hosts run by the shopify platform itself \(cdn\.shopify\.com, shop\.app\) is not counted/);
    const custom = outcome(lab(shopify, hosts), "woocommerce");
    expect(custom.measuredLabel).not.toMatch(/platform itself/);
    expect(custom.measuredLabel).toMatch(/from 4 hosts/);
    expect(withPlatform.score).toBeGreaterThan(custom.score);
  });

  it("does not set anything aside without the request log's bytes by host, so the two halves never disagree", () => {
    const o = outcome(lab(undefined, Object.keys(dashery)), "dashery");
    expect(o.measuredLabel).not.toMatch(/platform itself/);
    expect(o.measuredLabel).toMatch(/from 5 hosts/);
  });

  it("only sets aside hosts that really belong to the platform: a lookalike host is still third party", () => {
    const byHost = { "cdn.shopify.com.evil.example": 200_000, "notshopify.com": 100_000 };
    const o = outcome(lab(byHost, Object.keys(byHost)), "shopify");
    expect(o.measuredLabel).not.toMatch(/platform itself/);
  });
});

describe("footer checks do not read a cut-off page as an empty one", () => {
  for (const id of ["authority.trust.pages", "authority.social.profiles", "authority.badges.payment-trust"]) {
    it(`${id}: a poor result on a home page cut at the read limit is unavailable, not zero`, () => {
      const poor = POOR[id].mutate(perfectRecords());
      const open = scoredOf(runRule(rule(id), poor));
      expect(open.score).toBeLessThan(0.5);
      const cut = runRule(rule(id), patchPages(poor, ["/"], { htmlTruncated: true }));
      expect(cut.status).toBe("unavailable");
      expect(unavailableReason(cut)).toMatch(/larger than the read limit/);
    });
  }

  it("a good result is left alone, and a cut-off page does not make a check unavailable when it found everything", () => {
    const good = scoredOf(runRule(rule("authority.trust.pages"), patchPages(perfectRecords(), ["/"], { htmlTruncated: true })));
    expect(good.score).toBe(1);
  });
});

describe("accessibility is automated testing only", () => {
  const a11y = rule("technical.a11y.automated");
  it("methodology and every measured label say automated testing is not proof of WCAG conformance", () => {
    expect(a11y.methodology).toMatch(/not proof of WCAG conformance/);
    for (const records of [perfectRecords(), POOR["technical.a11y.automated"].mutate(perfectRecords())]) {
      expect(scoredOf(runRule(a11y, records)).measuredLabel).toMatch(/not proof of WCAG conformance/);
    }
    expect(a11y.recommend(syntheticOutcome(0.4))).toMatch(/not proof of WCAG conformance/);
  });

  it("weights critical and serious violations above moderate and minor ones", () => {
    const one = (impact: "critical" | "serious" | "moderate" | "minor") => scoredOf(runRule(a11y, [ev(EK.A11Y, makeA11y("mobile", { violations: [violation("r", impact)] }))])).score;
    expect(one("critical")).toBeLessThan(one("serious"));
    expect(one("serious")).toBeLessThan(one("moderate"));
    expect(one("moderate")).toBeLessThan(one("minor"));
    expect(one("minor")).toBeLessThan(1);
  });

  it("the advice names the rules that were violated, not a generic list", () => {
    const records = [ev(EK.A11Y, makeA11y("mobile", { violations: [violation("color-contrast", "serious"), violation("label", "critical"), violation("region", "minor")] }))];
    const o = scoredOf(runRule(a11y, records));
    expect(o.measuredLabel).toMatch(/including label, color-contrast, region\./);
    const advice = a11y.recommend(o);
    expect(advice).toMatch(/label, color-contrast, region/);
    expect(advice).not.toMatch(/form fields without labels/);
    expect(advice).not.toMatch(/[.!?]\s+[A-Z]/);
  });

  it("falls back to a plain sentence when no rule ids are in the label", () => {
    expect(a11y.recommend(syntheticOutcome(0.4))).toMatch(/^Fix the critical and serious findings first/);
  });

  it("only the technical category scores accessibility", () => {
    const readsA11y = ALL.filter((r) => r.needs.includes(EK.A11Y)).map((r) => r.id);
    expect(readsA11y).toEqual(["technical.a11y.automated"]);
  });
});

describe("crawl access treats blocks by the site as limitations", () => {
  const access = rule("technical.crawl.access");
  const blocked = (records: Evidence[]) =>
    mapKind(records, EK.CRAWL_SUMMARY, (c) => ({ ...c, pagesFetched: 0, blockedBySite: [{ url: U("/"), status: 403 }, { url: U("/shop"), status: 429 }] }));

  it("is unavailable, with a limitation reason, when bot protection refused every page", () => {
    const o = runRule(access, blocked(perfectRecords()));
    expect(o.status).toBe("unavailable");
    expect(unavailableReason(o)).toMatch(/measurement limitation, not a defect of the site/);
  });

  it("is unavailable when robots.txt disallows our crawler", () => {
    const records = mapKind(mapKind(perfectRecords(), EK.CRAWL_SUMMARY, (c) => ({ ...c, pagesFetched: 0 })), EK.ROBOTS, (r) => ({ ...r, blocksOurBot: true }));
    expect(unavailableReason(runRule(access, records))).toMatch(/limitation/);
  });

  it("records blocked pages in the label without scoring them", () => {
    const records = mapKind(perfectRecords(), EK.CRAWL_SUMMARY, (c) => ({ ...c, blockedBySite: [{ url: U("/x"), status: 403 }], skippedByRobots: 4, truncated: true }));
    const o = scoredOf(runRule(access, records));
    expect(o.score).toBe(1);
    expect(o.measuredLabel).toMatch(/refused our crawler.*not scored/);
    expect(o.measuredLabel).toMatch(/robots\.txt disallows/);
    expect(o.measuredLabel).toMatch(/stopped at its limit/);
  });

  it("the SEO robots rule does not score a block of our own crawler", () => {
    const records = mapKind(perfectRecords(), EK.ROBOTS, (r) => ({ ...r, blocksOurBot: true, allowsAllCrawlersOnHome: false }));
    expect(scoredOf(runRule(rule("seo.robots.sanity"), records)).score).toBe(1);
  });
});

describe("technical reliability details", () => {
  it("an invalid certificate caps HTTPS at 0.1 and a home page ending on http caps it at 0.2", () => {
    const cert = scoredOf(runRule(rule("technical.https.enforced"), mapKind(perfectRecords(), EK.HTTPS, (h) => ({ ...h, certificateValid: false }))));
    expect(cert.score).toBeLessThanOrEqual(0.1);
    const insecure = scoredOf(runRule(rule("technical.https.enforced"), patchPages(perfectRecords(), ["/"], { finalUrl: "http://example.test/" })));
    expect(insecure.score).toBeLessThanOrEqual(0.2);
    expect(insecure.affectedUrls).toEqual([U("/")]);
  });

  it("any mixed content caps the score at 0.9", () => {
    const o = scoredOf(runRule(rule("technical.https.mixed-content"), mapKind(perfectRecords(), EK.HTTPS, (h) => ({ ...h, mixedContentPages: [U("/")] }))));
    // 1 of 12 crawled pages: 3 x (1/12) = 0.25 off, which is below the 0.9 cap
    expect(o.score).toBeCloseTo(0.75, 5);
    const tiny = scoredOf(runRule(rule("technical.https.mixed-content"), mapKind(perfectRecords().filter((x) => x.kind !== EK.PAGE), EK.HTTPS, (h) => ({ ...h, mixedContentPages: [] }))));
    expect(tiny.score).toBe(1);
  });

  it("security header advice only names headers that are actually missing", () => {
    const sec = rule("authority.security.headers");
    const withHeaders = (headers: Record<string, boolean>) =>
      scoredOf(runRule(sec, mapKind(perfectRecords(), EK.SECURITY_HEADERS, (h) => ({ ...h, headers: { ...h.headers, ...headers } }))));
    const allOff = { "content-security-policy": false, "x-content-type-options": false, "x-frame-options": false, "referrer-policy": false, "permissions-policy": false };
    const everything = sec.recommend(withHeaders(allOff));
    expect(everything).toMatch(/starting with X-Content-Type-Options: nosniff and Referrer-Policy: strict-origin-when-cross-origin/);
    const onlyCsp = sec.recommend(withHeaders({ ...allOff, "x-content-type-options": true, "referrer-policy": true, "x-frame-options": true, "permissions-policy": true }));
    expect(onlyCsp).toMatch(/Content-Security-Policy/);
    expect(onlyCsp).toMatch(/report-only/);
    expect(onlyCsp).not.toMatch(/nosniff|strict-origin-when-cross-origin/);
    const onlyReferrer = sec.recommend(withHeaders({ ...allOff, "content-security-policy": true, "x-content-type-options": true, "x-frame-options": true, "permissions-policy": true }));
    expect(onlyReferrer).toMatch(/Referrer-Policy: strict-origin-when-cross-origin/);
    expect(onlyReferrer).not.toMatch(/nosniff/);
    for (const text of [everything, onlyCsp, onlyReferrer]) expect(text).not.toMatch(/[.!?]\s+[A-Z]/);
  });

  it("server response time advice does not tell a site to add a CDN it may already have", () => {
    const ttfb = rule("technical.lab.desktop.ttfb");
    const o = scoredOf(runRule(ttfb, [labEv("desktop", { metrics: { ...makeLab("desktop").metrics, ttfbMs: 2600 } as LabPerf["metrics"] })]));
    const advice = ttfb.recommend(o);
    expect(advice).toMatch(/whether a content delivery network already sits in front/);
    expect(advice).not.toMatch(/enable full page caching or a CDN/);
  });

  it("HSTS is scored in Technical only, and the authority security headers rule leaves it out", () => {
    const hstsOnly = mapKind(perfectRecords(), EK.SECURITY_HEADERS, (h) => ({
      ...h,
      headers: { "content-security-policy": false, "x-content-type-options": false, "x-frame-options": false, "referrer-policy": false, "permissions-policy": false, "strict-transport-security": true },
    }));
    expect(scoredOf(runRule(rule("authority.security.headers"), hstsOnly)).score).toBe(0);
    expect(rule("authority.security.headers").methodology).toMatch(/Strict-Transport-Security is excluded/);
  });

  it("timeouts count as half a broken link", () => {
    const records = mapKind(perfectRecords(), EK.LINK_CHECK, (l) => ({
      ...l,
      checked: 20,
      broken: Array.from({ length: 4 }, (_, i) => ({ from: U("/"), href: U(`/slow-${i}`), status: null, error: "timeout" })),
    }));
    expect(scoredOf(runRule(rule("technical.links.broken"), records)).score).toBeCloseTo(0, 5);
    const one = mapKind(perfectRecords(), EK.LINK_CHECK, (l) => ({ ...l, checked: 20, broken: [{ from: U("/"), href: U("/slow"), status: null, error: "timeout" }] }));
    expect(scoredOf(runRule(rule("technical.links.broken"), one)).score).toBeCloseTo(0.75, 5);
  });

  it("render parity reads the share of content only present after JavaScript", () => {
    const at = (share: number) => scoredOf(runRule(rule("technical.render.parity"), mapKind(perfectRecords(), EK.RENDER_PARITY, (p) => ({ ...p, contentOnlyAfterJs: share })))).score;
    expect(at(0.1)).toBe(1);
    expect(at(0.6)).toBe(0);
    expect(at(0.35)).toBeCloseTo(0.5, 5);
  });

  it("payload rules use mobile results when present and desktop otherwise", () => {
    const records = [labEv("mobile", { transfer: { ...makeLab("mobile").transfer, totalBytes: 3_000_000 } }), labEv("desktop", { transfer: { ...makeLab("desktop").transfer, totalBytes: 500_000 } })];
    const o = scoredOf(runRule(rule("technical.payload.total-weight"), records));
    expect(o.measured).toBe(3_000_000);
    expect(o.conditions).toMatch(/^mobile\|/);
    const desktopOnly = scoredOf(runRule(rule("technical.payload.total-weight"), records.slice(1)));
    expect(desktopOnly.measured).toBe(500_000);
    expect(desktopOnly.conditions).toMatch(/^desktop\|/);
  });
});

/* ============================ SEO specifics ============================ */

describe("observed search wording and conditions", () => {
  const SERP_RULES = ["seo.serp.branded", "seo.serp.nonbranded", "seo.local.pack"];
  const BANNED = /not indexed|isn't indexed|is not in the index|unindexed|doesn't rank|does not rank/i;

  it("is unavailable, with a clear reason and never zero, when no search evidence exists", () => {
    for (const id of [...SERP_RULES, "seo.keywords.breadth"]) {
      const o = runRule(rule(id), withoutKinds(perfectRecords(), EK.SERP, EK.RANKED_KEYWORDS, EK.KEYWORD_METRICS));
      expect(o.status, id).toBe("unavailable");
      expect(unavailableReason(o), id).toMatch(/search|ranked keyword/i);
    }
  });

  it("never says 'not indexed' in methodology, labels or recommendations, only 'not found in the top N sampled results'", () => {
    for (const id of [...SERP_RULES, "seo.keywords.breadth"]) {
      const r = rule(id);
      expect(r.methodology, id).not.toMatch(BANNED);
      for (const records of [perfectRecords(), POOR[id].mutate(perfectRecords())]) {
        const o = scoredOf(runRule(r, records));
        expect(o.measuredLabel, id).not.toMatch(BANNED);
        expect(r.recommend(o), id).not.toMatch(BANNED);
      }
      for (const synthetic of [syntheticOutcome(0), syntheticOutcome(0.5)]) expect(r.recommend(synthetic), id).not.toMatch(BANNED);
    }
    const branded = scoredOf(runRule(rule("seo.serp.branded"), POOR["seo.serp.branded"].mutate(perfectRecords())));
    expect(branded.measuredLabel).toBe('Not found in the top 20 sampled results for "example store" (US-TX, mobile, sampled 2026-12-07).');
  });

  it("records query context as conditions: engine, location, device and depth", () => {
    expect(scoredOf(runRule(rule("seo.serp.branded"), perfectRecords())).conditions).toBe("serp|google|US-TX|mobile|depth20");
    const mixed = [
      ev(EK.SERP, serpObs({ query: "example store", location: "US-TX", device: "mobile", depth: 20 })),
      ev(EK.SERP, serpObs({ query: "example store online", location: "US-NY", device: "desktop", depth: 10 })),
    ];
    expect(scoredOf(runRule(rule("seo.serp.branded"), mixed)).conditions).toBe("serp|google|US-NY|desktop|depth10 + serp|google|US-TX|mobile|depth20");
  });

  it("rewards a branded query by position: first scores 1, third less, absent 0", () => {
    const at = (rank: number | null) =>
      scoredOf(runRule(rule("seo.serp.branded"), [ev(EK.SERP, serpObs({ subject: { rank, url: U("/"), inSampledDepth: rank !== null } }))])).score;
    expect(at(1)).toBe(1);
    expect(at(2)).toBeLessThan(1);
    expect(at(3)).toBeLessThan(at(2));
    expect(at(10)).toBeLessThan(at(3));
    expect(at(null)).toBe(0);
  });

  it("classifies an untyped query that contains the brand name as branded", () => {
    const records = [ev(EK.SERP, serpObs({ query: "Example Store hours", intent: undefined }))];
    expect(runRule(rule("seo.serp.branded"), records).status).toBe("scored");
    expect(runRule(rule("seo.serp.nonbranded"), records).status).toBe("unavailable");
  });

  it("weights non-branded queries by position and caps confidence on a small sample", () => {
    const q = (rank: number | null) => ev(EK.SERP, serpObs({ query: `q${rank}`, intent: "commercial", subject: { rank, inSampledDepth: rank !== null } }));
    const small = scoredOf(runRule(rule("seo.serp.nonbranded"), [q(1), q(null)]));
    expect(small.confidence).toBeLessThanOrEqual(0.6);
    expect(small.score).toBeCloseTo(0.5, 5);
    expect(small.measuredLabel).toMatch(/Found within the top 20 sampled results for 1 of 2/);
    const deep = scoredOf(runRule(rule("seo.serp.nonbranded"), [q(1), q(8), q(15)]));
    expect(deep.score).toBeGreaterThan(0.3);
    expect(deep.score).toBeLessThan(0.8);
  });

  it("flags heavy reliance on branded keywords", () => {
    const heavy = scoredOf(runRule(rule("seo.keywords.breadth"), mapKind(perfectRecords(), EK.RANKED_KEYWORDS, (k) => ({ ...k, total: 100, top3: 20, top10: 30, top20: 40, brandedShare: 0.85 }))));
    expect(heavy.measuredLabel).toMatch(/Most visibility comes from branded searches/);
    expect(heavy.score).toBeLessThan(0.7);
  });

  it("ranked keyword data is a provider estimate with capped confidence", () => {
    expect(scoredOf(runRule(rule("seo.keywords.breadth"), perfectRecords())).confidence).toBeLessThanOrEqual(0.75);
  });
});

describe("structured data validity", () => {
  const schema = rule("seo.schema.validity");
  const withItems = (path: string, items: JsonLdItem[], extra: Partial<{ parseErrors: number; microdata: boolean }> = {}) =>
    patchPages(perfectRecords(), [path], { structuredData: { blocks: items.length, parseErrors: extra.parseErrors ?? 0, items, microdata: extra.microdata ?? false, rdfa: false } });

  it("a complete Product passes", () => {
    expect(scoredOf(runRule(schema, withItems("/products/classic-tee", [goodProduct]))).score).toBe(1);
  });

  it("Product needs price, priceCurrency and availability inside an offer", () => {
    const noCurrency: JsonLdItem = { ...goodProduct, offers: [{ price: "29.00", availability: "InStock" }] };
    const o = scoredOf(runRule(schema, withItems("/products/classic-tee", [noCurrency])));
    expect(o.score).toBeLessThan(1);
    expect(o.measuredLabel).toMatch(/Product\.offers\.priceCurrency/);
    const noOffer: JsonLdItem = { ...goodProduct, offers: [] };
    // the Product item passes 2 of 6 checks; the other four pages with markup are complete
    expect(scoredOf(runRule(schema, withItems("/products/classic-tee", [noOffer]))).score).toBeCloseTo((4 + 2 / 6) / 5, 5);
  });

  it("LocalBusiness needs name, address and telephone", () => {
    const lb: JsonLdItem = { type: ["Restaurant"], name: "Example Store", props: ["name"], address: { locality: "Austin" } };
    const o = scoredOf(runRule(schema, withItems("/", [lb])));
    expect(o.measuredLabel).toMatch(/LocalBusiness\.telephone/);
    expect(o.measuredLabel).toMatch(/LocalBusiness\.address\.street/);
    expect(o.affectedUrls).toEqual([U("/")]);
  });

  it("markup without matching visible content earns nothing", () => {
    const o = scoredOf(runRule(schema, withItems("/blog/care-guide", [goodProduct])));
    expect(o.score).toBeLessThan(0.9);
    expect(o.measuredLabel).toMatch(/Product markup on a page that does not show it/);
    expect(o.affectedUrls).toContain(U("/blog/care-guide"));
  });

  it("local business markup on a page that shows no address, phone or map earns nothing", () => {
    const lb: JsonLdItem = { type: ["LocalBusiness"], name: "Example Store", props: ["name", "address", "telephone"], address: { street: "1 A St", locality: "Austin" }, telephone: "+1 512 555 0100" };
    const records = patchPages(withItems("/blog/care-guide", [lb]), ["/blog/care-guide"], (p) => ({ contact: { ...p.contact, tel: [], addressText: undefined, mapEmbed: false } }));
    const o = scoredOf(runRule(schema, records));
    expect(o.affectedUrls).toContain(U("/blog/care-guide"));
  });

  it("unparseable JSON-LD halves the page score", () => {
    const o = scoredOf(runRule(schema, withItems("/", [{ type: ["Organization"], name: "Example Store", url: "https://example.test", props: ["name", "url", "logo"] }, ...[]], { parseErrors: 1 })));
    expect(o.affectedUrls).toEqual([U("/")]);
    expect(o.measuredLabel).toMatch(/could not be parsed/);
  });

  it("a product page with no Product markup scores 0 for that page, and a schema type is not rewarded by existing alone", () => {
    const o = scoredOf(runRule(schema, withItems("/products/classic-tee", [])));
    expect(o.affectedUrls).toEqual([U("/products/classic-tee")]);
    expect(o.measuredLabel).toMatch(/Product markup missing/);
  });

  it("pages that only use microdata are not penalised for missing JSON-LD", () => {
    const o = scoredOf(runRule(schema, withItems("/products/classic-tee", [], { microdata: true })));
    expect(o.affectedUrls).toEqual([]);
  });

  it("is not applicable when nothing carries or is expected to carry markup", () => {
    const records = perfectRecords().filter((x) => x.kind !== EK.PAGE || ["/about", "/contact"].includes((x.url ?? "").replace(U(""), "")));
    expect(runRule(schema, records).status).toBe("not_applicable");
  });

  it("does not score aggregateRating, which belongs to the authority reviews rule", () => {
    const noRating: JsonLdItem = { ...goodProduct, aggregateRating: undefined };
    const badRating: JsonLdItem = { ...goodProduct, aggregateRating: { ratingValue: "5" } };
    expect(scoredOf(runRule(schema, withItems("/products/classic-tee", [noRating]))).score).toBe(1);
    expect(scoredOf(runRule(schema, withItems("/products/classic-tee", [badRating]))).score).toBe(1);
  });
});

describe("on-page rule details", () => {
  it("caps affectedUrls at 20 however many pages fail", () => {
    const extra = Array.from({ length: 30 }, (_, i) => pageEv({ url: U(`/extra/${i}`), title: undefined, titleLength: 0 }));
    const o = scoredOf(runRule(rule("seo.title.length"), [...perfectRecords(), ...extra]));
    expect(o.affectedUrls.length).toBe(20);
    expect(o.score).toBeLessThan(0.5);
  });

  it("leaves utility pages and deliberate noindex pages out of the on-page checks", () => {
    const records = patchPages(patchPages(perfectRecords(), ["/cart"], { title: undefined, titleLength: 0 }), ["/policies/privacy-policy"], { noindex: true, title: undefined, titleLength: 0 });
    const o = scoredOf(runRule(rule("seo.title.length"), records));
    expect(o.score).toBe(1);
  });

  it("a noindex on the home page scores 0 for indexability", () => {
    const o = scoredOf(runRule(rule("seo.indexability.noindex"), patchPages(perfectRecords(), ["/"], { noindex: true })));
    expect(o.score).toBe(0);
    expect(o.measuredLabel).toMatch(/including the home page/);
  });

  describe("noindex is scored by kind of page, not by the mix the crawl happened to read", () => {
    const noindexRule = () => rule("seo.indexability.noindex");
    const crawl = (products: number, blockedProducts: number, collections = 4) => [
      pageEv({ url: U("/"), pageType: "home" }),
      ...Array.from({ length: collections }, (_, i) => pageEv({ url: U(`/collections/c${i}`), pageType: "collection" })),
      ...Array.from({ length: products }, (_, i) => pageEv({ url: U(`/products/p${i}`), pageType: "product", noindex: i < blockedProducts })),
    ];

    it("scores a kind of page blocked end to end low, whatever share of the crawl it was", () => {
      const few = scoredOf(runRule(noindexRule(), crawl(4, 4)));
      const many = scoredOf(runRule(noindexRule(), crawl(30, 30)));
      expect(few.score).toBeLessThan(0.35);
      // The same finding on a crawl that read more products is the same finding.
      expect(many.score).toBeCloseTo(few.score, 5);
    });

    it("costs little when a few stray pages are blocked among many open ones", () => {
      const o = scoredOf(runRule(noindexRule(), crawl(20, 1)));
      expect(o.score).toBeGreaterThan(0.9);
    });

    it("says which kind is blocked and what is open, without a percentage of the crawl", () => {
      const o = scoredOf(runRule(noindexRule(), crawl(4, 4)));
      expect(o.measuredLabel).toMatch(/^Blocked by a noindex directive: 4 of 4 product pages\./);
      expect(o.measuredLabel).toMatch(/Every product page read is blocked/);
      expect(o.measuredLabel).toMatch(/Not blocked: 4 collection pages and 1 home page\./);
      expect(rule("seo.indexability.noindex").recommend(o)).toMatch(/asking the provider first/);
    });

    it("does not call a stray block a whole-kind setting", () => {
      const o = scoredOf(runRule(noindexRule(), crawl(10, 2)));
      expect(o.measuredLabel).toMatch(/2 of 10 product pages/);
      expect(o.measuredLabel).not.toMatch(/whole kind of page/);
    });
  });

  it("a noindex on a cart page is normal", () => {
    expect(scoredOf(runRule(rule("seo.indexability.noindex"), patchPages(perfectRecords(), ["/cart"], { noindex: true }))).score).toBe(1);
  });

  it("title length bands are tolerant near the edges and strict far from them", () => {
    const at = (n: number) => scoredOf(runRule(rule("seo.title.length"), patchPages(perfectRecords(), ["/"], { title: "t".repeat(n), titleLength: n }))).score;
    expect(at(30)).toBe(1);
    expect(at(65)).toBe(1);
    expect(at(70)).toBeGreaterThan(0.9);
    expect(at(112)).toBeLessThan(0.99);
    const home = scoredOf(runRule(rule("seo.title.length"), patchPages(perfectRecords(), ["/"], { title: "t".repeat(112), titleLength: 112 })));
    expect(home.measuredLabel).toMatch(/longest is 112/);
  });

  it("duplicates already consolidated by a canonical are not penalised", () => {
    const records = patchPages(perfectRecords(), PRODUCTS.slice(1), { contentSignature: "dup", canonical: U(PRODUCTS[0]), canonicalIsSelf: false, duplicateOf: U(PRODUCTS[0]) });
    const withDup = patchPages(records, [PRODUCTS[0]], { contentSignature: "dup" });
    expect(scoredOf(runRule(rule("seo.content.duplicates"), withDup)).score).toBe(1);
  });

  it("content depth thresholds differ by page type", () => {
    const words = (path: string, n: number) => scoredOf(runRule(rule("seo.content.depth"), patchPages(perfectRecords(), [path], { wordCount: n }))).score;
    expect(words("/products/classic-tee", 120)).toBe(1);
    expect(words("/blog/care-guide", 120)).toBeLessThan(1);
    expect(words("/blog/care-guide", 700)).toBe(1);
  });

  it("robots.txt: a missing file and a missing Sitemap line each cost a little, disallow-all costs everything", () => {
    const robots = (patch: Partial<{ present: boolean; sitemapUrls: string[]; disallowedAllForStar: boolean; rawBytes: number }>) =>
      scoredOf(runRule(rule("seo.robots.sanity"), mapKind(perfectRecords(), EK.ROBOTS, (r) => ({ ...r, ...patch })))).score;
    expect(robots({ present: false, sitemapUrls: [] })).toBeCloseTo(0.7, 5);
    expect(robots({ sitemapUrls: [] })).toBeCloseTo(0.85, 5);
    expect(robots({ rawBytes: 600_000 })).toBeCloseTo(0.7, 5);
    expect(robots({ disallowedAllForStar: true })).toBe(0);
  });

  it("sitemap: none found scores 0.25 rather than 0, and redirecting URLs cost points", () => {
    const none = mapKind(perfectRecords(), EK.SITEMAPS, () => ({ discovered: [], fetched: [], totalUrls: 0, urlsByType: {}, sample: [], lastmodCoverage: 0, listsNoindexOrRedirecting: 0, verifiedSampleSize: 0 }));
    expect(scoredOf(runRule(rule("seo.sitemap.quality"), none)).score).toBe(0.25);
    const dirty = mapKind(perfectRecords(), EK.SITEMAPS, (s) => ({ ...s, listsNoindexOrRedirecting: 4, verifiedSampleSize: 20 }));
    expect(scoredOf(runRule(rule("seo.sitemap.quality"), dirty)).score).toBeCloseTo(0.6, 5);
  });

  it("orphan check is unavailable on a very small crawl and lowers confidence when link lists were capped", () => {
    const tiny = perfectRecords().filter((x) => x.kind !== EK.PAGE || ["/", "/about"].includes((x.url ?? "").replace(U(""), "") || "/"));
    expect(runRule(rule("seo.links.orphan-depth"), tiny).status).toBe("unavailable");
    const capped = patchPages(perfectRecords(), ["/"], (p) => ({ links: { ...p.links, internalCount: 500 } }));
    expect(scoredOf(runRule(rule("seo.links.orphan-depth"), capped)).confidence).toBeLessThanOrEqual(0.8);
  });

  it("hreflang reports invalid codes", () => {
    const o = scoredOf(runRule(rule("seo.hreflang.sanity"), patchPages(perfectRecords(), ["/"], { hreflang: ["english"] })));
    expect(o.measuredLabel).toMatch(/invalid codes/);
    expect(o.affectedUrls).toEqual([U("/")]);
  });
});

/* ============================ authority specifics ============================ */

describe("authority details", () => {
  it("backlinks are a third-party estimate with confidence 0.5, on absolute bands", () => {
    const at = (n: number) => scoredOf(runRule(rule("authority.backlinks.profile"), mapKind(perfectRecords(), EK.BACKLINKS, (b) => ({ ...b, referringDomains: n }))));
    const o = at(600);
    expect(o.confidence).toBeLessThanOrEqual(0.5);
    expect(o.measuredLabel).toMatch(/Third-party estimate/);
    expect(rule("authority.backlinks.profile").methodology).toMatch(/third-party estimate/);
    expect(at(0).score).toBe(0);
    expect(at(5).score).toBeCloseTo(0.25, 5);
    expect(at(20).score).toBeCloseTo(0.5, 5);
    expect(at(100).score).toBeCloseTo(0.8, 5);
    expect(at(500).score).toBe(1);
    expect(at(10_000).score).toBe(1);
    expect(at(50).score).toBeGreaterThan(at(20).score);
  });

  it("backlinks are unavailable when no provider data exists or the count is unknown", () => {
    expect(runRule(rule("authority.backlinks.profile"), withoutKinds(perfectRecords(), EK.BACKLINKS)).status).toBe("unavailable");
    expect(runRule(rule("authority.backlinks.profile"), mapKind(perfectRecords(), EK.BACKLINKS, (b) => ({ ...b, referringDomains: null }))).status).toBe("unavailable");
  });

  it("spammy link share reduces the backlink score", () => {
    const clean = scoredOf(runRule(rule("authority.backlinks.profile"), mapKind(perfectRecords(), EK.BACKLINKS, (b) => ({ ...b, referringDomains: 100, spamShare: 0.05 }))));
    const spammy = scoredOf(runRule(rule("authority.backlinks.profile"), mapKind(perfectRecords(), EK.BACKLINKS, (b) => ({ ...b, referringDomains: 100, spamShare: 0.6 }))));
    expect(spammy.score).toBeLessThan(clean.score);
  });

  it("rating markup without a visible review widget earns no credit, while a visible widget alone earns partial credit", () => {
    const reviews = rule("authority.reviews.signals");
    const widgetOnly = patchPages(perfectRecords(), PRODUCTS, (p) => ({ structuredData: { ...p.structuredData, items: [] } }));
    expect(scoredOf(runRule(reviews, widgetOnly)).score).toBeCloseTo(0.6, 5);
    const schemaOnly = patchPages(perfectRecords(), PRODUCTS, (p) => ({ commerce: { ...p.commerce, reviewWidgetHosts: [] } }));
    const o = scoredOf(runRule(reviews, schemaOnly));
    expect(o.score).toBe(0);
    expect(o.measuredLabel).toMatch(/earns no credit/);
    expect(reviews.methodology).toMatch(/confidence is capped at 0\.8/);
  });

  it("falls back to home, service and location pages when there are no product pages", () => {
    const noProducts = perfectRecords().filter((x) => !(x.kind === EK.PAGE && (x.url ?? "").includes("/products/")));
    const o = scoredOf(runRule(rule("authority.reviews.signals"), noProducts, { businessModel: "local_service" }));
    expect(o.measuredLabel).toMatch(/key page/);
  });

  it("contact details flag a structured data phone that does not match the visible one", () => {
    const home = patchPages(perfectRecords(), ["/"], (p) => ({
      structuredData: { ...p.structuredData, items: p.structuredData.items.map((i) => (i.telephone ? { ...i, telephone: "+1 999 555 0000" } : i)) },
    }));
    const o = scoredOf(runRule(rule("authority.contact.completeness"), home));
    expect(o.score).toBeLessThan(1);
    expect(o.score).toBeGreaterThan(0.8);
    expect(o.measuredLabel).toMatch(/inconsistent: structured data phone matches the visible phone/);
    expect(o.affectedUrls).toEqual([U("/")]);
  });

  it("an online-only business is not expected to show a street address", () => {
    const noAddress = patchPages(perfectRecords(), everyPage, (p) => ({ contact: { ...p.contact, addressText: undefined } }));
    const stripped = patchPages(noAddress, everyPage, (p) => ({ structuredData: { ...p.structuredData, items: [] } }));
    expect(scoredOf(runRule(rule("authority.contact.completeness"), stripped, { businessModel: "online_service" })).score).toBe(1);
    expect(scoredOf(runRule(rule("authority.contact.completeness"), stripped, { businessModel: "local_physical" })).score).toBeLessThan(1);
  });

  it("share buttons and bare domains do not count as social profiles", () => {
    const records = patchPages(perfectRecords(), everyPage, { social: { facebook: "https://www.facebook.com/sharer/sharer.php?u=x", instagram: "https://instagram.com/", x: "https://twitter.com/intent/tweet" } });
    expect(scoredOf(runRule(rule("authority.social.profiles"), records)).score).toBe(0);
  });

  it("listing completeness reflects what the lookup found", () => {
    const listing = (over: object) => scoredOf(runRule(rule("authority.local.listing"), mapKind(perfectRecords(), EK.LOCAL_LISTING, (l) => ({ ...l, ...over })))).score;
    expect(listing({})).toBe(1);
    expect(listing({ claimedOrComplete: false })).toBeLessThan(listing({}));
    expect(listing({ reviewCountBand: "under_25", ratingBand: "under_4" })).toBeLessThan(0.9);
    const o = scoredOf(runRule(rule("authority.local.listing"), perfectRecords()));
    expect(o.conditions).toBe("local-listing|google-places|Austin, TX");
    expect(rule("authority.local.listing").methodology).toMatch(/not that no listing exists/);
  });

  it("brand story rewards a substantial about page that names people", () => {
    const named = scoredOf(runRule(rule("authority.brand.story"), perfectRecords()));
    expect(named.score).toBe(1);
    const unnamed = scoredOf(runRule(rule("authority.brand.story"), patchPages(perfectRecords(), ["/about"], { textSample: "We sell clothes and ship them quickly to customers everywhere." })));
    expect(unnamed.score).toBeCloseTo(0.6, 5);
    expect(unnamed.measuredLabel).toMatch(/does not appear to name/);
    const founder = scoredOf(runRule(rule("authority.brand.story"), patchPages(perfectRecords(), ["/about"], { textSample: "Hi, I'm Dana and I started this shop in my garage." })));
    expect(founder.score).toBe(1);
  });

  it("sameAs is not read by any authority rule (it belongs to AI discovery)", () => {
    const src = AUTHORITY_RULES.map((r) => r.evaluate.toString()).join("\n");
    expect(src).not.toMatch(/sameAs/);
  });
});

/* ============================ provenance, engine integration, determinism ============================ */

describe("provenance and the engine", () => {
  const score = (records: Evidence[]) => scoreSite({ rules: ALL, bundle: bundleFrom(records), site: perfectSite(), profile, now: FIXTURE_NOW });

  it("a healthy live site scores near 100 in all three categories with every rule measured", () => {
    const s = score(perfectRecords());
    expect(s.isLive).toBe(true);
    for (const id of ["seo", "technical", "authority"]) {
      const c = s.categories.find((x) => x.id === id);
      expect(c?.score, id).toBeGreaterThanOrEqual(99);
      expect(c?.coverage, id).toBe(1);
    }
    expect(s.rules.filter((r) => r.status === "scored").length).toBe(ALL.length);
  });

  it("demo evidence makes the score not live and zeroes confidence for the rules that read it", () => {
    const s = score(withProvenance(perfectRecords(), [EK.A11Y], "demo"));
    expect(s.isLive).toBe(false);
    expect(s.dataModes).toContain("demo");
    expect(s.rules.find((r) => r.ruleId === "technical.a11y.automated")?.confidence).toBe(0);
    expect(s.rules.find((r) => r.ruleId === "technical.https.hsts")?.confidence).toBe(1);
    expect(s.confidenceLabel).toBe("low");
  });

  it("a single demo page among many still reaches every page-based rule through its evidence ids", () => {
    const records = perfectRecords();
    const first = records.findIndex((r) => r.kind === EK.PAGE);
    const tainted = records.map((r, i) => (i === first ? { ...r, provenance: { ...r.provenance, mode: "demo" as const } } : r));
    const s = score(tainted);
    expect(s.isLive).toBe(false);
    expect(s.rules.find((r) => r.ruleId === "seo.title.length")?.confidence).toBe(0);
    expect(s.rules.find((r) => r.ruleId === "seo.title.length")?.dataModes).toContain("demo");
  });

  it("manual, cached and estimate evidence lower confidence without being treated as demo", () => {
    const manual = scoredOf(runRule(rule("authority.security.headers"), withProvenance(perfectRecords(), [EK.SECURITY_HEADERS], "manual")));
    expect(manual.confidence).toBe(0.75);
    const cached = scoredOf(runRule(rule("technical.https.hsts"), withProvenance(perfectRecords(), [EK.HTTPS], "cached")));
    expect(cached.confidence).toBe(0.9);
    const estimate = scoredOf(runRule(rule("seo.keywords.breadth"), withProvenance(perfectRecords(), [EK.RANKED_KEYWORDS], "estimate")));
    expect(estimate.confidence).toBe(0.5);
  });

  it("scoring is deterministic: identical evidence yields identical output", () => {
    const records = perfectRecords();
    const a = scoreSite({ rules: ALL, bundle: bundleFrom(records), site: perfectSite(), profile, now: FIXTURE_NOW });
    const b = scoreSite({ rules: ALL, bundle: bundleFrom(records), site: perfectSite(), profile, now: FIXTURE_NOW });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("a site with serious problems scores well below a healthy one", () => {
    const broken = patchPages(
      mapKind(mapKind(perfectRecords(), EK.LAB_PERF, (p) => ({ ...p, metrics: { ...p.metrics, lcpMs: 6000, tbtMs: 1200 } })), EK.HTTPS, (h) => ({ ...h, httpRedirectsToHttps: false, hstsHeader: false })),
      everyPage,
      { noindex: true, title: undefined, titleLength: 0 },
    );
    const healthy = score(perfectRecords());
    const bad = score(broken);
    const seo = (s: ReturnType<typeof score>) => s.categories.find((c) => c.id === "seo")?.score ?? 0;
    expect(seo(bad)).toBeLessThan(seo(healthy) - 20);
  });
});
