/**
 * Page extraction: turns ONE page's initial HTML into PageSignals.
 *
 * A pure function of its inputs. It never executes scripts, never fetches
 * anything and never throws on malformed HTML: whatever cannot be read is left
 * absent (or false/0) rather than guessed. All text taken from the page is
 * untrusted and passes through sanitize.ts before it is stored.
 */
import * as cheerio from "cheerio";
import type { AnyNode, Element } from "domhandler";
import type { JsonLdItem, PageSignals } from "../core/evidence-kinds";
import { sha256 } from "../core/ids";
import { classifyPageType, normalizeCrawlUrl, parseHttpUrl, predictPageTypeFromUrl, registrableDomain } from "./page-type";
import { detectPlatform } from "./platform";
import { sanitizeText, screenInjection } from "./sanitize";

export type ExtractContext = {
  url: string;
  finalUrl: string;
  status: number;
  headers: Record<string, string>;
  ttfbMs?: number;
  fetchedAt: string;
  redirected: boolean;
  siteHost: string;
  /** The response body was cut at the read limit, so the end of the page (usually the footer) was not read. */
  truncated?: boolean;
};

const INTERNAL_CAP = 60;
/**
 * Links that identify the pages other checks look for (policies, contact, help, about, search) are kept past the cap, as
 * are footer links, so a large menu at the top of the page cannot crowd out the footer in a list kept in page order.
 */
const KEY_LINK_RE = /privacy|terms|policy|policies|refund|return|exchange|shipping|delivery|warranty|contact|about|help|support|faq|size|search|track|gift/i;
const KEY_LINK_EXTRA = 60;
const EXTERNAL_CAP = 60;
const MAX_JSONLD_ITEMS = 40;

/* --------------------------------- helpers --------------------------------- */

type DNode = { type: string; data?: string; name?: string; attribs?: Record<string, string>; children?: DNode[]; parent?: DNode | null };

const clean = (s: string | undefined | null): string => (s ?? "").replace(/\s+/g, " ").trim();
const uniq = <T>(xs: T[]): T[] => Array.from(new Set(xs));
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const HIDDEN_STYLE_RE =
  /display\s*:\s*none|visibility\s*:\s*hidden|(?:^|;)\s*font-size\s*:\s*0(?:px|pt|em|rem|%)?\s*(?:;|$)|(?:text-indent|margin-left|left|top)\s*:\s*-\d{4,}(?:px|em)/i;

function attrsHidden(a: Record<string, string> | undefined): boolean {
  if (!a) return false;
  if (a.hidden !== undefined) return true;
  if (a.style && HIDDEN_STYLE_RE.test(a.style)) return true;
  return a.type === "hidden";
}

function hiddenDeep(el: AnyNode): boolean {
  let cur = el as unknown as DNode | null | undefined;
  let guard = 0;
  while (cur && guard++ < 400) {
    if (attrsHidden(cur.attribs)) return true;
    cur = cur.parent;
  }
  return false;
}

/* ------------------------------ visible text walk ------------------------------ */

const SKIP_TEXT_TAGS = new Set(["script", "style", "head", "svg", "iframe", "textarea", "select", "option", "object", "embed", "canvas", "math"]);
const HIDDEN_BUCKET_TAGS = new Set(["noscript", "template"]);
const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "body", "dd", "details", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "tr", "td", "th", "ul", "button", "summary", "caption", "legend", "br", "tbody", "thead",
]);
const BOILERPLATE_TAGS = new Set(["nav", "footer", "aside"]);
const BOILERPLATE_ROLES = new Set(["navigation", "contentinfo", "banner", "complementary"]);
const BOILERPLATE_TOKENS = new Set([
  "footer", "site-footer", "page-footer", "main-footer", "global-footer", "navbar", "nav", "main-nav", "site-nav", "primary-nav", "menu", "main-menu", "mega-menu",
  "cookie-banner", "cookie-notice", "cookie-consent", "cc-window", "announcement-bar",
]);
const CONTENT_ANCESTOR_TAGS = new Set(["main", "article"]);
const MAX_BUFFER = 2_500_000;

type Walked = { main: string; full: string; hidden: string; comments: string };

type Frame = { node: DNode; b: boolean; c: boolean; h: boolean } | "sep";

function walkDom(roots: DNode[]): Walked {
  const out: Walked = { main: "", full: "", hidden: "", comments: "" };
  const stack: Frame[] = [];
  for (let i = roots.length - 1; i >= 0; i--) stack.push({ node: roots[i], b: false, c: false, h: false });
  const sep = () => {
    if (out.main && !out.main.endsWith("\n")) out.main += "\n";
    if (out.full && !out.full.endsWith("\n")) out.full += "\n";
    if (out.hidden && !out.hidden.endsWith("\n")) out.hidden += "\n";
  };
  while (stack.length) {
    const f = stack.pop() as Frame;
    if (f === "sep") {
      sep();
      continue;
    }
    const n = f.node;
    if (n.type === "text") {
      const t = n.data ?? "";
      if (f.h) {
        if (out.hidden.length < MAX_BUFFER) out.hidden += t;
      } else {
        if (out.full.length < MAX_BUFFER) out.full += t;
        if (!f.b && out.main.length < MAX_BUFFER) out.main += t;
      }
      continue;
    }
    if (n.type === "comment") {
      if (out.comments.length < 50_000) out.comments += (n.data ?? "") + "\n";
      continue;
    }
    const children = n.children ?? [];
    if (n.type === "root") {
      for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i], b: f.b, c: f.c, h: f.h });
      continue;
    }
    if (n.type !== "tag" && n.type !== "script" && n.type !== "style") continue;
    const name = (n.name ?? "").toLowerCase();
    if (HIDDEN_BUCKET_TAGS.has(name)) {
      for (const ch of children) if (ch.type === "text" && out.hidden.length < MAX_BUFFER) out.hidden += (ch.data ?? "") + "\n";
      continue;
    }
    if (SKIP_TEXT_TAGS.has(name)) continue;
    const a = n.attribs ?? {};
    const hidden = f.h || attrsHidden(a);
    const tokens = ((a.class ?? "") + " " + (a.id ?? "")).toLowerCase().split(/\s+/);
    const content = f.c || CONTENT_ANCESTOR_TAGS.has(name) || a.role === "main";
    let boiler = f.b || BOILERPLATE_TAGS.has(name) || BOILERPLATE_ROLES.has((a.role ?? "").toLowerCase()) || tokens.some((t) => BOILERPLATE_TOKENS.has(t));
    if (name === "header" && !content) boiler = true;
    const block = BLOCK_TAGS.has(name);
    if (block) stack.push("sep");
    for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i], b: boiler, c: content, h: hidden });
    if (block) stack.push("sep");
  }
  return out;
}

