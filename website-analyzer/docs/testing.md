# Testing

| Command | What it runs | Needs |
| --- | --- | --- |
| `npm test` | About 2,770 unit and integration tests in 54 files, in roughly 40 seconds. A few skip when something they need is missing: a Chromium browser, a network, or a private copy of the pilot report | Nothing: no network, no API key, no browser server |
| `npm run typecheck` | `tsc --noEmit`, strict | |
| `npm run lint` | ESLint over the whole repository | |
| `npm run e2e` | 66 browser checks against a real production server (public product), plus 65 of the private studio when `KIJA_PILOT_SNAPSHOT` points at a saved snapshot, which is not in this repository. `-- --shots <dir>` also saves screenshots | A production build (`npm run build`, or `npm run e2e -- --build`) and Chromium |

All of these pass on the current branch. What skips is listed above.

## What the tests are

**Unit tests** (`tests/engine`, `tests/ui`) cover each engine module on its own: the URL guard against hostile address spellings, robots matching, the crawler, page extraction, every rule family, scoring and aggregation, comparison, peer selection, the simulators, lead parsing and workflow, report assembly and storage, provider adapters.

**Integration tests** run real engine code against a real database: an in-memory PostgreSQL (PGlite) with the real migrations applied. The job queue, the budget gate, report storage and share links, lead import and suppression, CRM hand-off and the whole Quick Scan (address in, durable job, background step, stored report, status, result) are tested this way. The crawler and the safe fetcher are tested with local servers and a small in-memory web (`tests/engine/fixtures/fake-web.ts`) so nothing reaches the internet.

**Provider tests** use recorded responses and mock servers (`tests/engine/fixtures/providers`). They prove the adapter reads the documented shape, scrubs credentials from errors, classifies failures, respects the budget gate, and degrades to `unavailable`. They do **not** prove the live service behaves that way; see [api-integrations.md](api-integrations.md).

**Browser tests.** `browser-live` launches a real Chromium against a local page that deliberately tries to reach the cloud metadata address, a private address and a second local port. None of those requests may leave the guarded proxy, and every audit must still complete. It runs whenever a Chromium is found.

**End to end** (`tests/e2e/run.ts`) starts `next start` on a free port with a throwaway database and drives a real browser. It checks:

