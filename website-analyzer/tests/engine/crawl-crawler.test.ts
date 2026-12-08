import { describe, expect, it } from "vitest";
import { EK } from "@/engine/core/evidence-kinds";
import type { CrawlSummary, HttpsEvidence, LinkCheckEvidence, RedirectEvidence, RobotsEvidence, SecurityHeadersEvidence, SitemapEvidence } from "@/engine/core/evidence-kinds";
import { DEFAULT_POLICY, type FetchFailure, type FetchFailureReason, type FetchPolicy, type FetchSuccess, type RedirectHop, type SafeFetcher, type SafeFetchResult } from "@/engine/net/types";
import { checkLinks, crawlSite, DEFAULT_LIMITS, looksLikeBotChallenge, type CrawlProgress, type CrawlResult } from "@/engine/crawl";

/* --------------------------- in-memory fake fetcher --------------------------- */

type Spec = {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
  fail?: FetchFailureReason;
  failStatus?: number;
  failMessage?: string;
  finalUrl?: string;
  redirects?: RedirectHop[];
  truncated?: boolean;
  throws?: boolean;
};
type Resolver = Spec | ((url: string, method: string) => Spec);
type Call = { url: string; method: string; policy: Partial<FetchPolicy> | undefined };

const NOT_FOUND: Spec = { status: 404, body: "<html><body>Not found</body></html>" };
const OK: Spec = { status: 200, body: "<html><body>ok</body></html>" };

function fake(routes: Record<string, Resolver>, fallback: Spec = NOT_FOUND): { fetcher: SafeFetcher; calls: Call[]; maxInFlight: () => number } {
  const calls: Call[] = [];
  let inFlight = 0;
  let peak = 0;
  const fetcher: SafeFetcher = {
    async fetch(url, policy): Promise<SafeFetchResult> {
      const method = policy?.method ?? "GET";
      calls.push({ url, method, policy });
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      try {
        // Yield a few times so concurrent workers genuinely interleave.
        await Promise.resolve();
        await Promise.resolve();
        const entry = routes[`${method} ${url}`] ?? routes[url];
        const spec: Spec = typeof entry === "function" ? entry(url, method) : (entry ?? fallback);
        if (spec.throws) throw new Error("fetcher exploded");
        if (spec.fail) {
          const failure: FetchFailure = { ok: false, reason: spec.fail, message: spec.failMessage ?? spec.fail, url, redirects: spec.redirects ?? [] };
          if (spec.failStatus !== undefined) failure.status = spec.failStatus;
          return failure;
        }
        const body = method === "HEAD" ? "" : (spec.body ?? "");
        const ok: FetchSuccess = {
          ok: true,
          url,
          finalUrl: spec.finalUrl ?? url,
          status: spec.status ?? 200,
          headers: { "content-type": "text/html; charset=utf-8", ...(spec.headers ?? {}) },
          body,
          bytes: body.length,
          truncated: spec.truncated ?? false,
          redirects: spec.redirects ?? [],
          ttfbMs: 40,
          totalMs: 90,
          remoteIp: "93.184.216.34",
        };
        return ok;
      } finally {
        inFlight -= 1;
      }
    },
  };
  return { fetcher, calls, maxInFlight: () => peak };
}

/* ------------------------------- a fake website ------------------------------- */

const HOST = "shop.test";
const ORIGIN = `https://${HOST}`;
const NOW = "2026-03-01T12:00:00.000Z";

const copy = (topic: string) => `${topic} is described here in plain words so every page on this test site carries its own distinct copy about ${topic} and nothing else, which keeps content signatures unique across the crawl.`;

function page(o: { title: string; h1: string; topic?: string; links?: string[]; head?: string; extra?: string }): string {
  const nav = (o.links ?? []).map((l) => `<a href="${l}">${l}</a>`).join(" ");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${o.title}</title><meta name="description" content="${o.title} on the test shop."><meta name="viewport" content="width=device-width, initial-scale=1">${o.head ?? ""}</head><body><header><nav>${nav}</nav></header><main><h1>${o.h1}</h1><p>${copy(o.topic ?? o.h1)}</p>${o.extra ?? ""}</main></body></html>`;
}

const PRODUCTS = [1, 2, 3, 4, 5, 6].map((i) => `/products/p${i}`);
const HOME_LINKS = ["/collections/all", "/collections/shirts", ...PRODUCTS, "/pages/about", "/pages/contact", "/pages/faq", "/policies/shipping-policy", "/policies/refund-policy", "/blogs/news/hello", "/pages/lookbook"];
const NOISE_LINKS = ["https://instagram.com/shop", "mailto:hi@shop.test", "tel:+15550100", "/cart/add?id=1", "/account/logout", "/products/p1?add-to-cart=3", "/files/catalog.pdf", "javascript:void(0)", "/cart", "/checkout"];

function productHtml(i: number, extraHead = ""): string {
  const ld = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Product ${i}","offers":{"@type":"Offer","price":"${20 + i}","priceCurrency":"USD"}}</script>`;
  return page({ title: `Product ${i}`, h1: `Product ${i}`, links: ["/", "/collections/all"], head: ld + extraHead, extra: `<button name="add" type="submit">Add to cart</button>` });
}

function siteRoutes(over: Record<string, Resolver> = {}, homeHtml?: string): Record<string, Resolver> {
  const home = homeHtml ?? page({ title: "Test Shop", h1: "Welcome to the test shop", links: [...HOME_LINKS, ...NOISE_LINKS] });
  const routes: Record<string, Resolver> = {
    [`${ORIGIN}/robots.txt`]: { body: "User-agent: *\nAllow: /\n", headers: { "content-type": "text/plain" } },
    [`${ORIGIN}/`]: { body: home, headers: { "strict-transport-security": "max-age=31536000", "x-content-type-options": "nosniff", server: "nginx" } },
    [`${ORIGIN}/collections/all`]: { body: page({ title: "All products", h1: "All products", links: ["/", ...PRODUCTS.slice(0, 3)] }) },
    [`${ORIGIN}/collections/shirts`]: { body: page({ title: "Shirts", h1: "Shirts", links: ["/", "/products/p1"] }) },
    [`${ORIGIN}/pages/about`]: { body: page({ title: "About us", h1: "About us", links: ["/", "/pages/contact"] }) },
    [`${ORIGIN}/pages/contact`]: { body: page({ title: "Contact", h1: "Contact us", links: ["/"] }) },
    [`${ORIGIN}/pages/faq`]: { body: page({ title: "FAQ", h1: "Frequently asked questions", links: ["/"] }) },
    [`${ORIGIN}/pages/lookbook`]: { body: page({ title: "Lookbook", h1: "Lookbook", links: ["/"] }) },
    [`${ORIGIN}/policies/shipping-policy`]: { body: page({ title: "Shipping policy", h1: "Shipping policy", links: ["/"] }) },
    [`${ORIGIN}/policies/refund-policy`]: { body: page({ title: "Refund policy", h1: "Refund policy", links: ["/"] }) },
    [`${ORIGIN}/blogs/news/hello`]: { body: page({ title: "Hello", h1: "Hello from the shop", links: ["/", "/blogs/news"] }) },
    // origin probes
    [`http://${HOST}/`]: { finalUrl: `${ORIGIN}/`, redirects: [{ url: `http://${HOST}/`, status: 301 }] },
    [`https://www.${HOST}/`]: { finalUrl: `${ORIGIN}/`, redirects: [{ url: `https://www.${HOST}/`, status: 301 }], body: home },
  };
  PRODUCTS.forEach((_p, idx) => {
    routes[`${ORIGIN}/products/p${idx + 1}`] = { body: productHtml(idx + 1) };
  });
  return { ...routes, ...over };
}

