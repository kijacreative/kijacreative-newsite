# Putting the analyzer on the Kija website

The analyzer sits on the Kija site in three places: the home page directly below the hero, the Test Your Signal page above the brand test (with the signal screen beside both), and its own noindex campaign landing page, `/website-check`. Each is a section: the headline and lead-in are ordinary text in the Kija page, and the form is a small isolated frame served by the analyzer. The sections are part of the Kija site's source (`src/templates/analyzer.js` for the frame they share, `src/pages/home-b.js`, `src/pages/capture.js` and `src/pages/website-check.js` for the three placements, `src/global.css` and `src/data/site.js`, at the root of this repository), and the steps, the host-neutral snippet and the pre-launch checks are in [`integrations/kija-site/`](../integrations/kija-site/README.md). The analyzer itself is a separate deployment that this repository does not perform.

## Why a frame

| Concern | How the frame handles it |
| --- | --- |
| Search | The headline ("Is your website working as hard as you are?") and the lead-in are real page text. The frame only holds an input and a button. The embed page itself is `noindex`. |
| Accessibility | The frame has a title; the form has a labelled input, a visible error region and keyboard focus order; without JavaScript, or when the frame cannot load, the section shows a plain link. |
| Core Web Vitals | The container reserves a little more than the form's height (190 px, 285 px when it is narrower than 520 px) so that, at the default text size, nothing moves when the frame loads. A test page measured no added layout shift at 280 to 1280 px viewports at that size. At larger text sizes (150% and 200% were measured) the form is taller than the reserve, so the page below moves down once. The frame is lazy and the loader is about 2.7 KB as served (`async` on the Kija site, so a slow analyzer host cannot hold back the site's own scripts; `defer` in the host-neutral snippet) (about 1.3 KB of code, the rest comments). |
| Isolation | The analyzer's code, styles and cookies stay in the frame. The loader reads nothing from the host page and sets no cookies. |
| Security | Only origins listed in `EMBED_ALLOWED_ORIGINS` may frame the page (the browser enforces it). The loader accepts a height message only from its own frame, from its own origin, as a clamped number. |
| Result privacy | The form posts to the public API and then sends the whole browser window to the private result page. The result never renders inside the frame, so it is not on the Kija page, not in its history, and not in its analytics. |

## Setup in four steps

1. Deploy the analyzer to a staging host and set `EMBED_ALLOWED_ORIGINS` to the Kija site's origins. It is read on every request, so no rebuild is needed.
2. Build the Kija site with `KIJA_ANALYZER_ORIGIN` set to the staging analyzer (the Kija site's three placements already exist; a production build includes them only when that variable is set), or for any other page paste `integrations/kija-site/analyzer-section.html` below its hero and point both URLs at the staging analyzer.
3. If the Kija site sends a Content-Security-Policy, allow the analyzer host in `frame-src` and `script-src`. It sends none today (`vercel.json` sets framing, referrer, sniffing and permissions headers only).
4. Run the checks in the integration README: no jump on load, the window moves to a `/scan/...` page, Lighthouse before and after, analyzer pages absent from the sitemap.

## Embedding elsewhere (partners and clients)

Add each partner's origin to `EMBED_ALLOWED_ORIGINS` (https only). Campaign and prospect attribution (opaque identifiers on links, UTM capture, a campaign-aware landing page) is part of the planned studio and is **not built**: the campaigns table exists and the CRM hand-off engine reads it, but no page or API route creates or uses a campaign yet.

## Not built

- A native (non-frame) component. The frame was chosen because it cannot affect the host page's styles, scripts, speed or accessibility tree. A native component would need the same API and could reuse it.
- A branded favicon for the analyzer host.
- A Kija staging address to run Before vs After against (see [status.md](status.md)).

## Production

Production DNS is not touched by any of this. The analyzer is served from its own Vercel address, `https://kijacreative-analyzer.vercel.app`, and no custom host name is set up. The crawler's identification page (`/bot`) must be live on whichever host is used before the crawler reads third-party sites from production, because the crawler's user agent links to it (`BOT_INFO_URL` in `src/engine/brand.ts`).

That address is a different site from kijacreative.com, so the frame is a third-party frame. It works because the public pages (the form, the scan and the report) use no cookies and no browser storage; the only cookie is the staff studio login. If that ever changes, or a browser starts blocking the frame, a host name under kijacreative.com avoids the third-party restrictions: set it up, then change `PUBLIC_BASE_URL`, `KIJA_ANALYZER_ORIGIN`, `ANALYZER_DEFAULT_ORIGIN` and `BOT_INFO_URL` together.
