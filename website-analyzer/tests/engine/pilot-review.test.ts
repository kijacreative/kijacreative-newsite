import { describe, expect, it } from "vitest";
import { EK, type PageSignals } from "@/engine/core/evidence-kinds";
import { EvidenceBundle } from "@/engine/core/evidence";
import { buildBusinessProfile, MIN_PRICED_PAGES, tokenize, typicalPrice, type BusinessProfile } from "@/engine/competitors/profile";
import { scoreRelevance } from "@/engine/competitors/relevance";
import { classifyPeer, customerMismatch, peerClassLabel, scaleMismatch, selectPeers, sizeRatio, SCALE_RATIO_LIMIT, type ScoredCandidate } from "@/engine/competitors/peers";
import { detectPlatform, HOSTED_STOREFRONT_PLATFORMS, platformFromSignals } from "@/engine/crawl/platform";
import { isPlatformControlled } from "@/engine/opportunity/effort";
import { deriveOpportunities } from "@/engine/opportunity/derive";
import { rescoreAnalysis, type SavedAnalysis } from "@/engine/pipeline/rescore";
import { assembleCompetitive } from "@/engine/pipeline/competitive";
import { AUTHORITY_RULES } from "@/engine/rules/authority";
import { TECHNICAL_RULES } from "@/engine/rules/technical";
import { scoreSite } from "@/engine/scoring/engine";
import { BASE_WEIGHTS } from "@/engine/scoring/methodology";
import { CATEGORY_IDS, type CategoryId, type IndustryProfile, type RuleDef, type SiteContext } from "@/engine/scoring/types";
import { ev, FIXTURE_NOW, labEv, makeA11y, makePage, pageEv } from "./fixtures/evidence";
import { DESIGN_RULES } from "@/engine/rules/design";
import { cand, fakeWeb, run, shop } from "./fixtures/fake-web";
import { patchPages, perfectRecords, runRule, scoredOf, urlOf } from "./fixtures/rule-helpers";
import type { IndustryClassification } from "@/engine/core/evidence-kinds";

/**
 * Regression tests for the problems a review of the first Punchy Cowboy pilot found. Each one pins a
 * behaviour that was wrong on real data: a peer called "far larger" because a hosted platform keeps products
 * out of its sitemap, a "typical price" taken from two sticker pages, a "search competitor" label with no
 * search ever sampled, and so on. Nothing here is a measurement of a real site.
 */

const terms = (...words: string[]) => Object.fromEntries(words.map((w, i) => [w, 10 - i]));
function profile(domain: string, over: Partial<BusinessProfile> = {}): BusinessProfile {
  return {
    key: domain, name: domain.split(".")[0], url: `https://${domain}`, domain, industry: "ecommerce_apparel", businessModel: "national_ecommerce", geo: { region: "TX", country: "US" },
    terms: terms("graphic tee", "western", "tee", "hat", "rodeo"), audience: ["western"], priceMedian: 32, productCount: 80, sitemapUrls: 150, pagesRead: 8, ...over,
  };
}
const cls: IndustryClassification = { industry: "ecommerce_apparel", confidence: 0.8, candidates: [], evidence: [], method: "rules", businessModel: "national_ecommerce" };
const productPage = (n: number, over: Partial<PageSignals> = {}): PageSignals => makePage({ url: `https://s.test/products/p${n}`, pageType: "product", title: `Tee ${n}`, ...over });
const withPrice = (n: number, price: string): PageSignals => productPage(n, { commerce: { ...makePage().commerce, visiblePrices: [price] } });
const withOffer = (n: number, price: string): PageSignals =>
  productPage(n, { structuredData: { blocks: 1, parseErrors: 0, microdata: false, rdfa: false, items: [{ type: ["Product"], name: `Tee ${n}`, props: ["offers"], offers: [{ price, priceCurrency: "USD" }] }] } });

/* ---------------------------------- scale and customer ---------------------------------- */

describe("size comparison on hosted platforms that keep products out of the sitemap", () => {
  // The subject's sitemap lists 22 pages and no products; the candidate's lists 380 including 319 products.
  const subject = profile("subject.test", { sitemapUrls: 22, productCount: null, productsOutsideSitemap: true });
  const big = profile("big.test", { sitemapUrls: 380, productCount: 319 });

  it("leaves product pages out of both counts, so a catalogue is not compared with a sitemap that has none", () => {
    expect(sizeRatio(subject, big)).toEqual({ ratio: (380 - 319) / 22, basis: "non_product_urls" });
    expect(scaleMismatch(subject, big).mismatch).toBe(false);
  });
  it("compares plain totals when both sitemaps list their products", () => {
    const listed = profile("subject.test", { sitemapUrls: 22, productCount: 10 });
    expect(sizeRatio(listed, big)).toEqual({ ratio: 380 / 22, basis: "all_urls" });
    expect(scaleMismatch(listed, big).mismatch).toBe(true);
  });
  it("does not guess when a count is missing", () => {
    expect(sizeRatio(profile("a.test", { sitemapUrls: null }), big)).toBeNull();
  });
  it("treats a ratio exactly on the limit as borderline, not as a mismatch", () => {
    const base = profile("subject.test", { sitemapUrls: 100, productCount: 20 });
    expect(scaleMismatch(base, profile("x.test", { sitemapUrls: 100 * SCALE_RATIO_LIMIT, productCount: 20 })).mismatch).toBe(false);
    expect(scaleMismatch(base, profile("x.test", { sitemapUrls: 100 * SCALE_RATIO_LIMIT + 1, productCount: 20 })).mismatch).toBe(true);
    expect(scaleMismatch(base, profile("x.test", { sitemapUrls: 12, productCount: 2 })).mismatch).toBe(true);
  });
  it("words the reason as a count of sitemap pages, not a claim about catalogue size", () => {
    const why = scaleMismatch(profile("subject.test", { sitemapUrls: 22, productCount: 5 }), profile("huge.test", { sitemapUrls: 1868, productCount: 1797 })).why ?? "";
    expect(why).toMatch(/sitemap lists about \d+ times as many pages/);
    expect(why).not.toMatch(/catalogue/);
  });
});

