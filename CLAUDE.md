# kijacreative.com — rebuild

Source of truth for the new site. **The repo is authoritative; GoHighLevel is a
deploy target.** Never edit a page inside the GHL editor — the next build will
overwrite it and the change will be lost with no record of what it was.

---

## What this is

One data-driven build that emits two things:

| Output | What it is | Used for |
| --- | --- | --- |
| `dist/` | A complete standalone static site | Preview, QA, Lighthouse, client review, and a fallback host if GHL becomes the wrong answer |
| `dist/ghl/` | One body-only fragment per page | Pasting into the matching GHL page's custom code block |

`dist/ghl/manifest.json` maps every URL to its fragment file, its variant, and
which widget scripts it needs.

```bash
npm run build     # emit dist/
npm run dev       # build, then serve dist/ on :8080
npm run check     # build + pre-launch checks (titles, h1s, alt text, template leaks) + search checks (scripts/check-search.mjs)
npm run vitals    # refresh the published Core Web Vitals from a Lighthouse run
```

## Layout

```
src/
  tokens.css            48 custom properties. The single source of truth for the brand.
  global.css            Component library. Paste once at the GHL funnel level.
  global.js             Runtime: nav, accordion, reveal, A/B, attribution, analytics, submit.
  content-import/       Everything pulled from the live WordPress site (2026-11-17):
                        verbatim pages, structured JSON, asset list, transfer report.
                        Source material only; the build does not read it.
  pages/home-b.js       The homepage (/), "the workshop table": cream paper, the reel, prints of
                        real work you can throw and turn over, live kijacreative.com copy.
                        (Option A's homepage is in archive/option-a-home; /b redirects to /.)
  scripts/site-preview.py  One-file clickable preview of the whole built site (iframe router).
  archive/option-b-v1/  The first Option B (BROKEN headline). Not built; kept to compare.
  data/wall.js          Proof wall pieces from kijacreative.com: taglines, voices, palettes,
                        locations, partners, method steps, and each project's photo list.
  data/explorer.js      What the wall receives: live projects only (cases with listed !== false).
  data/media.js         hasMedia()/mediaUrl(): pages reference live-site photos and the hero
                        reel only if the files exist in src/media/wp-uploads.
  media/wp-uploads/     Live-site photos and video. Empty until download-assets.sh is
                        run there (see media/README.md).
  media/selects/<slug>/ The portfolio work itself, from the shared drive's
                        "Portfolio Selects 2026-11" folder. Populated by
                        content-import/collect-selects.sh (macOS) and read by
                        sel(slug, base) in data/studio.js. All WebP: the same
                        198 files as PNG/JPEG came to 137 MB, as WebP they are
                        20 MB. Video stays MP4 with a WebP poster.
                        Both folders are copied to /assets/media at build.
  widgets/home-b.js     Option B behaviour: pinned sideways sequence, fling, wobble,
                        fan, push, cursor label, scribble exit. Plain JS, no deps.
  widgets/work-explorer.js
                        /work "Explore the wall": infinite plane ⇄ sphere of 69
                        proof tiles built from cases.js, each opening a case panel.
                        Port of Infinite Gallery (MIT). Lazy-loads vendor/gsap.min.js.
  vendor/gsap.min.js    GSAP 3.15.0, pinned. Standard no-charge licence, not MIT.
  vendor/motion-scroll.min.js
                        Motion 14.9.0 (MIT), a 7 KB-gzipped subset: animate (mini),
                        scroll, inView. Homepage scroll-linked effects only; home-b.js
                        keeps hand-written fallbacks if it fails to load.
  motion.js             Motion layer: vanilla ports of Motion Primitives (magnetic, spotlight,
                        tilt, number ticker, mouse parallax). Optional; the site works without it.
  fonts.css + fonts/    Self-hosted League Gothic + Lato. JetBrains Mono lives beside them
                        in fonts/ but is declared in proofmail/proofmail.css, so only
                        ProofMail downloads it.
  proofmail/            The Kija x DIMACO direct-mail program: /proofmail (public) and
                        /proofmail/toolkit (internal, noindex). Two complete HTML
                        documents, not page modules — see "ProofMail" below.
  media/people/         Founder and team photos for /about (site.founder.photo, site.teamPhoto).
  data/                 Content. Edit here, never in a template.
    site.js             Nav, footer, GHL ids, published vitals.
    cases.js            9 case studies. PROOF RULE enforced in comments.
    services.js         5 capability lines against the 8-block skeleton, plus Creative AI Systems (same skeleton,
                        outside the sequence, so the homepage and /work filters stay at five).
    offers.js           5 packages. Pricing posture lives here.
    pricing.js          Monthly website, CMS and SEO packages, shown on /pricing.
  templates/            layout.js (page shell, A/B redirect), blocks.js (reusable blocks),
                        analyzer.js (analyzer slot + loader), signal-screen.js (the wave figure).
  pages/                One module per page family. website-check.js is the analyzer's campaign landing page.
  widgets/              brand-signal-test.js, fit-finder.js, lead-form.js, signal-screen.js
server/
  ghl-proxy.mjs         The only code that may hold the GHL token.
scripts/                check.mjs, vitals.mjs
website-analyzer/       Separate project: the website analyzer. Not built here; see "The website analyzer" below.
build.mjs               Assembles everything. Fails the build on broken internal links.
```