async function crawl(routes: Record<string, Resolver>, extra: { seed?: string; siteKey?: string; limits?: Partial<typeof DEFAULT_LIMITS>; onProgress?: (p: CrawlProgress) => void; now?: string } = {}) {
  const f = fake(routes);
  const result = await crawlSite({ fetcher: f.fetcher, seed: extra.seed ?? ORIGIN, now: extra.now ?? NOW, limits: extra.limits, siteKey: extra.siteKey, onProgress: extra.onProgress });
  return { result, ...f };
}

const urlOf = (c: Call) => c.url;
const pageGets = (calls: Call[], maxBytes = DEFAULT_LIMITS.maxBytesPerPage) => calls.filter((c) => c.method === "GET" && c.policy?.maxBytes === maxBytes);
const kinds = (r: CrawlResult) => r.drafts.map((d) => d.kind);
function payload<T>(r: CrawlResult, kind: string): T {
  const d = r.drafts.find((x) => x.kind === kind);
  if (!d) throw new Error(`no ${kind} draft`);
  return d.payload as unknown as T;
}

/* ---------------------------------- the crawl ---------------------------------- */

describe("crawlSite: page selection", () => {
  it("fetches home plus representative page types and stops at the default 12 pages", async () => {
    const { result, calls } = await crawl(siteRoutes());
    expect(result.blocked).toBe(false);
    expect(result.failure).toBeUndefined();
    expect(result.pages).toHaveLength(12);
    expect(result.summary.pagesFetched).toBe(12);
    expect(result.summary.pagesPlanned).toBe(12);
    expect(result.summary.pageTypes).toEqual({ home: 1, product: 4, collection: 2, contact: 1, about: 1, policy: 1, faq: 1, article: 1 });
    expect(result.summary.truncated).toBe(true);
    expect(pageGets(calls)).toHaveLength(12);
    const fetched = result.pages.map((p) => p.url);
    expect(fetched[0]).toBe(`${ORIGIN}/`);
    expect(fetched).toContain(`${ORIGIN}/policies/shipping-policy`);
    expect(fetched).not.toContain(`${ORIGIN}/policies/refund-policy`);
    expect(fetched).not.toContain(`${ORIGIN}/pages/lookbook`);
    expect(new Set(fetched).size).toBe(12);
  });

  it("respects a smaller maxPages and still prefers one of each key type", async () => {
    const { result, calls } = await crawl(siteRoutes(), { limits: { maxPages: 5 } });
    expect(result.pages).toHaveLength(5);
    expect(result.summary.pageTypes).toEqual({ home: 1, product: 1, collection: 1, contact: 1, about: 1 });
    expect(pageGets(calls)).toHaveLength(5);
    expect(result.summary.truncated).toBe(true);
    expect(result.summary.limits.maxPages).toBe(5);
  });

  it("fetches only the home page when maxPages is 1", async () => {
    const { result, calls } = await crawl(siteRoutes(), { limits: { maxPages: 1 } });
    expect(result.pages.map((p) => p.url)).toEqual([`${ORIGIN}/`]);
    expect(pageGets(calls)).toHaveLength(1);
  });

  it("is not truncated when the whole site fits in the budget", async () => {
    const small = siteRoutes({}, page({ title: "Tiny", h1: "Tiny shop", links: ["/pages/about", "/pages/contact"] }));
    const { result } = await crawl(small);
    expect(result.summary.truncated).toBe(false);
    expect(result.pages.map((p) => p.pageType).sort()).toEqual(["about", "contact", "home"]);
  });

  it("marks a page the fetcher cut at the read limit, so a missing footer is not read as an empty one", async () => {
    const cut = siteRoutes({ [`${ORIGIN}/`]: { body: page({ title: "Big", h1: "Big home", links: ["/pages/about"] }), truncated: true } });
    const { result } = await crawl(cut);
    expect(result.pages.find((p) => p.pageType === "home")?.htmlTruncated).toBe(true);
    expect(result.pages.filter((p) => p.pageType !== "home").every((p) => p.htmlTruncated === undefined)).toBe(true);
  });

  it("finds pages that are only listed in the sitemap, and pages only linked from other pages", async () => {
    const home = page({ title: "Sparse", h1: "Sparse home", links: ["/pages/about"] });
    const routes = siteRoutes(
      {
        [`${ORIGIN}/robots.txt`]: { body: `User-agent: *\nAllow: /\nSitemap: ${ORIGIN}/sitemap.xml\n`, headers: { "content-type": "text/plain" } },
        [`${ORIGIN}/sitemap.xml`]: { body: `<urlset><url><loc>${ORIGIN}/pages/contact</loc></url><url><loc>${ORIGIN}/products/p1</loc></url></urlset>`, headers: { "content-type": "application/xml" } },
        [`${ORIGIN}/pages/about`]: { body: page({ title: "About", h1: "About us", links: ["/pages/faq"] }) },
      },
      home,
    );
    const { result } = await crawl(routes);
    const types = result.pages.map((p) => p.pageType);
    expect(types).toContain("contact"); // sitemap only
    expect(types).toContain("product"); // sitemap only
    expect(types).toContain("faq"); // discovered on the about page
  });

  it("never requests off-site URLs, carts, logins, add-to-cart links or non-http schemes, and never crawls assets as pages", async () => {
    const { calls } = await crawl(siteRoutes());
    const hosts = new Set(calls.map((c) => new URL(c.url).hostname));
    expect([...hosts].sort()).toEqual([HOST, `www.${HOST}`]);
    const bad = calls.filter((c) => /instagram|mailto|tel:|javascript|\/cart|\/checkout|logout|add-to-cart/i.test(c.url));
    expect(bad).toEqual([]);
    expect(pageGets(calls).filter((c) => /\.pdf/i.test(c.url))).toEqual([]);
  });

  it("skips pages that redirect off the site", async () => {
    const { result } = await crawl(
      siteRoutes({
        [`${ORIGIN}/pages/about`]: { finalUrl: "https://elsewhere.example/about", redirects: [{ url: `${ORIGIN}/pages/about`, status: 302 }], body: page({ title: "Elsewhere", h1: "Elsewhere" }) },
      }),
    );
    expect(result.pages.some((p) => p.finalUrl.includes("elsewhere.example"))).toBe(false);
    expect(result.pages.some((p) => p.pageType === "about")).toBe(false);
  });

  it("follows an on-site redirect and records it on the page", async () => {
    const { result } = await crawl(
      siteRoutes({
        [`${ORIGIN}/pages/about`]: { finalUrl: `${ORIGIN}/pages/our-story`, redirects: [{ url: `${ORIGIN}/pages/about`, status: 301 }], body: page({ title: "Our story", h1: "Our story" }) },
      }),
    );
    const about = result.pages.find((p) => p.url === `${ORIGIN}/pages/about`);
    expect(about?.redirected).toBe(true);
    expect(about?.finalUrl).toBe(`${ORIGIN}/pages/our-story`);
  });

  it("starts from a non-home seed and still fills the other slots", async () => {
    const { result } = await crawl(siteRoutes(), { seed: `${ORIGIN}/collections/all`, limits: { maxPages: 4 } });
    expect(result.pages[0].pageType).toBe("collection");
    expect(result.pages).toHaveLength(4);
  });

  it("accepts a bare host as the seed", async () => {
    const { result, calls } = await crawl(siteRoutes(), { seed: HOST, limits: { maxPages: 2 } });
    expect(result.pages[0].url).toBe(`${ORIGIN}/`);
    expect(calls[0].url).toBe(`${ORIGIN}/robots.txt`);
  });

  it("records HTTP error pages as pages with their status and counts the error", async () => {
    const { result } = await crawl(siteRoutes({ [`${ORIGIN}/pages/contact`]: { status: 500, body: "<html><body><h1>Server error</h1></body></html>" } }));
    const contact = result.pages.find((p) => p.url === `${ORIGIN}/pages/contact`);
    expect(contact?.status).toBe(500);
    expect(result.summary.errors).toBe(1);
  });

  it("counts fetch failures as errors, never retries them, and moves on", async () => {
    const { result, calls } = await crawl(siteRoutes({ [`${ORIGIN}/pages/about`]: { fail: "timeout" } }));
    expect(result.summary.errors).toBe(1);
    expect(calls.filter((c) => c.url === `${ORIGIN}/pages/about`)).toHaveLength(1);
    expect(result.pages.length).toBeGreaterThan(5);
  });

  it("marks truncated bodies", async () => {
    const { result } = await crawl(siteRoutes({ [`${ORIGIN}/collections/all`]: { body: page({ title: "Big", h1: "Big" }), truncated: true } }), { limits: { maxPages: 3 } });
    expect(result.summary.truncated).toBe(true);
  });
});

