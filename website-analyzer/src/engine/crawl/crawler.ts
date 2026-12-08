/**
 * Site crawler: pure orchestration over an injected SafeFetcher. No fetch(), no
 * global state, no clock other than the injected `now`.
 *
 * Flow: robots.txt, sitemaps, home page, then representative pages chosen BY
 * TYPE (not breadth first), then a link check, HTTPS and security-header
 * evidence, and a crawl summary. Pages the site refuses (bot challenge) or that
 * robots.txt disallows are recorded and never retried or bypassed. Anything we
 * did not measure is simply absent from the result.
 */
import * as cheerio from "cheerio";
import { EK, type EvidenceKind, type EvidencePayloads, type HttpsEvidence, type PageSignals, type PageType, type SecurityHeadersEvidence, type CrawlSummary } from "../core/evidence-kinds";
import type { Provenance } from "../core/provenance";
import { DEFAULT_POLICY, type FetchPolicy, type FetchSuccess, type SafeFetcher } from "../net/types";
import { extractPage } from "./extract";
import { checkLinks, type LinkToCheck } from "./link-check";
import { hostKey, normalizeCrawlUrl, parseHttpUrl, predictPageTypeFromUrl, registrableDomain } from "./page-type";
import { readRobots, readSitemaps, resolveNow, safeFetch, type Now } from "./sitemap";

export const CRAWLER_PROVIDER = "kija-crawler";
const SITEMAP_METHOD = "robots.txt Sitemap lines, /sitemap.xml fallback, parsed without DTD or entity expansion";

export type CrawlLimits = CrawlSummary["limits"];
export const DEFAULT_LIMITS: CrawlLimits = { maxPages: 12, maxBytesPerPage: 1_500_000, delayMs: 750, timeoutMs: 15_000 };

export type EvidenceDraftOf<K extends EvidenceKind> = { kind: K; siteKey: string; url?: string; payload: EvidencePayloads[K]; provenance: Provenance };
export type EvidenceDraft = { [K in EvidenceKind]: EvidenceDraftOf<K> }[EvidenceKind];

export type CrawlProgress = { done: number; total: number; label: string };

export type CrawlOptions = {
  fetcher: SafeFetcher;
  seed: string;
  now: Now;
  limits?: Partial<CrawlLimits>;
  siteKey?: string;
  onProgress?: (p: CrawlProgress) => void;
  userAgent?: string;
};

export type CrawlFailure = { reason: string; message: string };

export type CrawlResult = {
  drafts: EvidenceDraft[];
  pages: PageSignals[];
  htmlByUrl: Map<string, string>;
  summary: CrawlSummary;
  /** True when robots.txt or the site's bot protection refused the home page. */
  blocked: boolean;
  /** Why the home page could not be crawled, when it could not. */
  failure?: CrawlFailure;
};

/* ------------------------------- bot challenges ------------------------------- */

const CHALLENGE_BODY_RE = /just a moment|attention required|captcha|verify you are (?:a )?human|are you a robot|access denied|request blocked|bot (?:detection|protection)|px-captcha|datadome|incapsula|sucuri|ddos protection/i;
const CHALLENGE_SERVER_RE = /cloudflare|akamai|sucuri|incapsula|imperva|datadome|perimeterx|ddos-guard/;

/** A success-shaped 403/429/503 that is a bot wall rather than an ordinary error page. */
export function looksLikeBotChallenge(status: number, headers: Record<string, string>, body: string): boolean {
  if (status === 429) return true;
  if (status !== 403 && status !== 503) return false;
  if (headers["cf-mitigated"]) return true;
  if (status === 403 && CHALLENGE_SERVER_RE.test((headers.server ?? "").toLowerCase())) return true;
  return CHALLENGE_BODY_RE.test(body.slice(0, 20_000));
}

/* ------------------------------- candidate pool ------------------------------- */

type Source = "nav" | "sitemap" | "page";
type Candidate = { url: string; key: string; predicted: PageType; source: Source; order: number; spread: number };

