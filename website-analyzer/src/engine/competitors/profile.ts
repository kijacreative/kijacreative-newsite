import { getDomain } from "tldts";
import type { IndustryClassification, IndustryId, PageSignals, SitemapEvidence } from "../core/evidence-kinds";
import type { BusinessModel } from "../scoring/types";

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
  productCount: number | null;
  sitemapUrls: number | null;
  pagesRead: number;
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

/** Light plural folding so "tee" and "tees", "hat" and "hats" match across sites. Not a full stemmer on purpose. */
const stem = (w: string) => {
  if (w.length > 5 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length >= 4 && w.endsWith("s") && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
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

  // Brand words are not product words: drop tokens that are just the site's own name.
  const brand = new Set(tokenize((args.name ?? domain.split(".")[0]).replace(/[-_.]/g, " ")));
  for (const b of brand) delete terms[b];

  const hay = [home?.title, ...(home?.h1s ?? []), home?.metaDescription, ...(home?.links.internal ?? []).map((l) => l.text)].join(" ").toLowerCase();
  const audience = AUDIENCE_LEX.filter((w) => new RegExp(`\\b${w}\\b`).test(hay));

  const prices = ok.filter((p) => p.pageType === "product").flatMap((p) => p.commerce.visiblePrices.map(parsePrice).filter((n): n is number => n !== null));
  const schemaPrices = ok.flatMap((p) => p.structuredData.items.flatMap((i) => (i.offers ?? []).map((o) => (o.price ? parsePrice(o.price) : null)).filter((n): n is number => n !== null)));
  const productCount = args.sitemap?.urlsByType?.product ?? null;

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
    priceMedian: median(prices.length ? prices : schemaPrices),
    productCount,
    sitemapUrls: args.sitemap?.totalUrls ?? null,
    pagesRead: ok.length,
  };
}

export function topTerms(profile: BusinessProfile, n = 8): string[] {
  return Object.entries(profile.terms)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, n)
    .map(([t]) => t);
}
