/**
 * Helpers shared by the AEO, GEO, design and conversion rules.
 * Pure functions only: no clock, no randomness, no network.
 */
import { MADE_TO_ORDER_PLATFORMS } from "../crawl/platform";
import { EK, type AiAnswer, type AiObservationMode, type Evidence } from "../core/evidence-kinds";
import type { Provenance } from "../core/provenance";
import { clamp01, confidenceFor, confidenceFromProvenance } from "../scoring/helpers";
import type { Applicability, RuleContext, RuleOutcome, SiteContext } from "../scoring/types";

export type PageEv = Evidence<typeof EK.PAGE>;
export type AiEv = Evidence<typeof EK.AI_ANSWER>;
export type ScoredOutcome = Extract<RuleOutcome, { status: "scored" }>;

/* ------------------------------ text and numbers ------------------------------ */

/** Figure dash, en dash, em dash and horizontal bar, built from code points so the source itself never contains one. */
const DASH_CHARS = new RegExp(`[${[0x2012, 0x2013, 0x2014, 0x2015].map((c) => String.fromCharCode(c)).join("")}]`, "g");

/** Makes untrusted or free text safe for a published string: no em or en dashes, no control characters, bounded length. */
export function clean(text: string, max = 200): string {
  const printable = Array.from(text.replace(DASH_CHARS, "-"))
    .map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? " " : c))
    .join("");
  const s = printable.replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, Math.max(0, max - 3)).trimEnd()}...` : s;
}

export const round = (n: number, digits = 3): number => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

export function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

export const ratio = (part: number, whole: number): number => (whole > 0 ? part / whole : 0);
export const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);
export const unique = <T>(values: T[]): T[] => [...new Set(values)];
export const words = (text: string): string[] => text.split(/\s+/).filter(Boolean);
export const normaliseKey = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/* ------------------------------ outcome builders ------------------------------ */

export const unavailable = (reason: string): RuleOutcome => ({ status: "unavailable", reason: clean(reason, 240) });
export const notApplicable = (reason: string): RuleOutcome => ({ status: "not_applicable", reason: clean(reason, 240) });

export function idsOf(evs: ReadonlyArray<{ id: string }>, cap = 60): string[] {
  return unique(evs.map((e) => e.id)).slice(0, cap);
}
export function pageUrls(evs: ReadonlyArray<PageEv>, cap = 25): string[] {
  return unique(evs.map((e) => e.payload.url)).slice(0, cap);
}

export function scoredOutcome(o: {
  score: number;
  measured: ScoredOutcome["measured"];
  label: string;
  evidence: ReadonlyArray<{ id: string }>;
  urls?: string[];
  confidence: number;
  conditions?: string;
}): RuleOutcome {
  return {
    status: "scored",
    score: clamp01(o.score),
    measured: typeof o.measured === "number" ? round(o.measured) : o.measured,
    measuredLabel: clean(o.label, 360),
    evidenceIds: idsOf(o.evidence),
    affectedUrls: unique((o.urls ?? []).map((u) => clean(u, 300))).slice(0, 25),
    confidence: clamp01(o.confidence),
    ...(o.conditions ? { conditions: o.conditions } : {}),
  };
}

/** Confidence from how evidence was obtained, with an optional ceiling for heuristic readings. */
export function confidenceOf(evs: ReadonlyArray<{ provenance: Provenance }>, cap = 1): number {
  return Math.min(cap, confidenceFromProvenance(...evs.map((e) => e.provenance)));
}

/**
 * Ceiling from provenance for evidence whose own trust is already expressed elsewhere
 * (an assessor, an observation mode). Manual entry is not penalised twice; demo data is zero.
 */
export function observationCeiling(p: Provenance): number {
  return p.mode === "manual" ? 1 : confidenceFor(p.mode);
}

/* ------------------------------ site and business ------------------------------ */

const LOCAL_MODELS: ReadonlyArray<SiteContext["businessModel"]> = ["local_physical", "local_service", "regional"];
export const isLocalModel = (site: SiteContext): boolean => LOCAL_MODELS.includes(site.businessModel);
export const isApparel = (site: SiteContext): boolean => site.industry === "ecommerce_apparel";

/** A store whose items are made when ordered (print on demand), where a stock status is not something it can show. */
export const isMadeToOrder = (site: SiteContext): boolean => !!site.platform && MADE_TO_ORDER_PLATFORMS.has(site.platform);

export function hasCommerceSignals(ctx: RuleContext): boolean {
  if (ctx.site.industry === "ecommerce_apparel" || ctx.site.industry === "retail") return true;
  return ctx.bundle.pages().some((p) => p.payload.pageType === "product" || p.payload.commerce.addToCartControls > 0);
}

export function hasContactSignals(ctx: RuleContext): boolean {
  return ctx.bundle.pages().some((p) => {
    const c = p.payload.contact;
    return c.tel.length > 0 || c.bookingLinks.length > 0 || c.contactFormPresent || !!c.addressText || !!c.hoursText;
  });
}

export function commerceApplicability(ctx: RuleContext): Applicability {
  return hasCommerceSignals(ctx)
    ? { applies: true }
    : { applies: false, reason: "No commerce signals were found: no product pages or add-to-cart controls were crawled and the business is not classed as a store" };
}

export function apparelApplicability(ctx: RuleContext, what: string): Applicability {
  const base = commerceApplicability(ctx);
  if (!base.applies) return base;
  return isApparel(ctx.site) ? base : { applies: false, reason: `${what} is only scored for apparel stores, where size and colour choices are expected on most products` };
}

/** Service and local rules do not apply to a store with no contact signals at all. */
export function serviceApplicability(ctx: RuleContext): Applicability {
  if (hasCommerceSignals(ctx) && !hasContactSignals(ctx)) {
    return { applies: false, reason: "This looks like a pure online store with no phone, booking, contact form or address signals, so service and local checks do not apply" };
  }
  return { applies: true };
}

export const productPages = (ctx: RuleContext): PageEv[] => ctx.bundle.pagesOfType("product");

/* ------------------------------ page text heuristics ------------------------------ */

/** Brand keys: the business label and the domain stem, normalised for loose matching. */
export function brandKeys(site: SiteContext): string[] {
  const keys = new Set<string>();
  const label = normaliseKey(site.label);
  if (label.length >= 3) keys.add(label);
  const stem = normaliseKey((site.domain.toLowerCase().replace(/^www\./, "").split(".")[0] ?? ""));
  if (stem.length >= 3) keys.add(stem);
  return [...keys];
}
export const containsBrand = (text: string | undefined, keys: string[]): boolean => {
  if (!text) return false;
  const t = normaliseKey(text);
  return keys.some((k) => t.includes(k));
};

const STRONG_QUESTION_START = /^(what|how|why|when|where|who|which)\b/i;
/** A heading phrased as a question: ends with a question mark, or opens with a wh-word or "how" and has at least three words. */
export function isQuestionHeading(heading: string): boolean {
  const t = heading.trim();
  const n = words(t).length;
  if (n < 2) return false;
  if (t.endsWith("?")) return true;
  return n >= 3 && STRONG_QUESTION_START.test(t);
}

const GENERIC_QUESTION =
  /\b(why choose|who are we|who we are|what we do|what do we do|how can we help|what makes us|why work with|why us|about us|our story|our mission|contact us|get in touch|learn more|any questions|have questions)\b/i;
/** A question heading is specific when it is long enough to carry a real question and is not boilerplate. */
export function isSpecificQuestion(heading: string): boolean {
  return words(heading).length >= 4 && !GENERIC_QUESTION.test(heading);
}

export type FaqPageStat = {
  page: PageEv;
  questionHeadings: string[];
  specific: number;
  /** Questions a reader can actually see on the page (estimated from headings, and body text on FAQ pages). */
  visible: number;
  /** Question count declared in FAQPage markup, or null when the page has none. */
  schemaQuestions: number | null;
  stuffed: boolean;
  /** Whether FAQPage markup matches visible content: null when there is no markup. */
  schemaMatches: boolean | null;
};

/** About 40 words is what a real one-question answer needs. Used only to accept body text on pages typed as FAQ pages. */
const WORDS_PER_ANSWER = 40;

export function faqPageStats(pages: ReadonlyArray<PageEv>): FaqPageStat[] {
  return pages.map((page) => {
    const p = page.payload;
    // Questions are read from H2 headings and from accordion triggers, the two ways a visible FAQ is usually laid out.
    // A question that is both a heading and an accordion label is one question.
    const questionHeadings = [...p.h2s, ...(p.accordionQuestions ?? []).filter((q) => !p.h2s.includes(q))].filter(isQuestionHeading);
    const schemaItems = p.structuredData.items.filter((i) => i.type.some((t) => t.toLowerCase() === "faqpage"));
    const schemaQuestions = schemaItems.length ? sum(schemaItems.map((i) => i.faq ?? 0)) : null;
    const capacity = Math.floor(p.wordCount / WORDS_PER_ANSWER);
    const visible =
      p.pageType === "faq"
        ? Math.max(questionHeadings.length, Math.min(capacity, Math.max(p.h3Count, schemaQuestions ?? 0)))
        : questionHeadings.length;
    const q = Math.max(questionHeadings.length, schemaQuestions ?? 0);
    const wordsPerQuestion = q > 0 && p.wordCount > 0 ? p.wordCount / q : Number.POSITIVE_INFINITY;
    const genericShare = questionHeadings.length ? questionHeadings.filter((h) => !isSpecificQuestion(h)).length / questionHeadings.length : 0;
    const stuffed = q > 30 || (q >= 10 && wordsPerQuestion < 30) || (questionHeadings.length >= 6 && genericShare >= 0.5);
    const schemaMatches = schemaQuestions === null ? null : schemaQuestions === 0 ? visible >= 1 : visible >= Math.ceil(schemaQuestions * 0.5);
    return { page, questionHeadings, specific: questionHeadings.filter(isSpecificQuestion).length, visible, schemaQuestions, stuffed, schemaMatches };
  });
}

/* ------------------------------ commerce text and price helpers ------------------------------ */

export const MATERIAL_TEXT =
  /\b(cotton|wool|merino|cashmere|linen|silk|leather|suede|denim|polyester|nylon|spandex|elastane|viscose|rayon|fleece|canvas|stainless|aluminium|aluminum|steel|oak|walnut|ceramic|glass|materials?|fabric|composition|made (?:of|from)|% ?(?:cotton|wool|polyester|nylon|linen|silk|recycled))\b/i;
export const SIZING_TEXT = /\b(size guide|size chart|sizing|true to size|runs (?:small|large)|fits? (?:small|large|true)|model (?:is|wears|wearing)|measurements?|inseam|fit guide)\b/i;
export const SHIPPING_LINK = /\b(shipping|delivery|postage)\b/i;
export const RETURNS_LINK = /\b(returns?|refunds?|exchanges?)\b/i;

/** Parses "$1,299.00", "49,99 EUR" and "1.299,00" into a number, or null. */
export function parsePrice(raw: string): number | null {
  const m = raw.match(/\d[\d.,\s]*/);
  if (!m) return null;
  let s = m[0].replace(/\s+/g, "").replace(/[.,]+$/, "");
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    const decimalSep = lastDot > lastComma ? "." : ",";
    const thousandsSep = decimalSep === "." ? "," : ".";
    s = s.split(thousandsSep).join("").replace(decimalSep, ".");
  } else if (lastComma >= 0) {
    s = /,\d{1,2}$/.test(s) && s.split(",").length === 2 ? s.replace(",", ".") : s.split(",").join("");
  } else if (lastDot >= 0) {
    s = /\.\d{3}$/.test(s) && s.split(".").length > 2 ? s.split(".").join("") : s;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/* ------------------------------ AI answer helpers (GEO) ------------------------------ */

export const NO_AI_TESTS_REASON = "No AI visibility tests were run for this site";

/** How much each observation mode is trusted. An API simulation is not what a consumer sees. */
export const MODE_CONFIDENCE: Record<AiObservationMode, number> = {
  api_simulated: 0.7,
  web_search_analyst: 0.6,
  manual_import: 0.6,
  consumer_observed: 0.9,
};

const cleanPart = (s: string) => s.trim().replace(/[|;]/g, "/");

/** Test conditions of one observation: `ai|chatgpt|api_simulated|US`. Results with different conditions are never compared as equal. */
export const conditionKey = (a: AiAnswer): string => `ai|${cleanPart(a.platform)}|${cleanPart(a.mode)}|${cleanPart(a.geo ?? "") || "unspecified"}`;
export const conditionsOf = (evs: ReadonlyArray<AiEv>): string => unique(evs.map((e) => conditionKey(e.payload))).sort().join(";");

export function aiConfidence(evs: ReadonlyArray<AiEv>, units: number): number {
  if (!evs.length) return 0;
  const byMode = mean(evs.map((e) => Math.min(MODE_CONFIDENCE[e.payload.mode], observationCeiling(e.provenance)))) ?? 0;
  return byMode * (units < 3 ? 0.85 : 1);
}

export type PromptUnit = { key: string; prompt: string; intent: AiAnswer["promptIntent"]; answers: AiEv[] };

/** Repeats of one prompt under one condition form a single unit, so repeating a prompt never inflates a sample. */
export function promptUnits(evs: ReadonlyArray<AiEv>): PromptUnit[] {
  const map = new Map<string, PromptUnit>();
  for (const e of evs) {
    const key = `${conditionKey(e.payload)}|${e.payload.promptIntent}|${e.payload.prompt.trim().toLowerCase()}`;
    const unit = map.get(key);
    if (unit) unit.answers.push(e);
    else map.set(key, { key, prompt: e.payload.prompt, intent: e.payload.promptIntent, answers: [e] });
  }
  return [...map.values()];
}

export const subjectMentioned = (a: AiAnswer): boolean => a.mentions.some((m) => m.isSubject);
export const subjectRecommended = (a: AiAnswer): boolean => a.mentions.some((m) => m.isSubject && m.recommended);

export const bareDomain = (d: string): string =>
  d
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[/?#].*$/, "");

export function domainMatches(candidate: string, subject: string): boolean {
  const c = bareDomain(candidate);
  const s = bareDomain(subject);
  return !!c && !!s && (c === s || c.endsWith(`.${s}`));
}

const PROFILE_HOSTS = [
  "facebook.com", "instagram.com", "linkedin.com", "x.com", "twitter.com", "youtube.com", "tiktok.com", "pinterest.com",
  "yelp.com", "wikipedia.org", "wikidata.org", "crunchbase.com", "trustpilot.com", "github.com", "bbb.org", "g.page", "maps.app.goo.gl",
];

/** A sameAs entry that points at a recognised profile with a real path, not a bare domain or a placeholder. */
export function isRealProfileUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  const host = bareDomain(u.hostname);
  const googleMaps = (host === "google.com" && u.pathname.startsWith("/maps")) || host === "maps.google.com";
  const known = googleMaps || PROFILE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  if (!known) return false;
  return u.pathname.replace(/\/+$/, "").length > 1 || u.search.length > 1;
}

const LEGAL_SUFFIX = /\b(incorporated|inc|llc|ltd|limited|corp|corporation|co|company|gmbh|pty|plc)\b\.?/g;
export const normaliseName = (n: string): string => normaliseKey(n.toLowerCase().replace(LEGAL_SUFFIX, ""));

