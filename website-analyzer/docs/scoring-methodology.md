# Scoring methodology

The **KIJA Digital Growth Score** describes how well a website helps a business be found, understood, trusted and chosen. This page is the plain account of how it is computed. The public version, with the full method text for every rule, is the `/methodology` page. Every rule, weight and profile is listed in [scoring-rules.md](scoring-rules.md), generated from the code.

Current version: **`kgs-1.1.0`**. Any change to a weight, band, threshold or rule meaning raises the version. A report keeps the version it was built with.

Version history:

- `kgs-1.1.0`: corrections found by reviewing the first pilot report against its own data. The broken-link check ignores the CDN's own plumbing (`/cdn-cgi/`). The trust-pages check counts a link to a help centre outside the site. The variant-selection check looks at garments first and the checkout-trust check is unavailable when no checkout was reached. The lazy-hero check says it is a page-order estimate and caps its confidence. Server response time is reconciled with the crawler's own timings when a single lab run caught a slow first request. The hero-delivery check is compared only between sites that were read the same way. Comparison scores are published only when the shared checks cover enough of the weight (60% overall, 50% per category). Coverage wording now says it is the share of the score's weight backed by measured checks. The FAQ check also reads question labels on accordion buttons, the usual way a store lays out an FAQ. When a comparison counts how many checks a business leads, trails or ties, a thing observed from two categories (reviews, checkout trust, contact action) counts once; every rule keeps its own weight in the scores.

  Found by re-measuring and auditing the second report (all folded into `kgs-1.1.0`, which has not been released; each changed rule carries `version: 2`):
  - **What a page cannot show is not reported as what it lacks.** The payment-badge check is unavailable when no cart or checkout was read and no badge is seen. The trust-pages, social-profile and payment-badge checks are unavailable when the page was cut off before its footer. A product-option form (`/add_to_cart`) is not a contact form; a form is a contact form only by its fields and its own words. The FAQ check counts H2 and H3 questions and accordion questions on the page and no longer estimates.
  - **Product pages are read as the platform serves them.** The completeness check scores the words in the product's own description, and leaves out stock information for a store whose items are made to order. The product-answers check leaves out availability for the same stores. The size-guide check looks at garments only. The variant-selection check reads option groups and the purchase area, not the whole page.
  - **A noindex finding is weighed by kind of page.** The score is 40% the average over the kinds of page read and 60% the worst kind, so a catalogue blocked from end to end is not diluted by how many other pages were read. The report names the pages left out of the on-page checks.
  - **A hosted storefront's own hosts are not counted against it.** The third-party weight check leaves out bytes from the hosts the detected platform runs itself, says so, and recommends only for the scripts that remain. Every recommendation that edits templates, headings, structured data, footers or review apps says "if the platform allows the change".
  - **Single measurements are marked as single.** A lab result that is one run rather than a median of several is capped at 60% confidence. Server response time is checked against the crawler's own request to the same page, for both devices.
  - **Wording.** The accessibility finding names the rules the scan found. The security-header advice names the headers that are missing.

  Found by auditing how the report counts and ranks (not rule meanings; the same scores come out):
  - A category the comparison had too few shared checks for is "Not compared", not "Not measured", and the report names who lacked the checks.
  - Category scores use every shared rule, so a thing judged under two categories counts in both; the tables show it once, and the report says how many rules and how many distinct things that is.
  - Opportunity stake uses the published category weights split over the checks that apply, so a measured failure in a category left out of the score keeps its weight and a thinly measured category does not hand its whole weight to one check. It is a ranking index, and says so when the overall score is withheld.
  - A card for a thing judged under two categories follows the heavier check, the one the tables show, and quotes only that check's peer scores.
- `kgs-1.0.0`: first version.

## Principles

1. **Deterministic.** The same rules, evidence, profile and timestamp always produce the same score. Scoring and rule code never reads the clock or a random number (a test enforces this). A language model may classify a business or write wording; it never touches a number.
2. **Missing is not zero.** A check that could not be measured is *unavailable*. A check that does not apply to this kind of business is *not applicable*. Neither is scored, and both are listed in the report.
3. **No double counting.** Every rule names the signal it reads (its *signal family*). A signal family may belong to one category only. The registry refuses to load if one is in two, so SEO, AEO and GEO cannot count the same fact twice. A few facts matter to two categories on purpose (customer reviews bear on both trust and conversion), so each category has its own rule and weight. Wherever the report counts checks ("trails on 21"), those twins count once.
4. **Everything is traceable.** A scored rule carries its measured value, the evidence it read, a confidence, the time, the method text and where the standard comes from (an official guide, a specification, or "Kija heuristic").
5. **Coverage is shown, and low coverage suppresses the number.** A score built from too little is not shown at all.