const CJK_RE = /[\u{3040}-\u{30FF}\u{3400}-\u{9FFF}\u{AC00}-\u{D7AF}]/u;
const WORD_RE = /[\p{L}\p{N}]+(?:['\u{2019}-][\p{L}\p{N}]+)*/gu;

function countWords(text: string): number {
  if (!text) return 0;
  if (CJK_RE.test(text) && typeof Intl !== "undefined" && "Segmenter" in Intl) {
    try {
      const seg = new Intl.Segmenter(undefined, { granularity: "word" });
      let n = 0;
      for (const s of seg.segment(text)) if (s.isWordLike) n++;
      return n;
    } catch {
      /* fall through to the regex count */
    }
  }
  return (text.match(WORD_RE) ?? []).length;
}

/* -------------------------------- JSON-LD -------------------------------- */

function stripSchemaPrefix(s: string): string {
  return s.replace(/^https?:\/\/schema\.org\//i, "").replace(/^schema:/i, "");
}

function textOf(v: unknown, max = 300): string | undefined {
  if (typeof v === "string") {
    const t = sanitizeText(v, max);
    return t || undefined;
  }
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (Array.isArray(v)) {
    for (const x of v) {
      const t = textOf(x, max);
      if (t) return t;
    }
    return undefined;
  }
  if (isObj(v)) return textOf(v.name ?? v["@value"] ?? v.value, max);
  return undefined;
}

const present = (v: unknown): boolean => {
  if (v === undefined || v === null) return false;
  if (typeof v === "string") return v.trim().length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (isObj(v)) return Object.keys(v).length > 0;
  return true;
};

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

function cleanJsonLdText(raw: string): string {
  return raw
    .replace(/^\u{FEFF}/u, "")
    .replace(/^\s*(?:<!--)?\s*(?:\/\/|\/\*)?\s*<!\[CDATA\[(?:\*\/)?/, "")
    .replace(/(?:\/\*|\/\/)?\s*\]\]>\s*(?:-->)?\s*$/, "")
    .replace(/^\u{FEFF}/u, "")
    .replace(/-->\s*$/, "")
    .trim();
}

function collectJsonLdNodes(v: unknown, out: Record<string, unknown>[], depth: number): void {
  if (depth > 4) return;
  if (Array.isArray(v)) {
    for (const x of v) collectJsonLdNodes(x, out, depth + 1);
    return;
  }
  if (!isObj(v)) return;
  if (Array.isArray(v["@graph"])) collectJsonLdNodes(v["@graph"], out, depth + 1);
  if (v["@type"] !== undefined) out.push(v);
}

function collectStrings(v: unknown, out: string[], budget: { left: number }, depth: number): void {
  if (budget.left <= 0 || depth > 7) return;
  if (typeof v === "string") {
    out.push(v);
    budget.left -= v.length;
  } else if (Array.isArray(v)) {
    for (const x of v) collectStrings(x, out, budget, depth + 1);
  } else if (isObj(v)) {
    for (const x of Object.values(v)) collectStrings(x, out, budget, depth + 1);
  }
}

type Resolver = (v: unknown) => unknown;

function projectOffer(offer: Record<string, unknown>, node: Record<string, unknown>, resolve: Resolver): NonNullable<JsonLdItem["offers"]>[number] {
  const specRaw = resolve(asList(offer.priceSpecification)[0]);
  const spec = isObj(specRaw) ? specRaw : undefined;
  const out: NonNullable<JsonLdItem["offers"]>[number] = {
    hasShipping: present(offer.shippingDetails),
    hasReturnPolicy: present(offer.hasMerchantReturnPolicy) || present(node.hasMerchantReturnPolicy),
  };
  const price = textOf(offer.price) ?? textOf(offer.lowPrice) ?? (spec ? textOf(spec.price) : undefined);
  if (price !== undefined) out.price = price;
  const currency = textOf(offer.priceCurrency) ?? (spec ? textOf(spec.priceCurrency) : undefined);
  if (currency !== undefined) out.priceCurrency = currency;
  const availability = textOf(offer.availability);
  if (availability !== undefined) out.availability = stripSchemaPrefix(availability);
  return out;
}
function hasAnyKey(o: Record<string, unknown>, keys: string[]): boolean {
  return keys.some((k) => present(o[k]));
}
const GTIN_KEYS = ["gtin", "gtin8", "gtin12", "gtin13", "gtin14", "isbn"];

function projectNode(node: Record<string, unknown>, resolve: Resolver): JsonLdItem | null {
  const types = uniq(
    asList(node["@type"])
      .filter((t): t is string => typeof t === "string")
      .map((t) => stripSchemaPrefix(t.trim()))
      .filter(Boolean),
  ).slice(0, 8);
  if (!types.length) return null;
  const typeSet = new Set(types.map((t) => t.toLowerCase()));
  const isProduct = typeSet.has("product") || typeSet.has("productgroup") || typeSet.has("individualproduct");

  const item: JsonLdItem = {
    type: types,
    props: Object.keys(node).filter((k) => !k.startsWith("@")).slice(0, 60),
    image: present(node.image),
    description: present(node.description),
  };
  const descriptionText = textOf(node.description, 4000);
  if (descriptionText) item.descriptionWords = countWords(descriptionText);
  const name = textOf(node.name, 200);
  if (name) item.name = name;
  if (typeof node.url === "string" && node.url.trim()) item.url = sanitizeText(node.url, 300);

  // offers (object, array, AggregateOffer with nested offers, or variants of a ProductGroup)
  const variants = asList(resolve(node.hasVariant)).map(resolve).filter(isObj);
  const offerSources: unknown[] = asList(node.offers);
  if (!offerSources.length) for (const v of variants) offerSources.push(...asList(v.offers));
  const offers: NonNullable<JsonLdItem["offers"]> = [];
  for (const raw of offerSources) {
    const o = resolve(raw);
    if (!isObj(o)) continue;
    const nested = asList(o.offers).map(resolve).filter(isObj);
    const list = nested.length ? nested : [o];
    for (const one of list) {
      if (offers.length < 10) offers.push(projectOffer(one, node, resolve));
    }
  }
  if (offers.length) item.offers = offers;

  const rating = resolve(node.aggregateRating);
  if (isObj(rating)) {
    const ratingValue = textOf(rating.ratingValue);
    const reviewCount = textOf(rating.reviewCount) ?? textOf(rating.ratingCount);
    if (ratingValue !== undefined || reviewCount !== undefined) {
      item.aggregateRating = {};
      if (ratingValue !== undefined) item.aggregateRating.ratingValue = ratingValue;
      if (reviewCount !== undefined) item.aggregateRating.reviewCount = reviewCount;
    }
  }

  const sameAs = asList(node.sameAs)
    .filter((s): s is string => typeof s === "string" && /^https?:\/\//i.test(s.trim()))
    .map((s) => sanitizeText(s, 300))
    .slice(0, 20);
  if (sameAs.length) item.sameAs = sameAs;

  const address = resolve(node.address);
  if (isObj(address)) {
    const a: NonNullable<JsonLdItem["address"]> = {};
    const street = textOf(address.streetAddress);
    const locality = textOf(address.addressLocality);
    const region = textOf(address.addressRegion);
    const postalCode = textOf(address.postalCode);
    const country = textOf(address.addressCountry);
    if (street) a.street = street;
    if (locality) a.locality = locality;
    if (region) a.region = region;
    if (postalCode) a.postalCode = postalCode;
    if (country) a.country = country;
    if (Object.keys(a).length) item.address = a;
  }

  const contactPoints = asList(resolve(node.contactPoint)).map(resolve).filter(isObj);
  const telephone = textOf(node.telephone, 60) ?? contactPoints.map((c) => textOf(c.telephone, 60)).find(Boolean);
  if (telephone) item.telephone = telephone;
  if (present(node.openingHours) || present(node.openingHoursSpecification)) item.openingHours = true;
  if (present(node.geo) || (present(node.latitude) && present(node.longitude))) item.geo = true;

  if (typeSet.has("faqpage")) {
    const entities = asList(resolve(node.mainEntity)).map(resolve).filter(isObj);
    item.faq = entities.filter((q) => asList(q["@type"]).some((t) => typeof t === "string" && /question/i.test(t)) || present(q.acceptedAnswer)).length;
  }

  const brand = textOf(resolve(node.brand), 120);
  if (brand) item.brand = brand;
  if (isProduct) {
    const offerObjs = offerSources.map(resolve).filter(isObj);
    const pool = [node, ...variants, ...offerObjs];
    item.sku = pool.some((o) => present(o.sku));
    item.gtin = pool.some((o) => hasAnyKey(o, GTIN_KEYS));
  }
  return item;
}

type JsonLdResult = { blocks: number; parseErrors: number; items: JsonLdItem[]; strings: string[] };

function readJsonLd($: cheerio.CheerioAPI): JsonLdResult {
  const result: JsonLdResult = { blocks: 0, parseErrors: 0, items: [], strings: [] };
  const budget = { left: 40_000 };
  const parsedBlocks: unknown[] = [];
  $('script[type*="ld+json" i]').each((_, el) => {
    result.blocks += 1;
    const raw = $(el).text();
    try {
      const parsed: unknown = JSON.parse(cleanJsonLdText(raw));
      parsedBlocks.push(parsed);
      collectStrings(parsed, result.strings, budget, 0);
    } catch {
      result.parseErrors += 1;
    }
  });
  const nodes: Record<string, unknown>[] = [];
  for (const p of parsedBlocks) collectJsonLdNodes(p, nodes, 0);
  const byId = new Map<string, Record<string, unknown>>();
  for (const n of nodes) {
    const id = n["@id"];
    if (typeof id === "string" && !byId.has(id)) byId.set(id, n);
  }
  const resolve: Resolver = (v) => {
    if (isObj(v)) {
      const keys = Object.keys(v);
      if (keys.length === 1 && keys[0] === "@id" && typeof v["@id"] === "string") return byId.get(v["@id"] as string) ?? v;
    }
    return v;
  };
  for (const n of nodes) {
    if (result.items.length >= MAX_JSONLD_ITEMS) break;
    const item = projectNode(n, resolve);
    if (item) result.items.push(item);
  }
  return result;
}

function formatAddress(a: NonNullable<JsonLdItem["address"]>): string {
  const line2 = [a.region, a.postalCode].filter(Boolean).join(" ");
  return [a.street, a.locality, line2, a.country].filter(Boolean).join(", ");
}

/** Opening hours from the raw JSON-LD, formatted as short text. */
function jsonLdHours(blocksText: string[]): string | undefined {
  for (const raw of blocksText) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(cleanJsonLdText(raw));
    } catch {
      continue;
    }
    const nodes: Record<string, unknown>[] = [];
    collectJsonLdNodes(parsed, nodes, 0);
    for (const n of nodes) {
      const oh = n.openingHours;
      if (typeof oh === "string" && oh.trim()) return sanitizeText(oh, 300);
      if (Array.isArray(oh) && oh.length) return sanitizeText(oh.filter((x): x is string => typeof x === "string").join("; "), 300) || undefined;
      const spec = asList(n.openingHoursSpecification).filter(isObj);
      if (spec.length) {
        const text = spec
          .map((s) => {
            const days = asList(s.dayOfWeek)
              .map((d) => (typeof d === "string" ? stripSchemaPrefix(d) : ""))
              .filter(Boolean)
              .join(",");
            return `${days} ${textOf(s.opens) ?? ""}-${textOf(s.closes) ?? ""}`.trim();
          })
          .join("; ");
        if (text) return sanitizeText(text, 300);
      }
    }
  }
  return undefined;
}

/* --------------------------------- patterns --------------------------------- */

const CUR = "(?:US\\$|CA\\$|C\\$|A\\$|AU\\$|NZ\\$|HK\\$|S\\$|R\\$|Rs\\.?|[$\u{A3}\u{20AC}\u{A5}\u{20B9}\u{20A9}\u{20BD}\u{20BA}\u{20AA}\u{20AB}\u{20A6}\u{20B1}\u{E3F}]|(?:USD|CAD|AUD|NZD|GBP|EUR|CHF|JPY|INR|MXN|SEK|NOK|DKK|PLN|BRL|ZAR|AED|SGD|HKD))";
const NUM = "\\d{1,3}(?:[,.]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?";
const PRICE_RE = new RegExp(`${CUR}\\s?(?:${NUM})(?!\\d)|(?<![\\d.,])(?:${NUM})\\s?(?:\u{20AC}|\u{A3}|z\u{142}|USD|EUR|GBP|CAD|AUD)(?![A-Za-z])`, "gu");

const GENERIC_ANCHOR_RE =
  /^(?:click here|click this|click|here|right here|read more|read on|learn more|more|more info|more information|details|view more|see more|find out more|continue|continue reading|this link|link|go|start|know more)$/i;

const ATC_TEXT_RE = /\b(?:add\s+to\s+(?:your\s+|my\s+)?(?:cart|bag|basket|trolley)|buy\s+(?:it\s+)?now)\b/i;
const ATC_ATTR_RE = /add[-_ ]?to[-_ ]?(?:cart|bag|basket)|addtocart|add_to_cart/i;
const ATC_SELECTORS = [
  'form[action*="/cart/add"]',
  'button[name="add" i]',
  "[data-add-to-cart]",
  '[data-action="add-to-cart"]',
  ".add_to_cart_button",
  ".single_add_to_cart_button",
  'button[name="add-to-cart"]',
  '[data-button-type="add-cart"]',
  "#form-action-addToCart",
  'form[action*="/cart.php"]',
  '[data-hook="add-to-cart"]',
  '[data-hook="add-to-cart-button"]',
  ".sqs-add-to-cart-button",
].join(",");

const VARIANT_NAME_RE = /(?:^|[^a-z])(?:size|colou?r|option|variant|style|material|swatch|length|width|flavou?r|scent)s?(?:[^a-z]|$)/i;

const REVIEW_WIDGETS: Array<{ canonical: string; host: RegExp; marker: RegExp; loaded: RegExp }> = [
  { canonical: "judge.me", host: /(?:^|\.)judge\.me$/i, marker: /jdgm-|judge\.me/i, loaded: /jdgm|judge\.?me/i },
  { canonical: "yotpo.com", host: /(?:^|\.)yotpo\.com$/i, marker: /yotpo/i, loaded: /yotpo/i },
  { canonical: "stamped.io", host: /(?:^|\.)stamped\.io$/i, marker: /stamped-/i, loaded: /stamped(?:\.io|-|\/)/i },
  { canonical: "loox.io", host: /(?:^|\.)loox\.io$/i, marker: /loox-|loox\.io/i, loaded: /loox(?:\.io|-|\.js|\/)/i },
  { canonical: "okendo.io", host: /(?:^|\.)okendo\.io$/i, marker: /data-oke-|okendo/i, loaded: /okendo/i },
  { canonical: "trustpilot.com", host: /(?:^|\.)trustpilot\.com$/i, marker: /trustpilot/i, loaded: /trustpilot/i },
  { canonical: "reviews.io", host: /(?:^|\.)reviews\.co\.uk$|(?:^|\.)reviews\.io$/i, marker: /reviews\.io|reviewsio/i, loaded: /reviews\.io|reviewsio/i },
  { canonical: "bazaarvoice.com", host: /(?:^|\.)bazaarvoice\.com$|(?:^|\.)bvapi\.com$/i, marker: /bazaarvoice|data-bv-/i, loaded: /bazaarvoice|bvapi/i },
  { canonical: "feefo.com", host: /(?:^|\.)feefo\.com$/i, marker: /feefo/i, loaded: /feefo/i },
];

const PAYMENT_STRONG: Array<[string, RegExp]> = [
  ["shop pay", /shop[\s_-]?pay/],
  ["apple pay", /apple[\s_-]?pay/],
  ["google pay", /google[\s_-]?pay|gpay|g-pay/],
  ["paypal", /paypal/],
  ["mastercard", /master[\s_-]?card/],
  ["amex", /amex|american[\s_-]?express/],
  ["klarna", /klarna/],
  ["afterpay", /afterpay|clearpay/],
  ["venmo", /venmo/],
];
/** Ambiguous words: only accepted when a whole attribute value (or file name) is the brand. */
const PAYMENT_EXACT: Array<[string, RegExp]> = [
  ["visa", /^visa(?: card)?$/],
  ["discover", /^discover(?: card| network)?$/],
  ["affirm", /^affirm$/],
];
/** A whole attribute value equal to the brand, a class like icon-visa or pi-visa, or a file like visa.svg. */
function exactBrand(value: string, brand: string, whole: RegExp): boolean {
  if (whole.test(value)) return true;
  if (new RegExp(`(?:^|[\\s_-])(?:icon|pi|payment)[-_]${brand}(?:[\\s_.-]|$)`).test(value)) return true;
  return new RegExp(`^(?:[\\w-]*[-_])?${brand}(?:[-_][\\w-]*)?\\.(?:svg|png|webp|jpe?g|gif)$`).test(value);
}
const PAYMENT_TEXT_RE = /\b(?:klarna|afterpay|clearpay|sezzle|shop\s?pay|apple\s?pay|google\s?pay|paypal|venmo)\b/i;
const PAYMENT_ORDER = ["shop pay", "apple pay", "google pay", "paypal", "visa", "mastercard", "amex", "discover", "klarna", "afterpay", "affirm", "venmo"];

const BOOKING_HOST_RE =
  /(?:^|\.)(?:calendly\.com|acuityscheduling\.com|as\.me|mindbodyonline\.com|vagaro\.com|opentable\.(?:com|ca|co\.uk)|resy\.com|exploretock\.com|tock\.com|booksy\.com|fresha\.com|setmore\.com|simplybook\.(?:me|it)|schedulicity\.com|genbook\.com|zocdoc\.com|tidycal\.com|appointlet\.com|youcanbook\.me|bookeo\.com|cal\.com|getsquire\.com|glossgenius\.com|janeapp\.com|zenoti\.com|mangomint\.com|joinblvd\.com|sevenrooms\.com)$/i;
const SQUARE_BOOKING_HOST_RE = /(?:^|\.)(?:squareup\.com|square\.site)$/i;

const FORM_EMBED_HOST_RE = /(?:^|\.)(?:typeform\.com|jotform\.com|hsforms\.(?:com|net)|formstack\.com|wufoo\.com|cognitoforms\.com|123formbuilder\.com|formspree\.io|airtable\.com|tally\.so|forms\.gle)$/i;
const MAP_IFRAME_RE = /google\.[a-z.]+\/maps|maps\.google\.|openstreetmap\.org|mapbox\.com|maps\.apple\.com|bing\.com\/maps|goo\.gl\/maps|google\.com\/maps\/embed/i;

const HOURS_TEXT_RE =
  /\b(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?(?:\s*(?:-|to|through|thru|\u{2013}|\u{2014})\s*(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?)?\s*:?\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)?\s*(?:-|to|\u{2013}|\u{2014})\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)\b[^.]{0,100}|\bhours?\s*:?\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)\s*(?:-|to|\u{2013}|\u{2014})\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)\b[^.]{0,60}/iu;