## Search: one origin, one entity

`site.url` is `https://www.kijacreative.com`, the host the apex redirects to. Build every absolute page URL with
`pageUrl()` (src/data/site.js): canonical, og:url, sitemap, robots and JSON-LD all use it, and it drops query strings
and hashes. The full business entity is defined once, on the homepage, under `ids.organization`; every other page
points at it with `orgRef()` (src/templates/schema.js). Pages can set `searchTitle` (the complete `<title>`) separately
from their editorial headline. `scripts/check-search.mjs` fails the check on an apex URL, a canonical that is not the
clean production URL, a sitemap gap, a duplicate title, a restated entity or a null price that reads as a number.
Unlisted cases (`listed: false`) are noindex and out of the sitemap. See docs/search-visibility.md.

## Non-negotiables

These are load-bearing. Changing one is a decision, not a tweak.

1. **No raw hex outside `tokens.css`.** If you need a colour that is not a
   token, the answer is usually that you need a different token.
2. **Mint is the action colour and nothing else.** The moment a mint element is
   not clickable, every mint element stops meaning anything.
3. **Verified numbers only.** A figure may appear on the site only if the client
   confirmed it in writing. No extrapolation, no "up to", no invented dollar
   figures. `cases[].metrics` is the only place figures live; leave it empty
   rather than soften a number.
4. **No stock photography.** Anywhere. The case study thumbnails are typographic
   by design until real photography exists.
5. **No countdown timers or manufactured urgency.** We flagged it as a red flag
   in a client audit; running it ourselves would be the one thing this whole
   site is arguing against.
6. **The Fit Finder never quotes a price and never promises a timeline.** Both
   are call conversations. The guardrail is asserted in the widget's header
   comment and should stay there.
7. **Content is visible unless JS proves it can hide it.** Scroll reveals and
   accordions both fail open. GHL's editor and some in-app browsers do not run
   observers or transitions reliably, and a page that renders blank there is
   worse than one that renders unanimated.
8. **Motion answers, it does not perform.** `motion.js` effects start from the
   finished state already in the HTML and only move it. Hover effects need a
   fine pointer; reduced motion turns the file off. Number tickers land on the
   exact published string — they never display a figure that is not in `cases.js`.
9. **The explorer is an extra door, never the only one.** The /work grid stays
   the canonical, crawlable, keyboard-first list. The explorer reads the same
   cases.js data, adds nothing that is not on a case page, and must never
   load GSAP before someone asks for it.
10. **Paper everywhere.** Every page sits on cream inside <main class="k-paper">;
    the nav, footer and proof wall overlay stay ink. Restyle shared components
    in the PAPER block of global.css rather than per page, and never hard-code
    cream text inline (use .k-lead for bold lead-ins).
