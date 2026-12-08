# Kija Signal Test

A website and digital-presence analyzer for small and mid-sized businesses. It reads a website the way a customer, a search engine and an AI
assistant would, scores it with a transparent method, compares it with genuinely comparable businesses, and turns the gaps into a prioritised,
client-ready plan. It is built for Kija Creative as one shared engine with several front ends.

**Where this lives.** This is the `website-analyzer/` directory of the kijacreative.com repository. It is a self-contained Next.js app with its
own `package.json`, tests and database, and it shares no code or build step with the static site that the repository root builds. Run every
command below from this directory. It began in a separate private repository next to an unrelated restaurant tool and was moved here with
its history (see [MIGRATION.md](MIGRATION.md)).

**Status: working foundation, not a finished platform.** The measurement engine, scoring, comparison, report, public Quick Scan, embeddable form and a small private
staff studio are built and tested, and the engine was run against a live site. Starting an analysis from the studio, the GoHighLevel connection (built
but disabled and unverified) and several measurement modules are not finished. [docs/status.md](docs/status.md) lists what is completed, tested, partly built and blocked, without rounding up.

## What exists

| Channel | What it is | State |
| --- | --- | --- |
| Public analyzer | Home page with a URL box, a free Quick Scan, a private 7-day result page, methodology, crawler and privacy pages | Built and tested |
| Embeddable form | One input and one button in an isolated frame for the Kija website, plus a drop-in snippet | Built, tested in a real cross-origin browser |
| Shared reports | Approved reports behind expiring, revocable links that are never indexed | Built and tested |
| Staff studio | Private screens at `/studio`: sign-in with roles, reports (preview, approve, publish, expiring links), leads (import, review, suppress, export), budgets and kill switches | Built and tested. No two-factor sign-in, no staff management screen |
| Command line | Full single-site and competitive analysis, report rebuild and export | Built and used for the pilot |

The first live test case was **punchycowboy.com**. The competitive report built from it and the measurement snapshot behind it describe a named
business, so they are **not** in this repository (it is public) and are kept privately. The tests that read them are skipped when the files are absent (see
[docs/testing.md](docs/testing.md)).

## Run it

```bash
cd website-analyzer
npm install
cp .env.example .env.local      # every key is optional; a missing key switches off only the source that needs it
npm run dev                     # http://localhost:3000
```

With no `DATABASE_URL` an embedded PGlite database is created in `.data/pglite`, so nothing else needs installing. Production needs Postgres.

```bash
npm run studio -- create-staff --email you@example.com --name "You" --role owner   # first staff account, then sign in at /studio
npm run typecheck               # tsc
npm run lint                    # eslint
npm test                        # vitest, about 2,770 tests, no network and no API keys needed
npm run build                   # production build
```

Analyze one site from the command line (no paid service is ever used unless a budget is opened):

```bash
npx tsx scripts/analyze-site.ts https://example.com --depth competitive --browser
npx tsx scripts/run-pilot.ts --subject https://subject.example/ --label "Subject Name" --out ./pilot-out --browser   # a competitive run against the candidate peers in scripts/pilot-candidates.ts
npx tsx scripts/rebuild-pilot.ts <snapshot.analyses.json.gz> --out /tmp/report.json   # rebuild a report from a saved snapshot, no network
```

## Documentation

| Document | What it covers |
| --- | --- |
| [docs/status.md](docs/status.md) | Completed, tested, partly built and blocked, item by item |
| [docs/architecture.md](docs/architecture.md) | Layers, data flow, jobs, how the channels share one engine |
| [docs/database-schema.md](docs/database-schema.md) | Every table and column (generated from the code) |
| [docs/scoring-methodology.md](docs/scoring-methodology.md) | How the KIJA Digital Growth Score works and what it refuses to do |
| [docs/scoring-rules.md](docs/scoring-rules.md) | Every rule, weight, and industry profile (generated from the code) |
| [docs/api-integrations.md](docs/api-integrations.md) | Each provider: what it gives, what it costs, what is verified |
| [docs/environment-variables.md](docs/environment-variables.md) | Every variable, what happens without it |
| [docs/deployment.md](docs/deployment.md) | Staging first, then production; workers; checks before go-live |
| [docs/cost-controls.md](docs/cost-controls.md) | Budgets, levels, kill switches, public limits |
| [docs/security-model.md](docs/security-model.md) | SSRF defence, crawling rules, untrusted content, links, framing |
| [docs/testing.md](docs/testing.md) | What is tested, how, and what is not |
| [docs/kija-embedding.md](docs/kija-embedding.md) | Putting the analyzer below the Kija hero |
| [docs/GOHIGHLEVEL.md](docs/GOHIGHLEVEL.md) | The CRM hand-off, its safety rules, and what is unverified |
| [docs/known-limitations.md](docs/known-limitations.md) | What the product cannot do yet |
| [docs/roadmap.md](docs/roadmap.md) | What comes next, in order |

## Ground rules the code enforces

- The score is deterministic. A language model may classify and write, but it never sets a number.
- Missing data is "unavailable", never zero. A check that does not apply is left out and reported.
- Nothing measured is shown without its source and time. Demo data is labelled and can never appear as a live measurement.
- No business is contacted automatically. No form is submitted, no order placed, no account created.
- Paid services are off until an administrator sets a budget. Every paid call is refused otherwise.
- Prospect-specific reports are never indexed and are reachable only through approved, expiring links.
