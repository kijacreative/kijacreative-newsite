# Status

Four words are used, and used strictly.

- **Completed and tested**: built, covered by automated tests, and where the item touches the outside world, run for real at least once.
- **Partly built**: the engine or adapter exists and is tested, but it is not wired to a screen, a job, or a live account.
- **Blocked**: cannot proceed without something only a person can supply (a key, a decision, network access).
- **Not built**: no code yet.

Automated tests: 56 files, 2,820 tests, all passing (5 skipped); a few skip when something they need is missing (a Chromium browser, a network, or a private copy of a sample report). None of the rest needs a network or an API key. Type check and lint are clean.
"Tested" never means "verified against a paid provider's live API": no provider key exists in the build environment (see Blocked).

## Completed and tested

| Area | What exists | Evidence |
| --- | --- | --- |
| Network safety | URL guard (private, loopback, link-local, metadata ranges), single DNS resolution pinned to the connection, redirect re-checks, byte and time caps, robots.txt per RFC 9309, bot-challenge detection that never tries to get past one | `tests/engine/net-*.test.ts` |
| Isolated browser | Guarded forward proxy: every browser request, including redirects and sub-resources, passes the same guard | `browser-guarded-proxy`, `browser-live` tests, and a live run |
| Crawler | Robots, sitemaps, representative pages chosen by type, link check, HTTPS and security headers, politeness delay, crawl-delay honoured, 12 page cap | `crawl-*.test.ts`, live run |
| Untrusted content | Hidden-character stripping, prompt-injection screening, quoted fencing for any model prompt | `crawl-sanitize.test.ts` |
| Evidence and provenance | Typed evidence, every item marked live, cached, demo, manual or estimate, with time and source | `scoring`, `audit` tests |
| Scoring | 109 versioned rules in 7 categories, 13 industry profiles, coverage and confidence, suppression below thresholds, no double counting across SEO, AEO and GEO (enforced at load) | `scoring`, `rule-registry`, `rules-*` tests |
| Comparison | Like-for-like only: shared applicable checks under matching test conditions; peers that could not be measured well are listed as not comparable | `scoring.test.ts` |
| Competitor selection | Relevance score 30/20/20/15/15, direct, search and aspirational classes, at most two aspirational, scale mismatch and marketplace exclusion, staff overrides with a written reason and audit trail | `competitors.test.ts`, `pipeline-competitive.test.ts` |
| Answer readiness (AEO) | Deterministic question generation from known facts only, answer grading (direct, partial, buried, absent) | `aeo.test.ts` |
| Opportunities and roadmap | Derived from scored checks with the working shown; effort is a visible heuristic; full rebuild is recommended only when justified | `opportunity.test.ts` |
| Simulators | Revenue Opportunity Simulator (no invented baselines, three scenarios, never a guarantee) and Business Potential Gap (kept outside the score) | `simulator.test.ts` |
| Leads | CSV, JSON and URL-list import, duplicate detection, stable lead ids, hashed suppression, review workflow with role checks, safe CSV export | `leads.test.ts` |
| Durable jobs and budget | Database queue with leases, steps, real progress from finished steps, budget gate closed by default, kill switches, usage log | `jobs.test.ts`, `pipeline-budget.test.ts` |
| Reports | Assembled from measurements, stored frozen, internal notes kept apart, approval before sharing, expiring revocable view-limited links stored only as hashes | `report-store.test.ts`, `report-view.test.ts` |
| Public product | Home page, Quick Scan, private 7-day result page with real progress, shared report page, methodology, crawler and privacy pages, robots and sitemap | `scan.test.ts`, `app-routes.test.ts`, browser pass at desktop and phone widths |
| Embed | Isolated frame and drop-in snippet, runtime allow-list of embedding sites, zero layout shift measured | `embed.test.ts`, `headers.test.ts`, cross-origin browser test |
| Framing and headers | Every page refuses framing except `/embed`; private pages are never cached or indexed | `headers.test.ts`, checked on a production build |
| Sample reports | A competitive report built with the engine | Built and reviewed. Sample reports and their measurement snapshots are kept privately, not in this public repository. `pilot-deliverable.test.ts` checks one when `KIJA_PILOT_DIR` points at a copy and skips otherwise. |
| Retention | Public scans, reports and the entered address are deleted after 30 days; spent counters are cleared | `scan-retention.test.ts` |
| Staff accounts and sign-in | Passwords hashed with scrypt, server-side sessions that store only a hash of the cookie, six roles with one permission table, per-address and per-account lockout, the same answer and timing for every failed sign-in, a redirect that can only land inside the studio, and a tamper-evident audit log | `auth.test.ts` (32), guard tests in `boundaries.test.ts`, `npm run e2e` |
| Private studio | Overview; reports (list, detail, the exact client preview, approve, publish, retire, create and revoke links, internal brief for roles allowed to see it); leads (import, filters, review, approve, suppress, notes, CSV export); usage (budgets, kill switches, public-scan pause). Every page, action and route re-checks the session and the role. Demonstration reports cannot be published or shared. | `studio.test.ts`, `report-store.test.ts`, boundary guards, `npm run e2e` |
| Staff command line | `npm run studio` creates staff, lists them, imports a built report as a draft, and verifies the audit chain | run for real; `auth.test.ts` covers the engine it calls |
| Browser end to end | 131 checks against a production server (66 when the studio part skips because its private inputs are absent): headers, every public page at desktop and phone widths, axe accessibility (serious and critical), a Quick Scan from address to an honest failure, an unlisted site refused as a frame, then the studio: the door, lockout, cookie flags, forged cookie, viewer limits, sales import and review, owner approve, publish, link and revoke, budgets and switches, axe on every studio screen, phone widths, sign-out and a stolen cookie, and the audit chain | `npm run e2e` |
| Dependencies | Next.js 16.5.1; `npm audit --omit=dev` reports 0 findings | see [known-limitations.md](known-limitations.md) |

