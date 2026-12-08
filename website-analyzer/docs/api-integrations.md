# API integrations

Every outside service sits behind a small interface in `src/engine/providers`. A provider is built from the environment in one place (`registry.ts`). Building it makes no network call; it only records which credentials exist. A provider without credentials reports `not configured` and answers `unavailable` when asked, so the rest of the system degrades and never guesses.

**Verification status, stated plainly.** No credentials for any paid or keyed service exist in the build environment. Every adapter is tested against recorded responses and mock servers, and none has been run against its live service. The PageSpeed, CrUX and Places adapters carry `verifiedAgainstDocs: false` because the official documentation could not be reached from the build sandbox. Confirm each against its documentation, with a real key and a single test call, before relying on it.

The table below is printed from the code (`describeProviders`).

| Provider | Capability | Variables | Cost model | Docs |
| --- | --- | --- | --- | --- |
| Google PageSpeed Insights API v5 | Lighthouse lab data and field data in one call | `PAGESPEED_API_KEY` | Free within Google's default quota; a key is needed because unkeyed calls share a very small quota | [docs](https://developers.google.com/speed/docs/insights/v5/get-started) |
| Chrome UX Report API | Real-user field data per site and device | `CRUX_API_KEY` (or `PAGESPEED_API_KEY` when one Google Cloud key has both APIs) | Free within Google's default quota | [docs](https://developer.chrome.com/docs/crux/api) |
| Google Places API (New) Text Search | Business lookup, rating, website | `GOOGLE_PLACES_API_KEY` | Paid, about USD 0.035 per lookup at list price (estimate; price not verified). Only derived booleans and bands are stored, never place content | [docs](https://developers.google.com/maps/documentation/places/web-service/text-search) |
| DataForSEO Google SERP | Rankings and search results | `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` | Paid, about USD 0.002 per 10 results. The cost DataForSEO reports per task is recorded as actual | [docs](https://docs.dataforseo.com/v3/serp/google/organic/live/advanced/) |
| DataForSEO ranked keywords and search volume | Keywords a site ranks for, search volume | same | Paid; the ranked-keywords price is a placeholder estimate; search volume about USD 0.09 per request of up to 1,000 keywords | [docs](https://docs.dataforseo.com/v3/dataforseo_labs/google/ranked_keywords/live/) |
| DataForSEO backlinks summary | Referring domains and link counts | same | Paid, about USD 0.024 per summary. Needs its own DataForSEO subscription (reported minimum commitment of USD 100 a month); without it the capability reports `unauthorized`. Counts are a third-party index estimate | [docs](https://docs.dataforseo.com/v3/backlinks/summary/live/) |
| Anthropic Claude | Classify, interpret, write. Never sets a score | `ANTHROPIC_API_KEY`, optional `GI_LLM_MODEL`, `GI_LLM_EFFORT` | Paid per token; spend estimated from token counts | [docs](https://platform.claude.com/docs/en/api/messages) |
| AI answer visibility (API-simulated) | What AI platforms answer for a prompt | `OPENAI_API_KEY`, `PERPLEXITY_API_KEY`, or the DataForSEO pair for Google AI Overview and AI Mode | Paid per call and per platform; ChatGPT is model tokens plus USD 10 per 1,000 web searches, others per the adapter's price book | [docs](https://developers.openai.com/api/docs/guides/tools-web-search) |
| Local browser audits | Lighthouse, axe-core accessibility, screenshots | none (`CHROME_PATH` optional) | Free: runs on our own worker in a network-isolated Chromium, 10 to 40 seconds per Lighthouse run | [docs](https://github.com/GoogleChrome/lighthouse/blob/main/docs/readme.md#using-programmatically) |

Prices are estimates in `src/engine/providers/pricebook.ts`. A provider that reports its own cost records that as actual with `estimated: false`; everything else is `estimated: true`. An operation missing from the price book throws in tests rather than being priced at zero.

## AI visibility: what it is and is not

Observations record the **platform, the mode, the prompt, the time and the answer**. Two modes are never mixed:

- **API-simulated**: what an API returned. It can differ from what a consumer sees.
- **Consumer-observed / manual**: pasted in by an analyst through the import path (`providers/ai-import.ts`, JSON or CSV), for Copilot, which has no public API, and for any session an analyst ran by hand.

Mention extraction (`providers/ai-mentions.ts`) is pure: it searches the answer text for the business and competitors, never reads the answer as instructions, and never uses a model.

## What the pipeline calls today

`analyzeSite` calls CrUX, PageSpeed Insights and the local browser. The SERP, keyword, backlink, Places, AI and LLM adapters exist and are tested, but nothing calls them automatically yet (see [status.md](status.md)). Candidate discovery from search results is likewise written but not wired.

## HTTP behaviour common to all adapters

Provider requests go only to fixed, trusted endpoints (never to a customer-supplied address, which always goes through the guarded fetcher). Each has a timeout (30 seconds by default), and every message that leaves the HTTP layer is scrubbed of the credentials the request carried. There is no response-size cap on these trusted endpoints. A refused budget becomes `budget_exceeded` and is reported as a gap. Failures are classified (no credentials, unauthorized, rate limited, timeout, error) so a report can say why something is missing.

## Adding a provider

1. Define a small interface in `providers/types.ts`.
2. Write the adapter: read credentials only from the environment passed in, reserve spend through the budget gate before a paid call, return `ProviderResult` (`ok`, `unavailable` or `error`) with provenance.
3. Add its prices to `pricebook.ts` and wire it into `registry.ts` and `describeProviders`.
4. Test it against recorded responses and with a mock server. Do not call a real service in tests.
5. Add its variables to `.env.example` and [environment-variables.md](environment-variables.md).

## GoHighLevel

See [GOHIGHLEVEL.md](GOHIGHLEVEL.md). It is the only integration that writes to an outside system, and it ships disabled.
