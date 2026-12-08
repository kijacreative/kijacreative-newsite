/**
 * Authority and trust rules: trust pages, contact details, review signals, social profiles,
 * local listing, backlinks, security headers, payment badges and brand story.
 *
 * Boundaries with other categories: sameAs consistency belongs to AI discovery (GEO), structured data
 * validity belongs to SEO, HSTS belongs to Technical health. None of those is scored here.
 */
import { EK, type JsonLdItem, type LocalListing, type PageSignals, type SecurityHeadersEvidence } from "../core/evidence-kinds";
import { linear, plural } from "../scoring/helpers";
import type { RuleContext, RuleDef } from "../scoring/types";
import {
  buildScored,
  buildUnavailable,
  digitsOnly,
  hasCommerceSignals,
  interpolate,
  pathOf,
  roundTo,
  type PageEv,
  homeTailMissing,
} from "./shared";

const NO_PAGES = "No crawled pages were available, for example because the crawl could not fetch this site.";
const isLocalModel = (ctx: RuleContext) => ctx.site.businessModel === "local_physical" || ctx.site.businessModel === "local_service" || ctx.site.businessModel === "regional";
const nonEmpty = (s: string | undefined): boolean => typeof s === "string" && s.trim().length > 0;

/* ============================ trust pages ============================ */

type TrustItem = { id: string; label: string; pattern: RegExp; pageType?: PageSignals["pageType"]; commerceOnly?: boolean };

const TRUST_ITEMS: TrustItem[] = [
  { id: "about", label: "about page", pattern: /about|our-story|who-we-are|our-team|meet-the/i, pageType: "about" },
  { id: "contact", label: "contact page", pattern: /contact|get-in-touch|reach-us/i, pageType: "contact" },
  { id: "privacy", label: "privacy policy", pattern: /privacy/i },
  { id: "shipping", label: "shipping information", pattern: /shipping|delivery/i, commerceOnly: true },
  { id: "returns", label: "returns or refund policy", pattern: /return|refund|exchange/i, commerceOnly: true },
];

/** Hosts of help-desk services and help centres. A store on a hosted platform often keeps its policies and contact form there. */
const HELP_CENTRE_HOST = /(?:^|\.)(?:zendesk\.com|helpscout\.net|helpscoutdocs\.com|freshdesk\.com|gorgias\.(?:com|io)|intercom\.help|helpjuice\.com|helpdocs\.io|help\.[a-z0-9-]+\.[a-z]+|support\.[a-z0-9-]+\.[a-z]+)$/i;
const hostOf = (href: string): string => {
  try {
    return new URL(href).hostname.toLowerCase();
  } catch {
    return "";
  }
};

const trustPages: RuleDef = {
  id: "authority.trust.pages",
  version: 2,
  category: "authority",
  group: "readiness",
  title: "Trust pages are present",
  weight: 3,
  impact: "major",
  signalFamily: "auth:trust-pages",
  methodology:
    "Looks for the pages visitors check before trusting a business: about, contact and privacy policy for every business, plus shipping information and a returns or refund policy when the site sells online. An item counts as present when a crawled page of that type exists or a crawled page's URL or title matches it, or when an internal link to it appears on a crawled page (the link target is not verified). The score is the share of required items found. This is a presence check and says nothing about the quality of the pages.",
  source: "Kija heuristic informed by Google Search Central: Creating helpful, reliable, people-first content (who is behind the site and how to contact them)",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const pages = ctx.bundle.pages();
    if (!pages.length) return buildUnavailable(NO_PAGES);
    const commerce = hasCommerceSignals(ctx);
    const required = TRUST_ITEMS.filter((i) => !i.commerceOnly || commerce);
    const found: string[] = [];
    const missing: string[] = [];
    const hosted: string[] = [];
    for (const item of required) {
      const byPage = pages.some((p) => (item.pageType !== undefined && p.payload.pageType === item.pageType) || item.pattern.test(`${pathOf(p.payload.url)} ${p.payload.title ?? ""}`));
      const byLink = pages.some((p) => p.payload.links.internal.some((l) => item.pattern.test(`${pathOf(l.href)} ${l.text}`)));
      // A link, by its words, to a help centre run by the store's platform or a help-desk service counts: the page exists, it is just not on the store's own domain.
      const byHelpCentre = !byPage && !byLink && pages.some((p) => p.payload.links.external.some((l) => HELP_CENTRE_HOST.test(hostOf(l.href)) && item.pattern.test(l.text)));
      if (byHelpCentre) hosted.push(item.label);
      (byPage || byLink || byHelpCentre ? found : missing).push(item.label);
    }
    return buildScored({
      score: found.length / required.length,
      measured: found.length,
      label: `${found.length} of ${required.length} expected trust pages found${found.length ? ` (${found.join(", ")})` : ""}${hosted.length ? `; linked from the pages read but hosted on a help centre outside the site: ${hosted.join(", ")}` : ""}${missing.length ? `; not found: ${missing.join(", ")}` : ""}.`,
      evidence: pages,
      urls: [],
    });
  },
  recommend: (o) =>
    `Publish the missing trust pages (${o.measuredLabel.includes("not found:") ? o.measuredLabel.split("not found: ")[1].replace(/\.$/, "") : "about, contact, privacy policy and, for online sales, shipping and returns"}) and link them from the footer, saying who runs the business, how to reach them and what customers can expect.`,
};

