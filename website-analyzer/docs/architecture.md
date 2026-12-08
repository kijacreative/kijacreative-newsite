# Architecture

One engine, several front ends. Nothing about scoring, evidence or comparison lives in a page; every channel calls the same modules and reads the same tables.

```
 Kija website ──iframe──▶ /embed ─┐
 Public home page ───────────────┤
 Staff studio (not built) ───────┤──▶ src/app (Next.js App Router) ──▶ src/engine ──▶ PostgreSQL (gi_* tables)
 Command line (scripts/) ────────┘                                         │
                                                                           └──▶ providers (PSI, CrUX, DataForSEO, AI, CRM)
                                                                           └──▶ isolated browser (Lighthouse, axe, screenshots)
```

## Layers

| Layer | Where | Rule |
| --- | --- | --- |
| Studio | `src/app/(studio)` | The private staff screens: overview, reports, leads, usage and limits. Every page, server action and route calls `requireStaff()` or `actorFor("permission")` itself (enforced by a test). Staff identity lives in `src/engine/auth`. |
| Pages and routes | `src/app/(kija)`, `src/app/api/v1/public` | Thin. Validate input, call the engine, render. Client components never import a provider or read a secret (enforced by a test). |
| Legacy tool | `src/app/(cliqbux)`, `src/lib/{checks,copy,offer,...}` | The earlier Cliqbux restaurant analyzer. Unchanged, behind its own password. |
| Route gate | `src/proxy.ts` | Three classes: public, studio (cookie, verified again inside each page), legacy (shared password). Also sets the per-request embed frame policy. |
| Engine | `src/engine/*` | All product logic. Only `net`, `providers` and `browser` may touch the network (enforced by a test). `scoring` and `rules` never read the clock or a random number (enforced by a test). |
| Database | `src/engine/db`, `drizzle-engine/` | PostgreSQL through Drizzle. Every row carries an `organization_id`. |

## Engine modules

| Module | Responsibility |
| --- | --- |
| `net` | URL guard, safe fetcher, robots, bot detection, rate limits |
| `crawl` | Crawler, page extraction, sitemaps, link check, platform detection, content sanitising |
| `browser` | Isolated Chromium launch, guarded proxy, render-fidelity check, Lighthouse, axe, screenshots |
| `providers` | One adapter per outside service, behind small interfaces, with a registry and a price book |
| `core` | Evidence types, provenance (live, cached, demo, manual, estimate), ids |
| `rules`, `scoring` | The 109 rules, the aggregator, like-for-like comparison, methodology constants |
| `industry` | Classification, weight profiles, per-rule tuning with stated reasons |
| `aeo`, `providers/ai-*` | Question generation, answer grading, AI answer observation, mention extraction, manual import |
| `competitors` | Discovery, business fingerprint, relevance score, peer selection, staff overrides |
| `opportunity`, `simulator` | Opportunities and roadmap, revenue simulator, potential gap |
| `pipeline` | `analyzeSite` (one site, one pass) and `runCompetitive` (subject plus peers, then the report) |
| `reports` | Report assembly, public and internal split, storage, share links |
| `leads`, `integrations` | Lead import, suppression and workflow; CRM hand-off |
| `jobs` | Durable queue, worker loop, budget gate |
| `scan` | The public Quick Scan: URL normalising, limits, service, handler, runner |

## One analysis

`analyzeSite` runs the same steps for the subject and for every peer, so a comparison is like for like:

1. Crawl: robots, sitemaps, home page, representative pages by type, link check, HTTPS and security headers.
2. Add measurements from whichever providers are configured and allowed by the budget: CrUX, PageSpeed Insights, and, in a worker with a browser, local Lighthouse, accessibility and screenshots. A lab result taken from a page that did not render fully is discarded and reported unavailable.
3. Classify the business (deterministic first; a model may refine an uncertain result and the correction is recorded).
4. Evaluate the rules over the evidence, then aggregate with the industry profile.

Anything not configured, switched off, over budget or failed becomes an entry in `gaps`, and the evidence is simply absent. Nothing is guessed.

`runCompetitive` analyses the subject and each candidate, scores how comparable each candidate is, selects three to five, and assembles the report. Candidates come from a person who researched and verified them (the pilot), or from search-result discovery when a SERP provider is configured. A model is never asked to name competitors.

## The Quick Scan path

```
 browser ──POST /api/v1/public/scans──▶ validate URL, rate-limit, kill switch, reuse a result under 24h old
                                          │
                                          ▼
                        enqueue durable job (step "scan:subject"), return a private result token
                                          │      (only the token's hash is stored)
                        after() ──▶ kickWorker drains the queue ──▶ scanSubjectHandler
                                          │                              analyzeSite (quick depth: crawl, plus CrUX field data if a key exists; no lab test, no browser, no paid call)
                                          │                              build report, save, auto-approve, publish
                                          ▼
 browser ◀──GET status (poll)── progress from finished steps only ◀── job and step rows
 browser ──▶ /scan/<token>  (private, no-store, noindex, expires after 7 days)
```

The scan report is auto-approved because it is about the visitor's own submitted site and carries no internal material. A report about any other business waits for a person.

## Durable jobs

A job is a plan of steps. Steps are claimed with a lease (`FOR UPDATE SKIP LOCKED`), so several workers can run safely and a crashed worker's step is picked up again when its lease expires. Progress shown to a visitor is computed from finished steps only, never an animated bar. Today the web process drains the queue for up to 100 seconds after each submission, and a status poll re-starts it if a job has waited over 20 seconds. A dedicated worker process is on the roadmap.

## Reports

A report is a frozen document built from a snapshot, so it never changes when the engine improves. The stored document has the `internal` section removed; internal sales material goes to its own column. States: draft, approved, published, retired. A share link needs an approved or published report.

## The studio

`src/engine/auth` holds sign-in (`login.ts`), sessions (`sessions.ts`), password hashing (`password.ts`), the role table (`permissions.ts`) and account administration (`staff.ts`), with no framework imports so it is tested against a real in-memory database. `src/engine/studio/queries.ts` holds the read queries behind the screens and `src/engine/jobs/budget-admin.ts` the validated, audited budget and switch changes.

`src/app/(studio)/_server/staff.ts` is the one place that turns the cookie into a person and a permission into an answer. Pages show or hide controls by role, but the action behind each control checks again; hiding a button is a courtesy, never the control. Forms use one small client component (`ActionForm`) that shows the result of a server action in words.

Reports reach the studio as drafts. Today that is `npm run studio -- import-report <file>` for a competitive report built from the command line; the public scan stores its own reports under a separate organization and they are not listed here. A person then reads the staff preview, approves, publishes and issues a link.

## Provenance

Every measurement carries a mode: `live`, `cached` (labelled with its age), `demo`, `manual` or `estimate`. A demo fixture caps the confidence of anything it touches and can never present as live. The report, the score and the comparison all read these modes.

## Embedding

`/embed` is a small page with a form. `public/embed.js` mounts it in an iframe, reserves its height so the host page does not shift, and accepts height messages only from its own frame. The form posts to the public API and then sends the whole window to the private result page, so a result never renders inside the frame. See [kija-embedding.md](kija-embedding.md).