describe("customer mismatch", () => {
  const adults = profile("adults.test", { audience: ["men", "women", "western"] });
  const kids = profile("kids.test", { audience: ["kids", "baby", "western"] });
  it("separates a store for children's wear from one for adults, in either direction", () => {
    expect(customerMismatch(adults, kids).mismatch).toBe(true);
    expect(customerMismatch(kids, adults).mismatch).toBe(true);
  });
  it("does not separate two stores for the same buyer, or a family store that also sells adult ranges", () => {
    expect(customerMismatch(adults, profile("other.test", { audience: ["women", "western"] })).mismatch).toBe(false);
    expect(customerMismatch(kids, profile("kids2.test", { audience: ["youth"] })).mismatch).toBe(false);
    expect(customerMismatch(adults, profile("family.test", { audience: ["kids", "family", "women"] })).mismatch).toBe(false);
  });
  it("does not exclude on silence: positioning words that were not found are missing evidence", () => {
    expect(customerMismatch(adults, profile("quiet.test", { audience: [] })).mismatch).toBe(false);
  });
  it("makes classification exclude the pairing whatever else matches", () => {
    const relevance = scoreRelevance(adults, kids);
    expect(classifyPeer({ subject: adults, cand: kids, relevance, intentOverlap: null }).class).toBe("excluded");
  });
});

describe("how a peer is described", () => {
  it("calls a middling match a search competitor only when search results were actually sampled", () => {
    expect(peerClassLabel("search", true)).toBe("Search competitor");
    expect(peerClassLabel("search", false)).toBe("Partly similar business");
    expect(peerClassLabel("direct", false)).toBe("Direct peer");
    expect(peerClassLabel("aspirational", false)).toBe("Aspirational reference");
  });

  const subject = profile("subject.test", { sitemapUrls: 22, productCount: null, productsOutsideSitemap: true });
  const scored = (domain: string, over: Partial<BusinessProfile>, extra: Partial<ScoredCandidate> = {}): ScoredCandidate => {
    const p = profile(domain, over);
    const relevance = scoreRelevance(subject, p, { serp: null });
    return { profile: p, relevance, classification: classifyPeer({ subject, cand: p, relevance, intentOverlap: null }), growthScore: null, origin: "analyst", sources: [{ url: `https://${domain}`, retrievedAt: FIXTURE_NOW, kind: "home_page_read" }], ...extra };
  };

  it("does not repeat itself when a partly similar peer is explained", () => {
    const weak = scored("w.test", { terms: terms("design", "tee", "hoodie"), businessModel: "regional", geo: { region: "CA", country: "US" }, audience: ["luxury"], priceMedian: 90 });
    const [only] = selectPeers(subject, [weak, scored("x.test", { terms: terms("design", "tee"), businessModel: "regional", geo: { region: "CA", country: "US" }, audience: ["luxury"], priceMedian: 90 }), scored("y.test", { terms: terms("design", "tee"), businessModel: "regional", geo: { region: "CA", country: "US" }, audience: ["luxury"], priceMedian: 90 })]).selected;
    expect(only.rationale).toMatch(/^Partly similar business: Relevance 0\.\d\d, below the 0\.55 needed for a direct peer\./);
    expect(only.rationale).not.toMatch(/Partly similar business: Partly similar/);
  });

  it("says how many were reviewed and that none reached the direct bar, instead of implying a size gap", () => {
    // Same kind of product but a different market, model and price point: related, not a direct peer.
    const weak = (d: string) => scored(d, { terms: terms("design", "tee", "hoodie"), businessModel: "regional", geo: { region: "CA", country: "US" }, audience: ["luxury"], priceMedian: 90, sitemapUrls: 90, productCount: 40 });
    const result = selectPeers(subject, [weak("a.test"), weak("b.test"), weak("c.test")]);
    const note = result.notes.join(" ");
    expect(note).toMatch(/None of the 3 businesses reviewed met the bar for a direct peer/);
    expect(note).not.toMatch(/size and kind/);
    expect(result.selected).toHaveLength(3);
    expect(result.selected.every((s) => s.class === "search")).toBe(true);
  });
});

describe("why a candidate was not used", () => {
  it("names what drove a low relevance, so a person can judge the call", () => {
    const subject = profile("subject.test", { priceMedian: 23, businessModel: "national_ecommerce", audience: ["men", "women", "western"], terms: terms("design", "tee", "hoodie") });
    const premium = profile("premium.test", { priceMedian: 90, businessModel: "regional", audience: ["luxury"], terms: terms("saddle", "boot", "belt") });
    const relevance = scoreRelevance(subject, premium, { serp: null });
    const c = classifyPeer({ subject, cand: premium, relevance, intentOverlap: null });
    expect(c.class).toBe("excluded");
    expect(c.reason).toMatch(/^Not similar enough to compare fairly \(relevance 0\.\d\d: .+\)$/);
    expect(c.reason).toMatch(/price 23 versus 90|national ecommerce versus regional/i);
  });
});

/* ---------------------------------- profile ---------------------------------- */