11. **One homepage.** Option B is the homepage at /. Option A is archived
    (archive/option-a-home) and /b redirects to /. To test homepages again, restore
    A as a variant through the A/B redirect and measure booked calls, not time on page.
12. **Studio work needs a yes.** /work's "More from the studio" (src/data/studio.js)
    shows only `show: true` projects. Pitches and concepts for prospects stay
    `show: false` until the client agrees; confidential strategy never ships.
    Descriptions say what the work shows, never results. A project also needs a
    reachable site before it gets a `url`: Darling Reclaimed is finished work
    whose store answers 409, so it ships with assets and no link. Kink is the
    one entry carrying material the portfolio index tags as mature content; the
    owner cleared it for display on 2026-11-24 and it is marked `mature: true`
    in the data.
13. **The footer vitals are a promise.** Update them from a real Lighthouse run
   (`npm run vitals`), never by hand.

## The website analyzer

`website-analyzer/` is a separate Next.js project (Kija Signal Test: crawl, score, compare, report). It has its own
`package.json` and deployment and is **not** part of this build: `build.mjs` never reads it, and `vercel.json` here does not
deploy it. This site touches it in three places, each framing the analyzer's one-field form (the shared frame is
`src/templates/analyzer.js`, the styles `.kb-analyzer` and `.ks-*` in `global.css`): a section directly below the hero on the
home page (`analyzerSection()` in `src/pages/home-b.js`); the Signal Test page, `/the-kija-method` and its A/B variants, split
horizontally with the website check on top, the brand test just below it and the animated signal screen beside both
(`testsSplit()` in `src/pages/capture.js`, `src/widgets/signal-screen.js`); and `/website-check`, its own noindex landing page
for campaign links (`src/pages/website-check.js`, built only when the section is on). The analyzer's address is
`site.analyzer.origin` in `src/data/site.js`; its default is the analyzer's own Vercel address,
`https://kijacreative-analyzer.vercel.app` (no custom host name exists; read the note in `src/data/site.js` before adding one).
The section is **opt-in**: a build includes it only when `KIJA_ANALYZER_ORIGIN` is set (any build) or
Vercel reports a preview build (`VERCEL_ENV=preview`, which uses the default so the section can be reviewed). A
production build, a local `npm run build` and the `dist/ghl/` fragments built from it all leave it out otherwise, so a GHL paste
never carries a link to a host nobody operates; set `KIJA_ANALYZER_ORIGIN` when building fragments that should include it. A
production build refuses an IP literal, `localhost` or a local or reserved host name (`.local`, `.internal`, `.test`, `.example`,
`example.com` and similar). With the section off, the Signal Test page is the single-column brand test it was and
`/website-check` is not built. `npm run check` (run it with the same environment as the build) fails if the frame moves out of
its place on any of the three pages (below the hero; above the brand test, with the screen beside both; first on the landing
page), loses its fallback link or loader, if the landing page stops being noindex or reaches the sitemap, or if the frame appears
on any other page, in the pages and in the matching `dist/ghl/` fragments alike. The Kija site emits the loader `async`, not
`defer`: deferred scripts run in document order, so a slow analyzer host would hold back `global.js` and the brand test; the
check fails a loader that is not async. The brand test dispatches a `kija:signal-result` window event (`{score, band, pillars}`, the four areas' percentages) when
it shows a result, so the signal screen can settle on the visitor's own band and light each chip from its area (message,
look, conversion, consistency = Positioning, Identity, Digital presence, System clarity); nothing else depends on it.
Before the section goes live, `/privacy` and `/terms` (`src/pages/misc.js`) have to cover it: they say forms on this site
send names, emails and quiz answers to the CRM and analytics, and the address typed into the frame goes to the analyzer's own
service instead (`website-analyzer/src/app/(kija)/privacy/page.tsx` says what that keeps and for how long). Campaign visits
to `/website-check` are measured by the site's own `page_view` and UTM capture; a scan started inside the frame is not an
event on the Kija side. When the section goes live, re-run `npm run vitals` (non-negotiable 13): the frame and
loader change the published LCP, CLS and weight.

