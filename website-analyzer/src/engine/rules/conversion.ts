/**
 * Conversion and journey (commercial group). Commerce rules apply only when the
 * site shows commerce signals; service and local rules do not apply to a pure
 * online store. Everything here is observed, never acted on: forms are never
 * submitted, orders are never placed, and no abandonment or conversion rate is
 * estimated.
 */
import { EK, type JsonLdItem, type PageSignals } from "../core/evidence-kinds";
import { band, linear, pct, plural } from "../scoring/helpers";
import type { Applicability, RuleContext, RuleDef } from "../scoring/types";
import {
  RETURNS_LINK,
  SHIPPING_LINK,
  SIZING_TEXT,
  apparelApplicability,
  clean,
  commerceApplicability,
  confidenceOf,
  isApparel,
  isMadeToOrder,
  mean,
  pageUrls,
  parsePrice,
  productPages,
  ratio,
  scoredOutcome,
  serviceApplicability,
  notApplicable,
  unavailable,
  unique,
  type PageEv,
} from "./shared-b";

export const CONVERSION_METHODOLOGY_NOTE =
  "Signals are read from the HTML as fetched, so controls added only by JavaScript may not be seen. Journeys are observed only: forms are never submitted and orders are never placed. No abandonment or conversion rate is estimated.";

const SOURCE = "Kija heuristic";
/** Signals are parsed from initial HTML, so they never read as a full measurement. */
const COMMERCE_CAP = 0.9;

const NO_PRODUCTS = "No product pages were crawled";

const offersOf = (p: PageSignals): NonNullable<JsonLdItem["offers"]> => p.structuredData.items.flatMap((i) => i.offers ?? []);

/** Shared shape of a rule that averages a per-product-page value. */
/** Words that mark a product page as a garment, hat or pair of shoes: things sold in sizes. */
const GARMENT_RE = /\b(?:t-?shirts?|tees?|shirts?|hoodies?|hoodys?|sweatshirts?|crewnecks?|long[\s-]sleeves?|tanks?|jackets?|coats?|vests?|sweaters?|jeans|pants|shorts|dress(?:es)?|skirts?|hats?|caps?|beanies?|boots?|shoes?|sneakers?|sandals?|socks?|leggings?|joggers?|jerseys?|onesies?|bodysuits?|rompers?|bandanas?)\b|\/(?:products?)\/[^/]*-(?:t-?shirt|tee|hoodie|hat|cap|jacket|shirt)\b/i;

function productAverage(
  ctx: RuleContext,
  perPage: (p: PageSignals) => number,
  only?: (p: PageSignals) => boolean,
): { products: PageEv[]; values: number[]; score: number } | null {
  const products = productPages(ctx).filter((p) => !only || only(p.payload));
  if (!products.length) return null;
  const values = products.map((p) => perPage(p.payload));
  return { products, values, score: mean(values) ?? 0 };
}

/* ------------------------------ commerce ------------------------------ */

const addToCart: RuleDef = {
  id: "conversion.cart.add-to-cart-clarity",
  version: 1,
  category: "conversion",
  group: "commercial",
  title: "Clear add-to-cart on product pages",
  weight: 4,
  impact: "major",
  signalFamily: "conv:cart",
  methodology: `Each product page scores 1 when it has between one and three add-to-cart controls, 0.8 when it has more than three (competing buy buttons dilute the main action), and 0 when it has none. The score is the mean over crawled product pages. Applies only to sites with commerce signals. ${CONVERSION_METHODOLOGY_NOTE}`,
  source: SOURCE,
  needs: [EK.PAGE],
  applicability: commerceApplicability,
  evaluate: (ctx) => {
    const r = productAverage(ctx, (p) => (p.commerce.addToCartControls === 0 ? 0 : p.commerce.addToCartControls <= 3 ? 1 : 0.8));
    if (!r) return unavailable(NO_PRODUCTS);
    const without = r.products.filter((p) => p.payload.commerce.addToCartControls === 0);
    return scoredOutcome({
      score: r.score,
      measured: r.score,
      label: `${r.products.length - without.length} of ${plural(r.products.length, "product page")} have an add-to-cart control`,
      evidence: r.products,
      urls: pageUrls(without),
      confidence: confidenceOf(r.products, COMMERCE_CAP),
    });
  },
  recommend: () => "Give every product page one clearly labelled add-to-cart button near the price and above the fold on a phone, and remove or demote competing buy buttons.",
};

const visiblePrices = (p: PageSignals): number[] => p.commerce.visiblePrices.map(parsePrice).filter((n): n is number => n !== null);
const schemaPrices = (p: PageSignals): number[] => offersOf(p).map((o) => (o.price ? parsePrice(o.price) : null)).filter((n): n is number => n !== null);

