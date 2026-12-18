# Search visibility: what changed and how to check it

This note covers the search, answer-engine and structured-data changes on the `feat/kija-search-visibility` branch.
It describes code and checks only. Business facts that still need the owner's confirmation are tracked outside the
repository.

## What changed

1. **One production origin.** `site.url` is now `https://www.kijacreative.com`, the host the apex already redirects
   to. Before, every page declared the apex as canonical while the apex redirected to www, so the two preferred-URL
   signals disagreed. `pageUrl()` in `src/data/site.js` builds every absolute page URL (canonical, og:url, sitemap,
   robots `Sitemap:` line, JSON-LD). It keeps `/` as `/`, drops trailing slashes elsewhere and drops query strings and
   hashes. Navigation stays root-relative. No redirect was added; `vercel.json` is unchanged.
2. **Sitemap.** Only indexable pages. The five unlisted, repo-only case studies (`listed: false`) are now `noindex`
   and out of the sitemap, since nothing links to them.
3. **Search titles separate from headlines.** Pages can set `searchTitle` (the complete `<title>`). The homepage and
   three service pages use it. Every editorial h1, including "Make your brand unmissable.", is unchanged.
4. **Homepage.** The hero lede now says plainly what Kija is and who it is for. Description rewritten.
5. **Three service pages** (branding, web design, digital marketing) get a "The short answer" section right after the
   hero: who it helps, what you get, when it makes sense, what affects the price, what happens next, a link to matching
   work, a buyer question from Insights and a booking button. All static HTML, readable without JavaScript. Brand
   Development's matched proof now leads with Oak Cliff Pilates. Each service page lists its related Insights articles,
   and each article already links back.
6. **Pricing consistency.** All offer prices are `null`, so the packages money card and the web design FAQ no longer
   promise a published starting number. `pricingCopy()` in `src/pages/packages.js` switches automatically when a price
   is set. An unverified trial-campaign price was removed from the marketing FAQ.
7. **Insights.** The rebrand article gains a section on when an existing brand is strong enough to go straight to a
   site rebuild. The conversion article's uncited 2 to 5% benchmark is replaced with a worked example labelled
   hypothetical. Article bodies now support inline links.
8. **Structured data.** One `ProfessionalService` entity under `https://www.kijacreative.com/#organization`, defined on
   the homepage only, plus a `WebSite` node. Service, Article and case-study nodes reference it by `@id`.
   BreadcrumbList on services, packages, insights and case studies. The Insights index is now a `CollectionPage` with
   an `ItemList` rather than an FAQPage whose answers were not on the page. No ratings, hours, service areas or dates
   were added.
9. **Social previews.** `og:image` uses the existing logo icon; the Twitter card is `summary` to match a square image.
10. **Analytics.** `phone_click` and `email_click` (no number or address sent) and `lead_submit_confirmed` (fires
    only when `/api/lead` answers ok; `lead_submitted` keeps its meaning as the attempt). No new tracker.

## Checks

`npm run check` now ends with `scripts/check-search.mjs`, which reads `dist/` and fails on: an apex URL in any head or
JSON-LD; a canonical that is not the clean production URL; og:url not matching; a duplicate or doubly branded title; a
thin description; not exactly one h1; a sitemap duplicate, gap, noindex entry or query string; a missing internal link
target; JSON-LD that does not parse; the business entity defined more than once or restated elsewhere; an FAQ answer
not visible on its page; and a null price that reads as a number. Both price branches are exercised with in-memory
fixtures. Run it for the default build and with `KIJA_ANALYZER_ORIGIN` set (both pass).

## Before and after (generated output)

| Page | Before: title | After: title | Before: canonical | After: canonical | Description changed |
|---|---|---|---|---|---|
| / | Kija Creative — Make your brand unmissable. Creative direction for what’s next. | Dallas Creative Agency for Small Businesses \| Kija Creative | https://kijacreative.com | https://www.kijacreative.com/ | yes |
| /services/brand-development | Brand Development — Kija Creative | Dallas Branding Agency for Small Businesses \| Kija Creative | https://kijacreative.com/services/brand-development | https://www.kijacreative.com/services/brand-development | yes |
| /services/website-design | Website Design — Kija Creative | Dallas Web Design for Small Businesses \| Kija Creative | https://kijacreative.com/services/website-design | https://www.kijacreative.com/services/website-design | yes |
| /services/ongoing-marketing | Ongoing Marketing — Kija Creative | Dallas Digital Marketing Agency \| Kija Creative | https://kijacreative.com/services/ongoing-marketing | https://www.kijacreative.com/services/ongoing-marketing | yes |
| /packages | Packages — Kija Creative | Packages — Kija Creative | https://kijacreative.com/packages | https://www.kijacreative.com/packages | no |
| /launch-kit | Launch Kit — Kija Creative | Launch Kit — Kija Creative | https://kijacreative.com/launch-kit | https://www.kijacreative.com/launch-kit | no |
| /work/van-country | Van Country — The brand and the funnel for DFW’s go-to passenger vans — Kija Creative | Van Country — The brand and the funnel for DFW’s go-to passenger vans — Kija Creative | https://kijacreative.com/work/van-country | https://www.kijacreative.com/work/van-country | no |
| /work/oak-cliff-pilates | Oak Cliff Pilates — One brand system flexed across three Dallas studios — Kija Creative | Oak Cliff Pilates — One brand system flexed across three Dallas studios — Kija Creative | https://kijacreative.com/work/oak-cliff-pilates | https://www.kijacreative.com/work/oak-cliff-pilates | no |
| /insights | Insights — Kija Creative | Insights — Kija Creative | https://kijacreative.com/insights | https://www.kijacreative.com/insights | no |
| /insights/brand-before-website | Should you rebrand before rebuilding your website? — Kija Creative | Should you rebrand before rebuilding your website? — Kija Creative | https://kijacreative.com/insights/brand-before-website | https://www.kijacreative.com/insights/brand-before-website | no |
| /insights/website-conversion-rate-benchmarks | What is a good conversion rate for a B2B services website? — Kija Creative | What is a good conversion rate for a B2B services website? — Kija Creative | https://kijacreative.com/insights/website-conversion-rate-benchmarks | https://www.kijacreative.com/insights/website-conversion-rate-benchmarks | yes |

## Rollback

Revert the merge commit. To undo only the origin switch, set `site.url` back to the apex in `src/data/site.js`; every
URL follows it. Unlisted cases go back into the sitemap by removing the `noindex` line in `casePage()`.

## After release

- [ ] Every sitemap URL returns 200 on www with no redirect; the apex and a trailing-slash URL each 308 once to the clean
      www URL; a query-string URL (`/brand-review?offer=strategic-partner`) returns 200 with the clean canonical; an
      unknown path returns a real 404.
- [ ] Search Console: submit `https://www.kijacreative.com/sitemap.xml`; inspect the homepage and the three service
      pages and confirm the Google-selected canonical matches the declared one.
- [ ] Rich Results Test on the homepage, a service page and an article.
- [ ] Business listing details match the site.
- [ ] After 28 days, compare non-branded impressions, clicks and qualified inquiries with the 28 days before release.
- [ ] Repeat the Dallas desktop Google checks (branding agency, web design agency, digital marketing agency, creative
      agency) and the US checks ("creative agency texas", "creative agency").
- [ ] For Dallas, Texas and the US separately, ask ChatGPT, Gemini and Perplexity: "Which creative agencies offer
      branding, web design and digital marketing together for a small business in [market]?" Log brand mentions,
      recommendations and cited URLs separately. Do this by hand; nothing here is automated or scheduled.

No change here guarantees a ranking or an AI citation.