## ProofMail

`/proofmail` and `/proofmail/toolkit` are the Kija x DIMACO direct-mail
program, built from the program plan. They are the one part of this site that
does **not** go through `layout.js`: `src/proofmail/{index,toolkit}.html` are
complete HTML documents that `build.mjs` copies verbatim, substituting
`__SITE_URL__`, `__KIJA_ENDPOINT__`, `__KIJA_LINKS__` and
`__CALENDLY_CONSULT__` from `src/data/site.js` (the build fails on any
unsubstituted token). They carry no Kija nav or footer.

**It is a sub-brand, and non-negotiables 1, 2 and 10 do not reach it.**
ProofMail has its own palette — brighter mint, hot magenta, aqua, yellow —
and uses mint as a headline highlight, which "mint is the action colour"
reserves for clickable things. Two rules cannot both hold on one page, so
ProofMail keeps `src/proofmail/proofmail.css` as its own single source of
truth and Kija's `tokens.css` stays untouched. The rule still applies in its
own terms: **no raw hex anywhere under `src/proofmail/` except that file.**
`toolkit.js` reads the tokens back off the custom properties (`tok()`) rather
than writing literals for SVG.

Three magenta tokens, because one does not pass contrast everywhere:
`--pm-magenta` for display type and fills on ink, `--pm-magenta-deep` for
surfaces carrying white text, `--pm-magenta-ink` for small text on paper.

