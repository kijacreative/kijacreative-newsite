/**
 * AEO: answer readiness. Does the site give direct, extractable answers to the
 * questions customers actually ask? Structured data validity, titles and meta
 * descriptions are scored under Search visibility, never here.
 */
import { EK, type AeoQuestion, type IndustryId } from "../core/evidence-kinds";
import { band, linear, pct, plural } from "../scoring/helpers";
import type { RuleDef } from "../scoring/types";
import {
  MATERIAL_TEXT,
  SIZING_TEXT,
  brandKeys,
  clean,
  confidenceOf,
  faqPageStats,
  hasCommerceSignals,
  isApparel,
  isMadeToOrder,
  isLocalModel,
  isQuestionHeading,
  mean,
  normaliseKey,
  pageUrls,
  productPages,
  ratio,
  scoredOutcome,
  sum,
  unavailable,
  unique,
  words,
  type PageEv,
} from "./shared-b";

export const AEO_METHODOLOGY_NOTE =
  "AEO is not a universal ranking formula. It checks readiness to give direct, extractable answers, answer engines differ, and no check here ensures inclusion or a citation in any answer. Structured data validity, titles and meta descriptions are scored under Search visibility, not here.";

const SOURCE_HEURISTIC = "Kija heuristic";
/** Question sets are generated and text checks are heuristic, so AEO confidence never reads as a hard measurement. */
const HEURISTIC_CAP = 0.85;

const ANSWER_QUALITY: Record<AeoQuestion["answerQuality"], number> = { direct: 1, partial: 0.6, buried: 0.3, none: 0 };

/** Pages that can reasonably carry answers. Cart, checkout, search, policy, contact and FAQ pages are excluded from the directness reading. */
const NON_ANSWER_TYPES = new Set(["cart", "checkout", "search", "policy", "contact", "faq"]);

/* ------------------------------ 1. question coverage ------------------------------ */

const questionCoverage: RuleDef = {
  id: "aeo.questions.coverage",
  version: 1,
  category: "aeo",
  group: "readiness",
  title: "Customer questions answered on the site",
  weight: 4,
  impact: "major",
  signalFamily: "aeo:question-coverage",
  methodology: `Takes the generated list of questions customers ask and checks whether the site answers each one. Each question counts 1 when answered directly, 0.6 when answered partly, 0.3 when the answer is buried, and 0 when it is not answered. The score is the mean over all questions. Fewer than 5 questions lowers confidence. ${AEO_METHODOLOGY_NOTE}`,
  source: SOURCE_HEURISTIC,
  needs: [EK.AEO_QUESTION],
  evaluate: (ctx) => {
    const qs = ctx.bundle.all(EK.AEO_QUESTION);
    if (!qs.length) return unavailable("No customer questions have been generated for this site yet");
    const values = qs.map((q) => (q.payload.answeredOnSite ? ANSWER_QUALITY[q.payload.answerQuality] : 0));
    const score = mean(values) ?? 0;
    const answered = qs.filter((q) => q.payload.answeredOnSite);
    const count = (quality: AeoQuestion["answerQuality"]) => answered.filter((q) => q.payload.answerQuality === quality).length;
    const urls = unique(answered.map((q) => q.payload.answerUrl).filter((u): u is string => !!u));
    return scoredOutcome({
      score,
      measured: score,
      label: `${answered.length} of ${plural(qs.length, "customer question")} answered on the site (${count("direct")} directly, ${count("partial")} partly, ${count("buried")} buried); weighted coverage ${pct(score)}`,
      evidence: qs,
      urls,
      confidence: confidenceOf(qs, HEURISTIC_CAP) * (qs.length < 5 ? 0.85 : 1),
    });
  },
  recommend: (o) =>
    `Write a plain two-sentence answer for each unanswered or buried customer question, placed directly under a heading that states the question, on the page a customer would expect to find it (coverage is now ${pct(o.score)}).`,
};

/* ------------------------------ 2. answer directness ------------------------------ */