const ASSET_EXT_RE = /\.(?:jpe?g|png|gif|webp|avif|svg|ico|css|m?js|json|xml|txt|pdf|zip|gz|mp[34]|mov|avi|webm|woff2?|ttf|eot|docx?|xlsx?|pptx?|rss|atom)$/i;
const SKIP_PATH_RE = /^\/(?:cart|checkout|checkouts|account|login|logout|register|wp-admin|wp-login\.php|wp-json|feed|cdn-cgi|cgi-bin|admin|my-account|customer|wishlist|order-confirmation|thank-you)(?:\/|$)|\/feed\/?$|\/amp\/?$/i;
const ALLOWED_QUERY_KEYS = new Set(["p", "page_id", "cat", "product", "id", "post", "lang"]);

/** Order in which page types earn a slot. Home is always first and is not listed. */
const SLOTS: Array<{ type: PageType; nth: number }> = [
  { type: "product", nth: 1 },
  { type: "collection", nth: 1 },
  { type: "contact", nth: 1 },
  { type: "about", nth: 1 },
  { type: "policy", nth: 1 },
  { type: "faq", nth: 1 },
  { type: "product", nth: 2 },
  { type: "collection", nth: 2 },
  { type: "product", nth: 3 },
  { type: "product", nth: 4 },
  { type: "article", nth: 1 },
];
/** Page types that say what a local or service business does. They are read first once the main slots are filled. */
const PRIORITY_FILLER: PageType[] = ["service", "location", "menu", "booking"];
/**
 * Everything else shares the remaining pages evenly, whichever type has been read least going first, so a site
 * with hundreds of product pages does not use its whole budget on them. "other" is included because a short
 * single-word page such as /hats or /t-shirts cannot be told from its address alone, and is often a category.
 */
const BALANCED_FILLER: PageType[] = ["collection", "product", "about", "contact", "faq", "policy", "article", "other"];
const SOURCE_RANK: Record<Source, number> = { nav: 0, sitemap: 1, page: 2 };

/** Low-discrepancy visiting order, so sitemap picks spread across a long list. */
function spreadOrder(n: number): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  for (let k = 0; out.length < n && k < n * 4 + 8; k++) {
    const idx = Math.floor(((0.5 + k * 0.6180339887498949) % 1) * n);
    if (!seen.has(idx)) {
      seen.add(idx);
      out.push(idx);
    }
  }
  for (let i = 0; i < n; i++) if (!seen.has(i)) out.push(i);
  return out;
}

function typeScore(c: Candidate): number {
  const path = parseHttpUrl(c.url)?.pathname ?? "";
  const depth = path.split("/").filter(Boolean).length;
  switch (c.predicted) {
    case "policy":
      return /shipping|delivery/i.test(path) ? 0 : /return|refund|exchange/i.test(path) ? 1 : 2;
    case "article":
      return depth >= 2 ? 0 : 1;
    case "about":
    case "contact":
    case "faq":
    case "location":
    case "service":
    case "menu":
    case "booking":
      return depth;
    default:
      return 0;
  }
}

/** The words in a page's last path segment, used to tell near-duplicate pages (variants of one design) apart. */
function slugWords(url: string): Set<string> {
  const last = (parseHttpUrl(url)?.pathname ?? "").split("/").filter(Boolean).pop() ?? "";
  return new Set(last.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
}
function wordOverlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const w of a) if (b.has(w)) shared += 1;
  return shared / (a.size + b.size - shared);
}

/* ---------------------------------- helpers ---------------------------------- */

const sameKey = (a: string, b: string) => (normalizeCrawlUrl(a) ?? a) === (normalizeCrawlUrl(b) ?? b);

/** Path plus query, the form robots.txt rules are matched against. */
function pathOf(u: string): string {
  const p = parseHttpUrl(u);
  return p ? p.pathname + p.search : u;
}

function mixedContentRefs(html: string): number {
  const $ = cheerio.load(html);
  let n = 0;
  const count = (sel: string) => {
    n += $(sel).length;
  };
  count('script[src^="http://" i], img[src^="http://" i], iframe[src^="http://" i], source[src^="http://" i], video[src^="http://" i], audio[src^="http://" i]');
  count('link[rel~="stylesheet" i][href^="http://" i], link[rel~="preload" i][href^="http://" i]');
  count('img[srcset*="http://" i]');
  return n;
}

function headerPresent(headers: Record<string, string>, name: string): boolean {
  return headers[name] !== undefined && headers[name] !== "";
}