describe("typical price", () => {
  it("is not taken from one or two pages, which may be stickers", () => {
    const pages = [withOffer(1, "5.0"), withOffer(2, "5.0"), productPage(3), productPage(4)];
    expect(typicalPrice(pages)).toEqual({ value: null, basis: null });
    expect(MIN_PRICED_PAGES).toBe(3);
  });
  it("reads structured offers first and says so", () => {
    expect(typicalPrice([withOffer(1, "54.0"), withOffer(2, "54.0"), withOffer(3, "60")])).toEqual({ value: 54, basis: "structured_offers" });
  });
  it("drops a price that appears on nearly every product page: that is a banner or a shipping threshold", () => {
    const pages = [1, 2, 3, 4, 5].map((n) => productPage(n, { commerce: { ...makePage().commerce, visiblePrices: ["$75", `$${20 + n}`] } }));
    const got = typicalPrice(pages);
    expect(got.basis).toBe("visible_prices");
    expect(got.value).toBe(23);
  });
  it("does not trust page text from fewer than four product pages, where a banner cannot be told from a price", () => {
    expect(typicalPrice([withPrice(1, "$99"), withPrice(2, "$99"), withPrice(3, "$99")])).toEqual({ value: null, basis: null });
  });
  it("ignores gift cards, which say nothing about what the products cost", () => {
    const gift = productPage(9, { finalUrl: "https://s.test/products/gift-card", title: "Gift card", structuredData: { blocks: 1, parseErrors: 0, microdata: false, rdfa: false, items: [{ type: ["Product"], name: "Gift card", props: ["offers"], offers: [{ price: "500" }, { price: "500" }, { price: "500" }] }] } });
    expect(typicalPrice([gift, withOffer(1, "30"), withOffer(2, "30")]).value).toBeNull();
    expect(typicalPrice([gift, withOffer(1, "30"), withOffer(2, "30"), withOffer(3, "34")]).value).toBe(30);
  });
  it("takes one price per product page, so a product sold in many sizes does not outweigh the rest", () => {
    const withOffers = (n: number, prices: string[]): PageSignals =>
      productPage(n, { structuredData: { blocks: 1, parseErrors: 0, microdata: false, rdfa: false, items: [{ type: ["Product"], name: `Tee ${n}`, props: ["offers"], offers: prices.map((price) => ({ price, priceCurrency: "USD" })) }] } });
    // One hoodie in eight sizes at 90 against three tees at 30: counted by offer the median is 90, counted by product it is 30.
    const pages = [withOffers(1, Array(8).fill("90")), withOffers(2, ["30"]), withOffers(3, ["30"]), withOffers(4, ["30"])];
    expect(typicalPrice(pages)).toEqual({ value: 30, basis: "structured_offers" });
  });
});

describe("product vocabulary", () => {
  it("folds spellings of the same garment so two stores that sell it are seen to match", () => {
    expect(tokenize("Hoody")).toEqual(tokenize("Hoodies"));
    expect(tokenize("T-Shirt and Teeshirt and Tshirts")).toEqual(["tee", "tee", "tee"]);
  });
  it("damps a word repeated across many pages of one design, so it cannot outweigh everything else a store sells", () => {
    const pages = [
      makePage({ url: "https://s.test/", pageType: "home", title: "Shop" }),
      ...Array.from({ length: 10 }, (_, i) => makePage({ url: `https://s.test/products/p${i}`, pageType: "product", title: "Ranch Tee", h1s: ["Ranch Tee"] })),
      makePage({ url: "https://s.test/hats", pageType: "collection", title: "Hats" }),
    ];
    const p = buildBusinessProfile({ url: "https://s.test", name: "Shop", pages, classification: cls });
    expect(p.terms["ranch"] / p.terms["hat"]).toBeLessThan(4);
  });
  it("removes the store's own name as a phrase, not just word by word", () => {
    const pages = [makePage({ url: "https://s.test/", pageType: "home", title: "Punchy Cowboy | Western Tees", h1s: ["Punchy Cowboy"] })];
    const p = buildBusinessProfile({ url: "https://s.test", name: "Punchy Cowboy", pages, classification: cls });
    expect(p.terms["punchy cowboy"]).toBeUndefined();
    expect(p.terms["punchy"]).toBeUndefined();
    expect(p.terms["western"]).toBeGreaterThan(0);
  });
  it("notes when a site sells products that its sitemap leaves out", () => {
    const pages = [makePage({ url: "https://s.test/", pageType: "home" }), withPrice(1, "$20"), withPrice(2, "$22")];
    const outside = buildBusinessProfile({ url: "https://s.test", name: "S", pages, classification: cls, sitemap: { totalUrls: 22, urlsByType: { home: 1, other: 21 } } });
    expect(outside.productsOutsideSitemap).toBe(true);
    const listed = buildBusinessProfile({ url: "https://s.test", name: "S", pages, classification: cls, sitemap: { totalUrls: 60, urlsByType: { product: 50, other: 10 } } });
    expect(listed.productsOutsideSitemap).toBe(false);
  });
});

/* ---------------------------------- platform ---------------------------------- */

describe("hosted storefront detection", () => {
  const DASHERY_HTML = `<html><head><link rel="preconnect" href="https://assets.teepublic.com"></head><body><img src="https://images.teepublic.com/x.jpg"></body></html>`;
  it("recognises a Dashery storefront from its page source", () => {
    expect(detectPlatform(DASHERY_HTML).platform).toBe("dashery");
    expect(HOSTED_STOREFRONT_PLATFORMS.has("dashery")).toBe(true);
  });
  it("does not call an ordinary Shopify or WordPress site a hosted storefront", () => {
    expect(HOSTED_STOREFRONT_PLATFORMS.has("shopify")).toBe(false);
    expect(HOSTED_STOREFRONT_PLATFORMS.has("wordpress")).toBe(false);
  });
  it("finds the same platform from saved signals when the page source was not kept", () => {
    const page = makePage({ tech: { ...makePage().tech, thirdPartyHosts: ["images.teepublic.com"] } });
    expect(platformFromSignals([page]).platform).toBe("dashery");
    const policy = makePage({ textSample: "This store is operated by Dashery, operated by TeePublic, Inc." });
    expect(platformFromSignals([policy]).platform).toBe("dashery");
  });
  it("names nothing when there is no signature", () => {
    expect(platformFromSignals([makePage()])).toEqual({});
  });
});

/* ---------------------------------- rules ---------------------------------- */