const answerDirectness: RuleDef = {
  id: "aeo.answers.directness",
  version: 1,
  category: "aeo",
  group: "readiness",
  title: "Concise answers under question headings",
  weight: 2,
  impact: "moderate",
  signalFamily: "aeo:directness",
  methodology: `Looks at content pages (cart, checkout, search, policy, contact and FAQ pages excluded) for H2 headings phrased as questions. Presence: the share of pages with at least one question heading, where 30% or more scores 1. Conciseness: words per question section (page word count divided by question headings plus one), where 30 to 160 words is ideal and fewer than 10 or more than 450 scores 0. Score is presence multiplied by (0.4 + 0.6 times conciseness). When word counts are missing, conciseness is skipped and confidence drops. ${AEO_METHODOLOGY_NOTE}`,
  source: SOURCE_HEURISTIC,
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const eligible = ctx.bundle.pages().filter((p) => !p.payload.noindex && !NON_ANSWER_TYPES.has(p.payload.pageType));
    if (!eligible.length) return unavailable("No answer-bearing content pages were crawled");
    const withQuestions = eligible.filter((p) => p.payload.h2s.some(isQuestionHeading));
    const presence = linear(ratio(withQuestions.length, eligible.length), 0, 0.3);
    const measurable = withQuestions.filter((p) => p.payload.wordCount > 0);
    const concise = measurable.map((p) => {
      const q = p.payload.h2s.filter(isQuestionHeading).length;
      return band(p.payload.wordCount / (q + 1), 10, 30, 160, 450);
    });
    const conciseness = mean(concise);
    const score = presence * (conciseness === null ? 1 : 0.4 + 0.6 * conciseness);
    // Pages kept out of search with noindex are left out of the score, and the label says so: question headings that
    // exist for visitors but cannot be found through search are a different finding from having none.
    const keptOut = ctx.bundle.pages().filter((p) => p.payload.noindex && !NON_ANSWER_TYPES.has(p.payload.pageType) && p.payload.h2s.some(isQuestionHeading));
    const keptOutNote = keptOut.length ? `. ${plural(keptOut.length, "other page")} with question headings ${keptOut.length === 1 ? "is" : "are"} marked noindex, so search engines and AI tools that rely on a search index will not see ${keptOut.length === 1 ? "it" : "them"}` : "";
    const label = (withQuestions.length
      ? `${withQuestions.length} of ${plural(eligible.length, "indexable content page")} use question headings${conciseness === null ? "; word counts were not available to judge answer length" : `; answer length scores ${pct(conciseness)} against a concise ideal`}`
      : `No question-style headings found on ${plural(eligible.length, "indexable content page")}`) + keptOutNote;
    return scoredOutcome({
      score,
      measured: ratio(withQuestions.length, eligible.length),
      label,
      evidence: eligible,
      urls: pageUrls(withQuestions),
      confidence: confidenceOf(eligible, conciseness === null && withQuestions.length ? 0.6 : HEURISTIC_CAP),
    });
  },
  recommend: (o) =>
    /marked noindex/.test(o.measuredLabel)
      ? "Some pages already answer customer questions under question headings, but they are marked noindex. Once those pages may be indexed (see the indexing check) they count here. Until then, put the main questions and short answers on a page that search engines may list."
      : "On service, product and guide pages, add an H2 phrased as the customer's question and put a direct answer of about 40 to 100 words immediately beneath it, then add detail below.",
};

/* ------------------------------ 3. FAQ quality ------------------------------ */