/* ============================ contact details ============================ */

const phoneKey = (s: string) => {
  const d = digitsOnly(s);
  return d.length > 10 ? d.slice(-10) : d;
};
const phonesMatch = (a: string, b: string) => a.length >= 7 && b.length >= 7 && (a.endsWith(b) || b.endsWith(a));

function schemaItems(p: PageSignals): JsonLdItem[] {
  return p.structuredData.items;
}

/** A visible way to reach the business: a link to a contact or support page on the site, or to a help centre that handles it. */
const CONTACT_LINK_TEXT = /contact|get[- ]in[- ]touch|reach[- ]us|customer (?:service|care|support)|support|help/i;
const hasContactLink = (pages: PageEv[]): boolean =>
  pages.some(
    (p) =>
      p.payload.pageType === "contact" ||
      p.payload.links.internal.some((l) => /contact|get-in-touch|reach-us|support/i.test(`${pathOf(l.href)} ${l.text}`)) ||
      p.payload.links.external.some((l) => HELP_CENTRE_HOST.test(hostOf(l.href)) && CONTACT_LINK_TEXT.test(l.text)),
  );

const contactCompleteness: RuleDef = {
  id: "authority.contact.completeness",
  version: 2,
  category: "authority",
  group: "readiness",
  title: "Contact details are complete and consistent",
  weight: 3,
  impact: "major",
  signalFamily: "auth:contact",
  methodology:
    "Looks across all crawled pages for a way to get in touch: an email address, a contact form, or a link to a contact page or help centre (a store on a hosted platform often keeps its contact form there). For businesses with a physical or local presence it also expects a phone number and a street address; online-only businesses are expected to offer neither. Presence is the share of expected details found. Consistency then checks that the structured data telephone and address match what the pages show, and that no more than 3 different phone numbers appear. The score is 70% presence plus 30% consistency, or presence alone when nothing can be compared. The check does not open the contact page or the help centre, so a link counts as a route, not as proof that it works.",
  source: "Kija heuristic informed by Google Search Central: Local business structured data (name, address and phone should match the visible site)",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const pages = ctx.bundle.pages();
    if (!pages.length) return buildUnavailable(NO_PAGES);
    const tels = new Set<string>();
    const emails = new Set<string>();
    let form = false;
    const addressTexts: string[] = [];
    for (const p of pages) {
      p.payload.contact.tel.forEach((t) => phoneKey(t) && tels.add(phoneKey(t)));
      p.payload.contact.email.forEach((e) => emails.add(e.toLowerCase()));
      if (p.payload.contact.contactFormPresent) form = true;
      if (nonEmpty(p.payload.contact.addressText)) addressTexts.push((p.payload.contact.addressText as string).toLowerCase());
    }
    // A phone number and a street address are expected of a business customers visit or call; an online store is expected to offer a route to a person.
    const needsAddress = isLocalModel(ctx);
    const checks: Array<{ name: string; ok: boolean }> = [];
    if (needsAddress) checks.push({ name: "phone number", ok: tels.size > 0 });
    checks.push({ name: "email address, contact form or contact link", ok: emails.size > 0 || form || hasContactLink(pages) });
    if (needsAddress) checks.push({ name: "street address", ok: addressTexts.length > 0 });
    const presence = checks.filter((c) => c.ok).length / checks.length;

    const comparables: Array<{ name: string; ok: boolean }> = [];
    const mismatched: PageEv[] = [];
    const schemaTels = new Map<string, PageEv[]>();
    for (const p of pages) {
      for (const it of schemaItems(p.payload)) {
        if (nonEmpty(it.telephone)) {
          const k = phoneKey(it.telephone as string);
          schemaTels.set(k, [...(schemaTels.get(k) ?? []), p]);
        }
      }
    }
    if (schemaTels.size > 0 && tels.size > 0) {
      for (const [k, owners] of schemaTels) {
        const ok = [...tels].some((t) => phonesMatch(k, t));
        comparables.push({ name: "structured data phone matches the visible phone", ok });
        if (!ok) mismatched.push(...owners);
      }
    }
    if (addressTexts.length > 0) {
      for (const p of pages) {
        for (const it of schemaItems(p.payload)) {
          const a = it.address;
          if (!a) continue;
          const tokens = [a.postalCode, a.street].filter(nonEmpty).map((s) => (s as string).toLowerCase());
          if (!tokens.length) continue;
          const ok = tokens.some((t) => addressTexts.some((text) => text.includes(t)));
          comparables.push({ name: "structured data address matches the visible address", ok });
          if (!ok) mismatched.push(p);
        }
      }
    }
    if (tels.size > 0) comparables.push({ name: "no more than 3 different phone numbers", ok: tels.size <= 3 });
    const consistency = comparables.length ? comparables.filter((c) => c.ok).length / comparables.length : null;
    const score = consistency === null ? presence : 0.7 * presence + 0.3 * consistency;
    const missing = checks.filter((c) => !c.ok).map((c) => c.name);
    const inconsistent = [...new Set(comparables.filter((c) => !c.ok).map((c) => c.name))];
    const parts: string[] = [];
    parts.push(missing.length ? `missing: ${missing.join(", ")}` : `found: ${checks.map((c) => c.name).join(", ")}`);
    if (inconsistent.length) parts.push(`inconsistent: ${inconsistent.join(", ")}`);
    return buildScored({
      score,
      measured: roundTo(presence),
      label: `Contact details ${parts.join("; ")}.`,
      evidence: pages,
      urls: mismatched.map((p) => p.payload.url),
    });
  },
  recommend: () => "Show a clear way to get in touch (an email address, a contact form or a link to a contact page or help centre) in the header, footer and contact page and, for a local business, the phone number and full street address, and make any structured data telephone and address match exactly what is displayed.",
};