- the framing, caching, indexing and referrer headers of the public pages, the embed and a result page;
- `robots.txt` and the sitemap;
- every public page at desktop and phone widths: it loads, throws no script error, does not scroll sideways, has one heading;
- axe-core on every public page: no serious or critical accessibility violation;
- the headline as real page text, the call-to-action wording, an IP address refused in plain words, a valid address moving to a private result page, and an unreadable site reported honestly with no invented score;
- a page that is not on the allow-list failing to frame the embed (the browser's own refusal);
- the studio, signed in as real staff in a throwaway database. The door: every studio page sends a visitor without a session to sign-in, the lead export is not served to them, a wrong password and an unknown address get the same answer, eight wrong guesses lock the account, a forged cookie is turned back, the cookie is HttpOnly, SameSite Lax and limited to `/studio`, and the redirect after sign-in cannot leave the studio. Roles: a viewer can read but is not offered, and cannot perform, approval, import or export. Sales can import leads, approve and suppress, and export a CSV without the suppressed lead; a re-import skips the suppressed one. An owner can approve a report, publish it, create a link (shown once), open the report as a visitor with no account, revoke the link and see it stop working. A viewer's overview shows no spend. A switches form left open in a second tab does not undo a switch turned on in the first. Usage: a daily cap below a per-scan cap is refused, enabling paid services is explicit, one switch can pause public scans and a visitor then gets an honest refusal. Every studio screen passes axe, none scrolls sideways at phone width, and after sign-out a copied cookie no longer works. The run ends by verifying the audit log's hash chain.

It spends nothing and uses no key. It is not part of `npm test` because it needs a build and a browser; run it in CI after the build.

**Source-reading tests** (`tests/engine/boundaries.test.ts`) read the code itself so a later change cannot quietly break a promise:

- no em dashes or en dashes in the engine, its tests, the Kija app or the integration folder (house style);
- no engine module outside `net`, `providers` and `browser` calls `fetch`, imports an HTTP client or opens a socket;
- the URL guard's one test-only escape hatch is not exported publicly;
- no source references an email or SMS service or a CRM message-sending endpoint;
- scoring and rules never read the clock or a random number;
- client components never read a secret or import a provider;
- no source contains something shaped like a real API key;
- the studio: every page calls `requireStaff()`, every exported action calls `actorFor(permission)` before touching data, the lead export route checks the session and the permission, no studio file uses `dangerouslySetInnerHTML`, client components import no engine or server code, the session cookie is written in one file with `httpOnly: true`, and no studio route handler accepts POST, PUT, PATCH or DELETE.

**Staff accounts and studio** (`tests/engine/auth.test.ts`, `tests/engine/studio.test.ts`): password hashing and rejection of weak passwords, session creation, expiry and revocation, disabled users, lockout and its window, identical failure for every cause, the role table (every action, every role), the safe redirect rules against dozens of hostile paths, the audit log's hash chain and its secret redaction, budget and switch administration (including the public organization), report lifecycle limited to the caller's organization, and the studio's database queries. A mutation check was run by hand: removing a `requireStaff`, an `actorFor` or a `can` call, or enabling a disabled user, makes a test fail.

**Pilot review regressions** (`tests/engine/pilot-review.test.ts`, `crawl-planner.test.ts`, `render-fidelity.test.ts`, parts of `scoring.test.ts`, `competitors.test.ts`, `crawl-extract.test.ts` and `tests/ui/report-view.test.ts`): every defect found by reviewing the first real pilot measurements has a test that fails without its fix. They cover a hosted storefront being compared by sitemap size with shops that list their products (it is now "size unknown", not a mismatch), a children's brand sold to parents, labels that must not say "comparable" or "search competitor" without the evidence, prices taken from shipping thresholds and gift cards, a failed third-party frame in the real Lighthouse 13.7 request shape being mistaken for a failed page, a crawl that spent its page budget on one design in every garment, a comparison and an overall score that must be withheld below the coverage minimums, an FAQ laid out as an accordion, twin checks counted once in tallies, a category that was not compared told apart from one that was not measured, one of two twin checks used for a card and its peer numbers, opportunity stake on the published weights, single lab runs capped in confidence, the share of lab requests that could not be loaded, which recommendations depend on a hosted platform, the client copy of a report carrying no internal brief, and the wording of coverage, platform and provenance. The fixtures are invented or constructed approximations; none is a copy of a real store's page.

**Generated documents** (`tests/engine/docs-generated.test.ts`): `docs/database-schema.md` and `docs/scoring-rules.md` must match what the code produces, and every table needs a one-line purpose. After changing the schema or a rule, run `npx tsx scripts/generate-docs.ts`.

**Deliverable guard** (`tests/ui/pilot-deliverable.test.ts`): the stored pilot report contains no script, is marked noindex, holds no internal material, and every measurement in its snapshot is marked live. The report and snapshot describe a named business and are kept privately, so this guard skips unless `KIJA_PILOT_DIR` points at a copy.

## Demo data

Demo fixtures exist for tests and for sales conversations about a method, and they are never allowed to pass as measurements:

- Every piece of evidence carries a provenance mode: `live`, `cached`, `demo`, `manual` or `estimate`.
- A rule that rests on demo evidence gets zero confidence, the score is marked not live, and the overall confidence is capped at 0.4 (the first two are tested directly).
- A report built from it shows a plain notice: "Demonstration data. Some figures in this report are fixtures, not measurements of a real site."
- The pilot snapshot is guarded by a test that every measurement in it is `live` (run where the snapshot is available).

## Not covered

- No test calls a real paid provider, HighLevel, or any service that needs an account.
- No load test, and no test of several server instances sharing one database under contention beyond the queue's lease behaviour.
- No visual regression test. The report and landing page were reviewed by eye at desktop and phone widths.
- The Kija site itself is not under test; the embed was tested against a stand-in host page, including a real cross-origin HTTPS page by hand.
- No penetration test.
