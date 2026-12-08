/**
 * Internal link checker. HEAD first, GET fallback when HEAD is refused (405,
 * 501) or says 404 (some servers mishandle HEAD), internal links only, capped
 * sample, de-duplicated. Redirect chains come from the fetcher's own `redirects`.
 *
 * A result the site refused on purpose (blocked_by_site, robots, policy) is NOT
 * a broken link: it is counted as skipped. We never retry or bypass a refusal.
 */
import type { LinkCheckEvidence, RedirectEvidence } from "../core/evidence-kinds";
import type { FetchPolicy, RedirectHop, SafeFetcher, SafeFetchResult } from "../net/types";
import { hostKey, normalizeCrawlUrl, parseHttpUrl } from "./page-type";
import { safeFetch } from "./sitemap";

export type LinkToCheck = { from: string; href: string };

export type CheckLinksOptions = {
  fetcher: SafeFetcher;
  links: LinkToCheck[];
  siteHost: string;
  limit?: number;
  concurrency?: number;
  policy?: Partial<FetchPolicy>;
};

/** Links that could change state on the live site when requested. Never probed. */
const UNSAFE_LINK_RE = /add-to-cart|\/cart\/(?:add|change|update|clear)|\/logout|\/signout|\/sign-out|unsubscribe|[?&]action=|\/wp-admin|\/delete|[?&]remove=|\/checkout\/|\/wishlist\/add/i;
/** Cart, checkout and account areas: reading them can create sessions or carts on some platforms, so they are never probed. */
const PRIVATE_AREA_RE = /^\/(?:cart|checkouts?|account|accounts|login|register|my-account|customer)(?:\/|$)/i;
/** The CDN's own plumbing (the email-protection stub, challenge pages). It is not a page of the site, so it is not a link to check. */
const INFRASTRUCTURE_RE = /^\/cdn-cgi\//i;

type Outcome =
  | { kind: "ok"; status: number | null }
  | { kind: "broken"; status: number | null; error?: string }
  | { kind: "skipped" };

function classify(res: SafeFetchResult): Outcome {
  if (res.ok) return res.status >= 400 ? { kind: "broken", status: res.status } : { kind: "ok", status: res.status };
  switch (res.reason) {
    case "blocked_by_site":
    case "blocked_by_robots":
    case "blocked_by_policy":
      return { kind: "skipped" };
    case "bad_content_type":
    case "too_large":
      // The server answered; we only declined to read the body.
      if (res.status !== undefined && res.status >= 400) return { kind: "broken", status: res.status };
      return { kind: "ok", status: res.status ?? null };
    default:
      return { kind: "broken", status: res.status ?? null, error: res.reason };
  }
}

function resolveSiteHost(siteHost: string): string {
  const asUrl = parseHttpUrl(siteHost.includes("/") ? siteHost : `https://${siteHost}`);
  return hostKey(asUrl?.hostname ?? siteHost);
}

type Chain = RedirectEvidence["chains"][number];

function buildChain(from: string, res: SafeFetchResult, internalHost: string): { chain: Chain; tempInternalHops: string[] } | null {
  const hops: RedirectHop[] = res.redirects ?? [];
  if (!hops.length) return null;
  const final = res.ok ? res.finalUrl : hops[hops.length - 1].url;
  const seen = new Set<string>();
  let loop = false;
  for (const h of hops) {
    const k = normalizeCrawlUrl(h.url) ?? h.url;
    if (seen.has(k)) loop = true;
    seen.add(k);
  }
  const isInternal = (u: string) => {
    const p = parseHttpUrl(u);
    return !!p && hostKey(p.hostname) === internalHost;
  };
  const tempInternalHops =
    res.ok || res.reason === "too_many_redirects"
      ? hops.filter((h) => (h.status === 302 || h.status === 307) && isInternal(h.url) && isInternal(final)).map((h) => normalizeCrawlUrl(h.url) ?? h.url)
      : [];
  return { chain: { from, hops: hops.map((h) => ({ url: h.url, status: h.status })), final, loop }, tempInternalHops };
}

export async function checkLinks(opts: CheckLinksOptions): Promise<{ linkCheck: LinkCheckEvidence; redirects: RedirectEvidence }> {
  const { fetcher, links, limit = 40, concurrency = 3 } = opts;
  const internalHost = resolveSiteHost(opts.siteHost);

  let skipped = 0;
  const seen = new Set<string>();
  const seenExternal = new Set<string>();
  const targets: Array<{ from: string; url: string }> = [];
  for (const link of links) {
    const u = parseHttpUrl(link.href, link.from);
    if (!u || hostKey(u.hostname) !== internalHost) {
      // Not internal: external http(s) links are counted once as skipped; mailto, tel and the like are ignored.
      if (u) {
        u.hash = "";
        const ext = normalizeCrawlUrl(u.toString());
        if (ext && !seenExternal.has(ext)) {
          seenExternal.add(ext);
          skipped += 1;
        }
      }
      continue;
    }
    u.hash = "";
    const key = normalizeCrawlUrl(u.toString());
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (UNSAFE_LINK_RE.test(u.pathname + u.search) || PRIVATE_AREA_RE.test(u.pathname) || INFRASTRUCTURE_RE.test(u.pathname)) {
      skipped += 1;
      continue;
    }
    targets.push({ from: link.from, url: u.toString() });
  }
  const overLimit = Math.max(0, targets.length - limit);
  skipped += overLimit;
  const batch = targets.slice(0, Math.max(0, limit));

  type Result = { outcome: Outcome; chain: ReturnType<typeof buildChain> };
  const results: Result[] = new Array(batch.length);
  let next = 0;
  const worker = async () => {
    while (next < batch.length) {
      const i = next++;
      const t = batch[i];
      let res = await safeFetch(fetcher, t.url, { ...opts.policy, method: "HEAD" });
      const status = res.status;
      if (status === 405 || status === 501 || status === 404) {
        // HEAD refused or doubtful: confirm with a small GET before calling it broken.
        res = await safeFetch(fetcher, t.url, { ...opts.policy, method: "GET", maxBytes: 64_000, acceptContentTypes: [/./] });
      }
      results[i] = { outcome: classify(res), chain: buildChain(t.url, res, internalHost) };
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, batch.length || 1)) }, worker));

  const broken: LinkCheckEvidence["broken"] = [];
  const chains: Chain[] = [];
  const tempHops = new Set<string>();
  let checked = 0;
  results.forEach((r, i) => {
    const t = batch[i];
    if (r.chain) {
      chains.push(r.chain.chain);
      for (const h of r.chain.tempInternalHops) tempHops.add(h);
    }
    if (r.outcome.kind === "skipped") {
      skipped += 1;
      return;
    }
    checked += 1;
    if (r.outcome.kind === "broken") {
      const entry: LinkCheckEvidence["broken"][number] = { from: t.from, href: t.url, status: r.outcome.status };
      if (r.outcome.error) entry.error = r.outcome.error;
      broken.push(entry);
    } else if (r.chain?.chain.loop) {
      broken.push({ from: t.from, href: t.url, status: r.outcome.status, error: "redirect loop" });
    }
  });

  chains.sort((a, b) => Number(b.loop) - Number(a.loop) || b.hops.length - a.hops.length || (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  return {
    linkCheck: { checked, broken, skippedAsUnsafeOrExternalLimit: skipped, method: "HEAD+GET fallback, internal links, capped sample" },
    redirects: {
      chains: chains.slice(0, 50),
      longest: chains.reduce((m, c) => Math.max(m, c.hops.length), 0),
      tempRedirectsInternal: tempHops.size,
    },
  };
}
