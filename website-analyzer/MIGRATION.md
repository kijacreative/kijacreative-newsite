# Migration record

This directory holds the Kija Signal Test website analyzer. It was built in a separate private repository, next to an unrelated
restaurant analyzer. The two tools are separate products, so the website analyzer moved here and the restaurant analyzer was left
to stand alone where it was. The combined history stays in that private repository and was not merged to its main branch.

## History

This directory arrives as a single commit on top of `main`. The development history stays in the private repository where it was built
and is not carried over. Nothing in the static site's own history is touched.

## What came from where

Everything under the origin paths on the left now lives under `website-analyzer/` here, at the same relative path.

| Origin path | Contents |
| --- | --- |
| `src/engine/` | Crawler, render worker, rules and scoring, comparison, competitor discovery, opportunity ranking, reports, AI visibility, leads, GHL hand-off, database layer for the `gi_` tables |
| `src/app/(kija)/`, `src/app/(studio)/` | Public scan and report pages, embed page, studio (staff only) |
| `src/app/api/v1/public/scans/` | The public Quick Scan API (start a scan, read its progress). The studio uses server actions, plus one route handler (the leads CSV export). |
| `src/app/robots.ts`, `src/app/sitemap.ts` | Robots and sitemap for the analyzer site |
| `src/components/report/`, `src/styles/` | Report view, charts, styles |
| `src/lib/site.ts`, `visitor.ts`, `embed-origins.ts` | Site URL, visitor handling, embed origin allow-list |
| `public/embed.js` | Embed loader |
| `integrations/` | Kija site snippet and GHL notes |
| `drizzle-engine/`, `drizzle.engine.config.ts` | Engine migrations and their config |
| `scripts/` | Analyze, pilot run and rebuild, export, docs generation, studio, migration embedding |
| `tests/engine/`, `tests/ui/`, `tests/e2e/`, `tests/next-compiled.d.ts` | Test suites, fixtures and the end-to-end run |
| `docs/` | Methodology, architecture, security model, testing, status, limitations, roadmap, generated references |
| `.env.example` | Variable list (legacy restaurant section removed) |

## New files written for the standalone copy

These did not exist in the origin as separate files, or were cut down from restaurant-app versions:
`package.json` and its lockfile, `tsconfig.json`, `eslint.config.mjs`, `vitest.config.mts`, `next.config.ts` (website headers
only), `src/proxy.ts` (public and studio route classes only), `src/lib/env.ts` (`NODE_ENV` and `DATABASE_URL` only),
`src/lib/db/index.ts`, `src/lib/db/connection.ts` and `src/lib/db/errors.ts` (connection only, no restaurant schema), `src/app/api/health/route.ts` and `src/app/api/health/db/route.ts`, `tests/server-only-stub.ts`,
`.gitignore`, `AGENTS.md`, `README.md` (the Signal Test half only) and this file.

The docs were edited to describe a separate deployment (own Vercel project with root directory `website-analyzer`) and to drop
the legacy restaurant sections.

## Placement on the Kija site

The requirement that the analyzer sit on the home page directly below the hero, on the Test Your Signal page above the brand test,
and on its own landing page, `/website-check`, is met outside this directory, in the site's own source, because those pages are
built from there: `src/templates/analyzer.js` (the frame all three share), `src/pages/home-b.js`, `src/pages/capture.js` and
`src/pages/website-check.js` (the placements), `src/templates/signal-screen.js` and `src/widgets/signal-screen.js` (the signal screen
beside the tests), `src/global.css` (styles), `src/data/site.js` (whether the section is included, and the analyzer's address),
`scripts/check.mjs` (the placement check), `build.mjs` (the landing page and a log line), `src/widgets/brand-signal-test.js` (one
event for the screen), `CLAUDE.md` (a note), `.gitignore` (private report outputs). The section frames the analyzer's one-field form through the existing embed loader. See
`integrations/kija-site/README.md`. The analyzer runs as its own Vercel project at
`https://kijacreative-analyzer.vercel.app`; this site's sections stay off until `KIJA_ANALYZER_ORIGIN` names it.

## Deliberately left out

- **A private pilot report and its measurement snapshot.** This repository is public, so they are kept privately. Three things follow:
  - `tests/ui/pilot-deliverable.test.ts` skips unless `KIJA_PILOT_DIR` points at a copy.
  - The studio part of `tests/e2e/` skips unless `KIJA_PILOT_SNAPSHOT` points at a snapshot (and `KIJA_PILOT_CANDIDATES` at the candidate list), and says so when it skips; with only one of the two set, or a path that does not exist, it stops with an error.
  - Both `.gitignore` files (this directory's and the repository root's) refuse the same paths: `docs/pilot/`, `pilot-out/`, `*.analyses.json*`, `*.analysis.json*`, `*.report*.json*`, `report.json`, `report.internal.json`, `report.html` and `report.pdf`, so a command run from either place is covered.
- **Pilot inputs.** The pilot scripts take their subject on the command line (`--subject`, `--label`) and their candidate peers from
  a JSON file (`--candidates`, or `KIJA_PILOT_CANDIDATES`; format in `scripts/pilot-candidates.ts`). Test fixtures use invented
  business names. Their domains are not checked for registration; real domains appear in them only for platforms, marketplaces
  and well-known brands.
- **The restaurant analyzer**: a separate restaurant tool, its scoring, its own sources and its login gate.
- **Secrets**: none are present. `.env.example` holds variable names with non-secret defaults only.

## Not decided here

- Which tool owns the shared `/api/health` route and `tests/server-only-stub.ts`: both repositories now carry a copy.
- How "Kija Signal Test" relates to the existing Brand Signal Test widget (`src/widgets/brand-signal-test.js` at the root of
  this repository). They were not merged.
- The home page already has a section called "The Signal Test" (the Brand Signal Test, `/the-kija-method`), which sits just
  below the analyzer section whenever that section is included (it is not in a build without `KIJA_ANALYZER_ORIGIN` unless it is a
  Vercel preview). The analyzer section is headed "Website check" so the two are not mistaken for each other.
  Whether they should be one product is Kija's call.
- This directory has its own `package.json` and is not wired into the root `build.mjs` or `vercel.json`. Deploying it needs
  a separate Vercel project, which is a decision for Kija and was not made here.