const priceVisibility: RuleDef = {
  id: "conversion.price.visibility-consistency",
  version: 1,
  category: "conversion",
  group: "commercial",
  title: "Price visible and consistent with markup",
  weight: 3,
  impact: "major",
  signalFamily: "conv:price",
  methodology: `Share of product pages that show a price (60%), and among pages that carry both a visible price and a Product price in structured data, the share where they match (40%). With no comparable pages the score is the visibility share alone. A mismatch confuses shoppers and is the page's own inconsistency; markup validity is scored under Search visibility. ${CONVERSION_METHODOLOGY_NOTE}`,
  source: SOURCE,
  needs: [EK.PAGE],
  applicability: commerceApplicability,
  evaluate: (ctx) => {
    const products = productPages(ctx);
    if (!products.length) return unavailable(NO_PRODUCTS);
    const visible = products.filter((p) => p.payload.commerce.priceVisible);
    const comparable = products.filter((p) => schemaPrices(p.payload).length > 0 && visiblePrices(p.payload).length > 0);
    const consistent = comparable.filter((p) => schemaPrices(p.payload).some((s) => visiblePrices(p.payload).some((v) => Math.abs(v - s) < 0.01)));
    const visShare = ratio(visible.length, products.length);
    const score = comparable.length ? 0.6 * visShare + 0.4 * ratio(consistent.length, comparable.length) : visShare;
    const mismatched = comparable.filter((p) => !consistent.includes(p));
    return scoredOutcome({
      score,
      measured: score,
      label: `Price shown on ${visible.length} of ${plural(products.length, "product page")}${comparable.length ? `; matches the markup price on ${consistent.length} of ${comparable.length} pages where both exist` : ""}`,
      evidence: products,
      urls: pageUrls([...products.filter((p) => !p.payload.commerce.priceVisible), ...mismatched]),
      confidence: confidenceOf(products, COMMERCE_CAP),
    });
  },
  recommend: (o) =>
    /matches the markup/.test(o.measuredLabel)
      ? "Show the price in text on every product page near the buy button, and make the price in the page markup identical to the one shoppers see."
      : "Show the price in text on every product page, near the buy button, instead of hiding it behind a click or an image.",
};

const variantSelection: RuleDef = {
  id: "conversion.variants.selection",
  version: 2,
  category: "conversion",
  group: "commercial",
  title: "Size and colour selection on products",
  weight: 2,
  impact: "moderate",
  signalFamily: "conv:variants",
  methodology: `Share of apparel product pages with a size or colour selector. Apparel is expected to offer choices on nearly every product, so the share is the score. Only applies to apparel stores. ${CONVERSION_METHODOLOGY_NOTE}`,
  source: SOURCE,
  needs: [EK.PAGE],
  applicability: (ctx) => apparelApplicability(ctx, "Variant selection"),
  evaluate: (ctx) => {
    // Stickers, mugs and cards have nothing to choose between the way a garment has sizes, so only garment pages are judged.
    // When no product page names a garment, every product page is judged rather than none.
    const isGarment = (p: PageSignals) => GARMENT_RE.test(`${p.title ?? ""} ${p.url}`);
    const anyGarment = productPages(ctx).some((p) => isGarment(p.payload));
    const r = productAverage(ctx, (p) => (p.commerce.variantSelectors > 0 ? 1 : 0), anyGarment ? isGarment : undefined);
    if (!r) return unavailable(NO_PRODUCTS);
    const without = r.products.filter((p) => p.payload.commerce.variantSelectors === 0);
    return scoredOutcome({
      score: r.score,
      measured: r.score,
      label: `${r.products.length - without.length} of ${plural(r.products.length, anyGarment ? "garment page" : "product page")} offer a size or colour selector`,
      evidence: r.products,
      urls: pageUrls(without),
      confidence: confidenceOf(r.products, COMMERCE_CAP),
    });
  },
  recommend: () => "Add size and colour selectors on each product page, shown before the add-to-cart button, with unavailable options greyed out rather than hidden.",
};