/* ============================ reviews ============================ */

const completeRating = (p: PageSignals) => p.structuredData.items.some((i) => !!i.aggregateRating && nonEmpty(i.aggregateRating.ratingValue) && nonEmpty(i.aggregateRating.reviewCount));

const reviewSignals: RuleDef = {
  id: "authority.reviews.signals",
  version: 1,
  category: "authority",
  group: "readiness",
  title: "Customer reviews are shown and marked up truthfully",
  weight: 3,
  impact: "major",
  signalFamily: "auth:reviews",
  methodology:
    "Looks at product pages (or, when there are none, the home, service and location pages). A page earns 0.6 when a third-party review widget is visible on it and a further 0.4 when it also carries aggregateRating markup with a rating value and a review count. Rating markup on a page with no visible review widget earns nothing, because markup must describe reviews visitors can see. The rule score is the average page score. Reviews rendered without a recognised third-party widget are not detected, so confidence is capped at 0.8.",
  source: "Google Search Central: Review snippet structured data guidelines (markup must reflect visible reviews)",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const all = ctx.bundle.pages();
    if (!all.length) return buildUnavailable(NO_PAGES);
    const products = all.filter((p) => p.payload.pageType === "product");
    const pool = products.length ? products : all.filter((p) => ["home", "service", "location"].includes(p.payload.pageType));
    if (!pool.length) return buildUnavailable("No product, service, location or home page was crawled, so review signals could not be checked.");
    const noun = products.length ? "product page" : "key page";
    let sum = 0;
    let widgetCount = 0;
    let bothCount = 0;
    const schemaOnly: PageEv[] = [];
    const without: PageEv[] = [];
    const hosts = new Set<string>();
    for (const p of pool) {
      const widget = p.payload.commerce.reviewWidgetHosts.length > 0;
      const rating = completeRating(p.payload);
      p.payload.commerce.reviewWidgetHosts.forEach((h) => hosts.add(h));
      if (widget) widgetCount += 1;
      if (widget && rating) bothCount += 1;
      if (rating && !widget) schemaOnly.push(p);
      if (!widget) without.push(p);
      sum += (widget ? 0.6 : 0) + (widget && rating ? 0.4 : 0);
    }
    const score = sum / pool.length;
    const parts = [`${widgetCount} of ${plural(pool.length, noun)} show a review widget${hosts.size ? ` (${[...hosts].sort().join(", ")})` : ""}`, `${bothCount} also carry matching rating markup`];
    if (schemaOnly.length) parts.push(`${plural(schemaOnly.length, "page")} carry rating markup with no visible review widget, which earns no credit`);
    return buildScored({
      score,
      measured: widgetCount,
      label: `${parts.join("; ")}.`,
      evidence: pool,
      urls: [...schemaOnly, ...without].map((p) => p.payload.url),
      confidenceCap: 0.8,
    });
  },
  recommend: (o) =>
    o.measuredLabel.includes("no visible review widget")
      ? "Remove aggregateRating markup from pages that show no reviews, and where reviews exist show them on the page; markup should only describe reviews visitors can see."
      : "Show genuine customer reviews on product and service pages through a review app, and once they are visible add aggregateRating markup with the rating value and review count.",
};