const faqQuality: RuleDef = {
  id: "aeo.faq.quality",
  version: 2,
  category: "aeo",
  group: "readiness",
  title: "FAQ content is real, specific and matches its markup",
  weight: 2,
  impact: "moderate",
  signalFamily: "aeo:faq",
  methodology: `Reads visible FAQ content: question-style H2 and H3 headings and question labels on accordion buttons, counted as written; nothing is estimated from word counts or from how many headings a page has. Weights: presence 35% (6 or more visible questions scores 1), specificity 25% (questions of at least 4 words that are not boilerplate such as "Why choose us?"), no stuffing 25% (a page is stuffed when it has more than 30 questions, or 10 or more questions with fewer than 30 words each, or mostly generic questions). FAQPage markup earns the remaining 15% only on pages where the visible content matches it (at least half of the marked-up questions are visible); markup with no matching visible content earns no credit. Google asks that marked-up content be visible to readers. Markup validity itself is scored under Search visibility. ${AEO_METHODOLOGY_NOTE}`,
  source: "Google Search Central, General structured data guidelines (visible content); Kija heuristic for thresholds",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const pages = ctx.bundle.pages().filter((p) => !p.payload.noindex);
    if (!pages.length) return unavailable("No pages were crawled");
    const stats = faqPageStats(pages);
    const faqPages = stats.filter((s) => s.visible >= 1);
    const totalVisible = sum(faqPages.map((s) => s.visible));
    const components: Array<{ w: number; v: number }> = [{ w: 0.35, v: linear(totalVisible, 0, 6) }];
    const headings = faqPages.reduce((n, s) => n + s.questionHeadings.length, 0);
    if (headings > 0) components.push({ w: 0.25, v: ratio(sum(faqPages.map((s) => s.specific)), headings) });
    if (faqPages.length) components.push({ w: 0.25, v: 1 - ratio(faqPages.filter((s) => s.stuffed).length, faqPages.length) });
    const schemaPages = stats.filter((s) => s.schemaMatches !== null);
    const matched = schemaPages.filter((s) => s.schemaMatches);
    if (matched.length) components.push({ w: 0.15, v: ratio(matched.length, schemaPages.length) });
    const score = sum(components.map((c) => c.w * c.v)) / sum(components.map((c) => c.w));

    // FAQ content on pages marked noindex exists for visitors but is not available to search or to AI tools that use a search index.
    const keptOut = faqPageStats(ctx.bundle.pages().filter((p) => p.payload.noindex)).filter((x) => x.visible >= 1);
    const parts: string[] = [
      faqPages.length
        ? `FAQ content on ${plural(faqPages.length, "page")} with ${plural(totalVisible, "visible question")}`
        : keptOut.length
          ? `No FAQ content on the ${plural(pages.length, "indexable page")} read; ${plural(keptOut.length, "other page")} ${keptOut.length === 1 ? "has" : "have"} FAQ content but ${keptOut.length === 1 ? "is" : "are"} marked noindex, so search engines and AI tools that rely on a search index will not see it`
          : "No visible FAQ content found",
    ];
    if (headings > 0) parts.push(`${pct(ratio(sum(faqPages.map((s) => s.specific)), headings))} of question headings are specific`);
    const stuffedPages = faqPages.filter((s) => s.stuffed).length;
    if (stuffedPages) parts.push(`${plural(stuffedPages, "page")} look stuffed with questions`);
    if (schemaPages.length) {
      parts.push(
        matched.length
          ? `FAQPage markup matches visible content on ${matched.length} of ${plural(schemaPages.length, "page")}`
          : `FAQPage markup on ${plural(schemaPages.length, "page")} lists questions that are not visible there, so it earns no credit`,
      );
    }
    return scoredOutcome({
      score,
      measured: score,
      label: parts.join("; "),
      evidence: pages,
      urls: pageUrls([...faqPages.map((s) => s.page), ...schemaPages.map((s) => s.page)]),
      confidence: confidenceOf(pages, HEURISTIC_CAP),
    });
  },
  recommend: (o) =>
    /marked noindex/.test(o.measuredLabel)
      ? "The FAQ content exists but sits on pages marked noindex. Once those pages may be indexed (see the indexing check) it counts here. Until then, put the main questions and answers on a page that search engines may list."
      : /not visible/.test(o.measuredLabel)
      ? "Either show every question and answer in the FAQPage markup as visible text on the same page, or remove the markup from pages that do not display them."
      : "Publish 6 to 12 real questions that customers ask, each with a specific answer of at least a few sentences, and avoid padding the page with generic or repeated questions.",
};

/* ------------------------------ 4. entity clarity ------------------------------ */