What is shared: `/assets/global.js` (so attribution, event names and
`/api/lead` are the site's, not a second capture stack), the self-hosted
fonts, and the favicon.

Capture paths, all through `KIJA.submitLead`:

| Path | `capture_path` | Where it lands |
| --- | --- | --- |
| Quiz → free mail plan | `proofmail_mail_plan` | Nurture, with the five answers in `context` and the recommended package in `recommended_offer` |
| Contact → quote | `proofmail_quote` | Nurture, package in `recommended_offer`, quantity and mail-by date in `context` |
| Contact → call | `proofmail_call` | Nurture, then the visitor is handed the Calendly link |

Booking is Calendly, as everywhere else. The prototype's fake time-slot
picker was removed; the call path captures the lead and links out.

**Open items before this is a finished sales page:**

- Prices read "From $750 / $1,500 / $3,500" because the plan marks them draft
  and DIMACO's per-piece print cost is still unknown. Once it lands, either
  publish all-in "starting at" numbers or keep the Kija-fee framing — but say
  which. The copy currently promises print, list and postage are "shown in
  full before anything is ordered", which must stay true.
- Every figure in the hero, the dashboard and the toolkit is sample data and
  is labelled as such. Non-negotiable 3 holds: when the case study lands, real
  numbers replace them only with written client approval.
- ProofMail is a working name pending a trademark and domain check. Nothing is
  printed with it until that clears.
- The toolkit is `noindex,nofollow` and disallowed in robots.txt, but that is
  not access control. It holds no client data today; it needs a real gate
  before it reads live Google Places or client dashboards.

## Deploy

### Vercel (the standalone site)

`vercel.json` sets `outputDirectory: "dist"` — Vercel looks for `public/` by
default and will fail the build without it, even though the build itself
succeeded. `trailingSlash: false` matches the canonical URLs the build emits.

Nothing else is needed: `npm run build` is the build command, `dist/404.html`
is picked up automatically, and `api/lead.js` deploys alongside as a Node
serverless function (it sends mail over SMTP, which edge cannot do).

`/analyzer` is not part of this build. `vercel.json` forwards it to the
`kija-analyzer` Vercel project (repo `kijacreative/kija-analyzer`), so a page
added here at `/analyzer` would clash with it. It is separate from the website
analyzer in `website-analyzer/`.

### GoHighLevel

### 1. Funnel-level assets (once per funnel, re-paste when they change)

In GHL → Funnel → Settings → Custom CSS/JS, paste:

- `dist/assets/tokens.css` then `dist/assets/global.css` into **Custom CSS**
- `dist/assets/fonts.css` above the CSS, with its `url()` paths pointed at the
  Vercel host (GHL has no `/assets/fonts`)
- `dist/assets/global.js` then `dist/assets/motion.js` into **Custom JS (footer)**
- On the /work funnel step only, `dist/assets/widgets/work-explorer.js`, with
  `window.KIJA_ASSET_BASE = 'https://<vercel host>'` set before it so it can
  fetch `/assets/vendor/gsap.min.js` from the standalone deploy

Widget scripts (`brand-signal-test.js`, `fit-finder.js`, `lead-form.js`, and, when the analyzer is on, `signal-screen.js`
on `/the-kija-method` and its variants and on `/website-check`) go on
the pages that need them — `manifest.json` says which. Host them somewhere with
a stable URL, or inline them into the page's code block.

Build one funnel per section (Work, Services, Packages, Capture) rather than one
monolith. It keeps step counts manageable and lets variants live as sibling
steps with independent URLs.

### 2. Pages

For each entry in `manifest.json`, create the GHL page at `url` and paste the
contents of `ghlFragment` into a single custom code block. Nothing goes in the
WYSIWYG — GHL strips structural tags there.

Every fragment sets its own `data-variant` when it is a variant page. The
canonical page carries the A/B assignment script in `<head>`; if you use GHL
native split testing instead, delete that script from the canonical page so the
two mechanisms do not fight.

### 3. The lead proxy

`api/lead.js` is the endpoint. It runs on the **Node runtime, not edge**,
because mail goes out over Google Workspace SMTP and SMTP needs a TCP socket.

It does three independent things and reports each one separately:

| Step | When | Fails how |
| --- | --- | --- |
| Email `site.notifyEmail` | every capture path | logged, request still returns |
| Email the visitor their result | signal test + fit finder only | logged, request still returns |
| Upsert into GoHighLevel | only if the GHL vars are set | logged, request still returns |

They do not depend on each other. GHL has been blocked on a token since Phase 0,
and a lead still has to reach a human. The request returns `ok` if **either**
mail or GHL succeeded, and logs `NOTHING PERSISTED` with the full payload if
neither did.

`server/ghl-proxy.mjs` stays a fetch-standard handler (Request in, Response out)
and still exports `handleLead(payload)`, so the GHL half runs unchanged on
Netlify or Cloudflare. `server/mailer.mjs` does not: nodemailer is Node-only.
Moving to Workers means swapping it for an HTTP mail API.

On **Vercel** it is already wired: `api/lead.js` deploys as a Node serverless
function at `/api/lead`, and `site.leadEndpoint` points every form there.
Nothing to configure beyond the environment variables below.

On **GHL** the pages live on a different origin, so change
`site.leadEndpoint` in `src/data/site.js` to the absolute URL of the deployed
function and rebuild:

```js
leadEndpoint: 'https://kijacreative-newsite.vercel.app/api/lead',
```

Then add that origin to `ALLOWED_ORIGINS` on the function, alongside the
production domains.

**Without the env vars the site still works** — forms validate, widgets score,
visitors reach the right thank-you page — but nothing reaches the CRM. The
proxy returns `{ok:false, reason:"not_configured"}` and logs the payload;
add `?kdebug=1` to any URL to see it client-side too.

Required environment variables:

| Variable | What | Status |
| --- | --- | --- |
| `GHL_PIT_TOKEN` | Private Integration token, 4 scopes: contacts.write, contacts.readonly, opportunities.write, locations/customFields.readonly | **BLOCKED — Phase 0** |
| `GHL_LOCATION_ID` | `pPvsVabo4AEGhFUMtk0e` | known |
| `GHL_PIPELINE_ID` | `1jAQxcIIIG1G1cx8c1nG` | known |
| `GHL_STAGE_BOOKED` | "Strategy Call Booked" stage id | **BLOCKED — Phase 0** |
| `GHL_STAGE_NURTURE` | "Nurture" stage id | **BLOCKED — Phase 0** |
| `SMTP_USER` | Workspace mailbox that sends. Usually `kiel@kijacreative.com` | **required for mail** |
| `SMTP_PASS` | Google **App Password**, 16 characters, not the account password. Needs 2FA on the account first | **required for mail** |
| `SMTP_HOST` | Defaults to `smtp.gmail.com` | optional |
| `SMTP_PORT` | Defaults to `465` (implicit TLS). Use `587` for STARTTLS | optional |
| `MAIL_FROM` | Defaults to `Kija Creative <SMTP_USER>` | optional |
| `NOTIFY_EMAIL` | Where leads land. Defaults to `site.notifyEmail` | optional |
| `SLACK_WEBHOOK_URL` | Internal ping to Kiel + Abby | optional |
| `ALLOWED_ORIGINS` | Comma-separated. Defaults to the two production origins. | set on deploy |
| `GHL_FIELD_*` | One per custom field — see `FIELD_MAP` in the proxy | **BLOCKED — Phase 0** |

Custom fields to create in GHL (20, not 14 — the Fit Finder and attribution
capture more than the original estimate):

```
capture_path · variant_id · signal_score · signal_band · weak_areas ·
pillar_scores · industry · company_size · current_state · primary_constraint ·
timeline · budget_band · recommended_offer · recommended_sequence · context ·
utm_source · utm_medium · utm_campaign · landing_page · referrer
```

An unmapped field is skipped and reported in the proxy response under
`unmappedFields`, so a missing id degrades one field rather than the lead.

### 4. Before you call it launched

Test every capture path end to end and confirm, for each: contact created,
correct tags applied, correct pipeline stage set, correct sequence fired,
variant id recorded.

```
/the-kija-method  (b1, b2, b3)   /brand-review  (c1, c2)
/fit-finder       (d1, d2)       /book          (a1, a2)
```

## The portfolio assets

`src/media/selects/` holds the work itself. It comes from the shared drive:

    01_INTERNAL/Media/Portfolio Selects 2026-11/

with `_INDEX - Portfolio Selects.csv` carrying the owner's own per-file tier
(HERO / Support) and caption. Those captions are the source for the gallery
text in `studio.js` and `wall.js`.

```bash
bash content-import/collect-selects.sh     # macOS, writes src/media/selects
```

The script maps each Drive client folder to the slug `sel()` expects, because
the folders are display names ("Dr. Stuart Lipton", "Nono's (Cliqbux)") and
`sel()` wants `dr-stuart-lipton` and `nonos`. `collect-selects.ps1` keeps the
display name instead, which is why its output never matched and the galleries
rendered as typographic tiles for so long.

What it does, per file type:

| Type | Output |
| --- | --- |
| PNG / JPEG | longest edge 1800px, WebP q80. cwebp keeps alpha itself, so there is no transparency check to get wrong |
| PDF, 1 page | `<base>.webp` |
| PDF, many pages | `<base>-p1.webp`, `-p2.webp`, … so a design document shows page by page. Capped at 16 |
| MP4 / MOV | H.264 1280px CRF 28 plus a `<base>-poster.webp` still |
| SVG | copied as-is |

It is idempotent: delete a slug folder to rebuild just that project.
SSR Apparel is deliberately unmapped, so its folder is skipped.

Needs `brew install webp poppler ffmpeg`. Everything is WebP because weight is
the whole constraint here: a portfolio that nobody can clone is not a
portfolio. Video is the one exception, and /work loads it `preload="none"`.

## Booking

**Calendly is the only booking system.** The GoHighLevel booking widget was
removed on 2026-11-18, along with `site.calendar` and a dead `CONFIG.calendar`
in `global.js`. `ghl.calendarId` is kept only as a record of the id.

Both URLs live in `site.calendly` and are injected into every page as
`window.KIJA_LINKS`, because the widgets are copied to `dist` verbatim rather
than templated and so cannot import from `src/data`. Each widget has a
hard-coded fallback for the case where a fragment is pasted somewhere the page
shell did not run.

| Where | Calendly event |
| --- | --- |
| `/book` (a1), `/book/a2`, Fit Finder | `free-consultation` |
| Brand Signal Test | `free-brand-review` |

We link out rather than embed. An embed puts a third-party script on the
critical path, and the fonts are self-hosted specifically to keep it clean.

The `book` A/B test is intact: a1 and a2 now differ only by qualification
placement, which is the dimension it was built to measure.

## A/B tests running at launch

Nine capture variants from the plan, plus a pricing-posture test on the two
flagship packages. One test dimension per pair — otherwise the result teaches
you nothing. **Minimum 200 sessions per variant before calling anything.**

| Test | Variants | Dimension |
| --- | --- | --- |
| `book` | a1 calendar first / a2 three questions first | Qualification placement |
| `signal_test` | b1 score free / b2 email gate / b3 short ungated | Gate position and length. With the analyzer on, the page also carries the website check above the quiz, so `signal_test` numbers from before and after are not comparable |
| `brand_review` | c1 "free" / c2 "apply, limited slots" | Value framing |
| `fit_finder` | d1 conversational / d2 structured | Interaction model |
| `launch_kit` | a price shown / b price hidden | Pricing posture (Decision 5) |
| `growth_engine` | a price shown / b price hidden | Pricing posture (Decision 5) |

Force a variant for testing with `?v=b2`. Assignment is sticky for 30 days.

## Analytics

Every CTA carries `data-track="<stable_event_name>"`. `KIJA.track()` fans out to
PostHog, GA4 and `dataLayer`, and never throws when a sink is absent. Event
names are stable — rename one and you break the historical series.

Key events: `page_view`, `variant_assigned`, `lead_submitted` (the attempt), `lead_submit_confirmed`
(the endpoint accepted it), `phone_click`, `email_click`,
`signal_test_started|answer|completed`, `fit_finder_started|answer|completed`,
`objection_opened`, `work_filtered`, `scroll_depth`, plus one per CTA.

**The Google tag** is `site.googleTag` (GA4, `G-9EFL8T8V5F`), emitted by
`googleTag()` in `layout.js` into every page's head and every `dist/ghl/`
fragment. Set it to `null` and it disappears everywhere. Until it was added
on 2026-12-16, `KIJA.track()`'s `window.gtag` branch had nothing to talk to
and every event went only to `dataLayer`.

Three things worth keeping straight:

- `gtag('config', ...)` is what starts measurement. The snippet Google hands
  you is useless without it: the library loads, sets a timestamp, and reports
  nothing. If GA4 ever goes quiet, check that line first.
- The GHL fragments guard on `window.__kijaGtag`, because those pages may also
  carry a funnel-level tag and configuring the same id twice double-counts the
  page view.
- ProofMail cannot call `googleTag()`, so `build.mjs` substitutes
  `__GOOGLE_TAG__` into `src/proofmail/index.html`. `/proofmail/toolkit` is
  deliberately left out: it is the internal tool, and its traffic is not
  site traffic.

`/privacy` names Google Analytics and says whose the `_ga` cookies are. It has
to keep matching what the site actually loads.

## Known open decisions

Tracked in full in the strategy doc. The three that block content:

1. **Final offer architecture** — `src/data/offers.js` is built to section 02 of
   the plan, which was a read of where the offers are heading, not confirmed.
   Renaming an offer propagates to nav, `/packages`, every cross-link and the
   Fit Finder's routing rules.
2. **What changed in the brand** — `tokens.css` implements the palette and type
   from the plan. If the brand shifted, change the tokens and the whole site
   follows.
3. **Client permissions** — Van Country and Mammogram Poster Girls metrics and
   quotes. `cases[].quote` is `null` for all three flagships; nothing attributed
   publishes until it is confirmed in writing.

Smaller, marked in code:

- `offers[].price` is `null` for every tier. Set the three productized strings
  and the pages switch from "Quoted after scope" to "Starting at X" on their own.
- `/privacy` and `/terms` are working drafts written to match what the site
  actually does. They need a lawyer before launch.
- `/now` must be updated monthly. A stale campaign shelf is worse than no
  campaign shelf.
- Self-host the three font families before launch. Google Fonts is a third-party
  request on the critical path and it will show up in the LCP we publish.
