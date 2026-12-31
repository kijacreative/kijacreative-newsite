# Environment variables

`.env.example` lists every variable with a comment. Copy it to `.env.local` for development. Never commit `.env.local` or a real key; the repository ignores `.env*` except `.env.example`, and a test fails if a source file contains something that looks like a real API key.

Everything is optional except where marked. A missing key switches off the one data source that needs it. Secrets are read on the server only; a test fails if a client component reads one or imports a provider.

## Core

| Variable | Needed | Default | What it does |
| --- | --- | --- | --- |
| `DATABASE_URL` | **Production** | none | Postgres connection string, as the provider gives it (`?sslmode=require` is fine: the app reads the SSL setting itself, and `sslmode=verify-full` turns certificate verification on). Without it the embedded PGlite database in `PGLITE_DATA_DIR` is used, and production start refuses unless `PGLITE_DATA_DIR` is set. Do not use PGlite on a host with a read-only or temporary disk. |
| `PGLITE_DATA_DIR` | no | `.data/pglite` | Where the embedded development database lives. |
| `PUBLIC_BASE_URL` | production, **at build time** | `http://localhost:3000` | Public address with no trailing slash. Used for canonical links, `robots.txt` and `sitemap.xml`. These are generated when the app is **built**, so set it in the build environment. A build without it prints a warning and publishes `localhost` addresses. |
| `IP_HASH_SALT` | recommended | random per process | Salt for the one-way hash kept of each visitor's network address. Without it, limits reset on restart and differ between instances. Generate with `openssl rand -hex 32`. |
| `EMBED_ALLOWED_ORIGINS` | to embed | empty (nobody) | Space or comma separated `https://` origins that may frame `/embed`. Read on every request; no rebuild needed. Anything that is not a plain https origin is dropped. |

## Measurement providers

| Variable | Provider | Cost | Without it |
| --- | --- | --- | --- |
| `PAGESPEED_API_KEY` | PageSpeed Insights | Free quota | No lab test from Google; unkeyed calls share a tiny quota |
| `CRUX_API_KEY` | Chrome UX Report (or `PAGESPEED_API_KEY`) | Free quota | Field data is "unavailable" |
| `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` | DataForSEO (SERP, keywords, backlinks, Google AI Overview and AI Mode) | Paid | No rankings, keyword volume, backlinks |
| `GOOGLE_PLACES_API_KEY` | Google Places | Paid | No place lookup |
| `OPENAI_API_KEY`, `PERPLEXITY_API_KEY` | AI answer visibility | Paid | No API-simulated answers |
| `GI_OPENAI_MODEL`, `GI_PERPLEXITY_MODEL` | model overrides | | Adapter default |
| `ANTHROPIC_API_KEY` | Claude (classify, interpret, write) | Paid | Deterministic fallbacks; no model help |
| `GI_LLM_MODEL`, `GI_LLM_EFFORT` | Claude overrides | | Adapter default |

Providing a key does not by itself allow a paid call. Paid calls are refused until an administrator opens a budget ([cost-controls.md](cost-controls.md)).

## Browser worker

| Variable | What it does |
| --- | --- |
| `CHROME_PATH` | Chrome or Chromium binary for Lighthouse, accessibility checks and screenshots |
| `PLAYWRIGHT_BROWSERS_PATH` | Where Playwright finds its own browser |
| `GI_BROWSER_NO_SANDBOX` | `1` to run without the Chromium sandbox. Only inside a container that cannot create one. Running as root has the same effect, and logs a warning when it does |
| `GI_PUBLIC_BROWSER` | `1` adds the mobile browser checks to the public Quick Scan: Lighthouse (45 second cap) and accessibility (20 second cap). The Chromium is the hosted one from `@sparticuz/chromium`, pinned at 158.0.1, which needs Node 22.17 or newer. Anything else leaves the public scan as it was. Free checks only: the public scan's budget gate is closed in code. See [deployment.md](deployment.md#quick-scan-browser-checks-gi_public_browser). |

## GoHighLevel (reserved)

`GHL_ACCESS_TOKEN`, `GHL_LOCATION_ID` and `GHL_WEBHOOK_ED25519_PUBLIC_KEY` are the names reserved for the future route. **No code reads them today.** See [GOHIGHLEVEL.md](GOHIGHLEVEL.md).

## Not environment variables

Budgets, kill switches and public-scan limits are not set here. Budgets and kill switches are rows in `gi_settings` and default to closed. The public scan limits are constants in `src/engine/scan/service.ts`. See [cost-controls.md](cost-controls.md).