const INDUSTRY_TERMS: Record<IndustryId, RegExp> = {
  restaurants_hospitality: /\b(restaurant|cafe|bar|bistro|menu|dining|kitchen|brunch|hotel|inn|catering|pizza|bakery|coffee|eatery)\b/i,
  ecommerce_apparel: /\b(clothing|apparel|fashion|wear|shirts?|dresses|jeans|shoes|footwear|jackets?|boutique|womenswear|menswear|activewear)\b/i,
  fitness_wellness: /\b(gym|fitness|yoga|pilates|training|wellness|studio|spa|massage|classes|crossfit|personal trainer|membership)\b/i,
  professional_services: /\b(law|attorneys?|solicitors?|accounting|accountants?|consult\w*|advis\w*|firm|practice|architects?|insurance|financial|bookkeeping|tax)\b/i,
  home_services: /\b(plumb\w*|electric\w*|hvac|heating|cooling|roof\w*|landscap\w*|clean\w*|pest|contractors?|repairs?|remodel\w*|paint\w*|handyman|install\w*|renovat\w*)\b/i,
  automotive: /\b(cars?|auto|vehicles?|dealership|garage|mechanics?|tyres?|tires?|repairs?|motors?|service cent(?:re|er))\b/i,
  medical_dental: /\b(dental|dentists?|clinic|medical|doctors?|physicians?|health\w*|care|orthodont\w*|therapy|patients|chiropract\w*)\b/i,
  retail: /\b(store|shop|retailer|boutique|products|supplies|hardware|furniture|gifts)\b/i,
  manufacturing: /\b(manufactur\w*|fabricat\w*|machining|industrial|production|suppliers?|factory|components|engineered|custom parts)\b/i,
  nonprofit: /\b(nonprofit|non-profit|charity|foundation|mission|donat\w*|volunteer\w*|community|organi[sz]ation)\b/i,
  personal_brand: /\b(coach|author|speaker|consultant|creator|photographer|designer|artist|portfolio|my work)\b/i,
  b2b: /\b(software|platform|solutions|enterprise|saas|businesses|teams|b2b|company|clients)\b/i,
  general: /$^/,
};
const STATEMENT = /\b(we (?:are|sell|offer|provide|make|build|design|help|specialise|specialize|deliver|create)|is an? |are an? |offers|provides|specialis\w+|specializ\w+|supplier of|manufacturer of|store for|founded|since \d{4})\b/i;
const PLACE_PATTERN =
  /\b(?:in|serving|serves|across|throughout|near|around|based in|located in)\s+(?:the\s+)?(?:(?:greater|metro|north|south|east|west|central)\s+)?[A-Z][A-Za-z]{2,}|\b\d{5}(?:-\d{4})?\b|\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b/;
const COVERAGE_PATTERN = /\b(nationwide|worldwide|globally|online|remote(?:ly)?|ships? (?:to|across|worldwide)|deliver\w* (?:to|across))\b/i;

const entityClarity: RuleDef = {
  id: "aeo.entity.clarity",
  version: 1,
  category: "aeo",
  group: "readiness",
  title: "Home page says who, what and where in plain text",
  weight: 2,
  impact: "moderate",
  signalFamily: "aeo:entity-clarity",
  methodology: `Reads the first 300 words of readable text on the home page and checks three things: who the business is (its name appears), what it sells or does (a clear offering term for its industry or a statement such as "we offer"), and where it operates (a place name or postcode, or national or online coverage). Place is required for local, regional and service-area businesses and counts as a bonus otherwise. Score is the share of applicable checks met. The check reads plain text only and does not score titles, meta descriptions or structured data. ${AEO_METHODOLOGY_NOTE}`,
  source: SOURCE_HEURISTIC,
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const home = ctx.bundle.home();
    if (!home) return unavailable("No home page was crawled");
    const lead = words(home.payload.textSample).slice(0, 300).join(" ");
    if (!lead) return unavailable("No readable home page text was captured");
    const norm = normaliseKey(lead);
    const who = brandKeys(ctx.site).some((k) => norm.includes(k));
    const what = INDUSTRY_TERMS[ctx.site.industry].test(lead) || STATEMENT.test(lead);
    const places = home.payload.structuredData.items.flatMap((i) => [i.address?.locality, i.address?.region]).filter((x): x is string => !!x && x.length >= 3);
    const where = PLACE_PATTERN.test(lead) || COVERAGE_PATTERN.test(lead) || places.some((p) => norm.includes(normaliseKey(p)));
    const whereRequired = isLocalModel(ctx.site);
    const checks: Array<{ name: string; met: boolean }> = [
      { name: "who", met: who },
      { name: "what", met: what },
      ...(whereRequired || where ? [{ name: "where", met: where }] : []),
    ];
    const met = checks.filter((c) => c.met);
    const missing = checks.filter((c) => !c.met).map((c) => c.name);
    return scoredOutcome({
      score: ratio(met.length, checks.length),
      measured: `${met.length}/${checks.length}`,
      label: `Home page text states ${met.length} of ${checks.length} basics (who, what, where)${missing.length ? `; missing: ${missing.join(", ")}` : ""}`,
      evidence: [home],
      urls: [home.payload.url],
      confidence: confidenceOf([home], 0.75),
    });
  },
  recommend: (o) =>
    `Open the home page with one plain sentence that names the business, says what it sells or does, and says where it operates${/missing: ([^;]+)/.test(o.measuredLabel) ? ` (currently missing: ${o.measuredLabel.match(/missing: ([^;]+)/)?.[1]})` : ""}.`,
};

