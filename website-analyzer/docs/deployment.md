# Deployment

**Nothing in this repository deploys the app, changes a DNS record or switches on a paid service by itself.** Each of those is a step you take on purpose, and the steps below say which.

This document covers the Signal Test app in `website-analyzer/`. It is deployed on its own, separately from the static kijacreative.com build at the repository root: create a second project whose root directory is `website-analyzer`, so the root project's build and `vercel.json` are untouched.

### Project settings that matter

- **Framework Preset must be Next.js.** A project made with `vercel project create` starts as "Other". Vercel then runs the build but serves only the `public/` folder, so every route, `/api/health` included, answers `NOT_FOUND` even though the deployment shows Ready. `website-analyzer/vercel.json` pins `"framework": "nextjs"` so a deploy from this folder works whatever the saved setting says. It is still worth setting the preset itself (Project, Settings, Build and Deployment).
- **Root Directory** is `.` when you deploy with the CLI from inside `website-analyzer/`. It is `website-analyzer` when you deploy from the repository root or import the repository from Git. Use one or the other, not both.
- **Node.js** was tested on 22. A new Vercel project defaults to a newer version, so set the project to 22.x until a newer one has been tested.
- **Deployment Protection.** A temporary `*.vercel.app` address sits behind Vercel Authentication, so a plain request gets a sign-in page. `vercel curl` gets past it by adding a standing Protection Bypass secret to the project. Remove that secret when testing is finished (Project, Settings, Deployment Protection). The production host the Kija site frames must be public: check it with a plain request, not `vercel curl`.

## What you need

- Node.js 22 and npm.
- A Postgres database. The embedded PGlite database is for development only.
- A host that runs a Next.js 16 server (Vercel works). Server code runs after a response is sent, so the host must allow functions to run for the configured duration (the scan routes set 120 seconds).
- For lab measurements (Lighthouse, accessibility, screenshots): a machine or container with Chromium and **open outbound HTTPS**. This is a command-line run today, not part of the web app (see below).

## Staging first

1. **Database.** Create an empty Postgres database and put its URL in `DATABASE_URL`, exactly as the provider gives it (it usually ends in `?sslmode=require`; the app reads that setting itself, see [security-model.md](security-model.md)).
2. **Environment.** Set at least `DATABASE_URL`, `PUBLIC_BASE_URL` (the staging address; **it must be present when the app is built**, because the sitemap, `robots.txt` and canonical links are generated then), and `IP_HASH_SALT` (`openssl rand -hex 32`). Add `EMBED_ALLOWED_ORIGINS` when you test the embed. Provider keys can wait; the product works without them and says what it could not measure.
3. **Deploy** the branch to a staging project or preview. Do not point production traffic at it.
4. **Migrations.** There is nothing to run. The first request that touches the database applies any pending engine migrations, each once, in a transaction. If two instances start together and one loses the race, its attempt fails cleanly and the next request retries.
5. **Check it.**

   ```bash
   curl -s https://STAGING/api/health
   curl -s https://STAGING/api/health/db                                                 # {"ok":true,"db":"ok"}, or a short error code
   curl -sI https://STAGING/ | grep -i -E "x-frame-options|content-security-policy"      # DENY and frame-ancestors 'none'
   curl -sI https://STAGING/embed | grep -i content-security-policy                      # your allow-list
   curl -s https://STAGING/robots.txt
   ```

   Then open the home page, run a Quick Scan on a site you own, watch the progress, open the result, and confirm `/scan/...` sends `Cache-Control: private, no-store` and `noindex`.
6. **Embed.** Follow [kija-embedding.md](kija-embedding.md) on a staging copy of the Kija site.

## Going live

All of these are decisions for Kija, in this order.

1. Settle the host name. The analyzer currently runs on its Vercel address, `https://kijacreative-analyzer.vercel.app`. A custom name (for example `analyze.kijacreative.com`) needs a DNS record at whoever hosts your DNS, then `PUBLIC_BASE_URL`, `KIJA_ANALYZER_ORIGIN` and `BOT_INFO_URL` changed to match. **The crawler's user agent links to `/bot` on this host**, so it must be live before the crawler reads any third-party site from production.
2. Set the production environment. Keep every provider budget closed until you have read [cost-controls.md](cost-controls.md).
3. Deploy from a reviewed pull request. Do not deploy from this branch directly to production.
4. On the analyzer, set `EMBED_ALLOWED_ORIGINS` to the origins of every page that frames it (the Kija site's production origins, plus a GHL funnel's origin if the fragments are pasted there). Without it the section shows only its plain link. Then set `KIJA_ANALYZER_ORIGIN` for the Kija site's production build (and for any build of the `dist/ghl/` fragments; the three placements (home page, Test Your Signal page, `/website-check`) are already in the source and are opt-in, so every build without that variable leaves them out), and compare Lighthouse before and after.
5. Switch on providers one at a time: add the key, make **one** test call, confirm it against the provider's documentation, then open a small budget.

