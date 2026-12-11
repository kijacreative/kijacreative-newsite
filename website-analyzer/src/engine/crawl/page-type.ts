/**
 * Page type classification and the small URL helpers the crawl modules share.
 *
 * `predictPageTypeFromUrl` is the cheap guess used to choose pages BEFORE they
 * are fetched. `classifyPageType` is the real classifier, run on what the page
 * actually contains (structured data, commerce signals, template hints).
 */
import { getDomain } from "tldts";
import type { PageType } from "../core/evidence-kinds";

/* ------------------------------- URL helpers ------------------------------- */

/** Parse an absolute or relative http(s) URL. Returns null for anything else. */
export function parseHttpUrl(input: string, base?: string): URL | null {
  try {
    const u = base ? new URL(input.trim(), base) : new URL(input.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}

/** Lower-cased host without a leading "www." so apex and www compare equal. */
export function hostKey(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

/** True when both URLs are on the same host (www and apex count as the same). */
export function sameHost(a: string, b: string): boolean {
  const ua = parseHttpUrl(a);
  const ub = parseHttpUrl(b);
  return !!ua && !!ub && hostKey(ua.hostname) === hostKey(ub.hostname);
}

/** Registrable domain via the public suffix list (private suffixes included, so each *.myshopify.com store is its own site). */
export function registrableDomain(host: string): string {
  const h = host.toLowerCase();
  return getDomain(h, { allowPrivateDomains: true }) ?? h;
}

const TRACKING_PARAM = /^(?:utm_.*|fbclid|gclid|msclkid|dclid|mc_cid|mc_eid|_ga|_gl|igshid|yclid|variant|ref|ref_|srsltid)$/i;

/**
 * Canonical key for de-duplicating crawl URLs: no fragment, no tracking params,
 * no default port, sorted query, no trailing slash except on the root path.
 */
export function normalizeCrawlUrl(input: string, base?: string): string | null {
  const u = parseHttpUrl(input, base);
  if (!u) return null;
  u.hash = "";
  const keep: Array<[string, string]> = [];
  u.searchParams.forEach((v, k) => {
    if (!TRACKING_PARAM.test(k)) keep.push([k, v]);
  });
  keep.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const search = keep.length ? "?" + keep.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&") : "";
  let path = u.pathname || "/";
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return `${u.protocol}//${u.hostname.toLowerCase()}${u.port ? ":" + u.port : ""}${path}${search}`;
}

/* ----------------------------- URL pattern rules ----------------------------- */

export type UrlMatch = { type: PageType; pattern: string };

const LOCALE_SEG = /^[a-z]{2}(?:[-_][a-z]{2,4})?$/;

const PRODUCT_ROOTS = new Set(["products", "product", "product-page", "item", "items", "p"]);
const COLLECTION_ROOTS = new Set(["collections", "collection", "category", "categories", "product-category", "product-tag", "catalog", "catalogue", "department", "departments", "brands", "brand", "c", "shop-all"]);
const ARTICLE_ROOTS = new Set(["blogs", "blog", "news", "articles", "article", "journal", "stories", "insights", "posts", "post", "magazine", "guides", "learn", "press", "resources", "newsroom", "updates"]);

const SLUG_RULES: Array<[PageType, RegExp]> = [
  ["cart", /^cart$/],
  ["checkout", /^checkouts?$/],
  ["search", /^search$/],
  ["policy", /(?:^|-)(?:privacy|terms|refunds?|returns?|exchanges?|shipping|warranty|legal|cookies?|disclaimer|policy|policies|conditions)(?:-|$)/],
  ["contact", /^contact(?:-us|-form|-info|-page)?$|get-in-touch|reach-us|^enquir|^inquir|talk-to-us/],
  ["about", /^about(?:-us|-the-company|-me)?$|^about-|our-story|^story$|who-we-are|^meet-(?:the|our)|^team$|our-team|our-mission|^mission$|our-values|^company$|^our-company$/],
  ["faq", /(?:^|-)faqs?(?:-|$)|frequently-asked|^help(?:-cent(?:er|re))?$|^questions$/],
  ["location", /^locations?$|store-locator|^stores$|find-us|find-a-store|visit-us|^visit$|our-locations|our-stores|^showrooms?$/],
  ["service", /^services?$|what-we-do|^solutions$|treatments|^programs?$|offerings|^classes$|our-services|^specialt(?:y|ies)$/],
  ["menu", /^menus?$|^food$|^drinks?$|^dine$|^dining$|^lunch$|^dinner$|^brunch$|^catering-menu$/],
  ["booking", /^book$|^book-(?:now|online|appointment|a-|an-|your|today|consultation|demo|call|table)|^booking|^reserv|^appointments?$|^schedule(?:$|-(?:a|an|your|appointment|demo|call|consultation))|^rsvp$/],
  ["article", /^(?:blog|blogs|news|articles?|journal|stories|insights|posts?|magazine|guides?|learn|press|resources|updates|newsroom|library)$/],
];

function cleanSlug(seg: string): string {
  let s = seg.toLowerCase();
  try {
    s = decodeURIComponent(s);
  } catch {
    /* keep raw */
  }
  return s.replace(/\.(?:html?|php|aspx?)$/, "").replace(/_/g, "-");
}

function matchSlug(slug: string, prefix: string): UrlMatch | null {
  for (const [type, re] of SLUG_RULES) if (re.test(slug)) return { type, pattern: `${prefix}${slug}` };
  return null;
}

function matchSegments(segs: string[]): UrlMatch | null {
  const first = segs[0];
  const second = segs[1];
  if (PRODUCT_ROOTS.has(first)) {
    return second ? { type: "product", pattern: `/${first}/` } : { type: "collection", pattern: `/${first}` };
  }
  if (first === "shop") {
    if (second === "p" && segs[2]) return { type: "product", pattern: "/shop/p/" };
    return { type: "collection", pattern: "/shop" };
  }
  // Hosted print-on-demand storefronts list each design as /albums/<id>-<name>, a page of that design's products.
  if ((first === "albums" || first === "album") && (!second || /^\d+-/.test(second))) return { type: "collection", pattern: `/${first}` };
  if (COLLECTION_ROOTS.has(first)) {
    const productIdx = segs.indexOf("products");
    if (productIdx >= 2 && segs[productIdx + 1]) return { type: "product", pattern: `/${first}/.../products/` };
    return { type: "collection", pattern: `/${first}` };
  }
  if (ARTICLE_ROOTS.has(first)) return { type: "article", pattern: `/${first}` };
  if (/^(?:19|20)\d{2}$/.test(first) && second && /^\d{2}$/.test(second) && segs.length >= 3) return { type: "article", pattern: "/yyyy/mm/slug" };
  if (first === "policies" || first === "policy" || first === "legal") return { type: "policy", pattern: `/${first}/` };
  if (first === "pages" || first === "page") {
    if (!second) return null;
    return matchSlug(cleanSlug(second), `/${first}/`);
  }
  return matchSlug(cleanSlug(first), "/");
}

/** Match a URL against path patterns. Null when no pattern applies. Home counts as a match. */
export function matchUrlPattern(url: string): UrlMatch | null {
  const u = parseHttpUrl(url);
  if (!u) return null;
  const path = u.pathname || "/";
  const segs = path.split("/").filter(Boolean).map((s) => s.toLowerCase());
  if (segs.length === 0 || (segs.length === 1 && /^(?:index\.(?:html?|php)|home)$/.test(segs[0]))) {
    if (u.searchParams.has("s") || u.searchParams.has("q") || u.searchParams.has("search")) return { type: "search", pattern: "?search query" };
    return { type: "home", pattern: "/" };
  }
  const direct = matchSegments(segs);
  if (direct) return direct;
  if (LOCALE_SEG.test(segs[0])) {
    if (segs.length === 1) return { type: "home", pattern: `/${segs[0]}/ locale root` };
    return matchSegments(segs.slice(1));
  }
  return null;
}

/** Cheap type guess from the URL alone, used to select pages before fetching. */
export function predictPageTypeFromUrl(url: string): PageType {
  return matchUrlPattern(url)?.type ?? "other";
}

/* ------------------------------- classifier ------------------------------- */

export type PageTypeInput = {
  url: string;
  jsonLdTypes: string[];
  ogType?: string;
  platform?: string;
  hasAddToCart: boolean;
  productGridItems: number;
  h1?: string;
  bodyClass?: string;
};

const LOCAL_BUSINESS_TYPES = new Set([
  "localbusiness", "restaurant", "foodestablishment", "cafeorcoffeeshop", "bakery", "barorpub", "fastfoodrestaurant", "icecreamshop", "winery", "brewery", "distillery",
  "store", "clothingstore", "shoestore", "jewelrystore", "furniturestore", "grocerystore", "bookstore", "florist", "petstore", "hardwarestore", "electronicsstore",
  "medicalbusiness", "dentist", "physician", "medicalclinic", "hospital", "pharmacy", "optician", "veterinarycare",
  "hairsalon", "beautysalon", "nailsalon", "dayspa", "healthandbeautybusiness", "gym", "healthclub", "sportsactivitylocation",
  "autorepair", "autodealer", "autobodyshop", "automotivebusiness", "gasstation",
  "professionalservice", "legalservice", "attorney", "notary", "accountingservice", "financialservice", "insuranceagency", "realestateagent", "homeandconstructionbusiness",
  "plumber", "electrician", "roofingcontractor", "hvacbusiness", "locksmith", "movingcompany", "generalcontractor", "housepainter",
  "lodgingbusiness", "hotel", "motel", "bedandbreakfast", "childcare", "daycare", "library", "museum", "touristattraction",
]);

const BODY_CLASS_RULES: Array<[PageType, RegExp]> = [
  ["checkout", /(?:^|\s)(?:woocommerce-checkout|template-checkout|page-checkout)(?:\s|$)/],
  ["cart", /(?:^|\s)(?:woocommerce-cart|template-cart|page-cart)(?:\s|$)/],
  ["product", /(?:^|\s)(?:template-product|single-product|product-template-default|product-template|catalog-product-view|page-product)(?:\s|$)/],
  ["collection", /(?:^|\s)(?:template-collection|post-type-archive-product|tax-product_cat|woocommerce-shop|catalog-category-view|collection-template|template-list-collections)(?:\s|$)/],
  ["article", /(?:^|\s)(?:template-article|template-blog|single-post|blog-article|article-template)(?:\s|$)/],
  ["contact", /(?:^|\s)(?:page-template-contact|template-contact|page-contact)(?:\s|$)/],
  ["home", /(?:^|\s)(?:template-index|page-template-front-page)(?:\s|$)/],
];

const H1_RULES: Array<[PageType, RegExp]> = [
  ["contact", /^(?:contact(?:\s+us)?|get\s+in\s+touch)\b/i],
  ["about", /^about\b|\bour\s+story\b/i],
  ["faq", /\bfaqs?\b|frequently\s+asked/i],
  ["policy", /\b(?:privacy|refund|return|shipping|cookie)\s+policy\b|^terms\b/i],
  ["booking", /^(?:book|schedule|reserve)\b/i],
  ["menu", /^(?:our\s+)?menus?\b/i],
  ["location", /^(?:our\s+)?locations?\b|\bfind\s+a\s+store\b/i],
  ["service", /^(?:our\s+)?services\b/i],
];

export function classifyPageType(input: PageTypeInput): { type: PageType; basis: string } {
  const types = new Set(input.jsonLdTypes.map((t) => t.toLowerCase()));
  const has = (...names: string[]) => names.some((n) => types.has(n));
  const urlMatch = matchUrlPattern(input.url);
  const urlType = urlMatch?.type ?? "other";
  const platformNote = input.platform ? ` (${input.platform})` : "";
  const byUrl = (): { type: PageType; basis: string } => ({ type: urlType, basis: `url pattern ${urlMatch?.pattern ?? ""}${platformNote}`.trim() });

  // 1. Structural pages are decided by URL alone.
  if (urlType === "home" || urlType === "cart" || urlType === "checkout" || urlType === "search") return byUrl();

  // 2. Product: schema or URL, unless the page is clearly a listing.
  const isListing = input.productGridItems > 6 || has("collectionpage", "itemlist", "offercatalog", "searchresultspage");
  if (has("product", "productgroup", "individualproduct") && !(urlType === "collection" && isListing)) {
    return { type: "product", basis: input.hasAddToCart ? "json-ld Product with add-to-cart control" : "json-ld Product" };
  }
  if (urlType === "product" && !(has("collectionpage", "itemlist") || input.productGridItems > 6)) return byUrl();

  // 3. Collections.
  if (has("collectionpage", "offercatalog", "searchresultspage")) return { type: "collection", basis: "json-ld CollectionPage" };
  if (urlType === "collection") return byUrl();
  if (has("itemlist") && input.productGridItems >= 2) return { type: "collection", basis: "json-ld ItemList with product grid" };
  if (input.productGridItems >= 4) return { type: "collection", basis: `product grid of ${input.productGridItems} items` };

  // 4. Content and local pages recognised by URL.
  if (urlType !== "other") return byUrl();

  // 5. Schema types.
  if (has("faqpage")) return { type: "faq", basis: "json-ld FAQPage" };
  if (has("contactpage")) return { type: "contact", basis: "json-ld ContactPage" };
  if (has("aboutpage")) return { type: "about", basis: "json-ld AboutPage" };
  if (has("article", "blogposting", "newsarticle", "techarticle", "report")) return { type: "article", basis: "json-ld Article" };
  if (has("menu", "menusection")) return { type: "menu", basis: "json-ld Menu" };
  if (has("service")) return { type: "service", basis: "json-ld Service" };
  if ([...types].some((t) => LOCAL_BUSINESS_TYPES.has(t))) return { type: "location", basis: "json-ld LocalBusiness" };

  // 6. Open Graph type.
  const og = (input.ogType ?? "").toLowerCase();
  if (og === "article") return { type: "article", basis: "og:type article" };
  if (og === "product" || og === "og:product" || og === "product.item") return { type: "product", basis: "og:type product" };

  // 7. Template hints in the body class.
  const body = (input.bodyClass ?? "").toLowerCase();
  if (body) {
    for (const [type, re] of BODY_CLASS_RULES) if (re.test(body)) return { type, basis: `body class (${type} template)` };
    if (/(?:^|\s)home(?:\s|$)/.test(body)) return { type: "home", basis: "body class home" };
  }

  // 8. Commerce signal and heading text.
  if (input.hasAddToCart) return { type: "product", basis: "add-to-cart control" };
  const h1 = (input.h1 ?? "").trim();
  if (h1) for (const [type, re] of H1_RULES) if (re.test(h1)) return { type, basis: "h1 text" };

  return { type: "other", basis: "no url, schema, template or commerce signal matched" };
}