/* ------------------------------ 5. product and service answers ------------------------------ */

const HOURS_INDUSTRIES: ReadonlyArray<IndustryId> = ["restaurants_hospitality", "fitness_wellness", "medical_dental", "automotive"];
/** Dollar, pound and euro signs, built from code points so the source stays ASCII. */
const CURRENCY = "[$" + String.fromCharCode(0xa3, 0x20ac) + "]";
const PRICING_TEXT = new RegExp(
  "\\b(free (?:quote|estimate|consultation)|pricing|price list|rates|starting (?:at|from)|per (?:hour|session|month|visit|class)|flat[- ]rate|fixed price)\\b|" + CURRENCY + "\\s?\\d",
  "i",
);
const BOOKING_TEXT = /\b(book|reserve|schedule|appointment|reservation|get a quote|request (?:a )?(?:quote|estimate|demo|consultation))\b/i;
const AREA_TEXT = /\b(serving|service area|areas? we serve|we serve|serves|coverage area|available in|delivering to|within \d+ (?:miles|km|kilometres|kilometers))\b/i;

type AnswerCheck = { key: string; met: boolean };

function commerceChecks(p: PageEv["payload"], apparel: boolean, madeToOrder: boolean): AnswerCheck[] {
  const offers = p.structuredData.items.flatMap((i) => i.offers ?? []);
  const text = p.textSample;
  const checks: AnswerCheck[] = [
    { key: "price", met: p.commerce.priceVisible },
    { key: "shipping", met: p.commerce.shippingMention || offers.some((o) => o.hasShipping) },
    { key: "returns", met: p.commerce.returnsMention || offers.some((o) => o.hasReturnPolicy) },
    { key: "materials", met: MATERIAL_TEXT.test(text) },
    ...(madeToOrder ? [] : [{ key: "availability", met: p.commerce.stockIndicators || offers.some((o) => !!o.availability) }]),
  ];
  if (apparel) checks.push({ key: "sizing", met: p.commerce.sizeGuideLink || SIZING_TEXT.test(text) });
  return checks;
}