## Partly built

| Area | What exists | What is missing |
| --- | --- | --- |
| Quick Scan score | Works end to end | The overall score is usually withheld. A Quick Scan reads pages and, when a key exists, CrUX field data. With `GI_PUBLIC_BROWSER=1` it also runs a mobile Lighthouse test and a mobile accessibility check in a hosted Chromium. That flag is off by default, and the hosted Chromium is not yet checked on a Vercel preview (see [deployment.md](deployment.md#quick-scan-browser-checks-gi_public_browser)). Even a deeper run with Lighthouse can fall short of the 60% minimum, because AI visibility and the visual rubric are not measured yet. The threshold was deliberately not lowered. |
| Provider adapters | PageSpeed Insights, CrUX, Google Places, DataForSEO (SERP, keywords, backlinks), Anthropic, ChatGPT and Perplexity answers, Google AI Overview and AI Mode, manual import | Tested against recorded responses and mock servers only. The analysis pipeline calls PSI, CrUX and the local browser; it does not yet call SERP, keywords, backlinks, Places or the LLM. |
| AI visibility (GEO) | Rules, answer-mention extraction, platform adapters, manual import for Copilot and consumer sessions | No automatic prompt run in the pipeline; no stored runs on a schedule; needs keys |
| Design and brand | Rules that can be computed from page structure and style | The 16-criterion visual rubric, screenshot review, and the creative director's override screen |
| Competitive analysis | Complete as a command-line run and as a pure report builder | Not yet a durable job. The studio cannot start one: a built report enters the studio with `npm run studio -- import-report` |
| PDF of a report | `scripts/export-report.tsx --pdf` renders the self-contained report page to a Letter PDF through a browser given no network and no script, every fold opened, page numbers in the footer (`report-pdf.test.ts`) | No button in the studio, and no stored copy: the studio cannot serve a PDF yet |
| Compact report sections | Headline, score, comparison, gaps, roadmap, methodology | Search, AI answers, revenue, before and after, journey and visual sections |
| Leads and CRM | Import, dedupe, suppression, workflow and CRM hand-off engine with idempotency and webhook handling; studio screens for import, review, decision and export | No webhook route, no screen to push a lead to the CRM, no live HighLevel account |
| GoHighLevel | Contact upsert and webhook signature verification, tested against a mock | Endpoints and header names are unverified against the live reference (see GOHIGHLEVEL.md). Ships disabled. |
| Monitoring | Table for monitor definitions | No scheduler and no re-measurement runs |
| Scan result page | Shows score, categories, gaps | No screenshot gallery (screenshot storage is not wired) |

## Not built

- Staff management, password change and reset screens, and two-factor or single sign-on. Accounts are made with `npm run studio`.
- Starting an analysis from the studio, and screens for competitor overrides, monitoring and campaigns.
- Journey analysis (reading how a customer gets from landing to enquiry or checkout, never submitting anything).
- Before vs After against a labelled prototype.
- Proposal and outreach asset generation (never sent automatically).
- Server-sent progress events (progress is polled).
- A standalone worker process (`scripts/worker.ts`). Today the web process drains the queue after responding.
- A site icon for the public pages.

## Blocked

| Blocker | Needed from | Effect |
| --- | --- | --- |
| API keys: PageSpeed, CrUX, DataForSEO, an AI platform, Google Places | Kija | No field data, rankings, keyword volume, backlinks, AI visibility or place data. Reports say so. |
| Open outbound network for measurement workers | Hosting | Where third-party hosts are blocked, pages do not render fully; the engine discards those lab results and reports them unavailable. |
| HighLevel account, documentation access and an approved workflow | Kija | GHL stays disabled. No lead can be enrolled in anything. |
| Name relationship | Kija | The product is "Kija Signal Test" (set on Kija's instruction). Kija should confirm how it relates to the Brand Signal Test on the Kija site: one tool with a shared entry point, or two. Not a blocker for the code. |
| Kija staging site address | Kija | Needed for Before vs After. |
| A confirmed small, independent, direct peer for each business analysed | Kija or a longer search | Confirming a like-for-like peer takes a person. Reports say which peers are not like-for-like. |