/* ============================ social profiles ============================ */

type SocialKey = keyof PageSignals["social"];

/** A profile link has a path and is not a share button or an intent URL. */
function isProfileLink(url: string): boolean {
  try {
    const u = new URL(url);
    const segments = u.pathname.split("/").filter(Boolean);
    if (!segments.length) return false;
    const first = segments[0].toLowerCase();
    return !["share", "sharer", "sharer.php", "share.php", "intent", "dialog", "plugins"].includes(first) && !u.pathname.toLowerCase().includes("sharer");
  } catch {
    return false;
  }
}

const socialProfiles: RuleDef = {
  id: "authority.social.profiles",
  version: 1,
  category: "authority",
  group: "readiness",
  title: "Links to social profiles are present",
  weight: 1,
  impact: "minor",
  signalFamily: "auth:social",
  methodology:
    "Collects links to social and review profiles found on any crawled page (Facebook, Instagram, TikTok, YouTube, X, Pinterest, LinkedIn, Yelp). A link counts only when it points at a profile path, not a bare domain or a share button. One platform scores 0.33, two 0.67, three or more 1. Whether the profiles are active is not measured, and sameAs consistency is scored under AI discovery, not here.",
  source: "Kija heuristic",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const pages = ctx.bundle.pages();
    if (!pages.length) return buildUnavailable(NO_PAGES);
    const platforms = new Set<SocialKey>();
    for (const p of pages) {
      for (const [k, v] of Object.entries(p.payload.social) as Array<[SocialKey, string | undefined]>) {
        if (v && isProfileLink(v)) platforms.add(k);
      }
    }
    const n = platforms.size;
    const home = ctx.bundle.home();
    return buildScored({
      score: Math.min(1, n / 3),
      measured: n,
      label: n ? `Links to ${plural(n, "social or review profile")} found: ${[...platforms].sort().join(", ")}.` : "No links to social or review profiles were found on the crawled pages.",
      evidence: pages,
      urls: n < 3 && home ? [home.payload.url] : [],
    });
  },
  recommend: () => "Link the business's active social and review profiles (for example Instagram, Facebook, YouTube, and Yelp or Google reviews where relevant) from the site footer, pointing at the profile pages themselves.",
};

/* ============================ local listing ============================ */

const RATING_CREDIT: Record<NonNullable<LocalListing["ratingBand"]>, number> = { above_4_5: 1, "4_to_4_5": 0.8, under_4: 0.4, none: 0 };
const REVIEW_CREDIT: Record<NonNullable<LocalListing["reviewCountBand"]>, number> = { above_500: 1, "100_to_500": 0.85, "25_to_100": 0.6, under_25: 0.3, none: 0 };
const RATING_TEXT: Record<NonNullable<LocalListing["ratingBand"]>, string> = { above_4_5: "above 4.5", "4_to_4_5": "4 to 4.5", under_4: "under 4", none: "no rating" };
const REVIEW_TEXT: Record<NonNullable<LocalListing["reviewCountBand"]>, string> = { above_500: "over 500", "100_to_500": "100 to 500", "25_to_100": "25 to 100", under_25: "under 25", none: "none" };

