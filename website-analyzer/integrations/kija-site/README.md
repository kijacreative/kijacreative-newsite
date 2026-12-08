# Adding the analyzer to the Kija home page

The analyzer sits on kijacreative.com as a section directly below the hero: a real headline and lead-in in the page,
and the form in an isolated frame served by the analyzer.

**On the Kija home page this is already done.** The section is part of the site's own source, in the same repository
as this folder:

| Part | Where |
| --- | --- |
| Markup (`analyzerSection()`), placed between the hero and the Signal section | `src/pages/home-b.js` |
| Styles (`.kb-analyzer*`, design tokens only) | `src/global.css` |
| The analyzer's address: `site.analyzer.origin`, default `https://analyze.kijacreative.com`, override with the `KIJA_ANALYZER_ORIGIN` build variable. A **production** build (`VERCEL_ENV=production`) leaves the section out until that variable is set, so merging does not publish a link to a host nobody operates yet. Preview and local builds show it with the default. | `src/data/site.js` |
| Placement and loader check (runs in `npm run check`) | `scripts/check.mjs` |

`analyzer-section.html` in this folder is the host-neutral version of the same section, for any other page or site.
Nothing here deploys anything: the analyzer is a separate deployment, and `analyze.kijacreative.com` is a proposed
host name that nothing answers on yet.

## What to set up

1. For the Kija home page, point `site.analyzer.origin` (or `KIJA_ANALYZER_ORIGIN` in the build environment) at the
   deployed analyzer, staging first. For another page, paste `analyzer-section.html` below its hero and point both URLs
   at the analyzer's host.
2. If the site sends a Content-Security-Policy, allow the analyzer in `frame-src` and `script-src`:
   `frame-src https://analyze.kijacreative.com; script-src ... https://analyze.kijacreative.com`.
3. On the analyzer, set `EMBED_ALLOWED_ORIGINS` to the Kija site's origins, for example
   `https://kijacreative.com https://www.kijacreative.com`. Only `https://` origins are accepted. With the list empty,
   nothing may frame the embed. The list is read on every request, so a change takes effect at once and needs no
   rebuild. Every other page on the analyzer refuses to be framed regardless.

## What it does

- The frame holds one input and one button. The visitor types an address, the frame starts the scan through
  `POST /api/v1/public/scans`, and the whole browser window then goes to the private result page on the analyzer.
  The result is never shown inside the frame.
- `embed.js` adds one lazy-loaded iframe and resizes it from height messages. It accepts a message only from its own
  frame and its own origin, and only a number. It reads nothing from the host page and sets no cookies.

## Search, accessibility and speed

- The headline and the lead-in are text in the Kija page, so they are indexed and read by screen readers. The frame
  has a title.
- The container reserves 190 px (285 px when it is narrower than 520 px), a little above the form's measured height
  (165 to 184 px in one row, depending on whether the fine print wraps; 255 to 277 px when the field and button stack, which
  happens below a width of about 510 px), so nothing shifts when the frame appears. A test page measured no added layout
  shift at 280 to 1280 px viewports. An error message adds about 40 px after the visitor acts. Set `data-initial-height` on the
  script tag to override the starting height.
- The frame is lazy, and the script is deferred and about 1 KB, so neither blocks the first paint.
- Without JavaScript, or if the loader never arrives (blocked, host down), the reserved box shows a plain "Analyze my
  website" link to the analyzer instead of a hole. The link stays until the loader reports the form is really there (it
  sets `data-kgi-ready` on the mount after the first valid height message from the frame). If the frame is added but is
  refused (this site's origin is missing from `EMBED_ALLOWED_ORIGINS`), is down or never reports, the frame stays hidden
  and the link stays visible. Deploy the analyzer before, or together with, a site build that includes the section: the
  site's styles rely on that marker, which older copies of `embed.js` do not set.

## Check it before launch

1. Open the staging page and confirm the form appears below the hero with no jump.
2. Enter an address, confirm the window moves to a `/scan/...` page, and confirm that page loads fully.
3. Run Lighthouse on the page before and after (and refresh the footer figures with `npm run vitals` once the frame is live,
   because the frame adds weight to the home page) and compare Largest Contentful Paint, Cumulative Layout Shift and Total
   Blocking Time.
4. Confirm the analyzer pages are not in the site's sitemap and do not appear in search (they send `noindex`).

Production DNS is not touched by any of this. The host name above is a proposal.