const SOCIAL_RULES: Array<{ key: keyof PageSignals["social"]; domains: string[]; ok: (u: URL) => boolean }> = [
  { key: "facebook", domains: ["facebook.com", "fb.com"], ok: (u) => !/^\/(?:sharer|share|plugins|dialog|tr|login)/i.test(u.pathname) && u.pathname.length > 1 },
  { key: "instagram", domains: ["instagram.com"], ok: (u) => u.pathname.length > 1 },
  { key: "tiktok", domains: ["tiktok.com"], ok: (u) => u.pathname.length > 1 },
  { key: "youtube", domains: ["youtube.com", "youtu.be"], ok: (u) => /^\/(?:@|channel\/|c\/|user\/)/i.test(u.pathname) },
  { key: "x", domains: ["twitter.com", "x.com"], ok: (u) => u.pathname.length > 1 && !/^\/(?:intent|share|home|i\/)/i.test(u.pathname) },
  { key: "pinterest", domains: ["pinterest.com"], ok: (u) => u.pathname.length > 1 && !/^\/pin\/create/i.test(u.pathname) },
  { key: "linkedin", domains: ["linkedin.com"], ok: (u) => /^\/(?:company|in|school)\//i.test(u.pathname) },
  { key: "yelp", domains: ["yelp.com"], ok: (u) => /^\/biz\//i.test(u.pathname) },
];

/* ------------------------------- main function ------------------------------- */

type AnchorInfo = { el: Element; raw: string; abs: string | null; text: string; name: string; rel: string };

/** Input beyond this is ignored; the fetcher already caps bodies far below it. */
const MAX_HTML_CHARS = 6_000_000;

/**
 * Real pages nest well under 200 levels. Deeper markup is hostile or broken, and
 * both the HTML parser and DOM queries are quadratic in depth, so a 1.5MB page of
 * nested divs could stall the crawler for minutes. Input is cut where nesting
 * passes this depth; everything before that point is still analysed.
 */
const MAX_NEST_DEPTH = 400;
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const IMPLIED_END_TAGS = new Set(["li", "p", "td", "th", "tr", "dt", "dd", "option", "optgroup", "tbody", "thead", "tfoot", "colgroup", "rt", "rp"]);
const RAW_TEXT_TAGS = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript"]);
const FOREIGN_ROOTS = new Set(["svg", "math"]);
const NEST_TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)[^<>]*>|<!--/g;

/** Linear scan that estimates element depth and returns the input cut before the tag that exceeds MAX_NEST_DEPTH. */
export function capNesting(src: string, maxDepth: number = MAX_NEST_DEPTH): string {
  const re = new RegExp(NEST_TAG_RE.source, "g");
  let depth = 0;
  let foreignBase = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    if (m[0] === "<!--") {
      const end = src.indexOf("-->", m.index + 4);
      if (end < 0) return src;
      re.lastIndex = end + 3;
      continue;
    }
    const name = m[2].toLowerCase();
    if (m[1]) {
      if (VOID_TAGS.has(name) || IMPLIED_END_TAGS.has(name)) continue;
      if (depth > 0) depth -= 1;
      if (depth <= foreignBase) foreignBase = -1;
      continue;
    }
    if (VOID_TAGS.has(name) || IMPLIED_END_TAGS.has(name)) continue;
    if (foreignBase >= 0 && m[0].endsWith("/>")) continue;
    if (RAW_TEXT_TAGS.has(name)) {
      const close = new RegExp(`</${name}`, "gi");
      close.lastIndex = re.lastIndex;
      const found = close.exec(src);
      if (!found) return src;
      re.lastIndex = found.index;
      continue;
    }
    if (foreignBase < 0 && FOREIGN_ROOTS.has(name)) foreignBase = depth;
    depth += 1;
    if (depth > maxDepth) return src.slice(0, m.index);
  }
  return src;
}