describe("crawlSite: politeness and limits reach the fetcher", () => {
  it("passes default limits, delay, timeout and the bot user agent to every page request", async () => {
    const { result, calls } = await crawl(siteRoutes(), { limits: { maxPages: 3 } });
    for (const c of pageGets(calls)) {
      expect(c.policy?.minDelayMs).toBe(750);
      expect(c.policy?.timeoutMs).toBe(15_000);
      expect(c.policy?.userAgent).toBe(DEFAULT_POLICY.userAgent);
    }
    expect(result.summary.userAgent).toBe(DEFAULT_POLICY.userAgent);
    expect(result.summary.limits).toEqual({ maxPages: 3, maxBytesPerPage: 1_500_000, delayMs: 750, timeoutMs: 15_000 });
  });

  it("uses custom limits", async () => {
    const { result, calls } = await crawl(siteRoutes(), { limits: { maxPages: 2, maxBytesPerPage: 100_000, delayMs: 2000, timeoutMs: 5000 } });
    const gets = pageGets(calls, 100_000);
    expect(gets).toHaveLength(2);
    for (const c of gets) {
      expect(c.policy?.minDelayMs).toBe(2000);
      expect(c.policy?.timeoutMs).toBe(5000);
    }
    expect(result.summary.limits).toEqual({ maxPages: 2, maxBytesPerPage: 100_000, delayMs: 2000, timeoutMs: 5000 });
  });

  it("only accepts HTML for pages", async () => {
    const { calls } = await crawl(siteRoutes(), { limits: { maxPages: 2 } });
    const g = pageGets(calls)[0];
    expect(g.policy?.acceptContentTypes?.some((re) => re.test("text/html; charset=utf-8"))).toBe(true);
    expect(g.policy?.acceptContentTypes?.some((re) => re.test("application/pdf"))).toBe(false);
  });

  it("honours a Crawl-delay from robots.txt, capped at 10 seconds", async () => {
    const slow = await crawl(siteRoutes({ [`${ORIGIN}/robots.txt`]: { body: "User-agent: *\nCrawl-delay: 3\n", headers: { "content-type": "text/plain" } } }), { limits: { maxPages: 2 } });
    for (const c of pageGets(slow.calls)) expect(c.policy?.minDelayMs).toBe(3000);
    const huge = await crawl(siteRoutes({ [`${ORIGIN}/robots.txt`]: { body: "User-agent: *\nCrawl-delay: 500\n", headers: { "content-type": "text/plain" } } }), { limits: { maxPages: 2 } });
    for (const c of pageGets(huge.calls)) expect(c.policy?.minDelayMs).toBe(10_000);
    const fast = await crawl(siteRoutes({ [`${ORIGIN}/robots.txt`]: { body: "User-agent: *\nCrawl-delay: 0.1\n", headers: { "content-type": "text/plain" } } }), { limits: { maxPages: 2 } });
    for (const c of pageGets(fast.calls)) expect(c.policy?.minDelayMs).toBe(750);
  });

  it("fetches robots.txt first", async () => {
    const { calls } = await crawl(siteRoutes(), { limits: { maxPages: 2 } });
    expect(calls[0].url).toBe(`${ORIGIN}/robots.txt`);
    expect(calls[0].policy?.respectRobots).toBe(false);
  });
});