const sizeGuide: RuleDef = {
  id: "conversion.size-guide.availability",
  version: 2,
  category: "conversion",
  group: "commercial",
  title: "Size guide available",
  weight: 1.5,
  impact: "minor",
  signalFamily: "conv:size-guide",
  methodology: `Each apparel garment page (a mug, sticker or card is not judged, since it has no sizes; when no product page names a garment every product page is judged) scores 1 with a size guide link, 0.6 with sizing information in its text, 0.4 when a size guide page exists elsewhere on the site, and 0 otherwise. The score is the mean over product pages. Only applies to apparel stores. ${CONVERSION_METHODOLOGY_NOTE}`,
  source: SOURCE,
  needs: [EK.PAGE],
  applicability: (ctx) => apparelApplicability(ctx, "A size guide"),
  evaluate: (ctx) => {
    const guideExists = ctx.bundle.pages().some((p) => /size[-_ /]?(guide|chart)/i.test(`${p.payload.url} ${p.payload.h1s.join(" ")}`));
    // Only things sold in sizes can need a size guide: a mug or a sticker is not missing one. When no product page names a
    // garment, every product page is judged rather than none.
    const isGarment = (p: PageSignals) => GARMENT_RE.test(`${p.title ?? ""} ${p.url}`);
    const anyGarment = productPages(ctx).some((p) => isGarment(p.payload));
    const r = productAverage(ctx, (p) => (p.commerce.sizeGuideLink ? 1 : SIZING_TEXT.test(p.textSample) ? 0.6 : guideExists ? 0.4 : 0), anyGarment ? isGarment : undefined);
    if (!r) return unavailable(NO_PRODUCTS);
    const linked = r.products.filter((p) => p.payload.commerce.sizeGuideLink).length;
    return scoredOutcome({
      score: r.score,
      measured: r.score,
      label: `${linked} of ${plural(r.products.length, anyGarment ? "garment page" : "product page")} link to a size guide${guideExists ? "; a size guide page exists" : ""}`,
      evidence: r.products,
      urls: pageUrls(r.products.filter((p) => !p.payload.commerce.sizeGuideLink)),
      confidence: confidenceOf(r.products, COMMERCE_CAP),
    });
  },
  recommend: () => "Add a size guide with measurements and fit notes and link it next to the size selector on every product page.",
};

type PolicyConfig = {
  id: string;
  title: string;
  family: string;
  noun: string;
  flag: (p: PageSignals) => boolean;
  offerFlag: (o: NonNullable<JsonLdItem["offers"]>[number]) => boolean | undefined;
  link: RegExp;
  advice: string;
};

function policyRule(cfg: PolicyConfig): RuleDef {
  return {
    id: cfg.id,
    version: 1,
    category: "conversion",
    group: "commercial",
    title: cfg.title,
    weight: 2.5,
    impact: "major",
    signalFamily: cfg.family,
    methodology: `Site level (50%): ${cfg.noun} information on a policy or FAQ page scores 1, on any other page 0.7, nowhere 0. Product level (50%): the share of product pages that mention ${cfg.noun} in text or markup, or link to it. With no product pages crawled, only the site level counts. This checks that a shopper can find the answer anywhere on the site; the AEO category separately checks that a product page answers it itself. ${CONVERSION_METHODOLOGY_NOTE}`,
    source: SOURCE,
    needs: [EK.PAGE],
    applicability: commerceApplicability,
    evaluate: (ctx) => {
      const pages = ctx.bundle.pages();
      if (!pages.length) return unavailable("No pages were crawled");
      const dedicated = pages.some((p) => (p.payload.pageType === "policy" || p.payload.pageType === "faq") && cfg.flag(p.payload));
      const anywhere = pages.some((p) => cfg.flag(p.payload));
      const site = dedicated ? 1 : anywhere ? 0.7 : 0;
      const products = productPages(ctx);
      const covered = (p: PageEv) =>
        cfg.flag(p.payload) || offersOf(p.payload).some((o) => !!cfg.offerFlag(o)) || p.payload.links.internal.some((l) => cfg.link.test(`${l.href} ${l.text}`));
      const productShare = products.length ? ratio(products.filter(covered).length, products.length) : null;
      const score = productShare === null ? site : 0.5 * site + 0.5 * productShare;
      return scoredOutcome({
        score,
        measured: score,
        label: `${cfg.noun[0].toUpperCase()}${cfg.noun.slice(1)} information ${dedicated ? "is on a dedicated page" : anywhere ? "appears only outside a dedicated page" : "was not found"}${productShare === null ? "" : `; ${products.filter(covered).length} of ${plural(products.length, "product page")} mention or link to it`}`,
        evidence: pages,
        urls: pageUrls(products.filter((p) => !covered(p))),
        confidence: confidenceOf(pages, COMMERCE_CAP),
      });
    },
    recommend: () => cfg.advice,
  };
}

const shippingInfo = policyRule({
  id: "conversion.shipping.info-discoverable",
  title: "Shipping information is easy to find",
  family: "conv:shipping",
  noun: "shipping",
  flag: (p) => p.commerce.shippingMention,
  offerFlag: (o) => o.hasShipping,
  link: SHIPPING_LINK,
  advice: "Publish a shipping page with costs, delivery times and destinations, and link it from every product page and the cart.",
});