const CERT_ERROR_RE = /certificate|cert_|self[- ]signed|unable to verify|hostname\/ip does not match|altnames/i;

/* ---------------------------------- crawler ---------------------------------- */

export async function crawlSite(opts: CrawlOptions): Promise<CrawlResult> {
  const { fetcher, siteKey = "subject", onProgress } = opts;
  const limits: CrawlLimits = { ...DEFAULT_LIMITS, ...opts.limits };
  const userAgent = opts.userAgent ?? DEFAULT_POLICY.userAgent;
  const nowIso = () => resolveNow(opts.now).toISOString();
  const startedAt = nowIso();

  const pages: PageSignals[] = [];
  const htmlByUrl = new Map<string, string>();
  const blockedBySite: CrawlSummary["blockedBySite"] = [];
  let skippedByRobots = 0;
  let errors = 0;
  let truncated = false;
  let attempts = 0;

  const prov = (method: string, sourceUrl?: string, collectedAt?: string): Provenance => ({
    mode: "live",
    provider: CRAWLER_PROVIDER,
    collectedAt: collectedAt ?? nowIso(),
    method,
    ...(sourceUrl ? { sourceUrl } : {}),
  });
  const draft = <K extends EvidenceKind>(kind: K, payload: EvidencePayloads[K], method: string, url?: string, collectedAt?: string): EvidenceDraftOf<K> => ({
    kind,
    siteKey,
    ...(url ? { url } : {}),
    payload,
    provenance: prov(method, url, collectedAt),
  });

  /* progress: counts completed steps; total is revised as the plan becomes known */
  let done = 0;
  let totalSteps = 5; // robots, sitemaps, home page, link check, https and headers
  const emit = (label: string) => {
    try {
      onProgress?.({ done, total: totalSteps, label });
    } catch {
      /* a broken progress callback must not break the crawl */
    }
  };
  const step = (label: string) => {
    done += 1;
    emit(label);
  };

  let policyBase: Partial<FetchPolicy> = { timeoutMs: limits.timeoutMs, minDelayMs: limits.delayMs, userAgent };
  const pagePolicyFor = (base: Partial<FetchPolicy>): Partial<FetchPolicy> => ({ ...base, maxBytes: limits.maxBytesPerPage, acceptContentTypes: [/^text\/html/i, /^application\/xhtml\+xml/i], method: "GET" });
  let pagePolicy = pagePolicyFor(policyBase);

  const finish = (extraDrafts: EvidenceDraft[], blocked: boolean, failure?: CrawlFailure): CrawlResult => {
    const pageTypes: CrawlSummary["pageTypes"] = {};
    for (const p of pages) pageTypes[p.pageType] = (pageTypes[p.pageType] ?? 0) + 1;
    const summary: CrawlSummary = {
      seed: opts.seed,
      pagesFetched: pages.length,
      pagesPlanned: attempts,
      pageTypes,
      skippedByRobots,
      blockedBySite,
      errors,
      startedAt,
      finishedAt: nowIso(),
      userAgent,
      limits,
      truncated,
    };
    const drafts = [...extraDrafts, draft(EK.CRAWL_SUMMARY, summary, "crawl summary")];
    const result: CrawlResult = { drafts, pages, htmlByUrl, summary, blocked };
    if (failure) result.failure = failure;
    return result;
  };

  /* ---- seed ---- */
  const trimmed = (opts.seed ?? "").trim();
  // A bare host gets https://. Any other explicit scheme (ftp://, file://, ...) is refused, not rewritten.
  const hasOtherScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) && !/^https?:\/\//i.test(trimmed);
  const seedUrl = trimmed && !hasOtherScheme ? parseHttpUrl(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`) : null;
  if (!seedUrl) {
    errors += 1;
    totalSteps = done;
    emit("Crawl stopped: the seed is not a valid http(s) URL");
    return finish([], false, { reason: "invalid_seed", message: "The seed is not a valid http(s) URL." });
  }
  seedUrl.hash = "";
  const origin = seedUrl.origin;
  emit("Starting crawl");

  /* ---- robots ---- */
  const { evidence: robots, allows: robotsAllows } = await readRobots({ fetcher, origin, userAgent, policy: policyBase });
  const robotsDraft = draft(EK.ROBOTS, robots, "GET /robots.txt, parsed locally", robots.url);
  // Honour a Crawl-delay the site asks for (capped), never going below our own delay.
  if (robots.crawlDelaySeconds) {
    policyBase = { ...policyBase, minDelayMs: Math.min(10_000, Math.max(limits.delayMs, robots.crawlDelaySeconds * 1000)) };
    pagePolicy = pagePolicyFor(policyBase);
  }
  step("Read robots.txt");

  /* ---- sitemaps ---- */
  let sitemapRead: Awaited<ReturnType<typeof readSitemaps>> | null = null;
  if (robots.blocksOurBot) {
    step("Skipped sitemaps: robots.txt disallows this crawler");
  } else {
    sitemapRead = await readSitemaps({ fetcher, origin, robotsSitemapUrls: robots.sitemapUrls, now: opts.now, policy: policyBase });
    step("Read sitemaps");
  }

  /* ---- home page ---- */
  attempts = 1;
  const upfront: EvidenceDraft[] = [robotsDraft];
  if (sitemapRead) upfront.push(draft(EK.SITEMAPS, sitemapRead.evidence, SITEMAP_METHOD, sitemapRead.evidence.fetched[0]?.url));
  // Never even ask for a page robots.txt disallows for us (the fetcher enforces it too).
  if (!robotsAllows(pathOf(seedUrl.toString()))) {
    skippedByRobots += 1;
    totalSteps = done;
    emit("Crawl stopped: robots.txt disallows the home page for this crawler");
    return finish(upfront, true, { reason: "blocked_by_robots", message: "robots.txt disallows the home page for this crawler; it was not requested." });
  }
  const homeRes = await safeFetch(fetcher, seedUrl.toString(), pagePolicy);

  if (!homeRes.ok) {
    if (homeRes.reason === "blocked_by_robots") skippedByRobots += 1;
    else if (homeRes.reason === "blocked_by_site") blockedBySite.push({ url: seedUrl.toString(), status: homeRes.status ?? 403 });
    else errors += 1;
    const blocked = homeRes.reason === "blocked_by_robots" || homeRes.reason === "blocked_by_site";
    if (!blocked && homeRes.reason === "network_error" && CERT_ERROR_RE.test(homeRes.message)) {
      const https: HttpsEvidence = { httpRedirectsToHttps: null, hstsHeader: false, certificateValid: false, mixedContentPages: [], wwwCanonicalisation: "unknown" };
      upfront.push(draft(EK.HTTPS, https, "TLS error while fetching the home page over https"));
    }
    totalSteps = done;
    emit(`Crawl stopped: home page ${homeRes.reason}`);
    return finish(upfront, blocked, { reason: homeRes.reason, message: homeRes.message });
  }

  if (looksLikeBotChallenge(homeRes.status, homeRes.headers, homeRes.body)) {
    blockedBySite.push({ url: seedUrl.toString(), status: homeRes.status });
    totalSteps = done;
    emit("Crawl stopped: the site's bot protection refused the home page");
    return finish(upfront, true, { reason: "blocked_by_site", message: `HTTP ${homeRes.status} bot challenge; not bypassed.` });
  }

  const homeFinal = parseHttpUrl(homeRes.finalUrl) ?? seedUrl;
  const siteHost = homeFinal.hostname;
  const siteReg = registrableDomain(siteHost);
  const sameSite = (u: string): boolean => {
    const p = parseHttpUrl(u);
    return !!p && hostKey(p.hostname) === hostKey(siteHost);
  };

  const buildPage = (res: FetchSuccess): PageSignals =>
    extractPage(res.body, {
      url: res.url,
      finalUrl: res.finalUrl,
      status: res.status,
      headers: res.headers,
      ttfbMs: res.ttfbMs,
      fetchedAt: nowIso(),
      redirected: res.redirects.length > 0 || !sameKey(res.url, res.finalUrl),
      siteHost,
      ...(res.truncated ? { truncated: true } : {}),
    });

  const homePage = buildPage(homeRes);
  if (homeRes.truncated) truncated = true;
  pages.push(homePage);
  htmlByUrl.set(homePage.url, homeRes.body);
  if (homeRes.status >= 400) errors += 1;
  const attempted = new Set<string>([normalizeCrawlUrl(seedUrl.toString()) ?? seedUrl.toString(), normalizeCrawlUrl(homeRes.finalUrl) ?? homeRes.finalUrl]);

  /* ---- candidate pool ---- */
  const pool = new Map<string, Candidate>();
  let order = 0;
  const addCandidate = (href: string, source: Source): void => {
    const u = parseHttpUrl(href);
    if (!u || !sameSite(u.toString())) return;
    const path = u.pathname || "/";
    if (ASSET_EXT_RE.test(path) || SKIP_PATH_RE.test(path)) return;
    for (const k of u.searchParams.keys()) if (!ALLOWED_QUERY_KEYS.has(k) && !/^(?:utm_|fbclid|gclid|variant|ref)/i.test(k)) return;
    const key = normalizeCrawlUrl(u.toString());
    if (!key || attempted.has(key) || pool.has(key)) return;
    const predicted = predictPageTypeFromUrl(u.toString());
    if (predicted === "cart" || predicted === "checkout" || predicted === "search" || predicted === "home") return;
    pool.set(key, { url: u.toString(), key, predicted, source, order: order++, spread: 0 });
  };
  for (const l of homePage.links.internal) addCandidate(l.href, "nav");
  if (sitemapRead) {
    const before = new Set(pool.keys());
    for (const e of sitemapRead.urls) addCandidate(e.url, "sitemap");
    const byType = new Map<PageType, Candidate[]>();
    for (const c of pool.values()) {
      if (before.has(c.key) || c.source !== "sitemap") continue;
      const list = byType.get(c.predicted) ?? [];
      list.push(c);
      byType.set(c.predicted, list);
    }
    for (const list of byType.values()) spreadOrder(list.length).forEach((idx, rank) => (list[idx].spread = rank));
  }

  const typeCounts = new Map<PageType, number>();
  const bump = (t: PageType) => typeCounts.set(t, (typeCounts.get(t) ?? 0) + 1);
  const available = (): Candidate[] => [...pool.values()].filter((c) => !attempted.has(c.key));
  // A product page that looks like one already read (the same design in another garment) adds little, so
  // product pages that differ most from the ones read so far are preferred.
  const likeReadProduct = (c: Candidate): number => {
    if (c.predicted !== "product") return 0;
    const words = slugWords(c.url);
    let max = 0;
    for (const p of pages) if (p.pageType === "product") max = Math.max(max, wordOverlap(words, slugWords(p.finalUrl)));
    return max;
  };
  const best = (type: PageType, list: Candidate[]): Candidate | undefined =>
    list
      .filter((c) => c.predicted === type)
      .sort((a, b) => likeReadProduct(a) - likeReadProduct(b) || typeScore(a) - typeScore(b) || SOURCE_RANK[a.source] - SOURCE_RANK[b.source] || (a.source === "sitemap" && b.source === "sitemap" ? a.spread - b.spread : 0) || a.order - b.order)[0];
  const pickNext = (): Candidate | undefined => {
    const list = available();
    if (!list.length) return undefined;
    for (const slot of SLOTS) {
      if ((typeCounts.get(slot.type) ?? 0) >= slot.nth) continue;
      const c = best(slot.type, list);
      if (c) return c;
    }
    for (const type of PRIORITY_FILLER) {
      const c = best(type, list);
      if (c) return c;
    }
    const open = BALANCED_FILLER.filter((t) => list.some((c) => c.predicted === t)).sort((a, b) => (typeCounts.get(a) ?? 0) - (typeCounts.get(b) ?? 0) || BALANCED_FILLER.indexOf(a) - BALANCED_FILLER.indexOf(b));
    return open.length ? best(open[0], list) : undefined;
  };
  const replan = () => {
    const remaining = Math.min(limits.maxPages - attempts, available().length);
    totalSteps = 5 + (attempts - 1) + remaining;
  };

  // A seed that is not a home page (for example /collections/all) still fills its own slot.
  if (homePage.pageType !== "home") bump(homePage.pageType);
  replan();
  step("Fetched home page");

  /* ---- representative pages ---- */
  while (attempts < limits.maxPages && blockedBySite.length < 3) {
    const c = pickNext();
    if (!c) break;
    attempted.add(c.key);
    // Defence in depth: the fetcher enforces robots.txt, and we never even ask for a disallowed path.
    if (!robotsAllows(pathOf(c.url))) {
      skippedByRobots += 1;
      continue;
    }
    attempts += 1;
    const res = await safeFetch(fetcher, c.url, pagePolicy);
    if (!res.ok) {
      bump(c.predicted);
      if (res.reason === "blocked_by_robots") skippedByRobots += 1;
      else if (res.reason === "blocked_by_site") blockedBySite.push({ url: c.url, status: res.status ?? 403 });
      else errors += 1;
      replan();
      step(`Skipped ${pathOf(c.url)} (${res.reason})`);
      continue;
    }
    attempted.add(normalizeCrawlUrl(res.finalUrl) ?? res.finalUrl);
    if (looksLikeBotChallenge(res.status, res.headers, res.body)) {
      bump(c.predicted);
      blockedBySite.push({ url: c.url, status: res.status });
      replan();
      step(`Skipped ${pathOf(c.url)} (bot challenge)`);
      continue;
    }
    if (!sameSite(res.finalUrl) && registrableDomain(parseHttpUrl(res.finalUrl)?.hostname ?? "") !== siteReg) {
      bump(c.predicted);
      replan();
      step(`Skipped ${pathOf(c.url)} (redirects off site)`);
      continue;
    }
    const page = buildPage(res);
    if (res.truncated) truncated = true;
    if (res.status >= 400) errors += 1;
    pages.push(page);
    htmlByUrl.set(page.url, res.body);
    bump(page.pageType);
    if (res.status >= 200 && res.status < 300) for (const l of page.links.internal) addCandidate(l.href, "page");
    replan();
    step(`Fetched ${pathOf(page.finalUrl)}`);
  }
  if (attempts >= limits.maxPages && pickNext()) truncated = true;
  totalSteps = done + 2;

  /* ---- duplicates (same normalised main text, first page wins) ---- */
  const firstBySignature = new Map<string, string>();
  for (const p of pages) {
    if (p.status < 200 || p.status >= 300 || p.wordCount < 10) continue;
    const first = firstBySignature.get(p.contentSignature);
    if (first && first !== p.url) p.duplicateOf = first;
    else if (!first) firstBySignature.set(p.contentSignature, p.url);
  }

  /* ---- link check on a deterministic, round-robin sample of discovered internal links ---- */
  // After repeated refusals the crawl stops asking: no link probes and no extra origin probes.
  const gaveUp = blockedBySite.length >= 3;
  let links: Awaited<ReturnType<typeof checkLinks>> | null = null;
  if (gaveUp) {
    step("Skipped link check: the site refused repeated requests");
  } else {
    // Anything we already requested is excluded, so a page the site refused (or robots disallowed) is never probed a second time.
    const alreadyRequested = new Set<string>(attempted);
    for (const p of pages) {
      alreadyRequested.add(normalizeCrawlUrl(p.url) ?? p.url);
      alreadyRequested.add(normalizeCrawlUrl(p.finalUrl) ?? p.finalUrl);
    }
    const linkQueue: LinkToCheck[] = [];
    const queued = new Set<string>();
    let robotsSkippedLinks = 0;
    const live = pages.filter((p) => p.status >= 200 && p.status < 300);
    for (let r = 0; r < 60; r++) {
      let any = false;
      for (const p of live) {
        const l = p.links.internal[r];
        if (!l) continue;
        any = true;
        const key = normalizeCrawlUrl(l.href) ?? l.href;
        if (alreadyRequested.has(key) || queued.has(key)) continue;
        queued.add(key);
        if (!robotsAllows(pathOf(l.href))) {
          robotsSkippedLinks += 1;
          continue;
        }
        linkQueue.push({ from: p.finalUrl, href: l.href });
      }
      if (!any) break;
    }
    links = await checkLinks({ fetcher, links: linkQueue, siteHost, limit: 40, concurrency: 3, policy: policyBase });
    links.linkCheck.skippedAsUnsafeOrExternalLimit += robotsSkippedLinks;
    step("Checked internal links");
  }

  /* ---- https, security headers ---- */
  const homeIsHttps = homeFinal.protocol === "https:";
  let httpRedirectsToHttps: boolean | null = null;
  if (!gaveUp) {
    const httpProbe = await safeFetch(fetcher, `http://${siteHost}/`, { ...policyBase, method: "HEAD" });
    if (httpProbe.ok) httpRedirectsToHttps = parseHttpUrl(httpProbe.finalUrl)?.protocol === "https:";
  }

  let www: HttpsEvidence["wwwCanonicalisation"] = "unknown";
  const altHost = siteHost.startsWith("www.") ? siteHost.slice(4) : `www.${siteHost}`;
  const alt = gaveUp ? null : await safeFetch(fetcher, `https://${altHost}/`, { ...policyBase, method: "GET", maxBytes: 200_000, acceptContentTypes: [/^text\/html/i, /^application\/xhtml\+xml/i] });
  if (alt && alt.ok && alt.status < 400) {
    const altFinalHost = parseHttpUrl(alt.finalUrl)?.hostname.toLowerCase();
    if (altFinalHost === siteHost.toLowerCase()) www = "consistent";
    else {
      const tag = /<link\b[^>]*\brel=["']canonical["'][^>]*>/i.exec(alt.body)?.[0] ?? "";
      const href = /href=["']([^"']+)["']/i.exec(tag)?.[1];
      const canonicalHost = href ? parseHttpUrl(href, alt.finalUrl)?.hostname.toLowerCase() : undefined;
      www = canonicalHost === siteHost.toLowerCase() ? "consistent" : "split";
    }
  }

  const mixed = pages
    .filter((p) => p.status >= 200 && p.status < 300 && parseHttpUrl(p.finalUrl)?.protocol === "https:")
    .filter((p) => mixedContentRefs(htmlByUrl.get(p.url) ?? "") > 0)
    .map((p) => p.finalUrl)
    .slice(0, 20);
  const https: HttpsEvidence = {
    httpRedirectsToHttps,
    hstsHeader: homeIsHttps && headerPresent(homeRes.headers, "strict-transport-security"),
    // A completed https fetch means the fetcher's TLS verification accepted the certificate.
    certificateValid: homeIsHttps ? true : null,
    mixedContentPages: mixed,
    wwwCanonicalisation: www,
  };
  const secHeaders: SecurityHeadersEvidence = {
    url: homeRes.finalUrl,
    headers: {
      "content-security-policy": headerPresent(homeRes.headers, "content-security-policy"),
      "x-content-type-options": headerPresent(homeRes.headers, "x-content-type-options"),
      "x-frame-options": headerPresent(homeRes.headers, "x-frame-options"),
      "referrer-policy": headerPresent(homeRes.headers, "referrer-policy"),
      "permissions-policy": headerPresent(homeRes.headers, "permissions-policy"),
      "strict-transport-security": headerPresent(homeRes.headers, "strict-transport-security"),
    },
  };
  step("Checked HTTPS and security headers");

  /* ---- sitemap verification from pages we actually fetched ---- */
  const drafts: EvidenceDraft[] = [robotsDraft];
  if (sitemapRead) {
    const listed = new Set(sitemapRead.urls.map((e) => normalizeCrawlUrl(e.url) ?? e.url));
    const verified = pages.filter((p) => p.status >= 200 && p.status < 300 && listed.has(normalizeCrawlUrl(p.url) ?? p.url));
    sitemapRead.evidence.verifiedSampleSize = verified.length;
    sitemapRead.evidence.listsNoindexOrRedirecting = verified.filter((p) => p.noindex || p.redirected).length;
    drafts.push(draft(EK.SITEMAPS, sitemapRead.evidence, SITEMAP_METHOD, sitemapRead.evidence.fetched[0]?.url));
  }
  for (const p of pages) drafts.push(draft(EK.PAGE, p, "GET page, extracted from initial HTML (no JavaScript executed)", p.finalUrl, p.fetchedAt));
  if (links) {
    drafts.push(draft(EK.LINK_CHECK, links.linkCheck, links.linkCheck.method));
    drafts.push(draft(EK.REDIRECTS, links.redirects, "redirect chains observed while checking links"));
  }
  drafts.push(draft(EK.HTTPS, https, "http origin probe, HSTS header, www variant probe, mixed content scan of fetched pages"));
  drafts.push(draft(EK.SECURITY_HEADERS, secHeaders, "response headers of the home page", homeRes.finalUrl));

  done = totalSteps;
  emit("Crawl complete");
  return finish(drafts, false);
}