const localListing: RuleDef = {
  id: "authority.local.listing",
  version: 1,
  category: "authority",
  group: "visibility",
  title: "Local business listing is found and complete",
  weight: 3,
  impact: "major",
  signalFamily: "auth:local-listing",
  methodology:
    "Uses a business listing lookup (for example Google Places) for the business name and location. The score is a weighted average of what the lookup could determine: a matching listing was found (35%), the listing name matches (10%), it links to the website (10%), it is claimed or complete (15%), rating band (15%: above 4.5 = 1, 4 to 4.5 = 0.8, under 4 = 0.4, none = 0) and review count band (15%: over 500 = 1, 100 to 500 = 0.85, 25 to 100 = 0.6, under 25 = 0.3, none = 0). If no matching listing was found the score is 0 and the label says no match was found by the lookup for that name and location, not that no listing exists. Not applicable to online-only businesses unless a listing was found.",
  source: "Kija heuristic scoring; Google Business Profile Help (completeness and verification guidance)",
  needs: [EK.LOCAL_LISTING],
  applicability: (ctx) => {
    const online = ctx.site.businessModel === "national_ecommerce" || ctx.site.businessModel === "online_service";
    const found = ctx.bundle.all(EK.LOCAL_LISTING).some((e) => e.payload.found);
    // Only claim a negative result when a lookup actually ran and found nothing.
    const lookedUp = ctx.bundle.has(EK.LOCAL_LISTING);
    if (online && !found) return { applies: false, reason: `This is an online-only business, so local listing completeness does not apply (${lookedUp ? "the listing lookup found no matching listing" : "no listing lookup was run for it"}).` };
    return { applies: true };
  },
  evaluate: (ctx) => {
    const evd = ctx.bundle.first(EK.LOCAL_LISTING);
    if (!evd) return buildUnavailable("No local listing lookup is available for this business (the places provider is not configured or no lookup ran).");
    const l = evd.payload;
    const conditions = `local-listing|${evd.provenance.provider}|${evd.provenance.location ?? "location not stated"}`;
    if (!l.found) {
      return buildScored({ score: 0, measured: false, label: "No matching business listing was found by the lookup for this business name and location.", evidence: [evd], conditions });
    }
    const parts: Array<{ w: number; v: number }> = [{ w: 0.35, v: 1 }];
    const notes: string[] = [];
    if (l.nameMatches !== undefined) {
      parts.push({ w: 0.1, v: l.nameMatches ? 1 : 0 });
      if (!l.nameMatches) notes.push("the listing name differs from the business name");
    }
    if (l.hasWebsiteLink !== undefined) {
      parts.push({ w: 0.1, v: l.hasWebsiteLink ? 1 : 0 });
      if (!l.hasWebsiteLink) notes.push("the listing has no website link");
    }
    if (l.claimedOrComplete !== undefined && l.claimedOrComplete !== null) {
      parts.push({ w: 0.15, v: l.claimedOrComplete ? 1 : 0 });
      if (!l.claimedOrComplete) notes.push("the listing looks unclaimed or incomplete");
    }
    if (l.ratingBand) {
      parts.push({ w: 0.15, v: RATING_CREDIT[l.ratingBand] });
      notes.push(`rating ${RATING_TEXT[l.ratingBand]}`);
    }
    if (l.reviewCountBand) {
      parts.push({ w: 0.15, v: REVIEW_CREDIT[l.reviewCountBand] });
      notes.push(`reviews ${REVIEW_TEXT[l.reviewCountBand]}`);
    }
    const score = parts.reduce((s, p) => s + p.w * p.v, 0) / parts.reduce((s, p) => s + p.w, 0);
    return buildScored({ score, measured: roundTo(score), label: `A matching business listing was found${notes.length ? `; ${notes.join("; ")}` : ""}.`, evidence: [evd], conditions });
  },
  recommend: (o) =>
    o.measured === false
      ? "Create or claim the Google Business Profile for the business, choose accurate categories, add the website, hours and photos, and verify it."
      : "Complete the business listing: verify ownership, add the website link, hours, services and photos, make the name match the business exactly, and ask satisfied customers for reviews.",
};

/* ============================ backlinks ============================ */

/** Referring domains to score, absolute bands: 0 = 0, 5 = 0.25, 20 = 0.5, 100 = 0.8, 500 or more = 1. */
const BACKLINK_ANCHORS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [5, 0.25],
  [20, 0.5],
  [100, 0.8],
  [500, 1],
];

