# Migration record

This directory holds the Kija Signal Test website analyzer. It was built in a separate private repository, next to an unrelated
restaurant analyzer. The two tools are separate products, so the website analyzer moved here and the restaurant analyzer was left
to stand alone where it was. The combined history stays in that private repository and was not merged to its main branch.

## History

The commits that touched the website analyzer were replayed into this repository with `git filter-branch`, moved under
`website-analyzer/`. Commits that touched nothing in the kept set were dropped. Authors and dates are unchanged, so `git log -- website-analyzer/`
and `git blame` still work. The tree and a few commit messages were scrubbed after the first push, because this repository is
public (see "Deliberately left out"); the commit ids are therefore new. The history joins this repository through one merge commit
(`--no-ff`, unrelated histories), so nothing in the static site's own history was rewritten.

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
`src/lib/db/index.ts` (connection only, no restaurant schema), `src/app/api/health/route.ts`, `tests/server-only-stub.ts`,
`.gitignore`, `AGENTS.md`, `README.md` (the Signal Test half only) and this file.

The docs were edited to describe a separate deployment (own Vercel project with root directory `website-analyzer`) and to drop
the legacy restaurant sections.

## Placement on the Kija home page

The requirement that the analyzer sit on the home page directly below the hero is met outside this directory, in the site's own
source, because the home page is built from there: `src/pages/home-b.js` (the section), `src/global.css` (its styles),
`src/data/site.js` (the analyzer's address), `scripts/check.mjs` (a placement check), `build.mjs` (one log line), `CLAUDE.md`
(a short note). The section frames the analyzer's one-field form through the existing embed loader. See
`integrations/kija-site/README.md`. Nothing is deployed, and the analyzer's address is the proposed
`https://analyze.kijacreative.com`, which nothing answers on yet.

## Deliberately left out

- **The pilot report and its measurement snapshot.** They describe a named business and this repository is public, so they are
  kept privately and were removed from every commit replayed here, not only from the tip. Prose that restated their findings
  (measured percentages, the headline finding, the peer count) was also removed from the docs and from a few commit messages
  and replaced with generic wording. Three things follow from that:
  - `tests/ui/pilot-deliverable.test.ts` skips unless `KIJA_PILOT_DIR` points at a copy.
  - The studio part of `tests/e2e/` skips unless `KIJA_PILOT_SNAPSHOT` points at a snapshot, and says so when it does.
  - `.gitignore` refuses `docs/pilot/`, `pilot-out/`, `*.analyses.json*`, `*.report*.json*`, `report.html` and `report.pdf`.
- **The restaurant analyzer**: Lead Command Center, restaurant scoring, its own sources and the login gate.
- **Secrets**: none exist in the history. `.env.example` holds variable names with non-secret defaults only.

## Kept although they name the pilot business

`scripts/run-pilot.ts`, `scripts/rebuild-pilot.ts` and `README.md` name the pilot business, and `scripts/pilot-candidates.ts` names
the public competitors that were considered for it. They contain no measurement figures or findings from the private report.
Test fixtures that used the real names or real sitemap sizes now use invented ones. `src/engine/crawl/platform.ts` and three test
files name the hosted print-on-demand platform the engine can detect; that is a feature, not a finding. Four older commit messages
still mention the business or a competitor, and earlier commits hold earlier versions of the files above. Whether the pilot business should appear in this repository at all is not decided
here (below).

## Not decided here

- Whether the pilot business's name may appear in this public repository, and whether the pilot scripts and tests that name it should
  move to the private repository. Nothing here asserts a commercial relationship with it.
- Which tool owns the shared `/api/health` route and `tests/server-only-stub.ts`: both repositories now carry a copy.
- How "Kija Signal Test" relates to the existing Brand Signal Test widget (`src/widgets/brand-signal-test.js` at the root of
  this repository). They were not merged.
- The home page already has a section called "The Signal Test" (the Brand Signal Test, `/the-kija-method`), which now sits just
  below the analyzer section. The analyzer section is headed "Website check" so the two are not mistaken for each other.
  Whether they should be one product is Kija's call.
- This directory has its own `package.json` and is not wired into the root `build.mjs` or `vercel.json`. Deploying it needs
  a separate Vercel project, which is a decision for Kija and was not made here.
