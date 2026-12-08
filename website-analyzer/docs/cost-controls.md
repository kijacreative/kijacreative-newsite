# Cost controls

The rule: **nothing paid runs unless an administrator has said how much may be spent.** A key in the environment is not permission.

## The budget gate

Every paid provider call asks the gate first (`src/engine/jobs/budget.ts`). The policy is a pure function of the settings, what has been spent and what is reserved:

1. If the kill switch for that capability is on: refused (`kill_switch`).
2. If the call is free (estimated cost 0): allowed. Free calls are stopped only by kill switches.
3. If the `all` (Everything) or `global_paid` switch is on: refused. `all` also stops public scans and the CRM hand-off; free staff measurements still run.
4. If the per-scan cap for this scan's level, or the daily cap, is zero or unset: refused (`disabled`). **This is the default.** With no settings row, every cap is zero.
5. If this scan would pass its cap: refused (`scan_cap`). If today's spend would pass the daily cap: refused (`daily_cap`).

A refusal is reported as `budget_exceeded` and becomes a named gap in the report. It never becomes a made-up result.

Every call, free, failed or refused, is written to `gi_usage_logs` with its units and cost, marked estimated or actual. Providers that return their own cost (DataForSEO) are recorded as actual.

Reservations are held in memory per job. Two workers reserving at the same instant could overshoot a cap by one call's estimate each. That is acceptable for a spend guard and is the documented behaviour.

## Capabilities that can be switched off

`serp`, `keywords`, `backlinks`, `ai_visibility`, `llm`, `lighthouse`, `places`, `discovery`, `crm_push`, `psi`, `other`, plus `global_paid` (all paid services) and the public scan switch `public_scans` (or `all`).

Kill switches are the `kill_switches` column of `gi_settings`. **There is no screen for them yet** (the studio is not built); today a switch is set with SQL.

```sql
-- pause self-serve scans immediately
UPDATE gi_settings SET kill_switches = kill_switches || '{"public_scans": true}'
 WHERE organization_id = (SELECT id FROM gi_organizations WHERE slug = 'kija-public');
```

If the public organization has no settings row yet, the update changes nothing, so insert one instead:

```sql
INSERT INTO gi_settings (organization_id, kill_switches)
SELECT id, '{"public_scans": true}'::jsonb FROM gi_organizations WHERE slug = 'kija-public';
```

Set the switch back to `false` to resume. Both statements were run against a test database to confirm they take effect on the next scan.

## Analysis levels

| Level | Purpose | What it reads |
| --- | --- | --- |
| Quick Scan | The free self-serve scan | The site's own pages, plus CrUX field data when a key exists. No lab test, no browser, no paid call. Cost: estimated 0 |
| Competitive Analysis | Subject plus 3 to 5 like-for-like peers | Everything above, plus lab data: PageSpeed Insights and the local browser audits where available |
| Growth Intelligence Report | The deepest run | The same sources, with three Lighthouse runs instead of one. The paid sources (rankings, keywords, backlinks, AI answers) will join at this level once the pipeline calls them; today it does not |

Each level has its own per-scan cap, so a Quick Scan can never spend what a Growth report may.

## Public scan limits

Constants in `src/engine/scan/service.ts`, enforced with fixed-window counters in `gi_rate_limits`:

| Limit | Value |
| --- | --- |
| Per visitor | 5 an hour and 15 a day |
| All visitors | 400 a day |
| Reuse | A finished result for the same site under 24 hours old is reused and labelled with its age |

A visitor is a salted hash of the network address; the address is never stored. The limits trust `X-Forwarded-For`, so run behind a proxy that overwrites it (Vercel and most load balancers do). Without one a client can choose its own header and slip past the per-visitor limits; the global limit and the kill switch still hold.

The embed form has no extra limit of its own: it calls the same API.

## Caching

Results are labelled with their age. A cached result is shown as cached and never as a fresh measurement.

## Crawl limits (cost to the sites we read)

12 pages per site, 1.5 MB per page, 750 ms between requests to one host (more if `robots.txt` asks for a crawl delay), a 15 second timeout, link check capped at 40 links, three bot-challenge refusals and the crawl stops.

## Retention

A public result link stops working after 7 days. The scan, its report and the address entered are deleted after 30 days (`src/engine/scan/retention.ts`). The deletion runs from the web process at most every six hours after a scan is submitted, because no scheduler exists yet. On a site with no traffic it waits for the next scan.