const returnsInfo = policyRule({
  id: "conversion.returns.info-discoverable",
  title: "Returns information is easy to find",
  family: "conv:returns",
  noun: "returns",
  flag: (p) => p.commerce.returnsMention,
  offerFlag: (o) => o.hasReturnPolicy,
  link: RETURNS_LINK,
  advice: "Publish a returns page that states the window, condition and who pays for return shipping, and link it from every product page and the cart.",
});

const reviewProof: RuleDef = {
  id: "conversion.proof.reviews",
  version: 1,
  category: "conversion",
  group: "commercial",
  title: "Reviews and social proof on product pages",
  weight: 2.5,
  impact: "moderate",
  signalFamily: "conv:reviews",
  methodology: `Each product page scores 1 when a review widget is detected (a known review app host), 0.6 when it carries a rating in its markup only, and 0 otherwise. The score is the mean over product pages. Native review sections that load by script may not be detected. ${CONVERSION_METHODOLOGY_NOTE}`,
  source: SOURCE,
  needs: [EK.PAGE],
  applicability: commerceApplicability,
  evaluate: (ctx) => {
    const r = productAverage(ctx, (p) =>
      p.commerce.reviewWidgetHosts.length > 0 ? 1 : p.structuredData.items.some((i) => !!i.aggregateRating) ? 0.6 : 0,
    );
    if (!r) return unavailable(NO_PRODUCTS);
    const widgets = r.products.filter((p) => p.payload.commerce.reviewWidgetHosts.length > 0);
    return scoredOutcome({
      score: r.score,
      measured: r.score,
      label: `${widgets.length} of ${plural(r.products.length, "product page")} show a review widget`,
      evidence: r.products,
      urls: pageUrls(r.products.filter((p) => p.payload.commerce.reviewWidgetHosts.length === 0)),
      confidence: confidenceOf(r.products, 0.85),
    });
  },
  recommend: () => "Show real customer ratings and written reviews on each product page, near the price, and collect them after purchase.",
};

const productCompleteness: RuleDef = {
  id: "conversion.product.completeness",
  version: 2,
  category: "conversion",
  group: "commercial",
  title: "Product pages are complete",
  weight: 3,
  impact: "moderate",
  signalFamily: "conv:product-completeness",
  methodology: `Each product page is checked for: images (3 or more scores 1, 2 scores 0.7, 1 scores 0.4), description depth (the words in the product's own description, found in a description section, a Description accordion or tab, or Product markup: 150 words scores 1, linear from zero; left out for a page where no description could be found, since the whole page's word count mostly counts menus and footers), a visible price, availability information (a stock indicator or availability in markup; left out for a store whose items are made to order, which has no stock to show), and for apparel a size or colour selector. The page score is the mean of the parts that apply and the rule score is the mean over product pages. ${CONVERSION_METHODOLOGY_NOTE}`,
  source: SOURCE,
  needs: [EK.PAGE],
  applicability: commerceApplicability,
  evaluate: (ctx) => {
    const apparel = isApparel(ctx.site);
    const madeToOrder = isMadeToOrder(ctx.site);
    const r = productAverage(ctx, (p) => {
      const imgs = p.images.total;
      const parts = [
        imgs >= 3 ? 1 : imgs === 2 ? 0.7 : imgs === 1 ? 0.4 : 0,
        ...(p.commerce.descriptionWords !== undefined ? [linear(p.commerce.descriptionWords, 0, 150)] : []),
        p.commerce.priceVisible ? 1 : 0,
        ...(madeToOrder ? [] : [p.commerce.stockIndicators || offersOf(p).some((o) => !!o.availability) ? 1 : 0]),
        ...(apparel ? [p.commerce.variantSelectors > 0 ? 1 : 0] : []),
      ];
      return mean(parts) ?? 0;
    });
    if (!r) return unavailable(NO_PRODUCTS);
    const thin = r.products.filter((_, i) => r.values[i] < 0.6);
    return scoredOutcome({
      score: r.score,
      measured: r.score,
      label: `Average product page completeness is ${pct(r.score)} across ${plural(r.products.length, "product page")}; ${thin.length} below 60%`,
      evidence: r.products,
      urls: pageUrls(thin),
      confidence: confidenceOf(r.products, 0.85),
    });
  },
  recommend: () => "On the least complete product pages, add at least three photos, a description of 150 words or more, a visible price and, where items are held in stock, a clear stock status.",
};