const backlinkProfile: RuleDef = {
  id: "authority.backlinks.profile",
  version: 1,
  category: "authority",
  group: "readiness",
  title: "Other websites link to this site (third-party estimate)",
  weight: 2,
  impact: "moderate",
  signalFamily: "auth:backlinks",
  methodology:
    "Reads the number of referring domains reported by a third-party backlink provider. Absolute bands are used because no peer benchmark is assumed: 0 scores 0, 5 scores 0.25, 20 scores 0.5, 100 scores 0.8, and 500 or more scores 1, interpolated between. When the provider reports that more than 20% of links look spammy the score is reduced by the excess. This is a third-party estimate, not a Google measurement, link counts differ between providers, and confidence is capped at 0.5.",
  source: "Kija heuristic over a third-party estimate (the provider named in the evidence); Google Search Central: Link best practices for Google",
  needs: [EK.BACKLINKS],
  evaluate: (ctx) => {
    const evd = ctx.bundle.first(EK.BACKLINKS);
    if (!evd) return buildUnavailable("No backlink data is available for this site (the backlink provider is not configured or returned nothing).");
    const b = evd.payload;
    if (b.referringDomains === null) return buildUnavailable("The backlink provider did not report a referring domain count for this site.");
    const base = interpolate(b.referringDomains, BACKLINK_ANCHORS);
    const spam = b.spamShare ?? null;
    const factor = spam !== null && spam > 0.2 ? Math.max(0, 1 - (spam - 0.2)) : 1;
    return buildScored({
      score: base * factor,
      measured: b.referringDomains,
      label: `Third-party estimate: about ${plural(b.referringDomains, "referring domain")}${b.backlinks !== null ? ` and ${b.backlinks} backlinks` : ""}${spam !== null && spam > 0.2 ? `, with ${Math.round(spam * 100)}% of links flagged as spammy` : ""}. Provider estimates differ and are not verified against Google Search Console.`,
      evidence: [evd],
      conditions: `backlinks|${evd.provenance.provider}|third-party estimate`,
      confidenceCap: 0.5,
    });
  },
  recommend: () => "Earn links from relevant local and industry sites: supplier and partner pages, local press, community and trade directories, and useful resources others want to cite; avoid paid link schemes.",
};

/* ============================ security headers ============================ */

type HeaderKey = keyof SecurityHeadersEvidence["headers"];
/** Strict-Transport-Security is deliberately absent: it is scored once, under Technical health. */
const HEADER_WEIGHTS: Array<{ key: HeaderKey; w: number; label: string }> = [
  { key: "content-security-policy", w: 0.3, label: "Content-Security-Policy" },
  { key: "x-content-type-options", w: 0.2, label: "X-Content-Type-Options" },
  { key: "x-frame-options", w: 0.15, label: "X-Frame-Options" },
  { key: "referrer-policy", w: 0.2, label: "Referrer-Policy" },
  { key: "permissions-policy", w: 0.15, label: "Permissions-Policy" },
];

const securityHeaders: RuleDef = {
  id: "authority.security.headers",
  version: 1,
  category: "authority",
  group: "readiness",
  title: "Security response headers are set",
  weight: 0.75,
  impact: "minor",
  signalFamily: "auth:security-headers",
  methodology:
    "Checks the home page response for five security headers and scores the weighted share present: Content-Security-Policy 30%, X-Content-Type-Options 20%, Referrer-Policy 20%, X-Frame-Options 15%, Permissions-Policy 15%. Only presence is checked, not whether the values are well chosen. Strict-Transport-Security is excluded here because it is scored under Technical health. This is a minor trust and hardening signal.",
  source: "OWASP Cheat Sheet Series: HTTP Headers; MDN: HTTP headers",
  needs: [EK.SECURITY_HEADERS],
  evaluate: (ctx) => {
    const evd = ctx.bundle.first(EK.SECURITY_HEADERS);
    if (!evd) return buildUnavailable("Security headers were not checked for this site.");
    const h = evd.payload.headers;
    const score = HEADER_WEIGHTS.reduce((s, x) => s + (h[x.key] ? x.w : 0), 0);
    const missing = HEADER_WEIGHTS.filter((x) => !h[x.key]).map((x) => x.label);
    return buildScored({
      score,
      measured: HEADER_WEIGHTS.length - missing.length,
      label: missing.length ? `${HEADER_WEIGHTS.length - missing.length} of ${HEADER_WEIGHTS.length} security headers are set; missing ${missing.join(", ")}.` : "All five checked security headers are set.",
      evidence: [evd],
      urls: missing.length ? [evd.payload.url] : [],
    });
  },
  recommend: (o) => {
    // Name only what is actually missing: a header the site already sends is not advice.
    const missing = o.measuredLabel.includes("missing ") ? o.measuredLabel.split("missing ")[1].replace(/\.$/, "").split(", ") : [];
    const easy = [
      { label: "X-Content-Type-Options", value: "X-Content-Type-Options: nosniff" },
      { label: "Referrer-Policy", value: "Referrer-Policy: strict-origin-when-cross-origin" },
    ].filter((h) => missing.includes(h.label));
    const list = missing.length ? missing.join(", ") : "Content-Security-Policy, X-Content-Type-Options, Referrer-Policy";
    const how = easy.length
      ? `, starting with ${easy.map((h) => h.value).join(" and ")}, which rarely break a site`
      : missing.includes("Content-Security-Policy")
        ? ", and try Content-Security-Policy in report-only mode first because a strict one can break a site"
        : "";
    return `Add the missing security headers at the server or CDN (${list})${how}.`;
  },
};