const productServiceAnswers: RuleDef = {
  id: "aeo.content.product-service-answers",
  version: 2,
  category: "aeo",
  group: "readiness",
  title: "Product and service pages answer the buying questions",
  weight: 3,
  impact: "major",
  signalFamily: "aeo:product-answers",
  methodology: `For stores, each product page is checked for an on-page answer to price, shipping, returns, materials and availability (and sizing for apparel; availability is left out for a store whose items are made to order, which has no stock to report), and the score is the mean share answered per product page. For local and service businesses, the site is checked for hours (required for local and appointment-based businesses), where it serves or its address, how pricing works (a quote, a rate or a price), and how to book or enquire, scored as the share of required answers found as text. This asks whether one page answers the question for a reader or an answer engine; the Conversion category separately scores whether policies are easy to find across the whole site. Signals are read from the HTML as fetched. ${AEO_METHODOLOGY_NOTE}`,
  source: SOURCE_HEURISTIC,
  needs: [EK.PAGE],
  applicability: (ctx) =>
    ctx.site.industry === "nonprofit" ? { applies: false, reason: "The product and service answer checklist does not apply to a nonprofit" } : { applies: true },
  evaluate: (ctx) => {
    if (hasCommerceSignals(ctx)) {
      const products = productPages(ctx);
      if (!products.length) return unavailable("No product pages were crawled");
      const apparel = isApparel(ctx.site);
      const perPage = products.map((p) => commerceChecks(p.payload, apparel, isMadeToOrder(ctx.site)));
      const score = mean(perPage.map((c) => ratio(c.filter((x) => x.met).length, c.length))) ?? 0;
      const keys = perPage[0].map((c) => c.key);
      const gaps = keys
        .map((k) => ({ k, n: perPage.filter((c) => c.find((x) => x.key === k && !x.met)).length }))
        .filter((g) => g.n > 0)
        .sort((a, b) => b.n - a.n || (a.k < b.k ? -1 : 1))
        .slice(0, 3);
      return scoredOutcome({
        score,
        measured: score,
        label: `Product pages answer ${pct(score)} of the buying questions${gaps.length ? `; most often missing: ${gaps.map((g) => `${g.k} (${g.n} of ${plural(products.length, "page")})`).join(", ")}` : ""}`,
        evidence: products,
        urls: pageUrls(products.filter((_, i) => perPage[i].some((c) => !c.met))),
        confidence: confidenceOf(products, HEURISTIC_CAP),
      });
    }
    const pages = ctx.bundle.pages().filter((p) => !p.payload.noindex);
    if (!pages.length) return unavailable("No pages were crawled");
    const local = isLocalModel(ctx.site);
    const hoursRequired = local || HOURS_INDUSTRIES.includes(ctx.site.industry);
    const anyPage = (test: (p: PageEv["payload"]) => boolean) => pages.some((p) => test(p.payload));
    const checks: Array<AnswerCheck & { required: boolean }> = [
      { key: "hours", required: hoursRequired, met: anyPage((p) => !!p.contact.hoursText || p.structuredData.items.some((i) => i.openingHours)) },
      {
        key: "area served or address",
        required: local,
        met: anyPage((p) => !!p.contact.addressText || AREA_TEXT.test(p.textSample) || p.pageType === "location" || p.structuredData.items.some((i) => !!i.address?.locality)),
      },
      { key: "pricing basis", required: true, met: anyPage((p) => PRICING_TEXT.test(p.textSample)) },
      { key: "how to book or enquire", required: true, met: anyPage((p) => BOOKING_TEXT.test(p.textSample) || p.contact.bookingLinks.length > 0 || p.pageType === "booking") },
    ];
    const required = checks.filter((c) => c.required || c.met);
    const met = required.filter((c) => c.met);
    const missing = required.filter((c) => !c.met).map((c) => c.key);
    return scoredOutcome({
      score: ratio(met.length, required.length),
      measured: `${met.length}/${required.length}`,
      label: `The site answers ${met.length} of ${required.length} service questions in text${missing.length ? `; missing: ${missing.join(", ")}` : ""}`,
      evidence: pages,
      urls: [],
      confidence: confidenceOf(pages, HEURISTIC_CAP),
    });
  },
  recommend: (o) =>
    /missing: /.test(o.measuredLabel) || /most often missing/.test(o.measuredLabel)
      ? "Add a short, plain answer for each missing item directly on the page where a customer decides (for example a returns line next to the price, or a hours and pricing-basis line on each service page)."
      : "Fill the remaining gaps so every product or service page answers price, delivery or booking, and policy questions in text rather than only in images or links.",
};

/* ------------------------------ 6. decision content ------------------------------ */

const DECISION_TEXT =
  /\b(guide|how to (?:choose|pick|select|buy|find)|which (?:\w+ )?(?:is|are|should|to)|vs\.?|versus|compar(?:e|ison|ing)|best (?:\w+ ){0,3}for|what to look for|checklist|size (?:guide|chart)|sizing|things to consider|pros and cons)\b/i;
const NOT_DECISION_TYPES = new Set(["product", "cart", "checkout", "policy", "home", "search"]);