const collectionNavigation: RuleDef = {
  id: "conversion.collection.navigation",
  version: 1,
  category: "conversion",
  group: "commercial",
  title: "Collection pages are easy to browse",
  weight: 2,
  impact: "moderate",
  signalFamily: "conv:collection-nav",
  methodology: `Each collection page scores on three parts: it lists products (30%), shoppers can narrow it (40%: filters present, or the page is small enough, under 12 products with no pagination, not to need them), and the page is manageable (30%: 48 products or fewer, or paginated). The score is the mean over collection pages. ${CONVERSION_METHODOLOGY_NOTE}`,
  source: SOURCE,
  needs: [EK.PAGE],
  applicability: commerceApplicability,
  evaluate: (ctx) => {
    const collections = ctx.bundle.pagesOfType("collection");
    if (!collections.length) return unavailable("No collection or category pages were crawled");
    const per = collections.map((c) => {
      const { productGridItems: grid, filterControls: filters, paginationLinks: pag } = c.payload.commerce;
      return 0.3 * (grid >= 1 ? 1 : 0) + 0.4 * (filters > 0 || (grid < 12 && pag === 0) ? 1 : 0) + 0.3 * (grid <= 48 || pag > 0 ? 1 : 0);
    });
    const score = mean(per) ?? 0;
    return scoredOutcome({
      score,
      measured: score,
      label: `Collection pages score ${pct(score)} on listing, filtering and manageable size across ${plural(collections.length, "page")}`,
      evidence: collections,
      urls: pageUrls(collections.filter((_, i) => per[i] < 1)),
      confidence: confidenceOf(collections, COMMERCE_CAP),
    });
  },
  recommend: () => "On large collections add filters for the attributes shoppers choose by (size, colour, price) and paginate or load in pages of 48 products or fewer.",
};

const siteSearch: RuleDef = {
  id: "conversion.search.site-search",
  version: 1,
  category: "conversion",
  group: "commercial",
  title: "Site search for larger catalogues",
  weight: 1.5,
  impact: "minor",
  signalFamily: "conv:site-search",
  methodology: `A catalogue counts as large with 50 or more product URLs in the sitemap, or a collection page with 24 or more products or pagination. For large catalogues the score is 1 when a search form or search page is found and 0 when not. Small catalogues are not scored, and when catalogue size cannot be estimated the rule is unavailable. ${CONVERSION_METHODOLOGY_NOTE}`,
  source: SOURCE,
  needs: [EK.PAGE, EK.SITEMAPS],
  applicability: commerceApplicability,
  evaluate: (ctx) => {
    const sitemapProducts = ctx.bundle.payload(EK.SITEMAPS)?.urlsByType.product;
    const collections = ctx.bundle.pagesOfType("collection");
    const bigCollection = collections.some((c) => c.payload.commerce.productGridItems >= 24 || c.payload.commerce.paginationLinks > 0);
    const large = (sitemapProducts ?? 0) >= 50 || bigCollection;
    if (!large) {
      if (sitemapProducts === undefined && !collections.length) return unavailable("Catalogue size could not be estimated, so the need for site search is unknown");
      return notApplicable("The catalogue looks small, and site search matters most for stores with many products");
    }
    const pages = ctx.bundle.pages();
    const withSearch = pages.filter((p) => p.payload.forms.search || p.payload.pageType === "search");
    return scoredOutcome({
      score: withSearch.length ? 1 : 0,
      measured: withSearch.length > 0,
      label: withSearch.length ? `Site search found on ${plural(withSearch.length, "page")} of a large catalogue` : "No site search found on a large catalogue",
      evidence: pages,
      urls: [],
      confidence: confidenceOf(pages, COMMERCE_CAP),
    });
  },
  recommend: () => "Add a search box to the header of every page, with suggestions that include product names and categories.",
};

const checkoutTrust: RuleDef = {
  id: "conversion.checkout.trust",
  version: 2,
  category: "conversion",
  group: "commercial",
  title: "Payment and checkout reassurance",
  weight: 2,
  impact: "moderate",
  signalFamily: "conv:checkout-trust",
  methodology: `Payment badges seen on any crawled page (60%: 2 or more distinct badges scores 1, one scores 0.6, none 0) and, when known, whether guest checkout is offered (40%). The guest checkout hint is left out when unknown. Without any cart, checkout or product page crawled the rule is unavailable. The checkout is only observed, never completed. ${CONVERSION_METHODOLOGY_NOTE}`,
  source: SOURCE,
  needs: [EK.PAGE],
  applicability: commerceApplicability,
  evaluate: (ctx) => {
    const pages = ctx.bundle.pages();
    const relevant = pages.filter((p) => ["cart", "checkout", "product"].includes(p.payload.pageType));
    if (!relevant.length) return unavailable("No cart, checkout or product pages were crawled, so payment reassurance cannot be judged");
    const badges = unique(pages.flatMap((p) => p.payload.commerce.paymentBadges.map((b) => b.toLowerCase())));
    const hints = pages.map((p) => p.payload.commerce.guestCheckoutHint).filter((h): h is boolean => h !== null);
    const badgePart = badges.length >= 2 ? 1 : badges.length === 1 ? 0.6 : 0;
    const guestPart = hints.length ? (hints.some(Boolean) ? 1 : 0) : null;
    const score = guestPart === null ? badgePart : 0.6 * badgePart + 0.4 * guestPart;
    const sawCheckout = pages.some((p) => p.payload.pageType === "cart" || p.payload.pageType === "checkout");
    // No badge on the product pages is not evidence about a checkout nobody looked at (often a platform-hosted page).
    if (!sawCheckout && badges.length === 0) return unavailable("No payment badges were visible on the pages read, and the cart and checkout were not examined, so payment reassurance cannot be judged");
    return scoredOutcome({
      score,
      measured: score,
      label: `${plural(badges.length, "payment badge")} seen; guest checkout ${guestPart === null ? "unknown" : guestPart ? "offered" : "not offered"}`,
      evidence: pages,
      urls: [],
      confidence: confidenceOf(pages, COMMERCE_CAP) * (sawCheckout ? 1 : 0.75),
    });
  },
  recommend: (o) =>
    /guest checkout unknown/.test(o.measuredLabel)
      ? "Show the accepted payment methods near the add-to-cart button and in the cart."
      : "Show the accepted payment methods near the add-to-cart button and in the cart, and offer guest checkout so that an account is not required to buy.",
};