/* ============================ payment and trust badges ============================ */

const paymentBadges: RuleDef = {
  id: "authority.badges.payment-trust",
  version: 2,
  category: "authority",
  group: "readiness",
  title: "Secure payment and trust badges are shown on commerce pages",
  weight: 1.5,
  impact: "moderate",
  signalFamily: "auth:payment-badges",
  methodology:
    "Applies only when the site shows commerce signals (it sells online, or the crawl found product, cart or checkout pages or add to cart controls). Looks at crawled product, cart and checkout pages for recognisable payment or trust badges. Each page scores 0 with none, 0.8 with one and 1 with two or more; cart and checkout pages count double. Badges are a reassurance cue and are not proof of a secure checkout. When no cart or checkout page was read and no badge is visible on the product pages, the check is unavailable: payment is usually shown in a cart or checkout that was not examined, so a missing badge on a product page is not evidence about it.",
  source: "Kija heuristic",
  needs: [EK.PAGE],
  applicability: (ctx) => {
    // With no crawled pages at all there is no evidence to call the site non-commerce: let evaluate report it as unavailable.
    if (!ctx.bundle.pages().length) return { applies: true };
    return hasCommerceSignals(ctx) ? { applies: true } : { applies: false, reason: "No commerce signals were found, so payment and trust badges do not apply." };
  },
  evaluate: (ctx) => {
    const pages = ctx.bundle.pages().filter((p) => ["product", "cart", "checkout"].includes(p.payload.pageType));
    if (!pages.length) return buildUnavailable("No product, cart or checkout page was crawled, so payment and trust badges could not be checked.");
    let weightSum = 0;
    let sum = 0;
    const lacking: PageEv[] = [];
    const seen = new Set<string>();
    for (const p of pages) {
      const n = p.payload.commerce.paymentBadges.length;
      const w = p.payload.pageType === "product" ? 1 : 2;
      const v = n === 0 ? 0 : n === 1 ? 0.8 : 1;
      weightSum += w;
      sum += w * v;
      p.payload.commerce.paymentBadges.forEach((b) => seen.add(b));
      if (n === 0) lacking.push(p);
    }
    // No badge on the product pages is not evidence about a checkout nobody looked at (often a platform-hosted page).
    const sawCheckout = pages.some((p) => p.payload.pageType === "cart" || p.payload.pageType === "checkout");
    if (!sawCheckout && seen.size === 0) return buildUnavailable("No payment badges were visible on the product pages read, and the cart and checkout were not examined, so payment and trust badges cannot be judged.");
    return buildScored({
      score: sum / weightSum,
      measured: pages.length - lacking.length,
      label: `${pages.length - lacking.length} of ${plural(pages.length, sawCheckout ? "product, cart or checkout page" : "product page")} show payment or trust badges${seen.size ? ` (${[...seen].sort().join(", ")})` : ""}.`,
      evidence: pages,
      urls: lacking.map((p) => p.payload.url),
    });
  },
  recommend: () => "Show the accepted payment method logos and any security or guarantee badges near the add to cart button, in the cart and at checkout, using only badges that genuinely apply.",
};

