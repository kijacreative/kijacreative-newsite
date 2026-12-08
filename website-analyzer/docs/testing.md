# Testing

| Command | What it runs | Needs |
| --- | --- | --- |
| `npm test` | About 2,600 unit and integration tests in 56 files, in roughly 30 seconds | Nothing: no network, no API key, no browser server |
| `npm run typecheck` | `tsc --noEmit`, strict | |
| `npm run lint` | ESLint over the whole repository | |
| `npm run e2e` | 65 browser checks against a real production server | A production build (`npm run build`, or `npm run e2e -- --build`) and Chromium |
| `LIVE=1 npx vitest run tests/live-crawl.test.ts` | The legacy tool's crawl against a real site | Network. Skipped otherwise |

All of these pass on the current branch. The one skipped file is the live crawl above.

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
- a page that is not on the allow-list failing to frame the embed (the browser's own refusal).

It spends nothing and uses no key. It is not part of `npm test` because it needs a build and a browser; run it in CI after the build.

**Source-reading tests** (`tests/engine/boundaries.test.ts`) read the code itself so a later change cannot quietly break a promise:

- no em dashes or en dashes in the engine, its tests, the Kija app or the integration folder (house style);
- no engine module outside `net`, `providers` and `browser` calls `fetch`, imports an HTTP client or opens a socket;
- the URL guard's one test-only escape hatch is not exported publicly;
- no source references an email or SMS service or a CRM message-sending endpoint;
- scoring and rules never read the clock or a random number;
- client components never read a secret or import a provider;
- no source contains something shaped like a real API key.

**Generated documents** (`tests/engine/docs-generated.test.ts`): `docs/database-schema.md` and `docs/scoring-rules.md` must match what the code produces, and every table needs a one-line purpose. After changing the schema or a rule, run `npx tsx scripts/generate-docs.ts`.

**Deliverable guard** (`tests/ui/pilot-deliverable.test.ts`): the stored pilot report contains no script, is marked noindex, holds no internal material, and every measurement in its snapshot is marked live.

## Demo data

Demo fixtures exist for tests and for sales conversations about a method, and they are never allowed to pass as measurements:

- Every piece of evidence carries a provenance mode: `live`, `cached`, `demo`, `manual` or `estimate`.
- A rule that rests on demo evidence gets zero confidence, the score is marked not live, and the overall confidence is capped at 0.4 (the first two are tested directly).
- A report built from it shows a plain notice: "Demonstration data. Some figures in this report are fixtures, not measurements of a real site."
- The pilot snapshot is guarded by a test that every measurement in it is `live`.
- The legacy tool's sample data is switched on only by `MOCK_SOURCES=true`.

## Not covered

- No test calls a real paid provider, HighLevel, or any service that needs an account.
- No load test, and no test of several server instances sharing one database under contention beyond the queue's lease behaviour.
- No visual regression test. The report and landing page were reviewed by eye at desktop and phone widths.
- The Kija site itself is not under test; the embed was tested against a stand-in host page, including a real cross-origin HTTPS page by hand.
- No penetration test.