## Creating the first owner

The studio has no sign-up and no default account. On the server, with the production environment set (`DATABASE_URL`):

```bash
npm run studio -- create-staff --email you@kijacreative.com --name "Your Name" --role owner
```

It asks for the password twice without showing it. Use `--password-stdin` to pipe one in instead. Never put a password in an argument. Add colleagues the same way with a lower role (`viewer`, `sales`, `analyst`, `creative_director`, `admin`). `set-password` and `disable` change an account, and end its sessions. `import-report <file>` loads a competitive report as a draft for review, and `verify-audit` checks the audit log's hash chain.

## Running the web app

```bash
npm ci
npm run build
npm start          # production server on port 3000
```

Scans run in the web process: after accepting a scan the server keeps draining the job queue for up to 100 seconds. If the host stops the function early, the job's lease expires and the next status poll (a queued job older than 20 seconds) restarts it. For steady traffic, a dedicated worker process is the better design and is on the [roadmap](roadmap.md).

## Measurement runs (Lighthouse, competitive reports)

Competitive and growth analyses are run from the command line on a machine with Chromium and open outbound access:

```bash
npx tsx scripts/analyze-site.ts https://example.com --depth competitive --browser --out ./out
npx tsx scripts/run-pilot.ts --subject https://subject.example/ --label "Subject Name" --candidates docs/pilot/candidates.json --out ./pilot-out --browser
```

- **Open outbound access matters.** In a sandbox that allow-lists hosts, the third-party scripts and styles a site loads are blocked, so its page does not render the way a visitor sees it. The engine detects this, discards the lab result and reports it unavailable.
- Inside a container that cannot create a Chromium sandbox, set `GI_BROWSER_NO_SANDBOX=1` (or run as an unprivileged user).
- These scripts read credentials from the environment and never open a budget; paid calls are refused.

## Operations

- **Health:** `/api/health` (the app is up; touches no database) and `/api/health/db` (connects, applies pending migrations, runs one query; on failure it answers 503 with a short error code such as `28P01` password rejected, `ECONNREFUSED`, `ENOTFOUND`, `ETIMEDOUT` or a certificate code, and nothing else). The full error is in the server log under `[db]`.
- **Pause public scans immediately:** set the `public_scans` kill switch ([cost-controls.md](cost-controls.md)).
- **Spend:** the `gi_usage_logs` table.
- **Deleting old scans:** automatic after 30 days, run from the web process at most every six hours after a scan is submitted.
- **Backups:** use the database provider's. Reports are frozen documents and do not change when the engine does.
- **Rollback:** redeploy the previous build. Engine migrations run forward only and are not undone, so take a database backup before deploying a build that contains a new one (`drizzle-engine/*.sql`).

## Before you trust a deployment

- [ ] `DATABASE_URL` points at Postgres, not PGlite, and `curl -s https://HOST/api/health/db` answers `{"ok":true,"db":"ok"}`.
- [ ] `IP_HASH_SALT` is set, and the host overwrites `X-Forwarded-For`.
- [ ] `PUBLIC_BASE_URL` was set **during the build**: `curl -s https://HOST/sitemap.xml` names the real host, not `localhost`.
- [ ] `/bot` is reachable on the host named in the crawler's user agent.
- [ ] Headers checked with the commands above.
- [ ] `/studio` while signed out redirects to the sign-in page, and the sign-in page is not indexed, cached or framable.
- [ ] An owner exists, signs in, and `npm run studio -- verify-audit` reports the log intact.
- [ ] The sign-in limit is per network address, so the host must overwrite `X-Forwarded-For` (same requirement as the public scan limit).
- [ ] No provider budget is open that you did not mean to open.
- [ ] The database connection's certificate-verification setting (`src/lib/db/index.ts`) has been reviewed ([security-model.md](security-model.md)).