/* ============================ brand story ============================ */

const NAMED_PEOPLE_PATTERNS: RegExp[] = [
  /\b(?:[Ff]ounded|[Ss]tarted|[Cc]reated|[Oo]wned|[Oo]pened|[Ll]aunched|[Ll]ed|[Rr]un)\b[^.]{0,40}\bby\s+[A-Z][a-z]+/,
  /[A-Z][a-z]+\s+[A-Z][a-z]+,?\s+(?:[Ff]ounder|[Cc]o-[Ff]ounder|[Oo]wner|CEO|[Cc]hef|[Dd]irector|[Pp]rincipal)\b/,
  /\b(?:[Ff]ounder|[Cc]o-[Ff]ounder|[Oo]wner|CEO|[Cc]hef|[Dd]irector|[Pp]rincipal)[,:]?\s+[A-Z][a-z]+\s+[A-Z][a-z]+/,
  /\b(?:I'm|I am|My name is)\s+[A-Z][a-z]+/,
  /\b[Mm]eet\s+(?:our\s+)?(?:the\s+)?(?:[Tt]eam|[Ff]ounders?|[Ss]taff|[A-Z][a-z]+)/,
  /\bDr\.?\s+[A-Z][a-z]+/,
];

const brandStory: RuleDef = {
  id: "authority.brand.story",
  version: 1,
  category: "authority",
  group: "readiness",
  title: "An about page tells the brand story and names the people",
  weight: 0.75,
  impact: "minor",
  signalFamily: "auth:brand-story",
  methodology:
    "Looks at the crawled about or story page. Depth is 60% of the score: 50 words or fewer scores 0 and 250 words or more scores 1, linear between. Named people are 40%: the page text sample mentions a founder, owner or team member by name or a 'meet the team' section, or structured data carries a Person or founder. A missing about page is already counted under trust pages, so here it makes the rule unavailable rather than being penalised twice. Only the first 1,200 characters of text are sampled, so named-people detection can miss people mentioned lower down.",
  source: "Kija heuristic",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const pages = ctx.bundle.pagesOfType("about");
    if (!pages.length) return buildUnavailable("No about or story page was crawled, so the brand story could not be assessed (a missing about page is counted under trust pages).");
    const words = Math.max(...pages.map((p) => p.payload.wordCount));
    const text = pages.map((p) => p.payload.textSample).join(" ");
    const schemaPerson = ctx.bundle.pages().some((p) => p.payload.structuredData.items.some((i) => i.type.includes("Person") || i.props.includes("founder")));
    const named = schemaPerson || NAMED_PEOPLE_PATTERNS.some((re) => re.test(text));
    const depth = linear(words, 50, 250);
    const score = 0.6 * depth + 0.4 * (named ? 1 : 0);
    return buildScored({
      score,
      measured: words,
      label: `The about page has ${plural(words, "word")} and ${named ? "names the people behind the business" : "does not appear to name the founder or team"}.`,
      evidence: pages,
      urls: score < 0.95 ? pages.map((p) => p.payload.url) : [],
    });
  },
  recommend: (o) =>
    `Expand the about page into a real story (why the business started, what it stands for, where it operates) and name the founder or team with a photo and role${o.affectedUrls.length ? " on the page listed" : ""}.`,
};

/**
 * Checks that look for something normally in the footer. When the home page was cut at the read limit, a poor result is
 * "not read", not "not there": a low score becomes unavailable, and a middling one says it may understate the site.
 */
function guardCutOffFooter(rule: RuleDef): RuleDef {
  return {
    ...rule,
    evaluate: (ctx) => {
      const o = rule.evaluate(ctx);
      if (o.status !== "scored" || o.score >= 1 || !homeTailMissing(ctx)) return o;
      if (o.score < 0.5) return buildUnavailable("The home page was larger than the read limit, so its footer, where this is usually found, was not read; a missing result cannot be judged.");
      return { ...o, measuredLabel: `${o.measuredLabel.replace(/\.?$/, ".")} The end of the home page was not read, so this may understate the site.` };
    },
  };
}

export const AUTHORITY_RULES: RuleDef[] = [
  guardCutOffFooter(trustPages),
  contactCompleteness,
  reviewSignals,
  guardCutOffFooter(socialProfiles),
  localListing,
  backlinkProfile,
  securityHeaders,
  guardCutOffFooter(paymentBadges),
  brandStory,
];
