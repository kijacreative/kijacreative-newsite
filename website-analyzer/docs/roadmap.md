# Roadmap

In the order that unlocks the most value with the least risk. Each item says what it needs from Kija.

## 1. Make the first sales workflow usable (Stage 3)

Built: staff login with roles, the studio shell, the reports screen (preview, approve, publish, issue and revoke links), the lead screens (import, review, suppress, export) and the usage, budgets and kill-switch screen. What remains:

| Item | Needs |
| --- | --- |
| Competitive Analysis as a durable job started from the studio, with a verified peer list that staff can edit | None |
| Staff management screen, password change, and two-factor sign-in | Decision on the second factor |
| A standalone worker process, and a scheduler for retention and monitoring | Hosting choice |
| Campaigns screen, and the webhook route and connection screen for HighLevel | HighLevel account, documentation access, an approved workflow |

## 2. Measure what is missing (Stage 2)

| Item | Needs |
| --- | --- |
| Wire PageSpeed, CrUX, SERP, keywords, backlinks and Places into the pipeline behind the budget gate | API keys; a small budget |
| AI answer runs: record platform, mode, prompt and time; manual import for Copilot and consumer sessions | An AI platform key; a prompt set approved per industry |
| Visual and brand rubric (16 criteria) with the creative director's override and audit trail | Screenshot storage; the rubric signed off |
| Journey analysis that reads, and never submits, the path from landing to enquiry or checkout | None |
| Search-result candidate discovery, with a person verifying each peer | SERP key |
| Open-egress measurement worker | Hosting |

With the last two groups in place, the Quick Scan's coverage can clear the 60% line honestly.

## 3. Commercial layer

| Item | Needs |
| --- | --- |
| Revenue Simulator screen (conservative, moderate, aggressive; user-entered or first-party baselines only) | None |
| Before vs After against a labelled prototype, starting with the Kija staging site | Staging address |
| Growth Roadmap and proposal generator; service packages with internal pricing kept out of public reports | Package definitions and pricing from Kija |
| Report sections for search, AI, revenue, before and after, journey and visual | Items above |
| PDF export of a report: the command-line export exists (`export-report.tsx --pdf`); a studio button and stored copy remain | None |

## 4. Client growth platform (Stage 4)

Recurring monitoring and re-measurement with a budget cap per monitor, progress and roadmap tracking against re-tests, client-facing dashboards behind expiring links, and white-label embedding for partners.

## Hardening, alongside

- Independent security review of the network layer, the browser proxy and the link model; a penetration test before public launch.
- A full Content-Security-Policy.
- Turn on the database connection's certificate verification (`sslmode=verify-full` in `DATABASE_URL`) once the provider's certificate is confirmed to verify; the default does not verify it, as the providers' own guides do.
- Run the browser end-to-end suite (`npm run e2e`) in CI after every build.
- Decide the product name before the crawler's name goes into any third party's logs in production.
- Keep Next.js current: 16.5.1 is pinned exactly; re-run `npm audit --omit=dev` on every dependency change.
