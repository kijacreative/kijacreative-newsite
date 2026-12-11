import type { CategoryId } from "../scoring/types";

export type Effort = "small" | "medium" | "large";

/**
 * Effort is a Kija planning heuristic, not a measurement: how much work the typical fix takes for a
 * small business site. It is deliberately simple and visible, and an administrator can override it per rule.
 * First matching pattern wins; the category default applies otherwise.
 */
const PATTERNS: Array<[RegExp, Effort]> = [
  [/(^|\.)(title|meta|heading|h1|canonical|alt|og|hreflang|robots|sitemap|favicon|viewport|redirect|broken|https|hsts|security|mixed)/, "small"],
  [/(^|\.)(structured|schema|shipping|returns|size|price|contact|trust|policy|policies|review|rating|social|hours|booking|cta|badges)/, "small"],
  [/(^|\.)(content|depth|thin|internal|duplicate|answer|question|faq|comparison|guide|entity|mention|citation)/, "medium"],
  [/(^|\.)(lcp|cls|tbt|inp|fcp|ttfb|payload|javascript|js|render|third|font|image|cache|compress|parity)/, "medium"],
  [/(^|\.)(a11y|accessib)/, "medium"],
  [/(^|\.)(backlink|referring|listing|authority|brand|story|about)/, "large"],
];
const DEFAULTS: Record<CategoryId, Effort> = { seo: "small", technical: "medium", aeo: "medium", geo: "medium", design: "large", conversion: "medium", authority: "large" };

export function effortFor(ruleId: string, category: CategoryId, overrides: Record<string, Effort> = {}): Effort {
  if (overrides[ruleId]) return overrides[ruleId];
  if (category === "design") return "large";
  for (const [re, e] of PATTERNS) if (re.test(ruleId)) return e;
  return DEFAULTS[category];
}

export const FEASIBILITY: Record<Effort, number> = { small: 0.9, medium: 0.6, large: 0.3 };

/**
 * On a hosted storefront the owner works inside someone else's templates. Page structure, headings, structured data,
 * indexing settings, response headers, the footer, the checkout and the help and legal pages belong to the platform,
 * so a fix to these depends on what the platform allows. Copy, product listings, brand and off-site presence stay
 * the owner's.
 */
const PLATFORM_CONTROLLED = new RegExp(
  [
    "^technical\\.",
    "^conversion\\.",
    // Page structure and what the templates emit: titles, descriptions, headings, canonicals, structured data, social previews, links.
    "^seo\\.(?:indexability|canonical|schema|meta|title|social\\.opengraph|hreflang|robots|sitemap|structured|headings|h1|duplicate|links)",
    // Help and legal pages, payment and trust marks, the footer, review apps, security headers, contact details.
    "^authority\\.(?:trust|security|badges|contact|social|reviews)",
    // A question-and-answer section and its structured data, and the files that tell AI crawlers what they may read.
    // The sentence on the home page that says who, what and where is the owner's copy, so it is not here.
    "^aeo\\.faq",
    "^geo\\.access",
  ].join("|"),
);
export const isPlatformControlled = (ruleId: string): boolean => PLATFORM_CONTROLLED.test(ruleId);
