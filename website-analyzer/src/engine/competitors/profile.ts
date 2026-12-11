import { getDomain } from "tldts";
import type { IndustryClassification, IndustryId, PageSignals, SitemapEvidence } from "../core/evidence-kinds";
import type { BusinessModel } from "../scoring/types";
import { HOSTED_STOREFRONT_PLATFORMS, platformFromSignals } from "../crawl/platform";

/**
 * A comparable fingerprint of a business, built only from what was observed on its site.
 * Nothing here is inferred about revenue, headcount or demographics.
 */
export type BusinessProfile = {
  key: string;
  name: string;
  url: string;
  domain: string;
  industry: IndustryId;
  businessModel: BusinessModel;
  geo?: { city?: string; region?: string; country?: string };
  /** Product and service vocabulary, weighted by where it appeared. */
  terms: Record<string, number>;
  /** Customer and positioning vocabulary (who it is for, how it presents its price and craft). */
  audience: string[];
  priceMedian: number | null;
  /** Where the typical price came from, so a report can say how it was read. */
  priceBasis?: "structured_offers" | "visible_prices" | null;
  productCount: number | null;
  sitemapUrls: number | null;
  pagesRead: number;
  /** Product pages the crawl read, and the largest product grid it saw on one page. */
  productPagesRead?: number;
  listingsSeen?: number;
  /**
   * True when the sitemap lists no product pages although the site plainly sells products. Some hosted
   * platforms keep product pages out of the sitemap, so the sitemap then says little about how big the
   * store is and must not be used to call it small.
   */
  productsOutsideSitemap?: boolean;
  /** The platform the site runs on, when a signature was found, and whether the owner has a hosted storefront. */
  platform?: string | null;
  hostedStorefront?: boolean;
};

const STOP = new Set(
  "the and for with from your our you are was were this that these those new all shop home about contact cart search login account sign register menu skip content main official site website welcome more best get free shipping store online page pages blog news learn read view see click here now today sale sales gift cards card collection collections product products items item order orders return returns policy policies terms privacy faq help support info information follow facebook instagram twitter tiktok youtube pinterest copyright rights reserved powered shopify wordpress wix squarespace cookie cookies subscribe newsletter email phone call us we have has can will just only out off one two".split(
    " ",
  ),
);

const AUDIENCE_LEX = [
  "men", "mens", "women", "womens", "kids", "youth", "baby", "family", "families", "professionals", "enterprise", "homeowners", "patients", "students", "seniors", "small business",
  "luxury", "premium", "handmade", "custom", "original", "vintage", "affordable", "budget", "wholesale", "bulk", "organic", "sustainable", "local", "boutique", "artisan", "western", "rodeo", "cowboy", "cowgirl", "texas", "outdoor", "retro",
];

/** Words two stores spell differently for the same garment, folded to one form so they match. */
const SAME_WORD: Record<string, string> = { hoody: "hoodie", "t-shirt": "tee", tshirt: "tee", teeshirt: "tee", "tee-shirt": "tee" };

/** Light plural folding so "tee" and "tees", "hat" and "hats" match across sites. Not a full stemmer on purpose. */
const stem = (w: string) => {
  let out = w;
  if (w.length > 5 && w.endsWith("ies")) out = `${w.slice(0, -3)}y`;
  else if (w.length >= 4 && w.endsWith("s") && !/(ss|us|is)$/.test(w)) out = w.slice(0, -1);
  return SAME_WORD[out] ?? out;
};

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]+/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^['-]+|['-]+$/g, ""))
    .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w))
    .map(stem);
}

function addTerms(into: Record<string, number>, text: string | undefined, weight: number) {
  if (!text) return;
  const toks = tokenize(text);
  for (const w of toks) into[w] = (into[w] ?? 0) + weight;
  for (let i = 0; i < toks.length - 1; i++) {
    const bi = `${toks[i]} ${toks[i + 1]}`;
    into[bi] = (into[bi] ?? 0) + weight * 1.5; // a phrase is a stronger signal than either word
  }
}