const decisionContent: RuleDef = {
  id: "aeo.content.decision-guides",
  version: 1,
  category: "aeo",
  group: "readiness",
  title: "Comparison and decision content",
  weight: 1.5,
  impact: "minor",
  signalFamily: "aeo:decision-content",
  methodology: `Counts pages whose title, main heading or URL signal a guide, comparison, "how to choose" or sizing page (product, cart, checkout, policy, search and home pages excluded). Each page counts in proportion to its length, reaching 1 at 400 words. Three full pages score 1, linear from zero. Restaurants are excluded because buying guides are not expected. ${AEO_METHODOLOGY_NOTE}`,
  source: SOURCE_HEURISTIC,
  needs: [EK.PAGE],
  applicability: (ctx) =>
    ctx.site.industry === "restaurants_hospitality" ? { applies: false, reason: "Buying and decision guides are not expected for restaurants and hospitality" } : { applies: true },
  evaluate: (ctx) => {
    const pages = ctx.bundle.pages().filter((p) => !p.payload.noindex);
    if (!pages.length) return unavailable("No pages were crawled");
    const hits = pages.filter((p) => {
      if (NOT_DECISION_TYPES.has(p.payload.pageType)) return false;
      let path = p.payload.url;
      try {
        path = new URL(p.payload.url).pathname.replace(/[-_/]+/g, " ");
      } catch {
        // keep the raw url
      }
      return DECISION_TEXT.test(`${p.payload.title ?? ""} ${p.payload.h1s.join(" ")} ${path}`);
    });
    const weight = sum(hits.map((p) => Math.min(1, p.payload.wordCount / 400)));
    const score = linear(weight, 0, 3);
    return scoredOutcome({
      score,
      measured: hits.length,
      label: hits.length ? `${plural(hits.length, "guide or comparison page")} found, worth ${weight.toFixed(1)} of 3 full pages` : "No guide, comparison or how-to-choose pages found",
      evidence: pages,
      urls: pageUrls(hits),
      confidence: confidenceOf(pages, 0.8),
    });
  },
  recommend: () =>
    "Publish a guide of at least 400 words for the main decision customers face (how to choose, compare options, or find the right size), with a short direct summary at the top.",
};

/* ------------------------------ 7. competitor answer gap ------------------------------ */

const competitorGap: RuleDef = {
  id: "aeo.competitors.answer-gap",
  version: 1,
  category: "aeo",
  group: "visibility",
  title: "Questions where a competitor answers better",
  weight: 2,
  impact: "moderate",
  signalFamily: "aeo:competitor-gap",
  methodology: `Among the customer questions that were compared against competitors, the score is 1 minus the share where a competitor was judged to answer better. Questions never compared are ignored, and with no comparison at all the rule is unavailable rather than zero. The judgement of "better" is made when the questions are generated and is advisory. ${AEO_METHODOLOGY_NOTE}`,
  source: SOURCE_HEURISTIC,
  needs: [EK.AEO_QUESTION],
  evaluate: (ctx) => {
    const qs = ctx.bundle.all(EK.AEO_QUESTION);
    const compared = qs.filter((q) => q.payload.competitorAnswersBetter !== undefined);
    if (!compared.length) return unavailable("No competitor answer comparison was run for this site");
    const behind = compared.filter((q) => q.payload.competitorAnswersBetter);
    const share = ratio(behind.length, compared.length);
    const domains = unique(behind.map((q) => q.payload.competitorAnswersBetter?.domain ?? "").filter(Boolean)).slice(0, 3);
    return scoredOutcome({
      score: 1 - share,
      measured: share,
      label: `A competitor answers better on ${behind.length} of ${plural(compared.length, "compared question")}${domains.length ? ` (${domains.map((d) => clean(d, 60)).join(", ")})` : ""}`,
      evidence: compared,
      urls: unique(behind.map((q) => q.payload.answerUrl).filter((u): u is string => !!u)),
      confidence: confidenceOf(compared, 0.75) * (compared.length < 5 ? 0.85 : 1),
    });
  },
  recommend: () =>
    "For each question where a competitor answers better, review their answer, then expand your own page with a more direct, specific and complete answer in your own words.",
};

export const AEO_RULES: RuleDef[] = [questionCoverage, answerDirectness, faqQuality, entityClarity, productServiceAnswers, decisionContent, competitorGap];
