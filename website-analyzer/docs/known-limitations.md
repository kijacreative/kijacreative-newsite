# Known limitations

Written to be read before a decision, not after. The itemised state is in [status.md](status.md).

## What the product cannot do yet

- **The studio is small on purpose.** Staff can sign in, read and approve reports, issue and revoke links, import and review leads, suppress businesses, export a CSV, and set budgets and kill switches. They cannot yet start an analysis from a screen, add or manage staff accounts or change a password (command line only), edit a competitor list, connect HighLevel, or see a list of their own sessions. Sign-in is a password alone: no two-factor step, no single sign-on, no self-service reset.
- **Reports reach the studio from the command line.** A competitive report is built with `scripts/` and loaded with `npm run studio -- import-report`. Public Quick Scan reports belong to the visitor, live in a separate organization and are not listed.
- **The Quick Scan usually withholds the overall score.** It measures what a crawl can measure. The score needs at least 60% of the weighted checks, and AI visibility and the visual rubric are not measured yet. Category scores for what was measured are shown, with the gaps named. The threshold was kept deliberately rather than lowered to show a number.
- **No automatic search, ranking, keyword, backlink, place or AI-answer measurement.** The adapters exist and are tested against recorded responses; the pipeline does not call them, and there are no keys.
- **No visual design review.** The 16-criterion rubric and the creative director's override screen are not built. Design is scored only from checks computable from page structure and style.
- **No journey analysis, no Before vs After, no proposals or outreach assets, no revenue simulator screen, no monitoring runs, and no PDF export from the studio (a command-line PDF exists).** Engine pieces exist for the simulator and the potential gap; nothing presents them.
- **Competitive reports are command-line runs.** They are not durable jobs and cannot be started from a screen; only the finished report can be loaded into the studio.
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
- **The database connection** (`src/lib/db/index.ts`) turns certificate verification off for non-local Postgres. See [security-model.md](security-model.md).
- **Rate limits trust `X-Forwarded-For`.**
- **A link-preview robot can use up a shared link's view limit.**
- **No favicon** for the public pages, so browsers log a 404 for it.
- **The browser end-to-end suite is not wired into CI.** `npm run e2e` exists and passes ([testing.md](testing.md)), but nothing runs it automatically.
- **The product is named "Kija Signal Test", and Kija has not yet said how that relates to the Brand Signal Test already on kijacreative.com.** The name was set on Kija's instruction (the original brief called it "KIJA Growth Intelligence" as a working name). If the two are meant to be one tool, the public pages and the Brand Signal Test need a shared entry point; if they are separate, the page copy should say so. The name lives in `src/engine/brand.ts`. It also sets the crawler's user agent (`KijaSignalTestBot`) and `robots.txt` token, so it should be settled before the crawler runs against real sites at volume, because site owners who block a token by name will not know a later rename.
- **GoHighLevel is disabled and unverified** ([GOHIGHLEVEL.md](GOHIGHLEVEL.md)).