describe("crawlSite: robots.txt", () => {
  const robotsBody = "User-agent: *\nDisallow: /collections/\nDisallow: /pages/contact\nDisallow: /policies\n";

  it("never requests a disallowed page, by any method, and counts the skips", async () => {
    const { result, calls } = await crawl(siteRoutes({ [`${ORIGIN}/robots.txt`]: { body: robotsBody, headers: { "content-type": "text/plain" } } }));
    const requested = calls.map(urlOf);
    expect(requested.filter((u) => /\/collections\/|\/pages\/contact|\/policies/.test(u))).toEqual([]);
    expect(result.pages.some((p) => ["collection", "contact", "policy"].includes(p.pageType))).toBe(false);
    expect(result.summary.skippedByRobots).toBeGreaterThanOrEqual(4);
    // the crawl still produced real pages elsewhere
    expect(result.pages.some((p) => p.pageType === "product")).toBe(true);
    expect(result.pages.some((p) => p.pageType === "about")).toBe(true);
  });

  it("never requests a disallowed sitemap URL either", async () => {
    const routes = siteRoutes({
      [`${ORIGIN}/robots.txt`]: { body: `User-agent: *\nDisallow: /private\nSitemap: ${ORIGIN}/sitemap.xml\n`, headers: { "content-type": "text/plain" } },
      [`${ORIGIN}/sitemap.xml`]: { body: `<urlset><url><loc>${ORIGIN}/private/area</loc></url><url><loc>${ORIGIN}/products/p9</loc></url></urlset>` },
    });
    const { calls } = await crawl(routes, { limits: { maxPages: 12 } });
    expect(calls.filter((c) => c.url.includes("/private"))).toEqual([]);
  });

  it("treats a fetcher-level blocked_by_robots as a single skipped request with no retry", async () => {
    const { result, calls } = await crawl(siteRoutes({ [`${ORIGIN}/products/p1`]: { fail: "blocked_by_robots" } }));
    expect(calls.filter((c) => c.url === `${ORIGIN}/products/p1`)).toHaveLength(1);
    expect(result.summary.skippedByRobots).toBe(1);
    expect(result.summary.errors).toBe(0);
    expect(result.summary.blockedBySite).toEqual([]);
  });

  it("does not request the home page, any sitemap or anything else when robots.txt disallows everything for us", async () => {
    const { result, calls } = await crawl(siteRoutes({ [`${ORIGIN}/robots.txt`]: { body: "User-agent: *\nDisallow: /\n", headers: { "content-type": "text/plain" } } }));
    expect(calls.map(urlOf)).toEqual([`${ORIGIN}/robots.txt`]);
    expect(result.blocked).toBe(true);
    expect(result.failure?.reason).toBe("blocked_by_robots");
    expect(result.pages).toEqual([]);
    expect(result.htmlByUrl.size).toBe(0);
    expect(result.summary.skippedByRobots).toBe(1);
    expect(result.summary.pagesFetched).toBe(0);
    expect(kinds(result)).toEqual([EK.ROBOTS, EK.CRAWL_SUMMARY]);
    const robots = payload<RobotsEvidence>(result, EK.ROBOTS);
    expect(robots.present).toBe(true);
    expect(robots.blocksOurBot).toBe(true);
    expect(robots.disallowedAllForStar).toBe(true);
  });

  it("blocks when only our own bot is named in robots.txt", async () => {
    const { result, calls } = await crawl(siteRoutes({ [`${ORIGIN}/robots.txt`]: { body: "User-agent: KijaSignalTestBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n", headers: { "content-type": "text/plain" } } }));
    expect(result.blocked).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("carries on normally when robots.txt is missing or is an HTML page", async () => {
    const missing = await crawl(siteRoutes({ [`${ORIGIN}/robots.txt`]: { status: 404, body: "nope" } }), { limits: { maxPages: 3 } });
    expect(missing.result.blocked).toBe(false);
    expect(missing.result.pages).toHaveLength(3);
    const robots = payload<RobotsEvidence>(missing.result, EK.ROBOTS);
    expect(robots.present).toBe(false);
    expect(robots.status).toBe(404);
    const html = await crawl(siteRoutes({ [`${ORIGIN}/robots.txt`]: { body: "<!doctype html><html><body>Disallow: /</body></html>" } }), { limits: { maxPages: 3 } });
    expect(html.result.blocked).toBe(false);
    expect(payload<RobotsEvidence>(html.result, EK.ROBOTS).present).toBe(false);
  });
});

describe("crawlSite: bot protection is recorded and never bypassed", () => {
  it("records a 403 refusal as blockedBySite with exactly one request to that URL", async () => {
    const target = `${ORIGIN}/products/p1`;
    const { result, calls } = await crawl(siteRoutes({ [target]: { fail: "blocked_by_site", failStatus: 403 } }));
    expect(result.summary.blockedBySite).toEqual([{ url: target, status: 403 }]);
    expect(calls.filter((c) => c.url === target)).toHaveLength(1);
    expect(result.summary.errors).toBe(0);
    expect(result.pages.some((p) => p.url === target)).toBe(false);
    expect(result.blocked).toBe(false);
    expect(result.pages.length).toBeGreaterThan(5);
  });

  it("records a success-shaped Cloudflare challenge the same way, without parsing it as a page", async () => {
    const target = `${ORIGIN}/products/p1`;
    const challenge: Spec = { status: 403, headers: { server: "cloudflare", "cf-mitigated": "challenge" }, body: "<html><head><title>Just a moment...</title></head><body>Checking your browser before accessing</body></html>" };
    const { result, calls } = await crawl(siteRoutes({ [target]: challenge }));
    expect(result.summary.blockedBySite).toEqual([{ url: target, status: 403 }]);
    expect(calls.filter((c) => c.url === target)).toHaveLength(1);
    expect(result.pages.some((p) => p.url === target)).toBe(false);
    expect(result.htmlByUrl.has(target)).toBe(false);
    expect(result.summary.errors).toBe(0);
  });

  it("records a 429 as blocked as well", async () => {
    const target = `${ORIGIN}/pages/about`;
    const { result, calls } = await crawl(siteRoutes({ [target]: { status: 429, body: "slow down" } }));
    expect(result.summary.blockedBySite).toEqual([{ url: target, status: 429 }]);
    expect(calls.filter((c) => c.url === target)).toHaveLength(1);
  });

  it("does not mistake an ordinary 404 for a bot challenge", async () => {
    const target = `${ORIGIN}/pages/about`;
    const { result } = await crawl(siteRoutes({ [target]: { status: 404, body: "<html><body><h1>Not found</h1></body></html>" } }));
    expect(result.summary.blockedBySite).toEqual([]);
    expect(result.pages.find((p) => p.url === target)?.status).toBe(404);
  });

  it("gives up after three refusals: no more page requests, no link probes, no origin probes, no invented evidence", async () => {
    const routes = siteRoutes();
    for (const key of Object.keys(routes)) {
      if (key === `${ORIGIN}/` || key.endsWith("/robots.txt") || key.startsWith("http://") || key.includes("://www.")) continue;
      routes[key] = { fail: "blocked_by_site", failStatus: 403 };
    }
    const { result, calls } = await crawl(routes);
    expect(result.summary.blockedBySite).toHaveLength(3);
    expect(result.pages.map((p) => p.url)).toEqual([`${ORIGIN}/`]);
    expect(result.summary.pagesPlanned).toBe(4);
    const pageRequests = pageGets(calls).filter((c) => c.url !== `${ORIGIN}/robots.txt`);
    expect(pageRequests).toHaveLength(4); // home plus the three refused pages
    // nothing else touched the site after the refusals
    expect(calls.filter((c) => c.method === "HEAD")).toEqual([]);
    expect(calls.some((c) => c.url.includes("www."))).toBe(false);
    expect(kinds(result)).not.toContain(EK.LINK_CHECK);
    expect(kinds(result)).not.toContain(EK.REDIRECTS);
    const https = payload<HttpsEvidence>(result, EK.HTTPS);
    expect(https.httpRedirectsToHttps).toBeNull();
    expect(https.wwwCanonicalisation).toBe("unknown");
  });
});

describe("crawlSite: the home page is blocked or unreachable", () => {
  it("reports blocked and fabricates nothing when the site refuses the home page with a 403", async () => {
    const { result, calls } = await crawl(siteRoutes({ [`${ORIGIN}/`]: { fail: "blocked_by_site", failStatus: 403 } }));
    expect(result.blocked).toBe(true);
    expect(result.failure?.reason).toBe("blocked_by_site");
    expect(result.pages).toEqual([]);
    expect(result.htmlByUrl.size).toBe(0);
    expect(result.summary.blockedBySite).toEqual([{ url: `${ORIGIN}/`, status: 403 }]);
    expect(result.summary.pagesFetched).toBe(0);
    expect(calls.filter((c) => c.url === `${ORIGIN}/`)).toHaveLength(1);
    expect(kinds(result)).not.toContain(EK.PAGE);
    expect(kinds(result)).not.toContain(EK.HTTPS);
    expect(kinds(result)).not.toContain(EK.SECURITY_HEADERS);
    expect(kinds(result)).not.toContain(EK.LINK_CHECK);
    expect(kinds(result)).not.toContain(EK.REDIRECTS);
    expect(kinds(result)).toContain(EK.ROBOTS);
    expect(kinds(result)[kinds(result).length - 1]).toBe(EK.CRAWL_SUMMARY);
    // nothing but robots.txt, sitemap discovery and the one home request was sent
    expect(calls.map(urlOf)).toEqual([`${ORIGIN}/robots.txt`, `${ORIGIN}/sitemap.xml`, `${ORIGIN}/sitemap_index.xml`, `${ORIGIN}/`]);
  });

  it("treats a success-shaped bot wall on the home page as blocked, and never extracts it", async () => {
    const wall: Spec = { status: 403, headers: { server: "cloudflare" }, body: "<html><title>Attention Required! | Cloudflare</title><body>Sorry, you have been blocked</body></html>" };
    const { result } = await crawl(siteRoutes({ [`${ORIGIN}/`]: wall }));
    expect(result.blocked).toBe(true);
    expect(result.pages).toEqual([]);
    expect(result.htmlByUrl.size).toBe(0);
    expect(result.summary.blockedBySite).toEqual([{ url: `${ORIGIN}/`, status: 403 }]);
    expect(kinds(result)).not.toContain(EK.PAGE);
  });

  it("is not blocked, just failed, when the home page times out or the network fails", async () => {
    for (const reason of ["timeout", "network_error", "dns_error"] as const) {
      const { result } = await crawl(siteRoutes({ [`${ORIGIN}/`]: { fail: reason } }));
      expect(result.blocked).toBe(false);
      expect(result.failure?.reason).toBe(reason);
      expect(result.pages).toEqual([]);
      expect(result.summary.errors).toBe(1);
      expect(kinds(result)).not.toContain(EK.PAGE);
    }
  });

  it("records a certificate failure as evidence only when the error says so", async () => {
    const cert = await crawl(siteRoutes({ [`${ORIGIN}/`]: { fail: "network_error", failMessage: "unable to verify the first certificate" } }));
    const https = payload<HttpsEvidence>(cert.result, EK.HTTPS);
    expect(https.certificateValid).toBe(false);
    expect(https.httpRedirectsToHttps).toBeNull();
    const plain = await crawl(siteRoutes({ [`${ORIGIN}/`]: { fail: "network_error", failMessage: "socket hang up" } }));
    expect(kinds(plain.result)).not.toContain(EK.HTTPS);
  });

  it("survives a fetcher that throws on every call", async () => {
    const { result } = await crawl({ [`${ORIGIN}/`]: { throws: true }, [`${ORIGIN}/robots.txt`]: { throws: true } });
    expect(result.pages).toEqual([]);
    expect(result.failure?.reason).toBe("network_error");
    expect(result.blocked).toBe(false);
  });

  it("rejects an invalid seed without a single request", async () => {
    for (const seed of ["", "   ", "ftp://shop.test", "http://", "not a url at all"]) {
      const { result, calls } = await crawl(siteRoutes(), { seed });
      expect(calls).toEqual([]);
      expect(result.failure?.reason).toBe("invalid_seed");
      expect(result.pages).toEqual([]);
      expect(kinds(result)).toEqual([EK.CRAWL_SUMMARY]);
    }
  });
});

describe("crawlSite: progress", () => {
  it("emits real, monotonic progress that ends complete and has one event per fetched page", async () => {
    const events: CrawlProgress[] = [];
    const { result } = await crawl(siteRoutes(), { onProgress: (p) => events.push({ ...p }) });
    expect(events.length).toBeGreaterThan(result.pages.length);
    expect(events[0].done).toBe(0);
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      expect(e.done).toBeLessThanOrEqual(e.total);
      expect(e.done).toBeGreaterThanOrEqual(0);
      expect(typeof e.label).toBe("string");
      expect(e.label.length).toBeGreaterThan(0);
      if (i > 0) {
        expect(e.done).toBeGreaterThanOrEqual(events[i - 1].done);
        expect(e.done - events[i - 1].done).toBeLessThanOrEqual(1);
      }
    }
    const last = events[events.length - 1];
    expect(last.done).toBe(last.total);
    expect(events.filter((e) => e.label.startsWith("Fetched ")).length).toBe(result.pages.length);
    const labels = events.map((e) => e.label);
    expect(labels).toContain("Read robots.txt");
    expect(labels).toContain("Read sitemaps");
    expect(labels).toContain("Checked internal links");
    expect(labels).toContain("Checked HTTPS and security headers");
    // done never exceeds the number of pages fetched plus the fixed steps
    expect(Math.max(...events.map((e) => e.done))).toBe(last.done);
    expect(last.total).toBe(5 + (result.pages.length - 1));
  });

  it("finishes at done equal to total when the home page is blocked", async () => {
    const events: CrawlProgress[] = [];
    await crawl(siteRoutes({ [`${ORIGIN}/`]: { fail: "blocked_by_site", failStatus: 403 } }), { onProgress: (p) => events.push({ ...p }) });
    const last = events[events.length - 1];
    expect(last.done).toBe(last.total);
    expect(last.label).toMatch(/home page/i);
  });

  it("does not let a throwing progress callback break the crawl", async () => {
    const { result } = await crawl(siteRoutes(), {
      limits: { maxPages: 3 },
      onProgress: () => {
        throw new Error("ui crashed");
      },
    });
    expect(result.pages).toHaveLength(3);
  });
});

describe("crawlSite: determinism and evidence shape", () => {
  const snapshot = (r: CrawlResult) => JSON.stringify({ drafts: r.drafts, pages: r.pages, summary: r.summary, blocked: r.blocked, failure: r.failure ?? null, html: [...r.htmlByUrl.entries()] });

  it("produces identical results and identical requests on repeated runs", async () => {
    const a = await crawl(siteRoutes());
    const b = await crawl(siteRoutes());
    expect(snapshot(a.result)).toBe(snapshot(b.result));
    expect(a.calls.map((c) => `${c.method} ${c.url}`)).toEqual(b.calls.map((c) => `${c.method} ${c.url}`));
  });

  it("uses only the injected clock", async () => {
    const { result } = await crawl(siteRoutes(), { limits: { maxPages: 3 }, now: "2031-07-04T09:30:00.000Z" });
    expect(result.summary.startedAt).toBe("2031-07-04T09:30:00.000Z");
    expect(result.summary.finishedAt).toBe("2031-07-04T09:30:00.000Z");
    for (const d of result.drafts) expect(d.provenance.collectedAt).toBe("2031-07-04T09:30:00.000Z");
    for (const p of result.pages) expect(p.fetchedAt).toBe("2031-07-04T09:30:00.000Z");
  });

  it("accepts a clock function", async () => {
    let tick = 0;
    const f = fake(siteRoutes());
    const result = await crawlSite({ fetcher: f.fetcher, seed: ORIGIN, now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)), limits: { maxPages: 2 } });
    expect(Date.parse(result.summary.finishedAt)).toBeGreaterThanOrEqual(Date.parse(result.summary.startedAt));
  });

  it("emits one draft per evidence item with live provenance and the given site key", async () => {
    const { result } = await crawl(siteRoutes(), { limits: { maxPages: 4 }, siteKey: "competitor-a" });
    const k = kinds(result);
    expect(k.filter((x) => x === EK.PAGE)).toHaveLength(4);
    for (const kind of [EK.ROBOTS, EK.SITEMAPS, EK.LINK_CHECK, EK.REDIRECTS, EK.HTTPS, EK.SECURITY_HEADERS, EK.CRAWL_SUMMARY]) expect(k.filter((x) => x === kind)).toHaveLength(1);
    expect(k[k.length - 1]).toBe(EK.CRAWL_SUMMARY);
    for (const d of result.drafts) {
      expect(d.siteKey).toBe("competitor-a");
      expect(d.provenance.mode).toBe("live");
      expect(d.provenance.provider).toBe("kija-crawler");
      expect(d.provenance.method && d.provenance.method.length).toBeGreaterThan(0);
    }
    for (const d of result.drafts.filter((x) => x.kind === EK.PAGE)) {
      expect(d.url).toBeTruthy();
      expect(d.provenance.sourceUrl).toBe(d.url);
    }
  });

  it("defaults the site key to subject and keeps the page HTML for the crawl", async () => {
    const { result } = await crawl(siteRoutes(), { limits: { maxPages: 2 } });
    expect(result.drafts.every((d) => d.siteKey === "subject")).toBe(true);
    expect([...result.htmlByUrl.keys()].sort()).toEqual(result.pages.map((p) => p.url).sort());
    expect(result.htmlByUrl.get(`${ORIGIN}/`)).toContain("Welcome to the test shop");
  });

  it("fills the summary from what actually happened", async () => {
    const { result } = await crawl(siteRoutes(), { limits: { maxPages: 4 } });
    const s = payload<CrawlSummary>(result, EK.CRAWL_SUMMARY);
    expect(s).toEqual(result.summary);
    expect(s.seed).toBe(ORIGIN);
    expect(s.pagesFetched).toBe(4);
    expect(s.skippedByRobots).toBe(0);
    expect(s.blockedBySite).toEqual([]);
    expect(s.errors).toBe(0);
  });
});

