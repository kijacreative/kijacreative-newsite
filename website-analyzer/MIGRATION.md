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
  kept privately and are not in the tip of this branch. Prose that restated their findings (measured percentages, the headline
  finding, the peer count) was also removed from the docs at the tip and replaced with generic wording. **Earlier commits in
  this pull request were not fully cleaned**: see "What earlier commits still hold" below. Three things follow from the
  removal:
  - `tests/ui/pilot-deliverable.test.ts` skips unless `KIJA_PILOT_DIR` points at a copy.
  - The studio part of `tests/e2e/` skips unless `KIJA_PILOT_SNAPSHOT` points at a snapshot, and says so when it does.
  - `website-analyzer/.gitignore` refuses `docs/pilot/`, `pilot-out/`, `*.analyses.json*`, `*.report*.json*`, `report.html` and `report.pdf`, and the repository's root `.gitignore` refuses `docs/pilot/`, `pilot-out/`, `*.analyses.json*`, `*.report.json` and `*.report.internal.json`, so a command run from the repository root is covered too.
- **The restaurant analyzer**: Lead Command Center, restaurant scoring, its own sources and the login gate.
- **Secrets**: none exist in the history. `.env.example` holds variable names with non-secret defaults only.

## Kept although they name the pilot business

At the tip, `README.md` names the pilot business (the scripts take the subject on the command line, so they no longer do), and
`scripts/pilot-candidates.ts` names the public competitors that were considered for it, with each one's own page title and no
judgement about it. Test fixtures that used real names or real measured values now use invented ones; a comparison of the tip's
numbers and phrases against the private files found no remaining match other than public constants and the engine's own rule
text. `src/engine/crawl/platform.ts` and a few test files name the hosted print-on-demand platform the engine can detect; that
is a feature, not a finding. Whether the pilot business should appear in this repository at all is not decided here (below).

## What earlier commits still hold

The branch history was rewritten once to remove the private files and the sentences that restated them, but that pass was not
complete, and the follow-up fixes were made as new commits on top rather than by rewriting again. A second review of the 43
commits found, in earlier commits and so in the pull request's history:

- the pilot business's name or domain in up to eleven files in a single commit, and competitors' names in about nineteen blobs;
- text derived from the private report in earlier versions of `scripts/pilot-candidates.ts` and `scripts/run-pilot.ts`
  (per-peer rationale wording), and a little report-derived wording in about ten other files;
- real sitemap sizes, counts and page text from the measured site, used as fixtures in about nine test files, in earlier versions of them;
- four commit messages that name the business or a competitor (`83a495c`, `2430f51`, `9ae7069`, `9688477`) and a `Claude-Session` link
  in each commit message (the session attribution line, which identifies a private working session).

Only a further rewrite removes these, and even then the earlier head of this branch (`a5c7e3e`) and its commits stay
fetchable by hash from GitHub, and are linked from the pull request's timeline, until GitHub removes them. Whether to rewrite
again, ask GitHub Support to remove the old hashes and cached views, and delete the Vercel preview deployments built from the old
head is a decision for the repository owner; none of it has been done.

## Not decided here

- Whether the pilot business's name may appear in this public repository, and whether the pilot scripts and tests that name it should
  move to the private repository. Nothing here asserts a commercial relationship with it.
- Which tool owns the shared `/api/health` route and `tests/server-only-stub.ts`: both repositories now carry a copy.
- How "Kija Signal Test" relates to the existing Brand Signal Test widget (`src/widgets/brand-signal-test.js` at the root of
  this repository). They were not merged.
- The home page already has a section called "The Signal Test" (the Brand Signal Test, `/the-kija-method`), which sits just
  below the analyzer section whenever that section is included (it is not in a build without `KIJA_ANALYZER_ORIGIN` unless it is a
  Vercel preview). The analyzer section is headed "Website check" so the two are not mistaken for each other.
  Whether they should be one product is Kija's call.
- This directory has its own `package.json` and is not wired into the root `build.mjs` or `vercel.json`. Deploying it needs
  a separate Vercel project, which is a decision for Kija and was not made here.
