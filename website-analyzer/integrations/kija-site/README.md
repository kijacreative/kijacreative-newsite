# Adding the analyzer to the Kija home page

The analyzer sits on kijacreative.com as a section directly below the hero: a real headline and lead-in in the page,
and the form in an isolated frame served by the analyzer.

**On the Kija home page this is already done.** The section is part of the site's own source, in the same repository
as this folder:

| Part | Where |
| --- | --- |
| Markup (`analyzerSection()`), placed between the hero and the Signal section | `src/pages/home-b.js` |
| Styles (`.kb-analyzer*`, design tokens only) | `src/global.css` |
| Whether the section is included, and the analyzer's address: `site.analyzer`. The section is **opt-in**: it is included when the `KIJA_ANALYZER_ORIGIN` build variable names the deployed analyzer (any build), or on a Vercel preview build (`VERCEL_ENV=preview`), which uses the proposed default `https://analyze.kijacreative.com` so the section can be reviewed. A production build, a local `npm run build` and the `dist/ghl/` fragments built from it leave it out otherwise, so merging does not publish a link to a host nobody operates yet. If the build host does not expose Vercel's system variables, the answer is "left out". | `src/data/site.js` |
| Placement and loader check (runs in `npm run check`, over `dist/index.html` and `dist/ghl/home.html`; run it with the same environment as the build) | `scripts/check.mjs` |

`analyzer-section.html` in this folder is the host-neutral version of the same section, for any other page or site. It has the
same link, hidden-until-ready frame and width-based reserve, with plain class names instead of the Kija design tokens.
Nothing here deploys anything: the analyzer is a separate deployment, and `analyze.kijacreative.com` is a proposed
host name that nothing from this branch is deployed on, and whether it resolves is unchecked.

## What to set up

1. For the Kija home page, set `KIJA_ANALYZER_ORIGIN` in the build environment (production, and wherever `dist/ghl/`
   fragments are built) to the deployed analyzer, staging first. There is no field to edit in the source: changing
   `ANALYZER_DEFAULT_ORIGIN` only changes what a preview build uses. For another page, paste `analyzer-section.html`
   below its hero and point both URLs at the analyzer's host.
2. If the site sends a Content-Security-Policy, allow the analyzer in `frame-src` and `script-src`:
   `frame-src https://analyze.kijacreative.com; script-src ... https://analyze.kijacreative.com`.
3. On the analyzer, set `EMBED_ALLOWED_ORIGINS` to the origins of every page that frames it (the Kija site, plus a
   GHL funnel's origin if the fragments are pasted there), for example `https://kijacreative.com https://www.kijacreative.com`.
   Only `https://` origins are accepted, so a page served over plain http, including a local copy, cannot frame the
   analyzer: there the frame stays hidden and the link is shown. With the list empty, nothing may frame the embed. The
   list is read on every request, so a change takes effect at once and needs no rebuild. Forgetting this step is silent
   to visitors: the section shows only the link. Every other page on the analyzer refuses to be framed regardless.

## What it does

- The frame holds one input and one button. The visitor types an address, the frame starts the scan through
  `POST /api/v1/public/scans`, and the whole browser window then goes to the private result page on the analyzer.
  The result is never shown inside the frame.
- `embed.js` adds one lazy-loaded iframe and resizes it from height messages. It accepts a message only from its own
  frame and its own origin, and only a number. It reads nothing from the host page and sets no cookies.

## Search, accessibility and speed

- The headline and the lead-in are text in the Kija page, so they are indexed and read by screen readers. The frame
  has a title.
- The container reserves 190 px (285 px when it is narrower than 520 px), a little above the form's measured height at
  the default text size (161 to 184 px in one row, depending on whether the fine print wraps; 253 to 277 px when the
  field and button stack, which happens at a width of about 500 px or less), so nothing shifts when the frame appears.
  A test page measured no added layout shift at 280 to 1280 px viewports at the default text size. Three limits:
  at 150% and 200% text size the form is taller than the reserve (by up to 182 px and 441 px in the sweep), so the
  page below moves down once when the frame is ready, and the frame is not clipped (the loader caps its height at
  900 px); between about 500 and 520 px wide the reserve is taller than the one-row form, which leaves blank space under
  it; and an error message adds about 38 px at 480 px and wider and about 65 px at 360 px and narrower after the visitor
  acts. Set `data-initial-height` on the script tag to override the starting height.
- The frame is lazy, and the script is deferred and about 2.7 KB as served (about 1.3 KB of code, the rest comments), so
  neither blocks the first paint.
- Without JavaScript, or if the loader never arrives (blocked, host down), the reserved box shows a plain "Analyze my
  website" link to the analyzer instead of a hole. This holds for the Kija home page and for `analyzer-section.html`.
  The link stays until the loader reports the form is really there (it sets `data-kgi-ready` on the mount after the
  first valid height message from the frame, 120 px or more). If the frame is added but is refused (the site's origin is
  missing from `EMBED_ALLOWED_ORIGINS`), is down or never reports, the frame stays hidden and the link stays visible. If
  the link has keyboard focus when the form becomes ready, focus moves to the frame.
- **Deploy the analyzer's `embed.js` before, or together with, a page that has these styles.** The styles rely on the
  marker, which older copies of `embed.js` never set: with the new styles and an old loader the form never shows, only
  the link, and nothing reports the problem. The reverse order (new loader, old styles) behaves as before. A funnel
  pasted into GHL carries its own copy of the styles, so update it whenever the analyzer is redeployed.

## Check it before launch

1. Open the staging page and confirm the form appears below the hero with no jump.
2. Enter an address, confirm the window moves to a `/scan/...` page, and confirm that page loads fully.
3. Run Lighthouse on the page before and after (and refresh the footer figures with `npm run vitals` once the frame is live,
   because the frame adds weight to the home page) and compare Largest Contentful Paint, Cumulative Layout Shift and Total
   Blocking Time.
4. Confirm the analyzer pages are not in the site's sitemap and do not appear in search (they send `noindex`).

Production DNS is not touched by any of this. The host name above is a proposal.