describe("crawlSite: site-level evidence", () => {
  it("measures HTTPS: http redirects to https, HSTS, www variant, valid certificate", async () => {
    const { result } = await crawl(siteRoutes(), { limits: { maxPages: 2 } });
    expect(payload<HttpsEvidence>(result, EK.HTTPS)).toEqual({ httpRedirectsToHttps: true, hstsHeader: true, certificateValid: true, mixedContentPages: [], wwwCanonicalisation: "consistent" });
  });

  it("reports what it saw when http does not redirect, there is no HSTS and www is a separate site", async () => {
    const routes = siteRoutes({
      [`http://${HOST}/`]: { body: "<html>plain http</html>" },
      [`${ORIGIN}/`]: { body: page({ title: "Test Shop", h1: "Welcome", links: ["/pages/about"] }) },
      [`https://www.${HOST}/`]: { body: "<html><head><title>www</title></head><body>a different site</body></html>" },
    });
    const { result } = await crawl(routes, { limits: { maxPages: 2 } });
    const https = payload<HttpsEvidence>(result, EK.HTTPS);
    expect(https.httpRedirectsToHttps).toBe(false);
    expect(https.hstsHeader).toBe(false);
    expect(https.wwwCanonicalisation).toBe("split");
  });

  it("calls www consistent when the www page declares the bare host as canonical", async () => {
    const routes = siteRoutes({ [`https://www.${HOST}/`]: { body: `<html><head><link rel="canonical" href="${ORIGIN}/"></head><body>same site</body></html>` } });
    const { result } = await crawl(routes, { limits: { maxPages: 2 } });
    expect(payload<HttpsEvidence>(result, EK.HTTPS).wwwCanonicalisation).toBe("consistent");
  });

  it("leaves unknowns as unknown when the probes fail", async () => {
    const routes = siteRoutes({ [`http://${HOST}/`]: { fail: "network_error" }, [`https://www.${HOST}/`]: { fail: "dns_error" } });
    const { result } = await crawl(routes, { limits: { maxPages: 2 } });
    const https = payload<HttpsEvidence>(result, EK.HTTPS);
    expect(https.httpRedirectsToHttps).toBeNull();
    expect(https.wwwCanonicalisation).toBe("unknown");
  });

  it("sends the origin probes as a HEAD for http and a small GET for the www variant", async () => {
    const { calls } = await crawl(siteRoutes(), { limits: { maxPages: 2 } });
    const http = calls.find((c) => c.url === `http://${HOST}/`);
    const www = calls.find((c) => c.url === `https://www.${HOST}/`);
    expect(http?.method).toBe("HEAD");
    expect(www?.method).toBe("GET");
    expect(www?.policy?.maxBytes).toBe(200_000);
  });

  it("finds mixed content on pages that load http resources, and only on those", async () => {
    const mixed = productHtml(1, `<link rel="stylesheet" href="http://old.cdn.test/a.css">`).replace("</main>", `<img src="http://old.cdn.test/p.jpg" alt="x"></main>`);
    const { result } = await crawl(siteRoutes({ [`${ORIGIN}/products/p1`]: { body: mixed } }), { limits: { maxPages: 3 } });
    const https = payload<HttpsEvidence>(result, EK.HTTPS);
    expect(https.mixedContentPages).toEqual([`${ORIGIN}/products/p1`]);
  });

  it("reads security headers from the home page response and reports absence as false", async () => {
    const routes = siteRoutes({
      [`${ORIGIN}/`]: { body: page({ title: "Test Shop", h1: "Welcome", links: ["/pages/about"] }), headers: { "content-security-policy": "default-src 'self'", "x-content-type-options": "nosniff", "x-frame-options": "", "referrer-policy": "strict-origin" } },
    });
    const { result } = await crawl(routes, { limits: { maxPages: 2 } });
    const sec = payload<SecurityHeadersEvidence>(result, EK.SECURITY_HEADERS);
    expect(sec.url).toBe(`${ORIGIN}/`);
    expect(sec.headers).toEqual({
      "content-security-policy": true,
      "x-content-type-options": true,
      "x-frame-options": false,
      "referrer-policy": true,
      "permissions-policy": false,
      "strict-transport-security": false,
    });
  });

  it("marks later pages with identical copy as duplicates of the first", async () => {
    const same = page({ title: "Same", h1: "Same", topic: "identical text" });
    const routes = siteRoutes({
      [`${ORIGIN}/pages/about`]: { body: same },
      [`${ORIGIN}/pages/contact`]: { body: same },
    });
    const { result } = await crawl(routes, { limits: { maxPages: 6 } });
    const about = result.pages.find((p) => p.url === `${ORIGIN}/pages/about`);
    const contact = result.pages.find((p) => p.url === `${ORIGIN}/pages/contact`);
    expect(about && contact).toBeTruthy();
    const [first, second] = result.pages.indexOf(about!) < result.pages.indexOf(contact!) ? [about!, contact!] : [contact!, about!];
    expect(first.duplicateOf).toBeUndefined();
    expect(second.duplicateOf).toBe(first.url);
    expect(result.pages.filter((p) => p.duplicateOf).length).toBe(1);
  });

  it("verifies the sitemap against pages it fetched", async () => {
    const noindexProduct = productHtml(1, `<meta name="robots" content="noindex">`);
    const routes = siteRoutes({
      [`${ORIGIN}/robots.txt`]: { body: `User-agent: *\nAllow: /\nSitemap: ${ORIGIN}/sitemap.xml\n`, headers: { "content-type": "text/plain" } },
      [`${ORIGIN}/sitemap.xml`]: { body: `<urlset><url><loc>${ORIGIN}/products/p1</loc></url><url><loc>${ORIGIN}/products/p2</loc></url><url><loc>${ORIGIN}/pages/about</loc></url><url><loc>${ORIGIN}/products/p5</loc></url></urlset>` },
      [`${ORIGIN}/products/p1`]: { body: noindexProduct },
    });
    const { result } = await crawl(routes, { limits: { maxPages: 6 } });
    const sm = payload<SitemapEvidence>(result, EK.SITEMAPS);
    expect(sm.totalUrls).toBe(4);
    expect(sm.discovered).toEqual([{ url: `${ORIGIN}/sitemap.xml`, source: "robots" }]);
    const fetchedListed = result.pages.filter((p) => [`${ORIGIN}/products/p1`, `${ORIGIN}/products/p2`, `${ORIGIN}/pages/about`, `${ORIGIN}/products/p5`].includes(p.url));
    expect(sm.verifiedSampleSize).toBe(fetchedListed.length);
    expect(sm.verifiedSampleSize).toBeGreaterThanOrEqual(2);
    expect(sm.listsNoindexOrRedirecting).toBe(1);
  });

  it("skips sitemaps entirely, without a request, when robots.txt disallows us", async () => {
    const { calls } = await crawl(siteRoutes({ [`${ORIGIN}/robots.txt`]: { body: "User-agent: *\nDisallow: /\nSitemap: https://shop.test/sitemap.xml\n", headers: { "content-type": "text/plain" } } }));
    expect(calls.some((c) => c.url.includes("sitemap"))).toBe(false);
  });

  it("checks internal links, finds a broken one and records a redirect chain", async () => {
    const home = page({ title: "Test Shop", h1: "Welcome", links: ["/pages/about", "/pages/old-page", "/pages/moved", "/pages/ok-link"] });
    const routes = siteRoutes(
      {
        [`${ORIGIN}/pages/old-page`]: { status: 404, body: "gone" },
        [`${ORIGIN}/pages/moved`]: { finalUrl: `${ORIGIN}/pages/new-home`, redirects: [{ url: `${ORIGIN}/pages/moved`, status: 302 }], body: "moved" },
        [`${ORIGIN}/pages/ok-link`]: { body: "fine" },
      },
      home,
    );
    const { result, calls } = await crawl(routes, { limits: { maxPages: 2 } });
    const lc = payload<LinkCheckEvidence>(result, EK.LINK_CHECK);
    expect(lc.broken).toEqual([{ from: `${ORIGIN}/`, href: `${ORIGIN}/pages/old-page`, status: 404 }]);
    expect(lc.checked).toBeGreaterThanOrEqual(3);
    const rd = payload<RedirectEvidence>(result, EK.REDIRECTS);
    expect(rd.chains.map((c) => c.from)).toContain(`${ORIGIN}/pages/moved`);
    expect(rd.tempRedirectsInternal).toBe(1);
    // the pages crawled are not probed again by the link check
    expect(calls.filter((c) => c.method === "HEAD" && (c.url === `${ORIGIN}/` || c.url === `${ORIGIN}/pages/about`))).toEqual([]);
  });

  it("records robots-disallowed links as skipped in the link check without requesting them", async () => {
    const home = page({ title: "Test Shop", h1: "Welcome", links: ["/pages/about", "/hidden/one", "/hidden/two", "/pages/visible"] });
    const routes = siteRoutes({ [`${ORIGIN}/robots.txt`]: { body: "User-agent: *\nDisallow: /hidden\n", headers: { "content-type": "text/plain" } }, [`${ORIGIN}/pages/visible`]: { body: "ok" } }, home);
    const { result, calls } = await crawl(routes, { limits: { maxPages: 2 } });
    expect(calls.some((c) => c.url.includes("/hidden/"))).toBe(false);
    expect(payload<LinkCheckEvidence>(result, EK.LINK_CHECK).skippedAsUnsafeOrExternalLimit).toBeGreaterThanOrEqual(2);
  });
});