const PRICE = /(\d{1,5}(?:[.,]\d{2})?)/;
export function parsePrice(s: string): number | null {
  const m = PRICE.exec(s.replace(/,(?=\d{3}\b)/g, ""));
  if (!m) return null;
  const n = Number(m[1].replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : null;
}
function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const v = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** Pages that sell a gift card or voucher say nothing about what the store's products cost. */
const GIFT_CARD_RE = /gift[\s-]?cards?|e-?gift|store[\s-]credit/i;

/** A typical price needs a few priced product pages behind it. One or two pages can be stickers, or a sale item. */
export const MIN_PRICED_PAGES = 3;

/**
 * The typical price of what a store sells. Structured product data comes first because it states the price of
 * the thing on the page. Prices read out of page text are a fallback, and text that shows up on nearly every
 * product page is dropped: that is a banner or a shipping threshold ("free shipping over $75"), not a price.
 * With fewer than MIN_PRICED_PAGES priced pages there is no typical price, because the crawl then reflects
 * which pages happened to be read and not what the store sells.
 */
export function typicalPrice(pages: PageSignals[]): { value: number | null; basis: BusinessProfile["priceBasis"] } {
  const notGift = (p: PageSignals) => !GIFT_CARD_RE.test(`${p.finalUrl} ${p.title ?? ""}`);
  const offersOf = (p: PageSignals) => p.structuredData.items.flatMap((i) => (i.offers ?? []).map((o) => (o.price ? parsePrice(o.price) : null)).filter((n): n is number => n !== null));
  const products = pages.filter((p) => p.pageType === "product" && notGift(p));

  // One price per product page: its own median. A product sold in six sizes lists six offers, and counting each would make
  // a store with many sizes weigh more than one with few.
  const perProduct = (lists: number[][]) => lists.map((l) => median(l)).filter((n): n is number => n !== null);
  const offerPages = products.map(offersOf).filter((o) => o.length > 0);
  if (offerPages.length >= MIN_PRICED_PAGES) return { value: median(perProduct(offerPages)), basis: "structured_offers" };

  const perPage = products.map((p) => new Set(p.commerce.visiblePrices.map(parsePrice).filter((n): n is number => n !== null)));
  const counts = new Map<number, number>();
  for (const set of perPage) for (const n of set) counts.set(n, (counts.get(n) ?? 0) + 1);
  const sitewide = new Set<number>();
  if (products.length >= 4) for (const [n, c] of counts) if (c / products.length >= 0.9) sitewide.add(n);
  // Without enough product pages to tell a banner from a price, page text is not trusted.
  const visibleByPage = products.length >= 4 ? perPage.map((set) => [...set].filter((n) => !sitewide.has(n))).filter((v) => v.length > 0) : [];
  if (visibleByPage.length >= MIN_PRICED_PAGES) return { value: median(perProduct(visibleByPage)), basis: "visible_prices" };

  const anyOffers = pages.filter(notGift).map(offersOf).filter((o) => o.length > 0);
  return anyOffers.length >= MIN_PRICED_PAGES ? { value: median(perProduct(anyOffers)), basis: "structured_offers" } : { value: null, basis: null };
}

export function buildBusinessProfile(args: { url: string; name?: string; pages: PageSignals[]; classification: IndustryClassification; sitemap?: Pick<SitemapEvidence, "totalUrls" | "urlsByType"> }): BusinessProfile {
  const ok = args.pages.filter((p) => p.status >= 200 && p.status < 300);
  const domain = getDomain(new URL(args.url).hostname) ?? new URL(args.url).hostname;
  const home = ok.find((p) => p.pageType === "home") ?? ok[0];
  const terms: Record<string, number> = {};
  for (const p of ok) {
    addTerms(terms, p.title, p.pageType === "home" ? 3 : 2);
    for (const h of p.h1s) addTerms(terms, h, 3);
    addTerms(terms, p.metaDescription, 1);
    if (p.pageType === "product" || p.pageType === "collection") for (const h of p.h2s.slice(0, 6)) addTerms(terms, h, 1);
  }
  for (const l of (home?.links.internal ?? []).slice(0, 60)) addTerms(terms, l.text, 2);

  // Brand words are not product words: drop tokens that are just the site's own name, and any phrase made only of them.
  const brand = new Set(tokenize((args.name ?? domain.split(".")[0]).replace(/[-_.]/g, " ")));
  for (const k of Object.keys(terms)) if (k.split(" ").every((w) => brand.has(w))) delete terms[k];

  // A word repeated across many pages of one design must not outweigh everything else a store sells, so
  // counts are damped (a word on ten pages counts for about three times a word on one, not ten times).
  for (const k of Object.keys(terms)) terms[k] = Math.round((1 + Math.log(Math.max(1, terms[k]))) * 100) / 100;

  const hay = [home?.title, ...(home?.h1s ?? []), home?.metaDescription, ...(home?.links.internal ?? []).map((l) => l.text)].join(" ").toLowerCase();
  const audience = AUDIENCE_LEX.filter((w) => new RegExp(`\\b${w}\\b`).test(hay));

  const price = typicalPrice(ok);
  const productCount = args.sitemap?.urlsByType?.product ?? null;
  const productPagesRead = ok.filter((p) => p.pageType === "product").length;
  const listingsSeen = ok.reduce((m, p) => Math.max(m, p.commerce.productGridItems), 0);
  const productsOutsideSitemap = args.sitemap !== undefined && (productCount ?? 0) === 0 && (productPagesRead > 0 || listingsSeen >= 2);
  const platform = home?.tech.platform ?? platformFromSignals(ok).platform ?? null;

  return {
    key: domain,
    name: args.name ?? home?.og.title ?? home?.title?.split(/[|\-:]/)[0].trim() ?? domain,
    url: args.url,
    domain,
    industry: args.classification.industry,
    businessModel: args.classification.businessModel,
    geo: args.classification.geoMarket,
    terms,
    audience,
    priceMedian: price.value,
    priceBasis: price.basis,
    productCount,
    sitemapUrls: args.sitemap?.totalUrls ?? null,
    pagesRead: ok.length,
    productPagesRead,
    listingsSeen,
    productsOutsideSitemap,
    platform,
    hostedStorefront: platform !== null && HOSTED_STOREFRONT_PLATFORMS.has(platform),
  };
}

export function topTerms(profile: BusinessProfile, n = 8): string[] {
  return Object.entries(profile.terms)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, n)
    .map(([t]) => t);
}
