# Known limitations

Written to be read before a decision, not after. The itemised state is in [status.md](status.md).

## What the product cannot do yet

- **There is no staff studio.** No login, no prospect list, no approval screens, no usage or kill-switch screens, no share-link manager. Everything that needs a person (approving a report, issuing a link, suppressing a lead, pausing public scans) can be done today only in code, the command line or SQL.
- **The Quick Scan usually withholds the overall score.** It measures what a crawl can measure. The score needs at least 60% of the weighted checks, and AI visibility and the visual rubric are not measured yet. Category scores for what was measured are shown, with the gaps named. The threshold was kept deliberately rather than lowered to show a number.
- **No automatic search, ranking, keyword, backlink, place or AI-answer measurement.** The adapters exist and are tested against recorded responses; the pipeline does not call them, and there are no keys.
- **No visual design review.** The 16-criterion rubric and the creative director's override screen are not built. Design is scored only from checks computable from page structure and style.
- **No journey analysis, no Before vs After, no proposals or outreach assets, no revenue simulator screen, no PDF export, no monitoring runs.** Engine pieces exist for the simulator and the potential gap; nothing presents them.
- **Competitive reports are command-line runs.** They are not durable jobs and are not reachable from a screen.
- **The scan result page has no screenshots.** Screenshot storage is not wired.
- **No standalone worker.** The web process runs scans after responding. Heavy or steady traffic needs a worker.
- **Progress is polled**, not pushed.
- **Old scans are deleted when the next scan is submitted**, not on a schedule. A quiet site keeps expired data until its next visitor.

## What a first competitive report may not show

A pilot report is built with this engine but is not stored in it: it describes a named business, so it is kept privately. Reports built with the engine as it stands can be expected to lack some things:

- **No overall score** when fewer than 60% of the weighted checks were measured (or fewer than 50% within a category). The thresholds are deliberate and were not lowered to show a number.
- **No like-for-like peer comparison** unless a small, independent, direct peer was confirmed by a person. Discovery finds search competitors and larger reference brands.
- **No speed comparison against peers whose pages did not fully load** in the measurement sandbox. Third-party hosts were blocked there, so those lab results are discarded and reported as unavailable.
- **No field data or rankings** without provider keys.
- **Fixes that depend on a hosted platform.** Whether a recommended change is possible can depend on what the platform allows, so the report asks that question before recommending it.

## About the data

- **Nothing was verified against a live paid service.** Every provider adapter is tested against recorded responses and mock servers only. Three carry `verifiedAgainstDocs: false`. Prices are estimates.
- **Lab numbers depend on where they were taken.** They come from one run on one machine and network, and vary run to run. Field data (CrUX) is the better evidence and needs a key.
- **AI visibility is API-simulated.** It can differ from what a consumer sees, and the report labels it so. Copilot has no public API and needs manual observation.
- **Backlink counts are a third-party index estimate**, and the backlinks API needs its own DataForSEO subscription.
- **Industry classification can be wrong.** It is deterministic and explainable, and staff can correct it, but there is no correction screen.
- **The score does not predict rankings, traffic or revenue.**
- **A site behind bot protection cannot be read**, and the product does not try to get past one. It is reported as blocked.

## About the build

- **Dependencies.** The Next.js command line warned that 16.4.3 had a known advisory, so `npm audit` was run to check it independently: seven Next.js advisories applied to 16.4.3, with a non-major fix in 16.5.1. Next was upgraded to 16.5.1 and the unused `@vercel/blob` package (four more findings) was removed. `npm audit --omit=dev` now reports 0 findings. Four moderate findings remain in development tools only (`drizzle-kit` through `esbuild`'s development-server issue) and have no non-breaking fix; they affect only a developer's machine while a dev server runs.
- **The legacy database connection** turns certificate verification off for non-local Postgres. See [security-model.md](security-model.md).
- **Rate limits trust `X-Forwarded-For`.**
- **A link-preview robot can use up a shared link's view limit.**
- **No favicon** for the public pages, so browsers log a 404 for it.
- **The browser end-to-end suite is not wired into CI.** `npm run e2e` exists and passes ([testing.md](testing.md)), but nothing runs it automatically.
- **The product name is undecided.** It is "KIJA Growth Intelligence". "Signal Test" already names the Brand Signal Test on the Kija site. Renaming is one file (`src/engine/brand.ts`) plus the tests that pin it, but it also changes the crawler's name and `robots.txt` token, which site owners may already be blocking.
- **GoHighLevel is disabled and unverified** ([GOHIGHLEVEL.md](GOHIGHLEVEL.md)).