const mobilePurchase: RuleDef = {
  id: "conversion.mobile.purchase-path",
  version: 1,
  category: "conversion",
  group: "commercial",
  title: "Mobile purchase path",
  weight: 3,
  impact: "major",
  signalFamily: "conv:mobile-purchase",
  methodology: `Share of product pages that declare a mobile viewport and also have an add-to-cart control, which is the minimum for buying on a phone. Mobile journey observations, when available, are shown in the label but scored only under journey friction so they are not counted twice. ${CONVERSION_METHODOLOGY_NOTE}`,
  source: SOURCE,
  needs: [EK.PAGE, EK.JOURNEY],
  applicability: commerceApplicability,
  evaluate: (ctx) => {
    const products = productPages(ctx);
    if (!products.length) return unavailable(NO_PRODUCTS);
    const ready = products.filter((p) => p.payload.hasViewportMeta && p.payload.commerce.addToCartControls > 0);
    const mobileJourneys = ctx.bundle.all(EK.JOURNEY).filter((j) => j.payload.device === "mobile");
    return scoredOutcome({
      score: ratio(ready.length, products.length),
      measured: ratio(ready.length, products.length),
      label: `${ready.length} of ${plural(products.length, "product page")} have a mobile viewport and an add-to-cart control${mobileJourneys.length ? `; ${plural(mobileJourneys.length, "mobile journey")} observed (scored separately)` : ""}`,
      evidence: [...products, ...mobileJourneys],
      urls: pageUrls(products.filter((p) => !ready.includes(p))),
      confidence: confidenceOf(products, COMMERCE_CAP),
    });
  },
  recommend: () => "Make sure every product page has a mobile viewport tag and an add-to-cart button that is reachable without zooming or horizontal scrolling on a phone.",
};

/* ------------------------------ journeys ------------------------------ */

const journeyFriction: RuleDef = {
  id: "conversion.journey.friction",
  version: 1,
  category: "conversion",
  group: "commercial",
  title: "Friction observed in customer journeys",
  weight: 3,
  impact: "major",
  signalFamily: "conv:journey",
  methodology: `Each observed scenario scores from its friction count: none scores 1 and 6 or more scores 0, linear between, multiplied by the share of steps that could be reached. The score is the mean over scenarios. Journeys are device-specific and are observed only: forms are never submitted, orders are never placed and accounts are never created. Friction counts are observations, and no abandonment or conversion rate is inferred from them. When no journey was analysed the rule is unavailable.`,
  source: SOURCE,
  needs: [EK.JOURNEY],
  evaluate: (ctx) => {
    const journeys = ctx.bundle.all(EK.JOURNEY);
    if (!journeys.length) return unavailable("No journey analysis has been run for this site");
    const per = journeys.map((j) => {
      const steps = j.payload.steps;
      const stepFriction = steps.reduce((n, s) => n + s.friction.length, 0);
      const friction = Number.isFinite(j.payload.frictionCount) ? j.payload.frictionCount : stepFriction;
      const known = steps.filter((s) => s.reached !== null);
      const reachShare = known.length ? ratio(known.filter((s) => s.reached === true).length, known.length) : 1;
      return { j, friction, score: linear(friction, 6, 0) * reachShare };
    });
    const score = mean(per.map((p) => p.score)) ?? 0;
    const total = per.reduce((n, p) => n + p.friction, 0);
    const worst = [...per].sort((a, b) => b.friction - a.friction)[0];
    const conditions = unique(journeys.map((j) => `journey|${j.payload.device}|${clean(j.payload.scenario, 60)}`)).sort().join(";");
    return scoredOutcome({
      score,
      measured: total,
      label: `${plural(journeys.length, "journey")} observed with ${plural(total, "friction point")} in total; most friction: ${clean(worst.j.payload.scenario, 60)} on ${worst.j.payload.device} (${worst.friction})`,
      evidence: journeys,
      urls: unique(journeys.flatMap((j) => j.payload.steps.map((s) => s.url).filter((u): u is string => !!u))),
      confidence: confidenceOf(journeys, 0.85),
      conditions,
    });
  },
  recommend: () => "Fix the friction points noted in the journey with the most of them first, starting with steps that could not be reached, and then re-run the same journey on the same device.",
};