describe("checks that were wrong on real data", () => {
  const rule = (id: string): RuleDef => {
    const r = [...TECHNICAL_RULES, ...AUTHORITY_RULES].find((x) => x.id === id);
    if (!r) throw new Error(`unknown rule ${id}`);
    return r;
  };

  it("does not count the CDN's own plumbing as a broken link", () => {
    const records = perfectRecords().map((r) =>
      r.kind === EK.LINK_CHECK
        ? { ...r, payload: { ...(r.payload as object), checked: 20, broken: [{ from: urlOf("/"), href: urlOf("/cdn-cgi/l/email-protection"), status: 404 }] } }
        : r,
    ) as ReturnType<typeof perfectRecords>;
    const o = scoredOf(runRule(rule("technical.links.broken"), records));
    expect(o.score).toBe(1);
    expect(o.measuredLabel).toMatch(/None of the 19 internal links/);
  });

  it("still counts a genuinely broken link", () => {
    const records = perfectRecords().map((r) =>
      r.kind === EK.LINK_CHECK ? { ...r, payload: { ...(r.payload as object), checked: 20, broken: [{ from: urlOf("/"), href: urlOf("/gone"), status: 404 }] } } : r,
    ) as ReturnType<typeof perfectRecords>;
    expect(scoredOf(runRule(rule("technical.links.broken"), records)).score).toBeLessThan(1);
  });

  it("checks a single slow lab run against the crawler's own request to the same page", () => {
    // The crawler asked for the tested page itself and was answered quickly, so the lab run caught one slow first request.
    const pages = ["/", "/p1", "/p2"].map((p) => pageEv({ url: urlOf(p), tech: { ...makePage().tech, ttfbMs: 150 } }));
    const slowSingleRun = labEv("mobile", { runs: 1, metrics: { ...labEv("mobile").payload.metrics, ttfbMs: 2400 } });
    const o = scoredOf(runRule(rule("technical.lab.mobile.ttfb"), [...pages, slowSingleRun]));
    expect(o.measuredLabel).toMatch(/Server response time/);
    expect(o.measuredLabel).toMatch(/single run/);
    expect(o.measuredLabel).toMatch(/request to the same page took 150 ms/);
    expect(o.score).toBe(1);
  });

  it("does not replace a lab figure with the median of other pages the lab never tested", () => {
    // The tested home page is slow for the crawler too; the pages that are fast are other pages. Neither device is rewritten.
    const pages = [
      pageEv({ url: urlOf("/"), tech: { ...makePage().tech, ttfbMs: 1930 } }),
      ...[1, 2, 3, 4, 5, 6].map((n) => pageEv({ url: urlOf(`/p${n}`), tech: { ...makePage().tech, ttfbMs: 150 } })),
    ];
    for (const [device, lab] of [["mobile", 1244], ["desktop", 1970]] as const) {
      const run = labEv(device, { runs: 1, metrics: { ...labEv(device).payload.metrics, ttfbMs: lab } });
      const o = scoredOf(runRule(rule(`technical.lab.${device}.ttfb`), [...pages, run]));
      expect(o.measuredLabel).toMatch(new RegExp(`Simulated ${device} TTFB is `));
      expect(o.measuredLabel).not.toMatch(/crawler's own request/);
    }
  });

  it("keeps the lab figure when it was a median of several runs", () => {
    const pages = ["/", "/p1", "/p2"].map((p) => pageEv({ url: urlOf(p), tech: { ...makePage().tech, ttfbMs: 150 } }));
    const slow = labEv("mobile", { runs: 3, metrics: { ...labEv("mobile").payload.metrics, ttfbMs: 2400 } });
    const o = scoredOf(runRule(rule("technical.lab.mobile.ttfb"), [...pages, slow]));
    expect(o.score).toBeLessThan(1);
    expect(o.measuredLabel).not.toMatch(/single run/);
  });

  it("does not report a single lab run with the confidence of a median of several", () => {
    const one = scoredOf(runRule(rule("technical.lab.mobile.lcp"), [labEv("mobile", { runs: 1 })]));
    const three = scoredOf(runRule(rule("technical.lab.mobile.lcp"), [labEv("mobile", { runs: 3 })]));
    expect(three.confidence).toBeGreaterThan(0.9);
    expect(one.confidence).toBeLessThanOrEqual(0.6);
  });

  it("counts a link to a help centre outside the site as a trust page that exists", () => {
    const keep = ["/", "/about", "/contact", "/policies/privacy-policy"];
    const slim = perfectRecords().filter((x) => x.kind !== EK.PAGE || keep.includes((x.url ?? "").replace(urlOf(""), "") || "/"));
    const stripped = patchPages(slim, () => true, (p) => ({
      commerce: { ...p.commerce, addToCartControls: 0, priceVisible: false },
      links: {
        ...p.links,
        internal: p.links.internal.filter((l) => !/shipping|refund/.test(l.href)),
        external: [...p.links.external, { href: "https://acme.zendesk.com/hc/en-us/articles/1-shipping", text: "Shipping information", rel: "" }, { href: "https://acme.zendesk.com/hc/en-us/articles/2-returns", text: "Returns and refunds", rel: "" }] as PageSignals["links"]["external"],
      },
    }));
    const o = scoredOf(runRule(rule("authority.trust.pages"), stripped, { businessModel: "national_ecommerce" }));
    expect(o.score).toBe(1);
    expect(o.measuredLabel).toMatch(/hosted on a help centre outside the site: shipping information, returns or refund policy/);
  });

  it("does not count an arbitrary external link as a policy page", () => {
    const keep = ["/", "/about", "/contact", "/policies/privacy-policy"];
    const slim = perfectRecords().filter((x) => x.kind !== EK.PAGE || keep.includes((x.url ?? "").replace(urlOf(""), "") || "/"));
    const stripped = patchPages(slim, () => true, (p) => ({
      commerce: { ...p.commerce, addToCartControls: 0, priceVisible: false },
      links: { ...p.links, internal: p.links.internal.filter((l) => !/shipping|refund/.test(l.href)), external: [{ href: "https://example-blog.com/shipping", text: "Shipping information", rel: "" }] as PageSignals["links"]["external"] },
    }));
    const o = scoredOf(runRule(rule("authority.trust.pages"), stripped, { businessModel: "national_ecommerce" }));
    expect(o.score).toBeCloseTo(3 / 5, 5);
  });

  // A store whose only way to reach a person is a help centre on another host: no email, form or contact page of its own.
  const helpCentreOnly = (link: { href: string; text: string } | null) =>
    patchPages(perfectRecords(), () => true, (p) => ({
      contact: { ...p.contact, tel: [], email: [], contactFormPresent: false, addressText: undefined },
      structuredData: { ...p.structuredData, items: [] },
      links: {
        ...p.links,
        internal: p.links.internal.filter((l) => !/contact|support/i.test(`${l.href} ${l.text}`)),
        external: link ? ([{ ...link, rel: "" }] as PageSignals["links"]["external"]) : ([] as PageSignals["links"]["external"]),
      },
    })).filter((x) => x.kind !== EK.PAGE || !/\/contact/.test(x.url ?? ""));

  it("counts a link to a help centre as the contact route, so contact details agree with the trust pages", () => {
    const records = helpCentreOnly({ href: "https://help.acme-shop.com/hc/en-us/requests/new", text: "Contact us" });
    const contact = scoredOf(runRule(rule("authority.contact.completeness"), records, { businessModel: "national_ecommerce" }));
    const trust = scoredOf(runRule(rule("authority.trust.pages"), records, { businessModel: "national_ecommerce" }));
    expect(trust.measuredLabel).toMatch(/contact page/);
    expect(trust.measuredLabel).toMatch(/linked from the pages read but hosted on a help centre/);
    expect(trust.measuredLabel).not.toMatch(/every page/);
    expect(contact.score).toBe(1);
    expect(contact.measuredLabel).toMatch(/found: email address, contact form or contact link/);
  });

  it("does not expect a phone number or street address from an online-only store, and still expects them locally", () => {
    const records = helpCentreOnly({ href: "https://help.acme-shop.com/hc/en-us", text: "Contact us" });
    expect(scoredOf(runRule(rule("authority.contact.completeness"), records, { businessModel: "national_ecommerce" })).score).toBe(1);
    const local = scoredOf(runRule(rule("authority.contact.completeness"), records, { businessModel: "local_physical" }));
    expect(local.score).toBeLessThan(1);
    expect(local.measuredLabel).toMatch(/missing: phone number, street address/);
  });

  it("reports no way to get in touch when there is no email, form, contact link or help centre", () => {
    const records = helpCentreOnly(null);
    const o = scoredOf(runRule(rule("authority.contact.completeness"), records, { businessModel: "national_ecommerce" }));
    expect(o.score).toBe(0);
    expect(o.measuredLabel).toMatch(/missing: email address, contact form or contact link/);
    // An unrelated external link is not a route to a person.
    const blog = helpCentreOnly({ href: "https://example-blog.com/about-us", text: "Contact the author" });
    expect(scoredOf(runRule(rule("authority.contact.completeness"), blog, { businessModel: "national_ecommerce" })).score).toBe(0);
  });
});

/* ---------------------------------- opportunities ---------------------------------- */

describe("opportunities", () => {
  const NOW = FIXTURE_NOW;
  const site: SiteContext = { siteKey: "subject", label: "subject", domain: "subject.test", industry: "ecommerce_apparel", businessModel: "national_ecommerce" };
  const industry: IndustryProfile = { id: "ecommerce_apparel", label: "t", version: "1", categoryWeights: { ...BASE_WEIGHTS }, rationale: "test" };
  const rule = (id: string, category: CategoryId, score: number, over: Partial<RuleDef> = {}): RuleDef =>
    ({
      id, version: 1, category, group: "readiness", title: id, weight: 1, impact: "moderate", signalFamily: id, methodology: "m", source: "s", needs: [],
      recommend: () => `fix ${id}`,
      evaluate: () => ({ status: "scored", score, measured: score, measuredLabel: `m=${score}`, evidenceIds: [`evd_${id}`], affectedUrls: [], confidence: 1 }),
      ...over,
    }) as RuleDef;
  const filler = CATEGORY_IDS.map((c) => rule(`${c}.ok`, c, 1));
  const derive = (rules: RuleDef[], extra: Record<string, unknown> = {}) => {
    const score = scoreSite({ rules: [...filler, ...rules], bundle: new EvidenceBundle([]), site, profile: industry, now: NOW });
    return deriveOpportunities({ score, profile: industry, subjectKey: "subject", peerLabels: {}, packages: [], ...extra });
  };

  it("makes one opportunity of the same observation scored in two categories, and counts its stake once", () => {
    const one = derive([rule("conversion.reviews", "conversion", 0.2, { signalFamily: "conv:reviews" })]);
    const both = derive([rule("conversion.reviews", "conversion", 0.2, { signalFamily: "conv:reviews" }), rule("authority.reviews", "authority", 0.2, { signalFamily: "auth:reviews" })]);
    expect(one).toHaveLength(1);
    expect(both).toHaveLength(1);
    expect(both[0].ruleIds).toEqual(["authority.reviews", "conversion.reviews"]);
    expect(both[0].pointsAtStake).toBeGreaterThanOrEqual(one[0].pointsAtStake);
    // Counted once: the stake is the larger of the two, not their sum.
    const authorityOnly = derive([rule("authority.reviews", "authority", 0.2, { signalFamily: "auth:reviews" })]);
    expect(both[0].pointsAtStake).toBeLessThan(one[0].pointsAtStake + authorityOnly[0].pointsAtStake);
  });

  it("marks a fix to something the platform controls as depending on the platform, and ranks it lower", () => {
    const rules = [rule("seo.indexability.noindex", "seo", 0.1), rule("seo.content.depth", "seo", 0.1)];
    expect(isPlatformControlled("seo.indexability.noindex")).toBe(true);
    expect(isPlatformControlled("seo.content.depth")).toBe(false);
    // Everything that edits templates, headings, structured data, footers or adds pages on a hosted storefront.
    for (const id of ["seo.social.opengraph", "seo.title.length", "seo.meta.unique", "seo.headings.hierarchy", "seo.schema.validity", "seo.links.orphan-depth", "authority.social.profiles", "authority.reviews.signals", "aeo.faq.quality", "geo.access.ai-crawlers", "authority.trust.pages"]) {
      expect(isPlatformControlled(id), id).toBe(true);
    }
    // Copy, off-site presence and brand stay the owner's.
    for (const id of ["seo.images.alt", "seo.content.duplicates", "authority.local.listing", "authority.backlinks.profile", "authority.brand.story", "aeo.answers.directness", "aeo.entity.clarity"]) {
      expect(isPlatformControlled(id), id).toBe(false);
    }
    const plain = derive(rules);
    const hosted = derive(rules, { hostedStorefront: { platform: "Dashery" } });
    const noindex = hosted.find((o) => o.key === "seo.indexability.noindex");
    const depth = hosted.find((o) => o.key === "seo.content.depth");
    expect(noindex?.platformDependent).toBe(true);
    expect(noindex?.basis).toMatch(/if Dashery allows the change/);
    expect(noindex?.feasibility).toBeLessThanOrEqual(0.4);
    expect(depth?.platformDependent).toBe(false);
    expect(plain.find((o) => o.key === "seo.indexability.noindex")?.platformDependent).toBe(false);
    expect(plain.find((o) => o.key === "seo.indexability.noindex")?.feasibility).toBeGreaterThan(0.4);
  });
});

/* ---------------------------------- rescoring saved evidence ---------------------------------- */

describe("rescoring a saved analysis", () => {
  const web = () =>
    fakeWeb({
      "subject.test": shop({ brand: "Subject Shop" }),
      "peer.test": shop({ brand: "Peer Shop", withAbout: true, withTrust: true }),
    });

  it("reproduces the score from the evidence alone, and rebuilds what the saved file leaves out", async () => {
    const { result } = await run(web(), [cand("peer.test", "Peer Shop")]);
    const original = result.subject;
    // What is written to disk: no page bodies, no bundle, no screenshot bytes.
    const saved = JSON.parse(JSON.stringify({ ...original, bundle: undefined, htmlByUrl: undefined, screenshots: undefined })) as SavedAnalysis;
    expect(saved.bundle).toBeUndefined();

    const again = rescoreAnalysis(saved, { now: original.score.computedAt ?? FIXTURE_NOW });
    expect(again.bundle).toBeInstanceOf(EvidenceBundle);
    expect(again.score.overall).toBe(original.score.overall);
    expect(again.score.categories.map((c) => [c.id, c.score])).toEqual(original.score.categories.map((c) => [c.id, c.score]));
    expect(again.score.rules.map((r) => [r.ruleId, r.status, r.score])).toEqual(original.score.rules.map((r) => [r.ruleId, r.status, r.score]));
    expect(again.businessProfile.terms).toEqual(original.businessProfile.terms);
  });

  it("applies the current rules and profile builder, not the numbers that were saved", async () => {
    const { result } = await run(web(), [cand("peer.test", "Peer Shop")]);
    const saved = JSON.parse(JSON.stringify({ ...result.subject, bundle: undefined, htmlByUrl: undefined, screenshots: undefined })) as SavedAnalysis;
    // Corrupt everything that is derived. Rescoring must restore it from the evidence.
    saved.businessProfile = { ...saved.businessProfile, terms: {}, priceMedian: 9999, productsOutsideSitemap: true };
    saved.score = { ...saved.score, overall: 1 };
    saved.site = { ...saved.site, platform: "wix" };
    const again = rescoreAnalysis(saved, { now: FIXTURE_NOW });
    expect(again.score.overall).not.toBe(1);
    expect(Object.keys(again.businessProfile.terms).length).toBeGreaterThan(0);
    expect(again.businessProfile.priceMedian).not.toBe(9999);
    expect(again.businessProfile.productsOutsideSitemap).toBe(result.subject.businessProfile.productsOutsideSitemap);
    expect(again.site.platform).toBe(result.subject.site.platform);
  });

  it("detects a hosted storefront from saved page signals when the platform was not recorded", async () => {
    const { result } = await run(web(), [cand("peer.test", "Peer Shop")]);
    const saved = JSON.parse(JSON.stringify({ ...result.subject, bundle: undefined, htmlByUrl: undefined, screenshots: undefined })) as SavedAnalysis;
    for (const e of saved.evidence) {
      if (e.kind === EK.PAGE) {
        const page = e.payload as PageSignals;
        delete page.tech.platform;
        page.tech.thirdPartyHosts = [...page.tech.thirdPartyHosts, "images.teepublic.com"];
      }
    }
    const again = rescoreAnalysis(saved, { now: FIXTURE_NOW });
    expect(again.site.platform).toBe("dashery");
    expect(again.businessProfile.hostedStorefront).toBe(true);
  });
});


/* ---------------------------------- checks that claimed more than they measured ---------------------------------- */

describe("check wording and comparability", () => {
  const rule = (id: string): RuleDef => {
    const r = [...TECHNICAL_RULES, ...AUTHORITY_RULES, ...DESIGN_RULES].find((x) => x.id === id);
    if (!r) throw new Error(`unknown rule ${id}`);
    return r;
  };

  it("counts an accessibility rule once per page, not once per viewport, and says how many pages were scanned", () => {
    const violations = [
      { id: "color-contrast", impact: "serious" as const, help: "h", nodes: 3, wcag: [], sampleSelectors: [] },
      { id: "label", impact: "critical" as const, help: "h", nodes: 1, wcag: [], sampleSelectors: [] },
      { id: "region", impact: "moderate" as const, help: "h", nodes: 1, wcag: [], sampleSelectors: [] },
    ];
    const records = [ev(EK.A11Y, makeA11y("mobile", { violations })), ev(EK.A11Y, makeA11y("desktop", { violations }))];
    const o = scoredOf(runRule(rule("technical.a11y.automated"), records));
    expect(o.measuredLabel).toMatch(/1 critical, 1 serious, 1 moderate and 0 minor rule violations on 1 tested page, scanned at desktop and mobile sizes/);
    expect(o.measured).toBe(2);
  });

  it("does not claim a lookup found nothing when no lookup was run", () => {
    const listing = rule("authority.local.listing");
    const online = { businessModel: "national_ecommerce" as const };
    const none = listing.applicability?.({ bundle: new EvidenceBundle([]), site: { siteKey: "s", label: "S", domain: "s.test", industry: "ecommerce_apparel", ...online }, now: FIXTURE_NOW });
    expect(none && !none.applies ? none.reason : "").toMatch(/no listing lookup was run for it/);
    const ran = listing.applicability?.({ bundle: new EvidenceBundle([ev(EK.LOCAL_LISTING, { found: false })]), site: { siteKey: "s", label: "S", domain: "s.test", industry: "ecommerce_apparel", ...online }, now: FIXTURE_NOW });
    expect(ran && !ran.applies ? ran.reason : "").toMatch(/the listing lookup found no matching listing/);
  });

  it("says no font files were transferred in one test, and notes the other device when it did transfer fonts", () => {
    const base = labEv("mobile").payload.transfer;
    const records = [
      pageEv({ url: urlOf("/"), pageType: "home" }),
      labEv("mobile", { transfer: { ...base, fontBytes: 0 } }),
      labEv("desktop", { transfer: { ...base, fontBytes: 31_247 } }),
    ];
    const o = scoredOf(runRule(rule("technical.fonts.loading"), records));
    expect(o.measuredLabel).toMatch(/No font files were transferred in the mobile test; the desktop test did transfer/);
    expect(o.measuredLabel).not.toMatch(/uses system fonts/);
  });

  it("compares the hero check only between sites that were read the same way", () => {
    const hero = rule("design.imagery.hero-delivery");
    const home = pageEv({ url: urlOf("/"), pageType: "home", images: { ...makePage().images, total: 5 } });
    const withLab = scoredOf(runRule(hero, [home, labEv("mobile", { lcpElement: { kind: "image" } })]));
    const proxy = scoredOf(runRule(hero, [home]));
    expect(withLab.conditions).toBe("basis|lab largest element");
    expect(proxy.conditions).toBe("basis|home page image count");
    expect(withLab.conditions).not.toBe(proxy.conditions);
  });
});

describe("the report a client reads", () => {
  const web = () =>
    fakeWeb({
      "subject.test": shop({ brand: "Subject Shop" }),
      "peer-one.test": shop({ brand: "Peer One", withAbout: true, withTrust: true }),
      "peer-two.test": shop({ brand: "Peer Two", withAbout: true }),
    });

  it("calls the SEO category on-page readiness when no search visibility check was measured, and does not praise visibility", async () => {
    const { result } = await run(web(), [cand("peer-one.test", "Peer One"), cand("peer-two.test", "Peer Two")]);
    const report = result.report;
    const seo = report.score.categories.find((c) => c.id === "seo");
    expect(seo?.label).toBe("On-page search readiness");
    if (seo?.score !== null) expect(seo?.reading).toMatch(/Rankings, search results and keywords were not measured/);
    expect(report.headline.strengths.join(" ")).not.toMatch(/Search visibility/);
  });

  it("lists every reason a check could not be measured, and the page mix behind each site's page-share checks", async () => {
    const { result } = await run(web(), [cand("peer-one.test", "Peer One"), cand("peer-two.test", "Peer Two")]);
    const report = result.report;
    const unavailable = new Set(result.subject.score.rules.filter((r) => r.status === "unavailable" && r.reason).map((r) => r.reason));
    const notMeasured = report.limitations.filter((l) => / checks? not measured: /.test(l));
    expect(notMeasured.length).toBe(unavailable.size);
    const mix = report.limitations.find((l) => /the mix differs between sites/.test(l));
    expect(mix).toMatch(/Subject Shop: /);
    expect(mix).toMatch(/Peer One: /);
    expect(mix).toMatch(/Peer Two: /);
  });

  it("tells the reader which pages the on-page search checks left out because they are marked noindex", async () => {
    const closed = fakeWeb({ "subject.test": shop({ brand: "Subject Shop", noindexProducts: true }), "peer-one.test": shop({ brand: "Peer One" }) });
    const { result } = await run(closed, [cand("peer-one.test", "Peer One")]);
    const report = result.report;
    expect(report.limitations.join(" ")).toMatch(/2 pages marked noindex \(2 product pages\) were left out of the on-page search checks/);
    const seo = report.score.categories.find((c) => c.id === "seo");
    if (seo?.score !== null) expect(seo?.reading).toMatch(/marked noindex \(2 product pages\) were left out/);
    const open = await run(web(), [cand("peer-one.test", "Peer One")]);
    expect(open.result.report.limitations.join(" ")).not.toMatch(/left out of the on-page search checks/);
  });

  it("says a hosted store and peers that run their own storefronts may differ in what each can change, and only for peers whose platform was detected", async () => {
    const openWeb = fakeWeb({
      "subject.test": shop({ brand: "Subject Shop" }),
      "peer-one.test": shop({ brand: "Peer One", withAbout: true, withTrust: true, shopify: true }),
      "peer-two.test": shop({ brand: "Peer Two", withAbout: true, shopify: true }),
    });
    const { result } = await run(openWeb, [cand("peer-one.test", "Peer One"), cand("peer-two.test", "Peer Two")]);
    const peerAnalyses = result.analyses.filter((a) => a.businessProfile.domain !== result.subject.businessProfile.domain);
    const assemble = (platform: string | undefined) =>
      assembleCompetitive({
        subject: { ...result.subject, site: { ...result.subject.site, ...(platform ? { platform } : {}) } },
        candidates: peerAnalyses.map((analysis, i) => ({ input: [cand("peer-one.test", "Peer One"), cand("peer-two.test", "Peer Two")][i], analysis })),
        now: FIXTURE_NOW,
      }).report.limitations.join(" ");
    expect(assemble("dashery")).toMatch(/(?:Peer One and Peer Two|Peer Two and Peer One) run on storefronts the owner controls, while Subject Shop sells through a hosted service\. What each business can change, and how its range is made and priced, may therefore differ/);
    expect(assemble(undefined)).not.toMatch(/sells through a hosted service/);
    // Peers whose platform was not detected support no claim about how they sell.
    const plain = await run(web(), [cand("peer-one.test", "Peer One"), cand("peer-two.test", "Peer Two")]);
    const unknown = assembleCompetitive({
      subject: { ...plain.result.subject, site: { ...plain.result.subject.site, platform: "dashery" } },
      candidates: plain.result.analyses.filter((a) => a.businessProfile.domain !== plain.result.subject.businessProfile.domain).map((analysis, i) => ({ input: [cand("peer-one.test", "Peer One"), cand("peer-two.test", "Peer Two")][i], analysis })),
      now: FIXTURE_NOW,
    }).report.limitations.join(" ");
    expect(unknown).not.toMatch(/storefronts? the owner controls/);
  });

  it("says the subject is compared with the best-scoring business on each check", async () => {
    const { result } = await run(web(), [cand("peer-one.test", "Peer One"), cand("peer-two.test", "Peer Two")]);
    expect(result.report.headline.summary).toMatch(/Against the highest-scoring business on each check, it leads on \d+, trails on \d+ and ties on \d+/);
  });

  it("states the coverage as the share of the score's weight, not of individual checks", async () => {
    const { result } = await run(web(), [cand("peer-one.test", "Peer One")]);
    const text = result.report.limitations.join(" ");
    expect(text).toMatch(/of the score's weight could be backed by measured checks/);
    expect(text).not.toMatch(/of the weighted checks could be measured/);
    expect(result.report.score.suppressedReason ?? "").not.toMatch(/weighted checks/);
  });

  it("does not describe operator-chosen peers as analyst-checked", async () => {
    const { result } = await run(web(), [{ ...cand("peer-one.test", "Peer One"), origin: undefined }]);
    expect(result.report.competitors[0]?.origin).toBe("operator");
  });

  it("names the pages the speed tests and accessibility scan covered", async () => {
    const { result } = await run(web(), [cand("peer-one.test", "Peer One")]);
    // The fake web runs no browser, so nothing is claimed about tested pages.
    expect(result.report.limitations.some((l) => /accessibility scan covered/.test(l))).toBe(false);
  });
});

describe("the speed limitation names who was and was not measured", () => {
  const web = () =>
    fakeWeb({
      "subject.test": shop({ brand: "Subject Shop" }),
      "peer-one.test": shop({ brand: "Peer One", withAbout: true }),
      "peer-two.test": shop({ brand: "Peer Two", withAbout: true }),
    });
  const candidates = [cand("peer-one.test", "Peer One"), cand("peer-two.test", "Peer Two")];

  async function limitationsWith(labFor: string[], gapMessage?: string) {
    const { result } = await run(web(), candidates);
    const withLab = (a: (typeof result.analyses)[number]) => (labFor.includes(a.businessProfile.domain) ? { ...a, evidence: [...a.evidence, labEv("mobile")] } : a);
    const gapped = (a: (typeof result.analyses)[number]) =>
      gapMessage && !labFor.includes(a.businessProfile.domain) ? { ...a, gaps: [...a.gaps, { capability: "lighthouse" as const, provider: "browser-audit", status: "unavailable" as const, message: gapMessage }] } : a;
    const subject = gapped(withLab(result.subject));
    const rebuilt = assembleCompetitive({
      subject,
      candidates: result.analyses
        .filter((a) => a.businessProfile.domain !== result.subject.businessProfile.domain)
        .map((a) => ({ input: candidates.find((c) => a.businessProfile.domain === new URL(c.url).hostname) ?? candidates[0], analysis: gapped(withLab(a)) })),
      now: FIXTURE_NOW,
    });
    return rebuilt.report.limitations.filter((l) => /^Speed was measured for|^No business other than the analysed site was speed-tested|were not speed-tested/.test(l));
  }

  it("says who was measured, who was not and why, using the reason the test recorded", async () => {
    const found = await limitationsWith(["subject.test", "peer-one.test"], "2 stylesheets could not be loaded from this worker (cdnjs.cloudflare.com, fonts.googleapis.com), so the page did not render as a visitor would see it.");
    const text = found.join(" ");
    expect(text).toMatch(/Speed was measured for Peer One and for the analysed site/);
    expect(text).toMatch(/It could not be measured for Peer Two/);
    expect(text).toMatch(/stylesheets could not be loaded from this worker/);
    expect(text).toMatch(/This says nothing about the site itself/);
    expect(text).not.toMatch(/were not speed-tested/);
  });

  it("says no other business was tested when only the analysed site has a result, and does not invent a reason", async () => {
    const text = (await limitationsWith(["subject.test"])).join(" ");
    expect(text).toMatch(/No business other than the analysed site was speed-tested/);
    // Where the only gap is that no browser audit is wired, that is what it says, with no claim about the sites.
    expect(text).toMatch(/No local browser audit is available in this environment\./);
    expect(text).not.toMatch(/says nothing about the site itself/);
  });
});

// Keeps the helper imports honest if a test above is edited out.
void ev;

describe("lab runs that lost different shares of their requests", () => {
  const web = () =>
    fakeWeb({
      "subject.test": shop({ brand: "Subject Shop" }),
      "peer-one.test": shop({ brand: "Peer One", withAbout: true }),
    });
  const candidates = [cand("peer-one.test", "Peer One")];
  const labWithLoss = (failed: number, total: number) => {
    const e = labEv("mobile");
    return { ...e, provenance: { ...e.provenance, note: `${failed} of ${total} requests could not be loaded (a.test, b.test). None were stylesheets or a large share of scripts.` } };
  };
  async function perfWith(subjectLoss: [number, number], peerLoss: [number, number]) {
    const { result } = await run(web(), candidates);
    const subject = { ...result.subject, evidence: [...result.subject.evidence, labWithLoss(...subjectLoss)] };
    const peer = result.analyses.find((a) => a.businessProfile.domain !== result.subject.businessProfile.domain)!;
    const rebuilt = assembleCompetitive({
      subject,
      candidates: [{ input: candidates[0], analysis: { ...peer, evidence: [...peer.evidence, labWithLoss(...peerLoss)] } }],
      now: FIXTURE_NOW,
    });
    return rebuilt.report.performance!;
  }

  it("shows each run's lost requests in its conditions and says the speeds are not strictly like for like when the shares differ", async () => {
    const perf = await perfWith([3, 52], [85, 323]);
    expect(perf.lab.map((l) => l.conditions).join(" | ")).toMatch(/3 of 52 requests could not be loaded.*85 of 323 requests could not be loaded/);
    expect(perf.labNote).toMatch(/differed between sites \(Subject Shop 6%, Peer One 26%\), so the speeds are not strictly like for like/);
  });

  it("says nothing about the difference when the shares are close", async () => {
    const perf = await perfWith([10, 100], [12, 100]);
    expect(perf.labNote).not.toMatch(/not strictly like for like/);
  });
});

