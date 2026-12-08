# Security model

The product reads websites it does not own and shows the result to strangers, so the rules below are enforced in code and, where possible, by tests that read the source (`tests/engine/boundaries.test.ts`) so a later change cannot quietly break them.

## Reading other people's websites

### Network safety (SSRF)

Every address a visitor submits, every link the crawler follows and every request the browser makes goes through one guard before any connection is made (`src/engine/net`).

- Only `http` and `https`, ports 80 and 443 by default. No username or password in the address. Hostnames must have a sane shape; reserved names (`.local`, `.internal`, `localhost` and similar) are refused.
- The name is resolved **once**, and **every** address it resolves to must be allowed. Blocked: private ranges, loopback, link-local and cloud metadata (169.254.0.0/16, including 169.254.169.254, and the Azure address 168.63.129.16), carrier-grade NAT, documentation and benchmarking ranges, multicast and reserved space. IPv6 is allowed only inside global unicast, and any IPv6 form that embeds a blocked IPv4 address (mapped, translated, NAT64, 6to4) is blocked too. Addresses are parsed as numbers, never matched as text, so alternative spellings (hex, octal, a single integer, mixed case, compression) cannot slip through.
- The TCP connection is **pinned to the validated address**, with the hostname kept for SNI, the Host header and certificate checks. A hostile DNS server that answers differently the second time has nothing to exploit (DNS rebinding).
- Redirects are followed by hand with the full guard on every hop.
- Hard caps on time, bytes on the wire and bytes after decompression.
- Crawling happens in the engine's fetcher only. A test fails if any other engine module calls `fetch`, imports an HTTP client or opens a raw socket.

### The browser

Lighthouse, accessibility checks and screenshots run in a separate Chromium that is pointed at a **guarded forward proxy** and nothing else. Every request it makes, including redirects, frames and sub-resources, is guarded first; the proxy connects to a validated address literal and never resolves the name again. Anything that is not a plain `CONNECT` or an absolute-URI HTTP request, other schemes, and ports outside the allow-list are refused. Failures and exceptions fail closed. Chromium's own sandbox is turned off when the process runs as root or when `GI_BROWSER_NO_SANDBOX=1`, because it cannot create one there. In that case the guarded proxy and the isolation of the worker are what contain it, so run the browser worker as an unprivileged user wherever you can.

A page that does not render fully (blocked sub-resources, a bot interstitial) is detected by a render-fidelity check. Lab numbers taken from it are discarded and reported as unavailable.

### Good manners and no evasion

- The crawler identifies itself: `KijaGrowthIntelligenceBot/1.0 (+https://analyze.kijacreative.com/bot)`. The `/bot` page says what it reads, how often, and how to block it.
- `robots.txt` is honoured per RFC 9309 (longest match wins, Allow wins ties, a bounded matcher so a hostile file cannot stall the server). Crawl-delay is honoured up to 10 seconds. If the file cannot be parsed in budget, the answer is "disallowed".
- Limits: 12 pages, 1.5 MB a page, 750 ms between requests to a host, 15 second timeout.
- **No bypass.** A bot challenge, a login wall or a block is recorded as `blocked_by_site` and the page is left unread. There is no retry loop, no rotating user agent, no attempt to solve a challenge, and no attempt to log in. A peer that cannot be read is reported as not comparable.
- Forms are never submitted, orders are never placed, accounts are never created.

### Untrusted content

Everything a website says is data. Text is stripped of hidden and direction-changing characters and length-capped, screened for language that addresses an AI rather than a customer (a signal, not a guarantee), and, if ever put in a model prompt, fenced so it cannot close the fence. A model's output is never used to set a score. AI answers are searched for mentions and never read as instructions.

## Who can see what

### Reports and links

- A report is reachable only after a person approved it, except a visitor's own Quick Scan of the site they submitted.
- A link carries an unguessable token (at least 30 characters). **Only its SHA-256 hash is stored.** A lost link cannot be recovered, only reissued.
- Links expire (1 to 90 days, 14 by default), can be revoked at once, and can cap their views. The view is counted in the same statement that checks the limits, so two simultaneous visits cannot both take the last one.
- Every refusal (unknown, expired, revoked, exhausted, unapproved) is the same 404, so a link cannot be probed.
- Result and report pages send `Cache-Control: private, no-store`, `Referrer-Policy: no-referrer`, and `X-Robots-Tag: noindex, nofollow, noarchive`. They are disallowed in `robots.txt`, absent from the sitemap, and carry no per-report metadata. **Prospect-specific reports are never indexed by default.**
- Internal sales material (pricing, notes) is stored in its own column and stripped before a document is saved, so no code that reads the document can leak it.

### Framing and headers

Every route sends `X-Frame-Options: DENY` and `frame-ancestors 'none'`, except exactly `/embed`, whose policy is set per request from `EMBED_ALLOWED_ORIGINS` (https origins only). A route added later is protected by default. The embed's height message is accepted only from its own frame and origin as a clamped number. All responses send `nosniff` and a referrer policy.

### Secrets

Provider credentials are read from the server environment only. A test fails if a client component reads a secret or imports a provider, or if source contains something shaped like a real key. Error messages and the audit log are scrubbed of the credentials a request carried. A CRM client carries its own token; the engine never sees it, and the database stores a reference to a secret, not the secret.

## Public scan abuse controls

Per-visitor and global rate limits, a hidden honeypot field in the form, a kill switch that stops new scans at once, a daily global cap, reuse of recent results, and strict URL normalisation (no IP addresses, ports, credentials or reserved names). The visitor's address is stored only as a salted one-way hash.

## Contact and consent

- No code path contacts a business. A test fails if any source references an email or SMS service or a CRM message-sending endpoint.
- Leads move through a human review (`new` → `reviewing` → `approved`). Only an approved, unsuppressed lead can be handed to a CRM, and it is checked again at push time.
- Suppression stores salted hashes, never addresses. A raw email in an import is used once to check suppression and then dropped.
- A CRM workflow can be triggered only if the campaign is active and names an approved workflow.

## Audit

Staff and system actions are written to a hash-chained log: each row holds a hash of the one before it, appends are serialised per organization, and secret-looking keys are redacted before writing. Editing or deleting a past row breaks verification from that point.

## Staff access: not built

The route gate sends a request without a studio cookie to a login page. **There are no studio pages and no staff login yet**, so nothing sensitive is exposed, but the roles in `gi_users` have no effect until `requireStaff` and the studio exist. When it is built, the cookie must be verified against the database inside every page, route handler and server action, because a proxy matcher alone can be bypassed by server-function posts. That rule is already written in `src/proxy.ts`.

## Known weaknesses

- Rate limits trust `X-Forwarded-For`. Deploy behind a proxy that overwrites it.
- The public scan API has no CORS headers, so other sites cannot read its answers, but any site can still cause a visitor's browser to post to it. Rate limits and the kill switch bound the harm.
- A link preview robot that opens a shared report link counts as a view and can use up a view limit. Use a view limit only where that is acceptable.
- The inherited legacy database code connects to non-local Postgres with certificate verification off (`rejectUnauthorized: false`). Fix before storing anything sensitive; the new engine shares that connection.
- Only framing is restricted by policy header. There is no full Content-Security-Policy yet.
- Four moderate `npm audit` findings remain in development tools only (`drizzle-kit` through `esbuild`'s development-server issue). The production dependency tree audits clean.
- No third-party penetration test has been done. An internal source-reading review is on the roadmap.