/** What we can still say about a page whose HTML could not be processed at all: nothing beyond the response itself. */
function responseOnlySignals(src: string, ctx: ExtractContext): PageSignals {
  const finalUrl = ctx.finalUrl || ctx.url;
  const classified = classifyPageType({ url: finalUrl, jsonLdTypes: [], hasAddToCart: false, productGridItems: 0 });
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(ctx.headers ?? {})) headers[k.toLowerCase()] = String(v);
  const tech: PageSignals["tech"] = {
    scriptCount: 0,
    renderBlockingScripts: 0,
    stylesheetCount: 0,
    inlineStyleBytes: 0,
    thirdPartyHosts: [],
    iframeHosts: [],
    preloadedFonts: 0,
    responseHeaders: {},
  };
  if (typeof ctx.ttfbMs === "number" && Number.isFinite(ctx.ttfbMs)) tech.ttfbMs = ctx.ttfbMs;
  return {
    url: ctx.url,
    finalUrl,
    status: ctx.status,
    pageType: classified.type,
    pageTypeBasis: classified.basis,
    htmlBytes: Buffer.byteLength(src, "utf8"),
    fetchedAt: ctx.fetchedAt,
    redirected: ctx.redirected,
    titleLength: 0,
    metaDescriptionLength: 0,
    canonicalIsSelf: null,
    noindex: /(?:^|[,\s:])(?:noindex|none)(?=$|[,\s])/i.test(headers["x-robots-tag"] ?? ""),
    hreflang: [],
    hasViewportMeta: false,
    og: {},
    favicon: false,
    h1s: [],
    h2s: [],
    h3Count: 0,
    h3s: [],
    accordionQuestions: [],
    headingOrderSkips: 0,
    wordCount: 0,
    textSample: "",
    contentSignature: sha256(`empty:${finalUrl}`),
    images: { total: 0, missingAlt: 0, emptyAlt: 0, lazy: 0, withDimensions: 0, modernFormat: 0, aboveFoldLazy: 0, sampleSrcs: [] },
    links: { internalCount: 0, externalCount: 0, nofollowCount: 0, genericAnchorCount: 0, emptyAnchorCount: 0, internal: [], external: [], navLinkCount: 0, footerLinkCount: 0 },
    structuredData: { blocks: 0, parseErrors: 0, items: [], microdata: false, rdfa: false },
    commerce: {
      addToCartControls: 0,
      priceVisible: false,
      visiblePrices: [],
      variantSelectors: 0,
      sizeGuideLink: false,
      shippingMention: false,
      returnsMention: false,
      reviewWidgetHosts: [],
      wishlist: false,
      productGridItems: 0,
      paginationLinks: 0,
      filterControls: 0,
      stockIndicators: false,
      paymentBadges: [],
      guestCheckoutHint: null,
    },
    contact: { tel: [], email: [], mapEmbed: false, contactFormPresent: false, bookingLinks: [] },
    social: {},
    forms: { count: 0, emailCapture: false, search: false, login: false, fieldCounts: [] },
    tech,
    injection: { suspicious: false, patterns: [] },
  };
}

/** Never throws: on any internal failure it returns the response-only signals. */
export function extractPage(html: string, ctx: ExtractContext): PageSignals {
  const src = typeof html === "string" ? (html.length > MAX_HTML_CHARS ? html.slice(0, MAX_HTML_CHARS) : html) : "";
  try {
    return extractFromHtml(src, ctx);
  } catch {
    return responseOnlySignals(src, ctx);
  }
}