/* ------------------------------ service and local ------------------------------ */

const contactAction: RuleDef = {
  id: "conversion.contact.primary-action",
  version: 1,
  category: "conversion",
  group: "commercial",
  title: "A clear way to get in touch from the home page",
  weight: 4,
  impact: "major",
  signalFamily: "conv:contact-action",
  methodology: `Counts contact actions on the home page: a phone link, a booking link and a contact form. Two or more scores 1, one scores 0.8, an email link only scores 0.5, and none on the home page scores 0.35 when another page has one and 0 otherwise. Does not apply to a pure online store with no contact signals. ${CONVERSION_METHODOLOGY_NOTE}`,
  source: SOURCE,
  needs: [EK.PAGE],
  applicability: serviceApplicability,
  evaluate: (ctx) => {
    const home = ctx.bundle.home();
    if (!home) return unavailable("No home page was crawled");
    const c = home.payload.contact;
    const found = [c.tel.length > 0 ? "phone" : "", c.bookingLinks.length > 0 ? "booking link" : "", c.contactFormPresent ? "contact form" : ""].filter(Boolean);
    const elsewhere = ctx.bundle.pages().some((p) => p.payload.contact.tel.length > 0 || p.payload.contact.bookingLinks.length > 0 || p.payload.contact.contactFormPresent);
    const score = found.length >= 2 ? 1 : found.length === 1 ? 0.8 : c.email.length > 0 ? 0.5 : elsewhere ? 0.35 : 0;
    return scoredOutcome({
      score,
      measured: found.length,
      label: found.length ? `Home page offers: ${found.join(", ")}` : `No phone, booking link or contact form on the home page${elsewhere ? " (found on another page)" : ""}`,
      evidence: [home],
      urls: [home.payload.url],
      confidence: confidenceOf([home], COMMERCE_CAP),
    });
  },
  recommend: () => "Put the phone number as a tap-to-call link and a booking or enquiry button in the header of the home page so the next step is visible without scrolling.",
};

const contactForm: RuleDef = {
  id: "conversion.contact.form-friction",
  version: 1,
  category: "conversion",
  group: "commercial",
  title: "Contact form is short",
  weight: 2,
  impact: "moderate",
  signalFamily: "conv:contact-form",
  methodology: `For each page with a contact form, the largest form on the page is taken as the contact form and its field count scored: 3 to 6 fields scores 1, falling to 0 at 0 and at 14 fields. The score is the mean over pages. Forms are only counted, never filled in or submitted. Not scored when no contact form is found, because the contact action check covers that. ${CONVERSION_METHODOLOGY_NOTE}`,
  source: SOURCE,
  needs: [EK.PAGE],
  applicability: serviceApplicability,
  evaluate: (ctx) => {
    const pages = ctx.bundle.pages().filter((p) => p.payload.contact.contactFormPresent && p.payload.forms.fieldCounts.length > 0);
    if (!pages.length) return notApplicable("No contact form with a countable number of fields was found; see the primary contact action check");
    const fields = pages.map((p) => Math.max(...p.payload.forms.fieldCounts));
    const per = fields.map((n) => band(n, 0, 3, 6, 14));
    const avg = mean(fields) as number;
    return scoredOutcome({
      score: mean(per) as number,
      measured: avg,
      label: `Contact forms have ${avg.toFixed(1)} fields on average across ${plural(pages.length, "page")} (3 to 6 is ideal)`,
      evidence: pages,
      urls: pageUrls(pages.filter((_, i) => per[i] < 1)),
      confidence: confidenceOf(pages, COMMERCE_CAP),
    });
  },
  recommend: (o) =>
    Number(o.measured) > 6
      ? "Cut the contact form to name, a way to reply and a message, and ask for anything else after the first reply."
      : "Make sure the contact form asks for at least a name, a way to reply and a message, so that enquiries can be answered.",
};

const NO_LOCAL_MODELS = new Set(["national_ecommerce", "online_service"]);