describe("looksLikeBotChallenge", () => {
  const cases: Array<[number, Record<string, string>, string, boolean]> = [
    [429, {}, "", true],
    [403, { "cf-mitigated": "challenge" }, "", true],
    [403, { server: "cloudflare" }, "", true],
    [403, { server: "AkamaiGHost" }, "", true],
    [403, {}, "<title>Attention Required! | Cloudflare</title>", true],
    [403, {}, "Please verify you are a human to continue", true],
    [403, {}, "Access Denied", true],
    [503, {}, "<title>Just a moment...</title>", true],
    [403, { server: "nginx" }, "Forbidden", false],
    [403, {}, "You do not have permission to view this directory", false],
    [503, {}, "We are down for maintenance, back soon", false],
    [404, { server: "cloudflare" }, "Not found", false],
    [200, { server: "cloudflare" }, "Just a moment", false],
    [500, {}, "captcha", false],
  ];
  it.each(cases)("status %i %j %s -> %s", (status, headers, body, expected) => {
    expect(looksLikeBotChallenge(status, headers, body)).toBe(expected);
  });
});

/* -------------------------------- link checking -------------------------------- */

describe("checkLinks", () => {
  const FROM = `${ORIGIN}/`;
  const link = (path: string, from = FROM) => ({ from, href: path.startsWith("http") ? path : `${ORIGIN}${path}` });

  it("reports a link as broken only after a GET confirms the HEAD 404", async () => {
    const { fetcher, calls } = fake({ [`${ORIGIN}/gone`]: { status: 404 } });
    const r = await checkLinks({ fetcher, links: [link("/gone")], siteHost: HOST });
    expect(r.linkCheck.broken).toEqual([{ from: FROM, href: `${ORIGIN}/gone`, status: 404 }]);
    expect(r.linkCheck.checked).toBe(1);
    expect(calls.map((c) => c.method)).toEqual(["HEAD", "GET"]);
  });

  it("does not report a link when HEAD says 404 but GET works", async () => {
    const { fetcher } = fake({ [`HEAD ${ORIGIN}/quirky`]: { status: 404 }, [`GET ${ORIGIN}/quirky`]: { status: 200 } });
    const r = await checkLinks({ fetcher, links: [link("/quirky")], siteHost: HOST });
    expect(r.linkCheck.broken).toEqual([]);
    expect(r.linkCheck.checked).toBe(1);
  });

  it("falls back to a small GET when HEAD is refused with 405 or 501", async () => {
    const { fetcher, calls } = fake({
      [`HEAD ${ORIGIN}/no-head`]: { status: 405 },
      [`GET ${ORIGIN}/no-head`]: { status: 200 },
      [`HEAD ${ORIGIN}/no-impl`]: { status: 501 },
      [`GET ${ORIGIN}/no-impl`]: { status: 200 },
    });
    const r = await checkLinks({ fetcher, links: [link("/no-head"), link("/no-impl")], siteHost: HOST });
    expect(r.linkCheck.broken).toEqual([]);
    expect(r.linkCheck.checked).toBe(2);
    const gets = calls.filter((c) => c.method === "GET");
    expect(gets).toHaveLength(2);
    for (const g of gets) expect(g.policy?.maxBytes).toBe(64_000);
  });

  it("reports 405 on both HEAD and GET as broken with the final status", async () => {
    const { fetcher } = fake({ [`${ORIGIN}/never`]: { status: 405 } });
    const r = await checkLinks({ fetcher, links: [link("/never")], siteHost: HOST });
    expect(r.linkCheck.broken).toEqual([{ from: FROM, href: `${ORIGIN}/never`, status: 405 }]);
  });

  it("reports a server error from HEAD without a second request", async () => {
    const { fetcher, calls } = fake({ [`${ORIGIN}/boom`]: { status: 500 } });
    const r = await checkLinks({ fetcher, links: [link("/boom")], siteHost: HOST });
    expect(r.linkCheck.broken).toEqual([{ from: FROM, href: `${ORIGIN}/boom`, status: 500 }]);
    expect(calls).toHaveLength(1);
  });

  it("records redirect chains, the longest chain first, and counts temporary internal redirects", async () => {
    const { fetcher } = fake({
      [`${ORIGIN}/a`]: { finalUrl: `${ORIGIN}/a2`, redirects: [{ url: `${ORIGIN}/a`, status: 301 }] },
      [`${ORIGIN}/b`]: {
        finalUrl: `${ORIGIN}/b3`,
        redirects: [
          { url: `${ORIGIN}/b`, status: 302 },
          { url: `${ORIGIN}/b2`, status: 301 },
          { url: `${ORIGIN}/b2b`, status: 307 },
        ],
      },
      [`${ORIGIN}/c`]: { finalUrl: "https://elsewhere.example/c", redirects: [{ url: `${ORIGIN}/c`, status: 302 }] },
    });
    const r = await checkLinks({ fetcher, links: [link("/a"), link("/b"), link("/c")], siteHost: HOST });
    expect(r.redirects.longest).toBe(3);
    expect(r.redirects.chains.map((c) => c.from)).toEqual([`${ORIGIN}/b`, `${ORIGIN}/a`, `${ORIGIN}/c`]);
    expect(r.redirects.chains[0]).toEqual({
      from: `${ORIGIN}/b`,
      hops: [
        { url: `${ORIGIN}/b`, status: 302 },
        { url: `${ORIGIN}/b2`, status: 301 },
        { url: `${ORIGIN}/b2b`, status: 307 },
      ],
      final: `${ORIGIN}/b3`,
      loop: false,
    });
    // /b has a 302 and a 307 inside the site; /c leaves the site so its 302 is not an internal temp redirect
    expect(r.redirects.tempRedirectsInternal).toBe(2);
    expect(r.linkCheck.broken).toEqual([]);
  });

  it("detects a redirect loop reported as too_many_redirects", async () => {
    const hops = [
      { url: `${ORIGIN}/x`, status: 301 },
      { url: `${ORIGIN}/y`, status: 301 },
      { url: `${ORIGIN}/x`, status: 301 },
      { url: `${ORIGIN}/y`, status: 301 },
    ];
    const { fetcher } = fake({ [`${ORIGIN}/x`]: { fail: "too_many_redirects", redirects: hops } });
    const r = await checkLinks({ fetcher, links: [link("/x")], siteHost: HOST });
    expect(r.redirects.chains).toHaveLength(1);
    expect(r.redirects.chains[0].loop).toBe(true);
    expect(r.linkCheck.broken).toEqual([{ from: FROM, href: `${ORIGIN}/x`, status: null, error: "too_many_redirects" }]);
  });

  it("flags a loop even when the fetcher finally returned a page", async () => {
    const { fetcher } = fake({
      [`${ORIGIN}/l`]: {
        finalUrl: `${ORIGIN}/m`,
        redirects: [
          { url: `${ORIGIN}/l`, status: 302 },
          { url: `${ORIGIN}/m`, status: 302 },
          { url: `${ORIGIN}/l`, status: 302 },
        ],
      },
    });
    const r = await checkLinks({ fetcher, links: [link("/l")], siteHost: HOST });
    expect(r.redirects.chains[0].loop).toBe(true);
    expect(r.linkCheck.broken[0]).toMatchObject({ href: `${ORIGIN}/l`, error: "redirect loop" });
  });

  it("skips what the site refused and never retries it", async () => {
    const { fetcher, calls } = fake({
      [`${ORIGIN}/blocked`]: { fail: "blocked_by_site", failStatus: 403 },
      [`${ORIGIN}/robots-no`]: { fail: "blocked_by_robots" },
      [`${ORIGIN}/policy-no`]: { fail: "blocked_by_policy" },
      [`${ORIGIN}/fine`]: { status: 200 },
    });
    const r = await checkLinks({ fetcher, links: [link("/blocked"), link("/robots-no"), link("/policy-no"), link("/fine")], siteHost: HOST });
    expect(r.linkCheck.broken).toEqual([]);
    expect(r.linkCheck.checked).toBe(1);
    expect(r.linkCheck.skippedAsUnsafeOrExternalLimit).toBe(3);
    expect(calls.filter((c) => c.url === `${ORIGIN}/blocked`)).toHaveLength(1);
    expect(calls.filter((c) => c.method === "GET")).toEqual([]);
  });

  it("reports timeouts and network errors as broken with the reason, and a throwing fetcher the same way", async () => {
    const { fetcher } = fake({ [`${ORIGIN}/slow`]: { fail: "timeout" }, [`${ORIGIN}/dead`]: { fail: "network_error" }, [`${ORIGIN}/dns`]: { fail: "dns_error" }, [`${ORIGIN}/throws`]: { throws: true } });
    const r = await checkLinks({ fetcher, links: [link("/slow"), link("/dead"), link("/dns"), link("/throws")], siteHost: HOST });
    expect(r.linkCheck.broken.map((b) => [b.href.replace(ORIGIN, ""), b.status, b.error])).toEqual([
      ["/slow", null, "timeout"],
      ["/dead", null, "network_error"],
      ["/dns", null, "dns_error"],
      ["/throws", null, "network_error"],
    ]);
  });

  it("treats a non-HTML answer as a working link, unless the status was an error", async () => {
    const { fetcher } = fake({
      [`${ORIGIN}/file.pdf`]: { fail: "bad_content_type", failStatus: 200 },
      [`${ORIGIN}/big`]: { fail: "too_large", failStatus: 200 },
      [`${ORIGIN}/bad.pdf`]: { fail: "bad_content_type", failStatus: 404 },
    });
    const r = await checkLinks({ fetcher, links: [link("/file.pdf"), link("/big"), link("/bad.pdf")], siteHost: HOST });
    expect(r.linkCheck.broken.map((b) => b.href)).toEqual([`${ORIGIN}/bad.pdf`]);
    expect(r.linkCheck.checked).toBe(3);
  });

  it("only checks internal links, counting external ones as skipped once and ignoring mailto, tel and javascript", async () => {
    const { fetcher, calls } = fake({}, OK);
    const r = await checkLinks({
      fetcher,
      siteHost: HOST,
      links: [
        link("https://external.example/a"),
        link("https://external.example/a"),
        link("https://other.example/b"),
        { from: FROM, href: "mailto:a@b.test" },
        { from: FROM, href: "tel:+15550100" },
        { from: FROM, href: "javascript:void(0)" },
        { from: FROM, href: "#top" },
      ],
    });
    expect(calls.filter((c) => !c.url.startsWith(ORIGIN))).toEqual([]);
    expect(r.linkCheck.skippedAsUnsafeOrExternalLimit).toBe(2);
    expect(r.linkCheck.checked).toBe(1); // "#top" resolves to the page itself
  });

  it("treats www and the bare host as the same site and resolves relative links against their page", async () => {
    const { fetcher, calls } = fake({}, OK);
    await checkLinks({
      fetcher,
      siteHost: HOST,
      links: [
        { from: `${ORIGIN}/blogs/news/post`, href: "../../pages/about" },
        { from: FROM, href: `https://www.${HOST}/pages/contact` },
      ],
    });
    expect(calls.map((c) => c.url).sort()).toEqual([`${ORIGIN}/pages/about`, `https://www.${HOST}/pages/contact`]);
    const apex = await checkLinks({ fetcher: fake({}, OK).fetcher, siteHost: `www.${HOST}`, links: [link("/pages/about")] });
    expect(apex.linkCheck.checked).toBe(1);
  });

  it("never requests links that could change state or open cart, checkout and account areas", async () => {
    const { fetcher, calls } = fake({}, OK);
    const paths = ["/cart/add?id=1", "/cart/change?line=1&quantity=0", "/account/logout", "/signout", "/newsletter/unsubscribe?id=9", "/wp-admin/post.php", "/items/1/delete", "/page?action=delete", "/products/p?add-to-cart=2", "/checkout/step1", "/wishlist/add?p=1", "/page?remove=3", "/cart", "/checkout", "/checkouts/abc", "/account", "/account/orders", "/login", "/my-account"];
    const r = await checkLinks({ fetcher, siteHost: HOST, links: paths.map((p) => link(p)) });
    expect(calls).toEqual([]);
    expect(r.linkCheck.checked).toBe(0);
    expect(r.linkCheck.skippedAsUnsafeOrExternalLimit).toBe(paths.length);
  });

  it("de-duplicates links that differ only by fragment, trailing slash or tracking parameters", async () => {
    const { fetcher, calls } = fake({}, OK);
    await checkLinks({ fetcher, siteHost: HOST, links: [link("/about"), link("/about/"), link("/about#team"), link("/about?utm_source=x"), link("/about", `${ORIGIN}/other`)] });
    expect(calls.filter((c) => c.method === "HEAD")).toHaveLength(1);
  });

  it("honours the limit and counts what it left unchecked", async () => {
    const { fetcher, calls } = fake({}, OK);
    const links = Array.from({ length: 10 }, (_, i) => link(`/p/${i}`));
    const r = await checkLinks({ fetcher, siteHost: HOST, links, limit: 4 });
    expect(calls).toHaveLength(4);
    expect(r.linkCheck.checked).toBe(4);
    expect(r.linkCheck.skippedAsUnsafeOrExternalLimit).toBe(6);
    expect(calls.map((c) => c.url).sort()).toEqual(links.slice(0, 4).map((l) => l.href).sort());
  });

  it("defaults to a limit of 40", async () => {
    const { fetcher, calls } = fake({}, OK);
    const r = await checkLinks({ fetcher, siteHost: HOST, links: Array.from({ length: 55 }, (_, i) => link(`/p/${i}`)) });
    expect(calls).toHaveLength(40);
    expect(r.linkCheck.skippedAsUnsafeOrExternalLimit).toBe(15);
  });

  it("never runs more than the allowed number of requests at once, and does use the concurrency", async () => {
    const links = Array.from({ length: 12 }, (_, i) => link(`/p/${i}`));
    const three = fake({}, OK);
    await checkLinks({ fetcher: three.fetcher, siteHost: HOST, links });
    expect(three.maxInFlight()).toBe(3);
    const one = fake({}, OK);
    await checkLinks({ fetcher: one.fetcher, siteHost: HOST, links, concurrency: 1 });
    expect(one.maxInFlight()).toBe(1);
    const five = fake({}, OK);
    await checkLinks({ fetcher: five.fetcher, siteHost: HOST, links, concurrency: 5 });
    expect(five.maxInFlight()).toBe(5);
  });

  it("returns broken links in the order they were given, whatever order the checks finish in", async () => {
    const routes: Record<string, Resolver> = {};
    for (let i = 0; i < 9; i++) routes[`${ORIGIN}/p/${i}`] = { status: 404 };
    const { fetcher } = fake(routes);
    const r = await checkLinks({ fetcher, siteHost: HOST, links: Array.from({ length: 9 }, (_, i) => link(`/p/${i}`)) });
    expect(r.linkCheck.broken.map((b) => b.href)).toEqual(Array.from({ length: 9 }, (_, i) => `${ORIGIN}/p/${i}`));
  });

  it("handles no links at all", async () => {
    const { fetcher, calls } = fake({}, OK);
    const r = await checkLinks({ fetcher, siteHost: HOST, links: [] });
    expect(calls).toEqual([]);
    expect(r.linkCheck).toEqual({ checked: 0, broken: [], skippedAsUnsafeOrExternalLimit: 0, method: "HEAD+GET fallback, internal links, capped sample" });
    expect(r.redirects).toEqual({ chains: [], longest: 0, tempRedirectsInternal: 0 });
  });
});