## Categories and weights

| Category | Base weight |
| --- | --- |
| Search visibility (SEO) | 25 |
| Technical health | 15 |
| Answer readiness (AEO) | 10 |
| AI discovery (GEO) | 10 |
| Design and brand | 15 |
| Conversion and journey | 15 |
| Authority and trust | 10 |

The base weights sum to 100. An **industry profile** moves them where the way customers find and choose that kind of business justifies it (a home-services business leans on local search and trust; an apparel store on design and conversion). Each profile sums to 100, every weight is a whole number from 5 to 30, and each profile's reasoning is published. There are 13 profiles, listed in [scoring-rules.md](scoring-rules.md). Rule-level adjustments (modest multipliers, and rules that plainly cannot apply, such as cart checks for a law firm) live in `src/engine/industry/tuning.ts`, each with its reason.

Industry classification is deterministic first (structured data, vocabulary where a business describes itself, commerce signals), with every point of the tally kept as evidence. A staff correction is kept with who and when. A model may refine an uncertain result only.

## How a rule is scored

A rule reads evidence and returns one of three outcomes.

| Outcome | Meaning |
| --- | --- |
| scored | A value from 0 to 1, the measured value, a plain sentence about it, the evidence ids, affected URLs, a confidence from 0 to 1, and the test conditions |
| unavailable | The evidence it needs is missing, with the reason |
| not applicable | It does not apply to this business, with the reason |

Each rule has a **weight** within its category and an **impact** (minor, moderate, major). Severity of a finding comes from how far short the rule fell times its impact: under a 15% shortfall is informational; otherwise the shortfall is multiplied by 0.6, 0.85 or 1, and 0.3, 0.5 and 0.9 mark medium, high and critical.

## From rules to the overall score

1. **Category score** = 100 × the weighted points of the scored rules ÷ the weight of the scored rules.
2. **Category coverage** = weight of scored rules ÷ weight of all applicable rules. Below **50%** the category shows no score and says why.
3. A category with *nothing* that applies is left out of the denominator, not scored as zero.
4. **Overall score** = the profile-weighted mean of the category scores that exist, rounded to a whole number.
5. **Overall coverage** = the weight-weighted mean of category coverage over the categories in play. Below **60%** the overall score is withheld, and the report says how much was measured and what is missing.
6. A score built from less than everything is marked **partial**.

### Bands

| Score | Band |
| --- | --- |
| 90 to 100 | Exceptional |
| 80 to 89 | Strong |
| 65 to 79 | Competitive but improvable |
| 50 to 64 | Significant opportunities |
| Below 50 | Substantial digital weaknesses |

The bands are Kija's own descriptive labels. They are not Google ratings and promise nothing about rankings.

### Confidence

Confidence is overall coverage times the weight-weighted mean of the rule confidences. It reads *high* from 0.75, *medium* from 0.5, otherwise *low*. If any demo data touched the score, confidence is capped at 0.4, and the score is marked not live.

### Three readings, never blended

The same rules also roll up into **readiness** (is the site well built), **visibility** (are we seen in search and AI answers) and **commercial** (does the site help someone enquire or buy). They are shown side by side and never merged into one number.

## Comparison

Two sites are compared only on checks that **both** have measured, under matching test conditions (same device, same method), using the **subject's** weights for everyone. A peer that could not be measured well, for example a store behind bot protection or a page that did not render fully, is listed as *not comparable*. It is never scored on whatever happened to load.

Peer relevance is separate from performance. The **Competitor Relevance Score** weighs product or service similarity (30), geographic market (20), business model (20), customer and pricing position (15) and search-intent overlap (15). National e-commerce shifts weight from geography to the others. A component that could not be measured is left out and the rest are renormalised, and the result says so. Peers are classed *direct*, *search* or *aspirational*; at most two aspirational references are used and a gap to one is never presented as a shortfall against equals.

## Not part of the score

- **Business Potential Gap** ranks sales leads (established business, weak digital execution). It is inferred only from observed signals and is kept apart from the score.
- **Revenue Opportunity Simulator**: scenario arithmetic from inputs a person supplies. No baseline is ever invented; every input carries its origin; results are labelled estimates and never a guarantee.
- **Effort** of a fix is a visible Kija planning heuristic, overridable per rule.
- **Relevance** of a competitor, as above.

## What the score is not

It does not predict rankings, traffic or revenue. It is not a Google score. It measures observable properties of a site at a point in time, with the limits stated beside each number.