const hoursAddress: RuleDef = {
  id: "conversion.local.hours-address",
  version: 1,
  category: "conversion",
  group: "commercial",
  title: "Opening hours and address are visible",
  weight: 2.5,
  impact: "major",
  signalFamily: "conv:hours-address",
  methodology: `Half the score is a visible address (on any page, in text or in markup; for a service-area business, a page for a location also counts) and half is visible opening hours (text or markup). Applies to local, regional and unclassified businesses; it does not apply to national or online-only businesses or to a pure online store. ${CONVERSION_METHODOLOGY_NOTE}`,
  source: SOURCE,
  needs: [EK.PAGE],
  applicability: (ctx): Applicability => {
    if (NO_LOCAL_MODELS.has(ctx.site.businessModel)) return { applies: false, reason: "Opening hours and a street address are not expected for a national or online-only business" };
    return serviceApplicability(ctx);
  },
  evaluate: (ctx) => {
    const pages = ctx.bundle.pages();
    if (!pages.length) return unavailable("No pages were crawled");
    const items = pages.flatMap((p) => p.payload.structuredData.items);
    const address = pages.some((p) => !!p.payload.contact.addressText) || items.some((i) => !!i.address?.street || !!i.address?.locality);
    const areaPage = ctx.site.businessModel === "local_service" && pages.some((p) => p.payload.pageType === "location");
    const hours = pages.some((p) => !!p.payload.contact.hoursText) || items.some((i) => i.openingHours);
    const addressMet = address || areaPage;
    const missing = [addressMet ? "" : "address", hours ? "" : "opening hours"].filter(Boolean);
    return scoredOutcome({
      score: (addressMet ? 0.5 : 0) + (hours ? 0.5 : 0),
      measured: `${(addressMet ? 1 : 0) + (hours ? 1 : 0)}/2`,
      label: missing.length ? `Not found on any crawled page: ${missing.join(" and ")}` : "Address and opening hours are both visible",
      evidence: pages,
      urls: [],
      confidence: confidenceOf(pages, COMMERCE_CAP),
    });
  },
  recommend: (o) =>
    `Show the full address and opening hours as text in the footer and on the contact page (${o.measuredLabel.toLowerCase()}), and keep them identical to your business listings.`,
};

const bookingPath: RuleDef = {
  id: "conversion.booking.path",
  version: 1,
  category: "conversion",
  group: "commercial",
  title: "A booking or enquiry path exists",
  weight: 3,
  impact: "major",
  signalFamily: "conv:booking",
  methodology: `A booking link on the home page scores 1, a booking link or booking page elsewhere scores 0.8, an enquiry path made of both a phone number and a contact form but no booking scores 0.4, and nothing scores 0. Does not apply to a pure online store or to nonprofits. ${CONVERSION_METHODOLOGY_NOTE}`,
  source: SOURCE,
  needs: [EK.PAGE],
  applicability: (ctx): Applicability => {
    if (ctx.site.industry === "nonprofit") return { applies: false, reason: "Booking is not a typical path for a nonprofit, whose main actions are donating and volunteering" };
    return serviceApplicability(ctx);
  },
  evaluate: (ctx) => {
    const pages = ctx.bundle.pages();
    if (!pages.length) return unavailable("No pages were crawled");
    const home = ctx.bundle.home();
    const onHome = (home?.payload.contact.bookingLinks.length ?? 0) > 0;
    const elsewhere = pages.some((p) => p.payload.contact.bookingLinks.length > 0 || p.payload.pageType === "booking");
    const enquiry = pages.some((p) => p.payload.contact.tel.length > 0) && pages.some((p) => p.payload.contact.contactFormPresent);
    const score = onHome ? 1 : elsewhere ? 0.8 : enquiry ? 0.4 : 0;
    return scoredOutcome({
      score,
      measured: score,
      label: onHome ? "Booking link on the home page" : elsewhere ? "Booking link or page found, but not on the home page" : enquiry ? "No booking path; visitors can phone or use a contact form" : "No booking or enquiry path found",
      evidence: pages,
      urls: home ? [home.payload.url] : [],
      confidence: confidenceOf(pages, COMMERCE_CAP),
    });
  },
  recommend: () => "Add a clear booking or request-a-quote button to the home page header that leads straight to a scheduling or enquiry page.",
};

export const CONVERSION_RULES: RuleDef[] = [
  addToCart,
  priceVisibility,
  variantSelection,
  sizeGuide,
  shippingInfo,
  returnsInfo,
  reviewProof,
  productCompleteness,
  collectionNavigation,
  siteSearch,
  checkoutTrust,
  mobilePurchase,
  journeyFriction,
  contactAction,
  contactForm,
  hoursAddress,
  bookingPath,
];