function extractFromHtml(src: string, ctx: ExtractContext): PageSignals {
  let $: cheerio.CheerioAPI;
  try {
    $ = cheerio.load(capNesting(src));
  } catch {
    $ = cheerio.load("");
  }

  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(ctx.headers ?? {})) headers[k.toLowerCase()] = String(v);
  const finalUrl = ctx.finalUrl || ctx.url;
  const siteReg = registrableDomain(ctx.siteHost || parseHttpUrl(finalUrl)?.hostname || "");
  const absUrl = (href: string | undefined): string | null => {
    if (!href) return null;
    const u = parseHttpUrl(href, finalUrl);
    if (!u) return null;
    u.hash = "";
    return u.toString();
  };
  const metaContent = (selector: string): string | undefined => {
    const v = clean($(selector).first().attr("content"));
    return v ? sanitizeText(v, 600) : undefined;
  };

  /* ---- head ---- */
  const titleClean = sanitizeText($("head > title").first().text() || $("title").first().text(), 1000);
  const title = titleClean || undefined;
  const metaDescription = metaContent('meta[name="description" i]');
  const canonicalAbs = absUrl($('link[rel~="canonical" i]').first().attr("href"));
  const canonicalKey = canonicalAbs ? normalizeCrawlUrl(canonicalAbs) : null;
  const selfKey = normalizeCrawlUrl(finalUrl);
  const canonicalIsSelf = canonicalAbs ? !!canonicalKey && !!selfKey && canonicalKey === selfKey : null;
  const robotsMeta = metaContent('meta[name="robots" i]') ?? metaContent('meta[name="googlebot" i]');
  const xRobotsTag = headers["x-robots-tag"] ? sanitizeText(headers["x-robots-tag"], 300) : undefined;
  const noindexRe = /(?:^|[,\s:])(?:noindex|none)(?=$|[,\s])/i;
  const noindex = noindexRe.test(robotsMeta ?? "") || noindexRe.test(xRobotsTag ?? "");
  const lang = clean($("html").first().attr("lang")) || undefined;
  const hreflang = uniq(
    $('link[rel~="alternate" i][hreflang]')
      .toArray()
      .map((el) => clean($(el).attr("hreflang")).slice(0, 20))
      .filter(Boolean),
  ).slice(0, 50);
  const ogMeta = (prop: string) => metaContent(`meta[property="og:${prop}" i], meta[name="og:${prop}" i]`);
  const og: PageSignals["og"] = {};
  const ogTitle = ogMeta("title");
  const ogDescription = ogMeta("description");
  const ogImage = ogMeta("image");
  const ogType = ogMeta("type");
  const ogUrl = ogMeta("url");
  if (ogTitle) og.title = ogTitle;
  if (ogDescription) og.description = ogDescription;
  if (ogImage) og.image = ogImage;
  if (ogType) og.type = ogType;
  if (ogUrl) og.url = ogUrl;
  const twitterCard = metaContent('meta[name="twitter:card" i], meta[property="twitter:card" i]');
  const favicon = $('link[rel~="icon" i], link[rel="shortcut icon" i], link[rel~="apple-touch-icon" i]').length > 0;

  /* ---- visible text ---- */
  const root = $.root().get(0) as unknown as DNode | undefined;
  const walked = root ? walkDom([root]) : { main: "", full: "", hidden: "", comments: "" };
  const mainClean = sanitizeText(walked.main, 1_500_000);
  const fullClean = sanitizeText(walked.full, 1_500_000);
  const wordCount = countWords(mainClean);
  const textSample = sanitizeText(mainClean.length >= 20 ? mainClean : fullClean, 1200);
  const normalisedMain = mainClean.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
  // Near-empty pages get a per-URL token so unrelated empty pages are never flagged as duplicates.
  const contentSignature = wordCount < 3 ? sha256(`empty:${finalUrl}`) : sha256(normalisedMain);

  /* ---- headings ---- */
  const headingEls = $("h1, h2, h3, h4, h5, h6")
    .toArray()
    .filter((el) => !hiddenDeep(el));
  const headingText = (el: Element) => sanitizeText($(el).text(), 200);
  const h1s = headingEls.filter((el) => el.name === "h1").map(headingText).filter(Boolean).slice(0, 10);
  const h2s = headingEls.filter((el) => el.name === "h2").map(headingText).filter(Boolean).slice(0, 30);
  const h3Count = headingEls.filter((el) => el.name === "h3").length;
  const h3s = headingEls.filter((el) => el.name === "h3").map(headingText).filter(Boolean).slice(0, 60);
  // An FAQ is usually an accordion: each question is the label on a button that opens its answer. Only labels that
  // read as questions are kept, so "Description" and "Shipping" triggers are not mistaken for questions.
  const accordionQuestions = [
    ...new Set(
      $('button[aria-expanded], [role="button"][aria-expanded], summary, dt')
        .toArray()
        .filter((el) => !hiddenDeep(el))
        .map((el) => sanitizeText($(el).text(), 200))
        .filter((t) => t.endsWith("?") && t.split(/\s+/).length >= 3),
    ),
  ].slice(0, 30);
  let headingOrderSkips = 0;
  let prevLevel = 0;
  for (const el of headingEls) {
    const level = Number(el.name.slice(1));
    // The first heading never counts as a skip; later ones skip when they jump more than one level down.
    if (prevLevel > 0 && level - prevLevel > 1) headingOrderSkips += 1;
    prevLevel = level;
  }

  /* ---- images ---- */
  const MODERN_RE = /\.(?:webp|avif)(?:[?#\s,]|$)|[?&](?:fm|format)=(?:webp|avif)\b/i;
  const LAZY_CLASS_RE = /\b(?:lazy|lazyload|lazyloaded|lazyloading|b-lazy|lozad)\b/i;
  const imgEls = $("img").toArray();
  const images: PageSignals["images"] = { total: imgEls.length, missingAlt: 0, emptyAlt: 0, lazy: 0, withDimensions: 0, modernFormat: 0, aboveFoldLazy: 0, sampleSrcs: [] };
  const isLazy = (el: Element): boolean => {
    const a = el.attribs;
    return a.loading?.toLowerCase() === "lazy" || a["data-src"] !== undefined || a["data-lazy-src"] !== undefined || a["data-original"] !== undefined || a["data-srcset"] !== undefined || LAZY_CLASS_RE.test(a.class ?? "");
  };
  // The first screen's images are approximated by the first two content images in page order. A logo, an icon, a
  // data URI or an image in the header, navigation or footer is page furniture, not the picture a visitor came to
  // see, and is not counted (stores routinely lazy load a tiny close icon).
  const FURNITURE_RE = /logo|icon|sprite|avatar|badge|flag|close|arrow|chevron|spinner|placeholder|pixel|\.svg(?:[?#\s,]|$)/i;
  const isContentImage = (el: Element): boolean => {
    const a = el.attribs;
    const src = a.src || a["data-src"] || (a.srcset ? a.srcset.split(",")[0].trim().split(/\s+/)[0] : "");
    if (!src || /^data:/i.test(src)) return false;
    if (FURNITURE_RE.test(`${src} ${a.class ?? ""} ${a.alt ?? ""} ${a.id ?? ""}`)) return false;
    const w = /^\d+/.test(a.width ?? "") ? Number(a.width) : null;
    const h = /^\d+/.test(a.height ?? "") ? Number(a.height) : null;
    if ((w !== null && w <= 64) || (h !== null && h <= 64)) return false;
    return $(el).closest("header, nav, footer, [role=banner], [role=navigation], [role=contentinfo]").length === 0;
  };
  let contentImagesSeen = 0;
  imgEls.forEach((el) => {
    const a = el.attribs;
    if (a.alt === undefined) {
      if (/^(?:presentation|none)$/i.test(a.role ?? "")) images.emptyAlt += 1;
      else images.missingAlt += 1;
    } else if (!a.alt.trim()) images.emptyAlt += 1;
    const lazy = isLazy(el);
    if (lazy) images.lazy += 1;
    if (isContentImage(el) && contentImagesSeen++ < 2 && lazy) images.aboveFoldLazy += 1;
    if (/^\d+/.test(a.width ?? "") && /^\d+/.test(a.height ?? "")) images.withDimensions += 1;
    const pictureSources = $(el)
      .closest("picture")
      .find("source")
      .toArray()
      .map((s) => `${s.attribs.type ?? ""} ${s.attribs.srcset ?? ""}`)
      .join(" ");
    if (MODERN_RE.test(`${a.src ?? ""} ${a.srcset ?? ""} ${a["data-src"] ?? ""}`) || /image\/(?:webp|avif)/i.test(pictureSources) || MODERN_RE.test(pictureSources)) images.modernFormat += 1;
    if (images.sampleSrcs.length < 5) {
      const raw = a.src || a["data-src"] || (a.srcset ? a.srcset.split(",")[0].trim().split(/\s+/)[0] : "");
      const abs = raw && !/^data:/i.test(raw) ? absUrl(raw) : null;
      if (abs) images.sampleSrcs.push(sanitizeText(abs, 300));
    }
  });

  /* ---- anchors, links ---- */
  const anchors: AnchorInfo[] = $("a[href]")
    .toArray()
    .map((el) => {
      const raw = clean(el.attribs.href);
      const text = clean($(el).text());
      const label = clean(el.attribs["aria-label"]) || clean(el.attribs.title);
      const imgAlt = clean($(el).find("img[alt]").first().attr("alt"));
      const svgTitle = clean($(el).find("svg title").first().text());
      return { el, raw, abs: raw.startsWith("#") ? null : absUrl(raw), text, name: text || label || imgAlt || svgTitle, rel: clean(el.attribs.rel) };
    });
  const hasNavElement = $("nav, [role=navigation]").length > 0;
  const linkStats: PageSignals["links"] = { internalCount: 0, externalCount: 0, nofollowCount: 0, genericAnchorCount: 0, emptyAnchorCount: 0, internal: [], external: [], navLinkCount: 0, footerLinkCount: 0 };
  const seenInternal = new Map<string, number>();
  const seenExternal = new Set<string>();
  const selfNoHash = (normalizeCrawlUrl(finalUrl) ?? "").split("#")[0];
  for (const a of anchors) {
    if (!a.name) linkStats.emptyAnchorCount += 1;
    if (GENERIC_ANCHOR_RE.test((a.text || clean(a.el.attribs["aria-label"])).replace(/[^\p{L}\p{N}\s]+$/gu, "").trim())) linkStats.genericAnchorCount += 1;
    if (/\bnofollow\b/i.test(a.rel)) linkStats.nofollowCount += 1;
    const inNav = $(a.el).closest(hasNavElement ? "nav, [role=navigation]" : "header").length > 0;
    if (inNav) linkStats.navLinkCount += 1;
    if ($(a.el).closest("footer, [role=contentinfo]").length > 0) linkStats.footerLinkCount += 1;
    if (!a.abs) continue;
    const u = parseHttpUrl(a.abs);
    if (!u) continue;
    if (a.raw.includes("#") && normalizeCrawlUrl(a.abs) === selfNoHash) continue; // in-page anchor
    const text = sanitizeText(a.name, 100);
    if (registrableDomain(u.hostname) === siteReg) {
      linkStats.internalCount += 1;
      const key = normalizeCrawlUrl(a.abs) ?? a.abs;
      const at = seenInternal.get(key);
      if (at === undefined) {
        const keyLink = linkStats.internal.length < INTERNAL_CAP + KEY_LINK_EXTRA && ($(a.el).closest("footer, [role=contentinfo]").length > 0 || KEY_LINK_RE.test(`${u.pathname} ${text}`));
        if (linkStats.internal.length < INTERNAL_CAP || keyLink) {
          seenInternal.set(key, linkStats.internal.length);
          linkStats.internal.push({ href: sanitizeText(a.abs, 400), text });
        }
      } else if (!linkStats.internal[at].text && text) linkStats.internal[at].text = text;
    } else {
      linkStats.externalCount += 1;
      if (!seenExternal.has(a.abs) && linkStats.external.length < EXTERNAL_CAP) {
        seenExternal.add(a.abs);
        const entry: PageSignals["links"]["external"][number] = { href: sanitizeText(a.abs, 400), text };
        if (a.rel) entry.rel = sanitizeText(a.rel, 60);
        linkStats.external.push(entry);
      }
    }
  }

  /* ---- structured data ---- */
  const ld = readJsonLd($);
  const microdata = $("[itemscope], [itemtype]").length > 0;
  const OG_PREFIX_RE = /^(?:og|article|fb|product|music|video|book|profile|twitter|place|business|al):/i;
  const rdfa =
    $("[typeof], [vocab]").length > 0 ||
    $("[property]")
      .toArray()
      .some((el) => el.name !== "meta" || !OG_PREFIX_RE.test(el.attribs.property ?? ""));
  const jsonLdTypes = uniq(ld.items.flatMap((i) => i.type));

  /* ---- commerce ---- */
  const atcSet = new Set<unknown>($(ATC_SELECTORS).toArray());
  $("button, a, input[type=submit], input[type=button], [role=button], form")
    .toArray()
    .forEach((el) => {
      if (atcSet.has(el)) return;
      const a = el.attribs;
      if (a.disabled !== undefined && /sold\s*out|unavailable/i.test($(el).text())) return;
      const attrText = `${a.class ?? ""} ${a.id ?? ""} ${a.name ?? ""} ${a["data-action"] ?? ""} ${a["data-testid"] ?? ""}`;
      const shown = clean($(el).text() || a.value || a["aria-label"]);
      if ((ATC_ATTR_RE.test(attrText) && el.name !== "form") || (shown.length > 0 && shown.length <= 60 && ATC_TEXT_RE.test(shown))) atcSet.add(el);
    });
  const hasMatchedDescendant = new Set<unknown>();
  for (const el of atcSet) {
    let p = (el as DNode).parent;
    let guard = 0;
    while (p && guard++ < 100) {
      if (atcSet.has(p)) hasMatchedDescendant.add(p);
      p = p.parent;
    }
  }
  const addToCartControls = atcSet.size - hasMatchedDescendant.size;

  const priceSource = mainClean || fullClean;
  const visiblePrices = uniq((priceSource.match(PRICE_RE) ?? []).map((p) => clean(p))).slice(0, 10);

  const variantGroups = new Set<string>();
  let variantSelectors = 0;
  $("select")
    .toArray()
    .forEach((el) => {
      const a = el.attribs;
      if (VARIANT_NAME_RE.test(`${a.name ?? ""} ${a.id ?? ""} ${a["aria-label"] ?? ""} ${a.class ?? ""} ${a["data-option"] ?? ""} ${a["data-index"] ?? ""}`)) variantSelectors += 1;
    });
  $("input[type=radio]")
    .toArray()
    .forEach((el) => {
      const a = el.attribs;
      const name = a.name ?? "";
      if (!name || variantGroups.has(name)) return;
      if (VARIANT_NAME_RE.test(`${name} ${a.class ?? ""} ${a["data-option-name"] ?? ""}`) || $(el).closest('fieldset[class*="variant" i], fieldset[class*="option" i], variant-radios, [class*="swatch" i]').length > 0) {
        variantGroups.add(name);
        variantSelectors += 1;
      }
    });

  // Stores whose option inputs carry opaque names, or no name at all, never match the name test above. A group of
  // radio buttons, or a choice list, in the purchase area is an option picker whatever it is called, so those are
  // counted too. The purchase area is the neighbourhood of the add-to-cart control: on a hosted storefront the
  // button can sit outside the form that holds the options. A quantity or country list is not a size or colour.
  const NOT_AN_OPTION_RE = /qty|quantity|country|region|currency|language|locale|shipping|state|province/i;
  const PURCHASE_AREA_LEVELS = 4;
  const purchaseArea = new Set<unknown>();
  for (const control of atcSet) {
    let up = (control as DNode).parent;
    for (let level = 0; up && level < PURCHASE_AREA_LEVELS; level++) {
      if (up.name === "body" || up.name === "html") break;
      purchaseArea.add(up);
      up = up.parent;
    }
  }
  const inPurchaseArea = (el: unknown): boolean => {
    let p = (el as DNode).parent;
    let guard = 0;
    while (p && guard++ < 100) {
      if (purchaseArea.has(p) || atcSet.has(p)) return true;
      p = p.parent;
    }
    return false;
  };
  // A form with its own submit button that is not the cart button (a poll, a newsletter, a search) is a different
  // action; the option form of a hosted storefront has no submit button of its own.
  const notAPurchaseForm = (el: Element): boolean => {
    const form = $(el).closest("form");
    if (form.length === 0) return false;
    if (form.find("input[type=password], input[type=search], textarea").length > 0) return true;
    return form
      .find('button:not([type="button"]):not([type="reset"]), input[type=submit]')
      .toArray()
      .some((b) => !atcSet.has(b) && !$(b).find("*").toArray().some((d) => atcSet.has(d)));
  };

  // Radios are grouped by name when they have one, and otherwise by the element that holds their labels.
  const radioGroups = new Map<unknown, { count: number; name: string; first: Element }>();
  $("input[type=radio]")
    .toArray()
    .forEach((el) => {
      const name = el.attribs.name ?? "";
      const parent = (el as DNode).parent;
      const holder = parent && parent.name === "label" ? parent.parent : parent;
      const key = name ? `name:${name}` : holder;
      if (!key) return;
      const g = radioGroups.get(key);
      if (g) g.count += 1;
      else radioGroups.set(key, { count: 1, name, first: el });
    });
  for (const [key, g] of radioGroups) {
    const named = typeof key === "string";
    if (g.count < 2 || (named && variantGroups.has(g.name)) || NOT_AN_OPTION_RE.test(g.name)) continue;
    if (!inPurchaseArea(g.first) || notAPurchaseForm(g.first)) continue;
    if (named) variantGroups.add(g.name);
    variantSelectors += 1;
  }
  $("select")
    .toArray()
    .forEach((el) => {
      const a = el.attribs;
      const id = `${a.name ?? ""}|${a.id ?? ""}`;
      if (variantGroups.has(id) || NOT_AN_OPTION_RE.test(id) || $(el).find("option").length < 2) return;
      // A select the name test above already counted is not counted twice.
      if (VARIANT_NAME_RE.test(`${a.name ?? ""} ${a.id ?? ""} ${a["aria-label"] ?? ""} ${a.class ?? ""} ${a["data-option"] ?? ""} ${a["data-index"] ?? ""}`)) return;
      if (!inPurchaseArea(el) || notAPurchaseForm(el)) return;
      variantGroups.add(id);
      variantSelectors += 1;
    });

  const interactive = $("a, button, summary, [role=button], label").toArray();
  const SIZE_GUIDE_RE = /size[\s-]*(?:guide|chart|&\s*fit|and\s+fit|finder|help)|fit[\s-]*guide|sizing[\s-]*(?:guide|chart)/i;
  const sizeGuideLink = interactive.some((el) => SIZE_GUIDE_RE.test(clean($(el).text())) || SIZE_GUIDE_RE.test(el.attribs.href ?? "") || SIZE_GUIDE_RE.test(el.attribs["aria-label"] ?? ""));

  const hrefBlob = anchors.map((a) => a.raw.toLowerCase());
  const linkTexts = anchors.map((a) => a.name);
  const shippingMention = /\b(?:shipping|free\s+delivery|delivery\s+(?:time|cost|info|options|policy)|ships\s+(?:free|within|in)|dispatch)\b/i.test(fullClean) || linkTexts.some((t) => /\b(?:shipping|delivery)\b/i.test(t)) || hrefBlob.some((h) => /shipping|delivery/.test(h));
  const returnsMention =
    /\b(?:returns?\s+(?:policy|and\s+exchanges?|&\s*exchanges?|&\s*refunds?|and\s+refunds?|within|accepted|window)|free\s+returns?|easy\s+returns?|\d+[\s-]day\s+returns?|refunds?|exchanges?|money[\s-]back)\b/i.test(fullClean) ||
    linkTexts.some((t) => /\b(?:returns?|refunds?|exchanges?)\b/i.test(t)) ||
    hrefBlob.some((h) => /return|refund|exchange/.test(h));

  const reviewHosts = new Set<string>();
  const rawAttrUrls: string[] = [];
  $("script[src], link[href], iframe[src], img[src]").each((_, el) => {
    rawAttrUrls.push(el.attribs.src ?? el.attribs.href ?? "");
  });
  for (const u of rawAttrUrls) {
    const parsed = u ? parseHttpUrl(u, finalUrl) : null;
    if (parsed && REVIEW_WIDGETS.some((w) => w.host.test(parsed.hostname))) reviewHosts.add(parsed.hostname.toLowerCase());
  }
  // A widget served through a general CDN names itself in the script's file name (.../okendo.js); that is still a loaded script.
  const loadedScriptUrls = $("script[src], iframe[src]")
    .toArray()
    .map((el) => el.attribs.src ?? "");
  for (const w of REVIEW_WIDGETS) {
    if (![...reviewHosts].some((h) => w.host.test(h)) && loadedScriptUrls.some((u) => w.loaded.test(u))) reviewHosts.add(w.canonical);
  }
  const inlineScripts = $("script:not([src])")
    .toArray()
    .map((el) => $(el).text())
    .join("\n")
    .slice(0, 400_000);
  const attrMarkers = [$("[data-oke-widget]").length ? "data-oke-" : "", $("[data-bv-show]").length ? "data-bv-" : ""].join(" ");
  const markupBlob = `${$("[class]").toArray().slice(0, 4000).map((el) => el.attribs.class).join(" ")} ${attrMarkers}`;
  // Inline script text counts only where it addresses the provider (a URL on its host); a variable called "okendo" or
  // "yotpo" that is null on this page is not an installed widget. Page markup (their class names and data attributes) counts.
  const inlineUrlHosts = [...inlineScripts.matchAll(/(?:https?:)?\/\/([a-z0-9][a-z0-9.-]*\.[a-z]{2,})(?=[/"'`\s?#)]|$)/gi)].map((m) => m[1].toLowerCase());
  for (const w of REVIEW_WIDGETS) {
    if ([...reviewHosts].some((h) => w.host.test(h))) continue;
    if (inlineUrlHosts.some((h) => w.host.test(h)) || w.marker.test(markupBlob)) reviewHosts.add(w.canonical);
  }

  const WISHLIST_RE = /wish[\s_-]?list|add[\s_-]to[\s_-]favou?rites?|save[\s_-]for[\s_-]later|swym|growave/i;
  const wishlist = interactive.some((el) => WISHLIST_RE.test(`${el.attribs.class ?? ""} ${el.attribs.id ?? ""} ${el.attribs.href ?? ""} ${el.attribs["aria-label"] ?? ""} ${el.attribs.title ?? ""} ${$(el).text()}`.slice(0, 400))) || $('[class*="wishlist" i], [id*="wishlist" i], [data-wishlist]').length > 0;

  const GRID_SELECTORS = [
    ".product-card",
    ".product-grid-item",
    ".grid-product",
    ".product-item",
    ".product-tile",
    ".collection-product",
    ".productgrid--item",
    ".product-list-item",
    "li.product",
    ".products .product",
    ".product-grid .product",
    '[data-hook="product-list-grid-item"]',
    '[data-hook="product-item-root"]',
    ".grid__item .card-wrapper",
    "[data-product-id]",
    ".grid-item.product",
  ];
  let productGridItems = 0;
  for (const sel of GRID_SELECTORS) productGridItems = Math.max(productGridItems, $(sel).length);
  if (productGridItems === 0) {
    const productLinks = new Set<string>();
    for (const a of anchors) {
      if (!a.abs || $(a.el).closest("nav, header, footer, [role=navigation]").length > 0) continue;
      const m = /\/(?:products?|product-page)\/([^/?#]+)/i.exec(parseHttpUrl(a.abs)?.pathname ?? "");
      if (m) productLinks.add(m[1].toLowerCase());
    }
    if (productLinks.size >= 2) productGridItems = productLinks.size;
  }

  const paginationEls = new Set<unknown>($('a[rel~="next"], a[rel~="prev"], .pagination a, [class*="pagination" i] a, nav[aria-label*="pagination" i] a, a[href*="?page="], a[href*="&page="], a[href*="/page/"]').toArray());
  const paginationLinks = paginationEls.size;

  const filterContainerSel = '[class*="filter" i], [class*="facet" i], [id*="filter" i], [id*="facet" i], [data-filter], [aria-label*="filter" i]';
  const filterControls = new Set<unknown>();
  $(filterContainerSel)
    .find("input[type=checkbox], input[type=radio], input[type=range], input[type=number], select")
    .each((_, el) => {
      // Sorting is not filtering.
      if (!/sort|order/i.test(el.attribs.name ?? "")) filterControls.add(el);
    });
  $('a[href*="filter."], a[href*="filter_"], a[href*="?filter="], a[href*="&filter="]').each((_, el) => {
    filterControls.add(el);
  });
  // A "Sort & Filter" or "Filters" button that opens a tray or drawer: the options are only in the page once it is open.
  // Sorting alone does not count, and a long sentence is not a button label.
  const FILTER_LABEL_RE = /\b(?:sort\s*(?:&|and|\/|\+)\s*filter|filters?|refine(?:\s+results)?|narrow\s+by)\b/i;
  $("button, summary, [role=button]").each((_, el) => {
    if ($(el).closest("header, footer").length) return;
    // The visible words, without an icon's <title> and <desc> text, which are not a label.
    const visible = $(el).clone().find("svg, script, style").remove().end().text();
    const label = `${visible} ${el.attribs["aria-label"] ?? ""}`.replace(/\s+/g, " ").trim();
    if (label.length > 0 && label.length <= 40 && FILTER_LABEL_RE.test(label)) filterControls.add(el);
  });

  const stockIndicators =
    /\b(?:in\s+stock|out\s+of\s+stock|sold\s+out|only\s+\d+\s+left|\d+\s+left\s+in\s+stock|low\s+stock|back\s+in\s+stock|pre-?order|notify\s+me\s+when|limited\s+stock)\b/i.test(fullClean) ||
    $('[class*="stock" i], [class*="inventory" i], [data-stock]').length > 0;

  // What the product description says, from the description itself. The whole page's word count is mostly menus, footers and
  // questions, so it says little about it. Nothing found is "not measured", not zero.
  const DESCRIPTION_SELECTORS = [
    '[itemprop="description"]',
    ".product-description",
    ".product__description",
    ".product-single__description",
    "#product-description",
    '[class*="product-desc" i]',
    '[class*="product__desc" i]',
    "[data-product-description]",
    ".woocommerce-product-details__short-description",
    "#tab-description",
    ".pdp-description",
  ].join(",");
  const DESCRIPTION_LABEL_RE = /^(?:product\s+)?(?:description|details|overview|about(?:\s+this\s+(?:item|product))?)$/i;
  const descriptionCounts: number[] = [];
  $(DESCRIPTION_SELECTORS)
    .slice(0, 8)
    .each((_, el) => {
      descriptionCounts.push(countWords($(el).text().replace(/\s+/g, " ").trim()));
    });
  $("button, summary, [role=tab], h2, h3, h4")
    .slice(0, 400)
    .each((_, el) => {
      const label = $(el).text().replace(/\s+/g, " ").trim();
      if (!label || label.length > 40 || !DESCRIPTION_LABEL_RE.test(label)) return;
      const controls = el.attribs["aria-controls"];
      let body = "";
      if (controls) body = $(`[id="${controls.replace(/["\\]/g, "")}"]`).text();
      else if (el.tagName === "summary") body = $(el).parent().text().replace($(el).text(), "");
      else body = $(el).next().text();
      descriptionCounts.push(countWords(body.replace(/\s+/g, " ").trim()));
    });
  for (const item of ld.items) if (item.type.some((t) => /^(?:product|productgroup|individualproduct)$/i.test(t)) && item.descriptionWords) descriptionCounts.push(item.descriptionWords);
  const foundDescriptions = descriptionCounts.filter((n) => n > 0);
  const descriptionWords = foundDescriptions.length ? Math.max(...foundDescriptions) : undefined;

  const paymentFound = new Set<string>();
  const payAttrs: string[] = [];
  $("img, svg, [class*='payment' i], [class*='pay-icon' i], [class*='card-icon' i]")
    .toArray()
    .slice(0, 3000)
    .forEach((el) => {
      const a = el.attribs;
      const values = [a.alt, a.title, a["aria-label"], a["aria-labelledby"], a.class, a.id, el.name === "svg" ? $(el).find("title").first().text() : "", el.name === "img" ? (a.src ?? "").split(/[?#]/)[0].split("/").pop() : ""]
        .map((v) => (v ?? "").toLowerCase().trim())
        .filter(Boolean);
      payAttrs.push(values.join(" "));
      for (const v of values) for (const [brand, re] of PAYMENT_EXACT) if (exactBrand(v, brand, re)) paymentFound.add(brand);
    });
  const payBlob = payAttrs.join(" | ");
  for (const [brand, re] of PAYMENT_STRONG) if (re.test(payBlob)) paymentFound.add(brand);
  for (const m of fullClean.match(new RegExp(PAYMENT_TEXT_RE.source, "gi")) ?? []) {
    const t = m.toLowerCase().replace(/\s+/g, " ");
    if (/shop\s?pay/.test(t)) paymentFound.add("shop pay");
    else if (/apple\s?pay/.test(t)) paymentFound.add("apple pay");
    else if (/google\s?pay/.test(t)) paymentFound.add("google pay");
    else if (/paypal/.test(t)) paymentFound.add("paypal");
    else if (/klarna/.test(t)) paymentFound.add("klarna");
    else if (/afterpay|clearpay/.test(t)) paymentFound.add("afterpay");
    else if (/venmo/.test(t)) paymentFound.add("venmo");
  }
  const paymentBadges = PAYMENT_ORDER.filter((b) => paymentFound.has(b));

  const guestCheckoutHint = /guest\s+checkout|checkout\s+as\s+(?:a\s+)?guest|continue\s+as\s+(?:a\s+)?guest/i.test(fullClean) ? true : null;

  /* ---- contact ---- */
  const tel = uniq(
    anchors
      .filter((a) => /^tel:/i.test(a.raw))
      .map((a) => {
        let v = a.raw.replace(/^tel:/i, "");
        try {
          v = decodeURIComponent(v);
        } catch {
          /* keep raw */
        }
        return sanitizeText(v, 40);
      })
      .filter(Boolean),
  ).slice(0, 5);
  const email = uniq(
    anchors
      .filter((a) => /^mailto:/i.test(a.raw))
      .map((a) => sanitizeText(a.raw.replace(/^mailto:/i, "").split("?")[0], 120).toLowerCase())
      .filter((e) => /^[^@\s]+@[^@\s]+$/.test(e)),
  ).slice(0, 5);

  const ldAddress = ld.items.find((i) => i.address)?.address;
  const rawLdBlocks = $('script[type*="ld+json" i]')
    .toArray()
    .map((el) => $(el).text());
  let addressText: string | undefined = ldAddress ? sanitizeText(formatAddress(ldAddress), 200) : undefined;
  if (!addressText) {
    for (const block of rawLdBlocks) {
      try {
        const nodes: Record<string, unknown>[] = [];
        collectJsonLdNodes(JSON.parse(cleanJsonLdText(block)), nodes, 0);
        const str = nodes.map((n) => n.address).find((a): a is string => typeof a === "string" && a.trim().length > 0);
        if (str) {
          addressText = sanitizeText(str, 200);
          break;
        }
      } catch {
        /* already counted as a parse error */
      }
    }
  }
  if (!addressText) addressText = sanitizeText($("address").first().text(), 200) || sanitizeText($('[itemprop="address"]').first().text(), 200) || undefined;

  let hoursText: string | undefined = jsonLdHours(rawLdBlocks);
  if (!hoursText) {
    const itemprop = $('[itemprop="openingHours"]').first();
    hoursText = sanitizeText(itemprop.attr("content") ?? itemprop.attr("datetime") ?? itemprop.text(), 300) || undefined;
  }
  if (!hoursText) {
    const m = HOURS_TEXT_RE.exec(fullClean);
    if (m) hoursText = sanitizeText(m[0], 300) || undefined;
  }

  const iframeSrcs = $("iframe")
    .toArray()
    .map((el) => el.attribs.src || el.attribs["data-src"] || "")
    .filter((s) => s && !/^(?:about:|javascript:)/i.test(s));
  const iframeUrls = iframeSrcs.map((s) => parseHttpUrl(s, finalUrl)).filter((u): u is URL => !!u);
  const mapEmbed = iframeSrcs.some((s) => MAP_IFRAME_RE.test(s)) || $('img[src*="maps.googleapis.com/maps/api/staticmap"], gmp-map').length > 0;

  let contactFormPresent = iframeUrls.some((u) => FORM_EMBED_HOST_RE.test(u.hostname));

  const bookingLinks: string[] = [];
  const addBooking = (u: string | null) => {
    if (u && !bookingLinks.includes(u) && bookingLinks.length < 10) bookingLinks.push(sanitizeText(u, 300));
  };
  for (const a of anchors) {
    if (!a.abs) continue;
    const u = parseHttpUrl(a.abs);
    if (!u) continue;
    if (BOOKING_HOST_RE.test(u.hostname) || (SQUARE_BOOKING_HOST_RE.test(u.hostname) && /appointments/i.test(u.pathname))) addBooking(a.abs);
    else if (registrableDomain(u.hostname) === siteReg && predictPageTypeFromUrl(a.abs) === "booking") addBooking(a.abs);
  }
  for (const u of iframeUrls) if (BOOKING_HOST_RE.test(u.hostname) || (SQUARE_BOOKING_HOST_RE.test(u.hostname) && /appointments/i.test(u.pathname))) addBooking(u.toString());

  /* ---- social ---- */
  const social: PageSignals["social"] = {};
  for (const a of anchors) {
    if (!a.abs) continue;
    const u = parseHttpUrl(a.abs);
    if (!u) continue;
    const reg = registrableDomain(u.hostname);
    for (const rule of SOCIAL_RULES) {
      if (social[rule.key] || !rule.domains.includes(reg) || !rule.ok(u)) continue;
      social[rule.key] = sanitizeText(a.abs, 300);
    }
  }

  /* ---- forms ---- */
  const forms: PageSignals["forms"] = { count: 0, emailCapture: false, search: false, login: false, fieldCounts: [] };
  const formEls = $("form").toArray();
  forms.count = formEls.length;
  for (const f of formEls) {
    const a = f.attribs;
    const fields = $(f).find("input, select, textarea").toArray().filter((el) => !(el.name === "input" && /^(?:hidden|submit|button|image|reset)$/i.test(el.attribs.type ?? "")));
    const hint = `${a.class ?? ""} ${a.id ?? ""} ${a.action ?? ""} ${a.name ?? ""}`;
    const hasPassword = $(f).find("input[type=password]").length > 0;
    const isLogin = hasPassword || /login|signin|sign-in|wp-login|customer_login/i.test(a.action ?? "");
    const searchNamed = fields.some((el) => /^(?:q|s|search|query|keyword|keywords|term)$/i.test(el.attribs.name ?? ""));
    const isSearch = a.role === "search" || $(f).find("input[type=search]").length > 0 || /\/search\b|[?&]s=/i.test(a.action ?? "") || (searchNamed && fields.length <= 2);
    const hasTextarea = $(f).find("textarea").length > 0;
    const hasEmailField = fields.some((el) => el.attribs.type === "email" || /e-?mail/i.test(`${el.attribs.name ?? ""} ${el.attribs.id ?? ""} ${el.attribs.placeholder ?? ""} ${el.attribs["aria-label"] ?? ""}`));
    const newsletterHint = /newsletter|subscribe|signup|sign-up|mailchimp|klaviyo|mc4wp|mc-embedded|footer-signup/i.test(hint);
    if (isLogin) forms.login = true;
    if (isSearch) forms.search = true;
    if (!isLogin && !isSearch && !hasTextarea && hasEmailField && (fields.length <= 3 || newsletterHint)) forms.emailCapture = true;
    // A form that adds an item to the cart, or lets the buyer pick among options, is a product form. Its field count
    // (every size and colour is an input) says nothing about how long a contact form is.
    const holdsOptions = $(f).find("input[type=radio]").length >= 2 || $(f).find("select").toArray().some((sel) => $(sel).find("option").length >= 2 && !NOT_AN_OPTION_RE.test(`${sel.attribs.name ?? ""} ${sel.attribs.id ?? ""}`));
    const isProductForm =
      atcSet.has(f) ||
      $(f).find("button, input[type=submit], input[type=button], a, [role=button]").toArray().some((el) => atcSet.has(el)) ||
      $(f).find("input[type=radio]").length >= 2 ||
      /\/(?:add_to_cart|cart\/add)\b/i.test(a.action ?? "") ||
      // Options picked next to the add-to-cart control are a product form even when the button sits outside it.
      (holdsOptions && inPurchaseArea(f) && !notAPurchaseForm(f));
    if (isProductForm) forms.productFormCount = (forms.productFormCount ?? 0) + 1;
    else if (forms.fieldCounts.length < 20) forms.fieldCounts.push(fields.length);
    const isComment = /commentform|wp-comments-post/i.test(hint);
    // Match at the start of a word of the class, id or action, so "jsConfigForm" is not read as Gravity Forms ("gform").
    const contactHint = /(?:^|[^a-z0-9])(?:contact|enquir|inquir|wpcf7|wpforms|gform|ninja-forms|cf7)/i.test(hint.replace(/([a-z0-9])([A-Z])/g, "$1-$2"));
    if (!isLogin && !isSearch && !isComment && !isProductForm && ((hasTextarea && (hasEmailField || fields.length >= 3)) || (contactHint && fields.length >= 2))) contactFormPresent = true;
  }
  if (!contactFormPresent && $(".wpcf7, .wpforms-container, .gform_wrapper, .contact-form, #ContactForm").length > 0) contactFormPresent = true;
  // Search is often an icon that opens a drawer, or a link to the site's search page, with no form in the page as fetched.
  if (!forms.search) {
    const searchLabel = (el: Element) => (el.attribs["aria-label"] ?? el.attribs.title ?? $(el).clone().find("svg, script, style").remove().end().text()).replace(/\s+/g, " ").trim();
    const searchLandmark = $('[role="search"], predictive-search, search-form').length > 0;
    const searchControl = $("button, summary, a, [role=button]").toArray().some((el) => {
      const label = searchLabel(el);
      return label.length > 0 && label.length <= 24 && /^search\b/i.test(label);
    });
    const searchPageLink = anchors.some((a) => !!a.abs && /^\/search\/?$/i.test(parseHttpUrl(a.abs)?.pathname ?? ""));
    if (searchLandmark || searchControl || searchPageLink) forms.search = true;
  }

  /* ---- tech ---- */
  const platform = detectPlatform(src, headers);
  const NON_EXEC_SCRIPT_RE = /^(?:application\/(?:ld\+)?json|text\/(?:template|x-template|html)|speculationrules|importmap)/i;
  const scriptEls = $("script")
    .toArray()
    .filter((el) => !NON_EXEC_SCRIPT_RE.test((el.attribs.type ?? "").trim()));
  const renderBlockingScripts = $("head script[src]")
    .toArray()
    .filter((el) => !NON_EXEC_SCRIPT_RE.test((el.attribs.type ?? "").trim()) && el.attribs.async === undefined && el.attribs.defer === undefined && (el.attribs.type ?? "").toLowerCase() !== "module" && el.attribs.nomodule === undefined).length;
  const stylesheetCount = $('link[rel~="stylesheet" i]').length;
  let inlineStyleBytes = 0;
  $("style").each((_, el) => {
    inlineStyleBytes += Buffer.byteLength($(el).text(), "utf8");
  });
  $("[style]").each((_, el) => {
    inlineStyleBytes += Buffer.byteLength(el.attribs.style ?? "", "utf8");
  });
  const hostOfRef = (ref: string | undefined): string | null => {
    if (!ref) return null;
    const u = parseHttpUrl(ref, finalUrl);
    return u ? u.hostname.toLowerCase() : null;
  };
  const thirdParty = new Set<string>();
  const considerRef = (ref: string | undefined) => {
    const h = hostOfRef(ref);
    if (h && registrableDomain(h) !== siteReg) thirdParty.add(h);
  };
  $("script[src]").each((_, el) => considerRef(el.attribs.src));
  $("link[href]").each((_, el) => {
    if (/(?:stylesheet|preload|modulepreload|prefetch)/i.test(el.attribs.rel ?? "")) considerRef(el.attribs.href);
  });
  $("img[src], img[data-src], iframe[src], iframe[data-src], source[src], video[src], audio[src]").each((_, el) => considerRef(el.attribs.src || el.attribs["data-src"]));
  const iframeHosts = uniq(iframeUrls.map((u) => u.hostname.toLowerCase())).sort().slice(0, 20);
  const preloadedFonts = $('link[rel~="preload" i][as="font" i]').length;
  const responseHeaders: PageSignals["tech"]["responseHeaders"] = {};
  if (headers["content-encoding"]) responseHeaders.contentEncoding = sanitizeText(headers["content-encoding"], 40);
  if (headers["cache-control"]) responseHeaders.cacheControl = sanitizeText(headers["cache-control"], 200);
  if (headers.server) responseHeaders.server = sanitizeText(headers.server, 100);
  const contentLength = Number.parseInt(headers["content-length"] ?? "", 10);
  if (Number.isFinite(contentLength) && contentLength >= 0) responseHeaders.contentLength = contentLength;

  const tech: PageSignals["tech"] = {
    scriptCount: scriptEls.length,
    renderBlockingScripts,
    stylesheetCount,
    inlineStyleBytes,
    thirdPartyHosts: [...thirdParty].sort().slice(0, 50),
    iframeHosts,
    preloadedFonts,
    responseHeaders,
  };
  if (platform.platform) tech.platform = platform.platform;
  if (platform.basis) tech.platformBasis = platform.basis;
  if (typeof ctx.ttfbMs === "number" && Number.isFinite(ctx.ttfbMs)) tech.ttfbMs = ctx.ttfbMs;

  /* ---- page type ---- */
  const classified = classifyPageType({
    url: finalUrl,
    jsonLdTypes,
    ogType,
    platform: platform.platform,
    hasAddToCart: addToCartControls > 0,
    productGridItems,
    h1: h1s[0],
    bodyClass: $("body").first().attr("class"),
  });

  /* ---- prompt-injection screening ---- */
  const altBlob = imgEls
    .map((el) => el.attribs.alt ?? "")
    .join("\n")
    .slice(0, 30_000);
  const attrBlob = $("[title], [aria-label]")
    .toArray()
    .slice(0, 1500)
    .map((el) => `${el.attribs.title ?? ""} ${el.attribs["aria-label"] ?? ""}`)
    .join("\n")
    .slice(0, 30_000);
  const visibleScreen = screenInjection([walked.full, titleClean, metaDescription ?? "", ogDescription ?? "", altBlob, attrBlob, ld.strings.join("\n")].join("\n"));
  const hiddenScreen = screenInjection(`${walked.hidden}\n${walked.comments}`);
  const patterns = uniq([...visibleScreen.patterns, ...hiddenScreen.patterns.map((p) => `hidden:${p}`)]);

  const contentType = headers["content-type"] ? sanitizeText(headers["content-type"], 100) : undefined;

  const signals: PageSignals = {
    url: ctx.url,
    finalUrl,
    status: ctx.status,
    pageType: classified.type,
    pageTypeBasis: classified.basis,
    htmlBytes: Buffer.byteLength(src, "utf8"),
    fetchedAt: ctx.fetchedAt,
    redirected: ctx.redirected,
    titleLength: titleClean.length,
    metaDescriptionLength: metaDescription?.length ?? 0,
    canonicalIsSelf,
    noindex,
    hreflang,
    hasViewportMeta: $('meta[name="viewport" i]').length > 0,
    og,
    favicon,
    h1s,
    h2s,
    h3Count,
    h3s,
    accordionQuestions,
    headingOrderSkips,
    wordCount,
    textSample,
    contentSignature,
    images,
    links: linkStats,
    structuredData: { blocks: ld.blocks, parseErrors: ld.parseErrors, items: ld.items, microdata, rdfa },
    commerce: {
      addToCartControls,
      priceVisible: visiblePrices.length > 0,
      visiblePrices,
      variantSelectors,
      sizeGuideLink,
      shippingMention,
      returnsMention,
      reviewWidgetHosts: [...reviewHosts].sort(),
      wishlist,
      productGridItems,
      paginationLinks,
      filterControls: filterControls.size,
      stockIndicators,
      ...(descriptionWords !== undefined ? { descriptionWords } : {}),
      paymentBadges,
      guestCheckoutHint,
    },
    contact: { tel, email, mapEmbed, contactFormPresent, bookingLinks },
    social,
    forms,
    tech,
    injection: { suspicious: patterns.length > 0, patterns },
  };
  if (contentType) signals.contentType = contentType;
  if (ctx.truncated) signals.htmlTruncated = true;
  if (title) signals.title = title;
  if (metaDescription) signals.metaDescription = metaDescription;
  if (canonicalAbs) signals.canonical = sanitizeText(canonicalAbs, 400);
  if (robotsMeta) signals.robotsMeta = robotsMeta;
  if (xRobotsTag) signals.xRobotsTag = xRobotsTag;
  if (lang) signals.lang = sanitizeText(lang, 20);
  if (twitterCard) signals.twitterCard = twitterCard;
  if (addressText) signals.contact.addressText = addressText;
  if (hoursText) signals.contact.hoursText = hoursText;
  return signals;
}
