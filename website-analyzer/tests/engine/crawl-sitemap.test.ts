import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { FetchFailure, FetchFailureReason, FetchPolicy, FetchSuccess, RedirectHop, SafeFetcher, SafeFetchResult } from "@/engine/net/types";
import { analyseRobots, parseRobots, parseSitemapXml, productToken, readRobots, readSitemaps, resolveNow } from "@/engine/crawl/sitemap";

/* --------------------------- in-memory fake fetcher --------------------------- */

type Spec = {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
  fail?: FetchFailureReason;
  redirects?: RedirectHop[];
  truncated?: boolean;
};
type Call = { url: string; method: string; policy: Partial<FetchPolicy> | undefined };

function fakeFetcher(routes: Record<string, Spec | ((url: string) => Spec)>): { fetcher: SafeFetcher; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher: SafeFetcher = {
    async fetch(url, policy): Promise<SafeFetchResult> {
      calls.push({ url, method: policy?.method ?? "GET", policy });
      const entry = routes[url];
      const spec: Spec = typeof entry === "function" ? entry(url) : (entry ?? { status: 404, body: "not found" });
      if (spec.fail) {
        const failure: FetchFailure = { ok: false, reason: spec.fail, message: spec.fail, url, redirects: spec.redirects ?? [] };
        if (spec.status !== undefined) failure.status = spec.status;
        return failure;
      }
      const body = spec.body ?? "";
      const ok: FetchSuccess = {
        ok: true,
        url,
        finalUrl: url,
        status: spec.status ?? 200,
        headers: { "content-type": "application/xml", ...(spec.headers ?? {}) },
        body,
        bytes: body.length,
        truncated: spec.truncated ?? false,
        redirects: spec.redirects ?? [],
        ttfbMs: 5,
        totalMs: 10,
        remoteIp: "93.184.216.34",
      };
      return ok;
    },
  };
  return { fetcher, calls };
}

const ORIGIN = "https://shop.test";
const NOW = "2026-03-01T00:00:00.000Z";

function urlset(locs: Array<string | { loc: string; lastmod?: string }>): string {
  const items = locs
    .map((l) => (typeof l === "string" ? { loc: l } : l))
    .map((l) => `<url><loc>${l.loc}</loc>${l.lastmod ? `<lastmod>${l.lastmod}</lastmod>` : ""}</url>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${items}</urlset>`;
}

function sitemapIndex(locs: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${locs.map((l) => `<sitemap><loc>${l}</loc></sitemap>`).join("")}</sitemapindex>`;
}

/** A gzip file as the fetcher delivers binary bodies: one latin1 character per byte. */
function gz(xml: string): string {
  return gzipSync(Buffer.from(xml, "utf8")).toString("latin1");
}

/* ---------------------------------- robots ---------------------------------- */

describe("parseRobots", () => {
  it("groups agents, ignores comments, keeps http(s) sitemaps only, and reads crawl-delay", () => {
    const body = [
      "# comment",
      "User-agent: GPTBot",
      "User-agent: CCBot",
      "Disallow: /",
      "",
      "User-agent: *   # everyone",
      "Disallow: /cart",
      "Allow: /cart/help",
      "Crawl-delay: 2.5",
      "Sitemap: https://shop.test/sitemap.xml",
      "Sitemap: ftp://shop.test/nope.xml",
      "Sitemap: https://shop.test/sitemap.xml",
      "Sitemap: /relative.xml",
    ].join("\r\n");
    const r = parseRobots(body);
    expect(r.groups).toHaveLength(2);
    expect(r.groups[0].agents).toEqual(["gptbot", "ccbot"]);
    expect(r.groups[1].crawlDelay).toBe(2.5);
    expect(r.groups[1].rules).toEqual([
      { allow: false, path: "/cart" },
      { allow: true, path: "/cart/help" },
    ]);
    expect(r.sitemaps).toEqual(["https://shop.test/sitemap.xml"]);
  });

  it("ignores rules that appear before any user-agent line and garbage lines", () => {
    const r = parseRobots("Disallow: /secret\nnot a directive\nUser-agent: *\nDisallow: /a");
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0].rules).toEqual([{ allow: false, path: "/a" }]);
  });
});

describe("analyseRobots", () => {
  const UA = "KijaSignalTestBot/1.0 (+https://analyze.kijacreative.com/bot)";
  const read = (body: string, status = 200) => analyseRobots("https://shop.test/robots.txt", status, body, UA);

  it("extracts the product token from the full user agent", () => {
    expect(productToken(UA)).toBe("KijaSignalTestBot");
    expect(productToken("  Mozilla/5.0 x")).toBe("Mozilla");
  });

  it("uses the longest matching rule and lets Allow win a tie", () => {
    const { allows } = read("User-agent: *\nDisallow: /collections\nAllow: /collections/shirts\nDisallow: /tie\nAllow: /tie");
    expect(allows("/collections/hats")).toBe(false);
    expect(allows("/collections/shirts")).toBe(true);
    expect(allows("/collections/shirts/x")).toBe(true);
    expect(allows("/tie")).toBe(true);
    expect(allows("/about")).toBe(true);
  });

  it("supports * and $ wildcards", () => {
    const { allows } = read("User-agent: *\nDisallow: /*.pdf$\nDisallow: /private*/draft\nDisallow: /*?sort=");
    expect(allows("/files/menu.pdf")).toBe(false);
    expect(allows("/files/menu.pdf?x=1")).toBe(true);
    expect(allows("/files/menu.pdfs")).toBe(true);
    expect(allows("/private-area/draft")).toBe(false);
    expect(allows("/private/x/draft")).toBe(false);
    expect(allows("/private/final")).toBe(true);
    expect(allows("/collections/all?sort=price")).toBe(false);
    expect(allows("/collections/all")).toBe(true);
  });

  it("treats an empty Disallow as allow-all", () => {
    const { evidence, allows } = read("User-agent: *\nDisallow:");
    expect(allows("/anything")).toBe(true);
    expect(evidence.blocksOurBot).toBe(false);
    expect(evidence.disallowedAllForStar).toBe(false);
  });

  it("detects a full block of our bot and of all crawlers", () => {
    const named = read("User-agent: KijaSignalTestBot\nDisallow: /\n\nUser-agent: *\nDisallow:");
    expect(named.evidence.blocksOurBot).toBe(true);
    expect(named.evidence.disallowedAllForStar).toBe(false);
    expect(named.allows("/")).toBe(false);
    expect(named.allows("/products/x")).toBe(false);

    const star = read("User-agent: *\nDisallow: /");
    expect(star.evidence.blocksOurBot).toBe(true);
    expect(star.evidence.disallowedAllForStar).toBe(true);
    expect(star.evidence.allowsAllCrawlersOnHome).toBe(false);
  });

  it("lets a named group for our bot override the wildcard group", () => {
    const r = read("User-agent: *\nDisallow: /\n\nUser-agent: KijaSignalTestBot\nAllow: /");
    expect(r.evidence.blocksOurBot).toBe(false);
    expect(r.evidence.disallowedAllForStar).toBe(true);
    expect(r.allows("/products/x")).toBe(true);
  });

  it("reports AI crawler rules from what the file says and nothing more", () => {
    const r = read("User-agent: GPTBot\nDisallow: /\n\nUser-agent: ClaudeBot\nDisallow: /private\n");
    const byAgent = Object.fromEntries(r.evidence.aiCrawlerRules.map((x) => [x.agent, x.blocked]));
    expect(byAgent).toEqual({ GPTBot: true, "Google-Extended": false, PerplexityBot: false, ClaudeBot: false, CCBot: false });
  });

  it("reports crawl-delay and sitemap URLs when present, and omits them when absent", () => {
    const withDelay = read("User-agent: *\nCrawl-delay: 5\nSitemap: https://shop.test/s.xml");
    expect(withDelay.evidence.crawlDelaySeconds).toBe(5);
    expect(withDelay.evidence.sitemapUrls).toEqual(["https://shop.test/s.xml"]);
    expect(withDelay.evidence.present).toBe(true);
    expect(withDelay.evidence.rawBytes).toBeGreaterThan(0);
    const without = read("User-agent: *\nDisallow: /x");
    expect(without.evidence.crawlDelaySeconds).toBeUndefined();
  });

  it("treats a missing file as absent and allows everything", () => {
    const r = analyseRobots("https://shop.test/robots.txt", 404, "Not found", UA);
    expect(r.evidence.present).toBe(false);
    expect(r.evidence.status).toBe(404);
    expect(r.evidence.rawBytes).toBe(0);
    expect(r.evidence.sitemapUrls).toEqual([]);
    expect(r.evidence.blocksOurBot).toBe(false);
    expect(r.allows("/anything")).toBe(true);
    const none = analyseRobots("https://shop.test/robots.txt", null, null, UA);
    expect(none.evidence.status).toBeNull();
    expect(none.evidence.present).toBe(false);
  });

  it("does not mistake an HTML error page served at /robots.txt for a robots file", () => {
    const r = read("<!DOCTYPE html><html><body>Disallow: /</body></html>");
    expect(r.evidence.present).toBe(false);
    expect(r.allows("/")).toBe(true);
  });

  it("cannot be stalled by a hostile wildcard pattern", () => {
    const hostile = `User-agent: *\nDisallow: /${"*a".repeat(60)}b\n`;
    const r = read(hostile);
    const t0 = Date.now();
    expect(r.allows(`/${"a".repeat(1000)}`)).toBe(true);
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

describe("readRobots", () => {
  const UA = "KijaSignalTestBot/1.0";

  it("fetches /robots.txt once with a GET that does not itself apply robots rules", async () => {
    const { fetcher, calls } = fakeFetcher({ [`${ORIGIN}/robots.txt`]: { body: "User-agent: *\nDisallow: /cart\nSitemap: https://shop.test/sitemap.xml", headers: { "content-type": "text/plain" } } });
    const r = await readRobots({ fetcher, origin: `${ORIGIN}/`, userAgent: UA });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${ORIGIN}/robots.txt`);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].policy?.respectRobots).toBe(false);
    expect(r.evidence.present).toBe(true);
    expect(r.allows("/cart")).toBe(false);
    expect(r.allows("/products/x")).toBe(true);
  });

  it("records a fetch failure as absent, with the status the site gave", async () => {
    const { fetcher } = fakeFetcher({ [`${ORIGIN}/robots.txt`]: { fail: "blocked_by_site", status: 403 } });
    const r = await readRobots({ fetcher, origin: ORIGIN, userAgent: UA });
    expect(r.evidence.present).toBe(false);
    expect(r.evidence.status).toBe(403);
    expect(r.allows("/")).toBe(true);
  });

  it("survives a fetcher that throws", async () => {
    const fetcher: SafeFetcher = {
      async fetch() {
        throw new Error("boom");
      },
    };
    const r = await readRobots({ fetcher, origin: ORIGIN, userAgent: UA });
    expect(r.evidence.present).toBe(false);
    expect(r.evidence.status).toBeNull();
  });
});

/* --------------------------------- sitemaps --------------------------------- */

describe("parseSitemapXml", () => {
  it("reads loc and lastmod, decodes entities and CDATA, and honours namespace prefixes", () => {
    const xml = `<sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
      <sm:url><sm:loc>https://shop.test/a?x=1&amp;y=2</sm:loc><sm:lastmod>2026-01-02</sm:lastmod></sm:url>
      <sm:url><sm:loc><![CDATA[https://shop.test/b?q=1&z=2]]></sm:loc></sm:url>
      <sm:url><image:image><image:loc>https://shop.test/img.jpg</image:loc></image:image><sm:loc>https://shop.test/c</sm:loc></sm:url>
      <sm:url><sm:changefreq>daily</sm:changefreq></sm:url>
    </sm:urlset>`;
    const r = parseSitemapXml(xml, 100);
    expect(r).toEqual({
      kind: "urlset",
      entries: [{ url: "https://shop.test/a?x=1&y=2", lastmod: "2026-01-02" }, { url: "https://shop.test/b?q=1&z=2" }, { url: "https://shop.test/c" }],
    });
  });

  it("tells an index from a urlset and stops at maxEntries", () => {
    expect(parseSitemapXml(sitemapIndex(["https://shop.test/a.xml", "https://shop.test/b.xml"]), 10)).toEqual({
      kind: "index",
      entries: [{ url: "https://shop.test/a.xml" }, { url: "https://shop.test/b.xml" }],
    });
    const many = parseSitemapXml(urlset(Array.from({ length: 50 }, (_, i) => `https://shop.test/p${i}`)), 7);
    expect(many.kind === "urlset" && many.entries.length).toBe(7);
  });

  it("rejects text that is not a sitemap", () => {
    expect(parseSitemapXml("<html><body>hello</body></html>", 10)).toMatchObject({ kind: "invalid" });
    expect(parseSitemapXml("", 10)).toMatchObject({ kind: "invalid" });
    expect(parseSitemapXml("<urlset", 10)).toMatchObject({ kind: "invalid" });
  });

  it("refuses any DTD or entity declaration without expanding anything", () => {
    const bomb = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;"><!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">]><urlset><url><loc>https://shop.test/&lol3;</loc></url></urlset>`;
    const r = parseSitemapXml(bomb, 100);
    expect(r.kind).toBe("invalid");
    expect(r.kind === "invalid" && r.error).toMatch(/refused/);
    const xxe = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><urlset><url><loc>&xxe;</loc></url></urlset>`;
    expect(parseSitemapXml(xxe, 100).kind).toBe("invalid");
    expect(parseSitemapXml(`<!entity x "y"><urlset></urlset>`, 100).kind).toBe("invalid");
  });

  it("leaves undeclared entities as literal text instead of expanding them", () => {
    const r = parseSitemapXml(`<urlset><url><loc>https://shop.test/a&lol9;</loc></url></urlset>`, 10);
    expect(r).toEqual({ kind: "urlset", entries: [{ url: "https://shop.test/a&lol9;" }] });
  });

  it("skips absurdly long loc values and survives huge runs of unclosed tags in linear time", () => {
    const t0 = Date.now();
    const unclosed = `<urlset>${"<url>".repeat(600_000)}</urlset>`;
    expect(parseSitemapXml(unclosed, 1000)).toEqual({ kind: "urlset", entries: [] });
    const unclosedLoc = `<urlset><url>${"<loc>".repeat(500_000)}</url></urlset>`;
    expect(parseSitemapXml(unclosedLoc, 1000)).toEqual({ kind: "urlset", entries: [] });
    const cdataRun = `<urlset><url><loc>${"<![CDATA[".repeat(200_000)}</loc></url></urlset>`;
    expect(parseSitemapXml(cdataRun, 1000)).toEqual({ kind: "urlset", entries: [] });
    const longLoc = `<urlset><url><loc>https://shop.test/${"a".repeat(5000)}</loc></url><url><loc>https://shop.test/ok</loc></url></urlset>`;
    expect(parseSitemapXml(longLoc, 10)).toEqual({ kind: "urlset", entries: [{ url: "https://shop.test/ok" }] });
    expect(Date.now() - t0).toBeLessThan(4000);
  });
});

describe("readSitemaps", () => {
  it("reads a plain urlset: totals, types, sample, discovery source and lastmod coverage", async () => {
    const xml = urlset([
      { loc: `${ORIGIN}/`, lastmod: "2026-02-01" },
      { loc: `${ORIGIN}/products/a`, lastmod: "2026-02-10" },
      { loc: `${ORIGIN}/products/b` },
      { loc: `${ORIGIN}/collections/all` },
      { loc: `${ORIGIN}/blogs/news/hello` },
      { loc: `${ORIGIN}/pages/about` },
    ]);
    const { fetcher, calls } = fakeFetcher({ [`${ORIGIN}/sitemap.xml`]: { body: xml } });
    const { evidence, urls } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/sitemap.xml`], now: NOW });
    expect(calls.map((c) => c.url)).toEqual([`${ORIGIN}/sitemap.xml`]);
    expect(evidence.discovered).toEqual([{ url: `${ORIGIN}/sitemap.xml`, source: "robots" }]);
    expect(evidence.fetched).toEqual([{ url: `${ORIGIN}/sitemap.xml`, status: 200, urlCount: 6, isIndex: false, valid: true }]);
    expect(evidence.totalUrls).toBe(6);
    expect(urls).toHaveLength(6);
    expect(evidence.urlsByType).toEqual({ home: 1, product: 2, collection: 1, article: 1, about: 1 });
    expect(evidence.lastmodCoverage).toBeCloseTo(2 / 6, 5);
    expect(evidence.sample).toHaveLength(6);
    expect(evidence.listsNoindexOrRedirecting).toBe(0);
    expect(evidence.verifiedSampleSize).toBe(0);
  });

  it("follows a sitemap index into child sitemaps", async () => {
    const { fetcher, calls } = fakeFetcher({
      [`${ORIGIN}/sitemap.xml`]: { body: sitemapIndex([`${ORIGIN}/sitemap-products.xml`, `${ORIGIN}/sitemap-pages.xml`]) },
      [`${ORIGIN}/sitemap-products.xml`]: { body: urlset([`${ORIGIN}/products/a`, `${ORIGIN}/products/b`]) },
      [`${ORIGIN}/sitemap-pages.xml`]: { body: urlset([`${ORIGIN}/pages/about`]) },
    });
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/sitemap.xml`], now: NOW });
    expect(calls.map((c) => c.url)).toEqual([`${ORIGIN}/sitemap.xml`, `${ORIGIN}/sitemap-products.xml`, `${ORIGIN}/sitemap-pages.xml`]);
    expect(evidence.fetched.map((f) => [f.url.split("/").pop(), f.isIndex, f.urlCount, f.valid])).toEqual([
      ["sitemap.xml", true, 2, true],
      ["sitemap-products.xml", false, 2, true],
      ["sitemap-pages.xml", false, 1, true],
    ]);
    expect(evidence.totalUrls).toBe(3);
  });

  it("does not loop when an index lists itself or a cycle", async () => {
    const { fetcher, calls } = fakeFetcher({
      [`${ORIGIN}/a.xml`]: { body: sitemapIndex([`${ORIGIN}/b.xml`, `${ORIGIN}/a.xml`]) },
      [`${ORIGIN}/b.xml`]: { body: sitemapIndex([`${ORIGIN}/a.xml`]) },
    });
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/a.xml`], now: NOW });
    expect(calls).toHaveLength(2);
    expect(evidence.totalUrls).toBe(0);
  });

  it("reads a gzip sitemap delivered as a latin1 binary string", async () => {
    const { fetcher } = fakeFetcher({ [`${ORIGIN}/sitemap.xml.gz`]: { body: gz(urlset([`${ORIGIN}/products/a`, `${ORIGIN}/products/b`, `${ORIGIN}/products/c`])), headers: { "content-type": "application/gzip" } } });
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/sitemap.xml.gz`], now: NOW });
    expect(evidence.fetched[0]).toMatchObject({ valid: true, urlCount: 3, isIndex: false });
    expect(evidence.totalUrls).toBe(3);
  });

  it("reads a .gz sitemap the server sent with Content-Encoding: gzip, which arrives already decompressed", async () => {
    const xml = urlset([`${ORIGIN}/products/a`, `${ORIGIN}/products/b`]);
    const { fetcher } = fakeFetcher({ [`${ORIGIN}/sitemap.xml.gz`]: { body: xml, headers: { "content-type": "application/x-gzip", "content-encoding": "gzip" } } });
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/sitemap.xml.gz`], now: NOW });
    expect(evidence.fetched[0]).toMatchObject({ valid: true, urlCount: 2, isIndex: false });
    expect(evidence.totalUrls).toBe(2);
  });

  it("refuses a gzip bomb that expands past 20 MB, quickly, and keeps the error as evidence", async () => {
    const bomb = `<urlset><url><loc>${ORIGIN}/a</loc></url>${" ".repeat(25 * 1024 * 1024)}</urlset>`;
    const body = gz(bomb);
    expect(body.length).toBeLessThan(200_000);
    const { fetcher } = fakeFetcher({ [`${ORIGIN}/bomb.xml.gz`]: { body } });
    const t0 = Date.now();
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/bomb.xml.gz`], now: NOW });
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(evidence.fetched[0]).toMatchObject({ valid: false, urlCount: 0 });
    expect(evidence.fetched[0].error).toMatch(/20 MB/);
    expect(evidence.totalUrls).toBe(0);
  });

  it("accepts a gzip sitemap just under the cap", async () => {
    const big = urlset([`${ORIGIN}/products/a`]).replace("</urlset>", `${" ".repeat(10 * 1024 * 1024)}</urlset>`);
    const { fetcher } = fakeFetcher({ [`${ORIGIN}/ok.xml.gz`]: { body: gz(big) } });
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/ok.xml.gz`], now: NOW });
    expect(evidence.fetched[0].valid).toBe(true);
    expect(evidence.totalUrls).toBe(1);
  });

  it("records corrupt or text-mangled gzip as an error instead of throwing", async () => {
    const corrupt = String.fromCharCode(0x1f, 0x8b, 8, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
    const mangled = String.fromCharCode(0x1f, 0xfffd, 8, 0);
    const notGzip = "<html>not gzip at all</html>";
    const { fetcher } = fakeFetcher({
      [`${ORIGIN}/corrupt.xml.gz`]: { body: corrupt },
      [`${ORIGIN}/mangled.xml.gz`]: { body: mangled },
      [`${ORIGIN}/liar.xml.gz`]: { body: notGzip },
    });
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/corrupt.xml.gz`, `${ORIGIN}/mangled.xml.gz`, `${ORIGIN}/liar.xml.gz`], now: NOW, maxFiles: 5 });
    // Nothing valid came from robots, so the two default locations are tried as well (and are 404 here).
    expect(evidence.fetched.map((f) => f.valid)).toEqual([false, false, false, false, false]);
    expect(evidence.fetched[0].error).toMatch(/could not be decoded/);
    expect(evidence.fetched[1].error).toMatch(/corrupted/);
    expect(evidence.fetched[2].error).toMatch(/not gzip/);
    expect(evidence.fetched.slice(3).map((f) => f.url)).toEqual([`${ORIGIN}/sitemap.xml`, `${ORIGIN}/sitemap_index.xml`]);
  });

  it("records invalid XML and HTML pages as invalid without inventing URLs", async () => {
    const { fetcher } = fakeFetcher({
      [`${ORIGIN}/a.xml`]: { body: "<html><body><h1>Oops</h1></body></html>" },
      [`${ORIGIN}/b.xml`]: { body: "<urlset><url><loc>https://shop.test/x" },
      [`${ORIGIN}/c.xml`]: { body: "" },
    });
    const { evidence, urls } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/a.xml`, `${ORIGIN}/b.xml`, `${ORIGIN}/c.xml`], now: NOW });
    expect(evidence.fetched.slice(0, 3).map((f) => f.valid)).toEqual([false, false, false]);
    expect(evidence.fetched[0].error).toMatch(/not a sitemap/);
    expect(evidence.fetched[1].error).toMatch(/never closed/);
    expect(urls).toEqual([]);
    expect(evidence.totalUrls).toBe(0);
    expect(evidence.sample).toEqual([]);
    expect(evidence.lastmodCoverage).toBe(0);
    expect(evidence.urlsByType).toEqual({});
  });

  it("safely ignores a DTD or entity bomb and an XXE attempt, and never fetches anything they point at", async () => {
    const bomb = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">]><urlset><url><loc>&lol2;</loc></url></urlset>`;
    const xxe = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "http://169.254.169.254/latest/meta-data/">]><urlset><url><loc>&xxe;</loc></url></urlset>`;
    const { fetcher, calls } = fakeFetcher({ [`${ORIGIN}/bomb.xml`]: { body: bomb }, [`${ORIGIN}/xxe.xml`]: { body: xxe } });
    const t0 = Date.now();
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/bomb.xml`, `${ORIGIN}/xxe.xml`], now: NOW });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(evidence.fetched.slice(0, 2).map((f) => f.valid)).toEqual([false, false]);
    for (const f of evidence.fetched.slice(0, 2)) expect(f.error).toMatch(/refused/);
    expect(evidence.totalUrls).toBe(0);
    // Only our own origin is ever requested: the two listed files, then the two default paths. The XXE target is never touched.
    expect(calls.map((c) => c.url)).toEqual([`${ORIGIN}/bomb.xml`, `${ORIGIN}/xxe.xml`, `${ORIGIN}/sitemap.xml`, `${ORIGIN}/sitemap_index.xml`]);
    expect(calls.some((c) => c.url.includes("169.254"))).toBe(false);
  });

  it("is not slowed by a hostile 12 MB sitemap of unclosed tags", async () => {
    const body = `<urlset>${"<url><loc>".repeat(1_200_000)}</urlset>`;
    const { fetcher } = fakeFetcher({ [`${ORIGIN}/hostile.xml`]: { body } });
    const t0 = Date.now();
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/hostile.xml`], now: NOW });
    expect(Date.now() - t0).toBeLessThan(4000);
    expect(evidence.totalUrls).toBe(0);
  });

  it("records HTTP errors and fetch failures per file", async () => {
    const { fetcher } = fakeFetcher({
      [`${ORIGIN}/a.xml`]: { status: 500, body: "err" },
      [`${ORIGIN}/b.xml`]: { fail: "timeout" },
      [`${ORIGIN}/c.xml`]: { fail: "blocked_by_site", status: 403 },
    });
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/a.xml`, `${ORIGIN}/b.xml`, `${ORIGIN}/c.xml`], now: NOW });
    expect(evidence.fetched.slice(0, 3)).toEqual([
      { url: `${ORIGIN}/a.xml`, status: 500, urlCount: 0, isIndex: false, valid: false, error: "HTTP 500" },
      { url: `${ORIGIN}/b.xml`, status: 0, urlCount: 0, isIndex: false, valid: false, error: "timeout" },
      { url: `${ORIGIN}/c.xml`, status: 403, urlCount: 0, isIndex: false, valid: false, error: "blocked_by_site" },
    ]);
  });

  it("survives a fetcher that throws", async () => {
    const fetcher: SafeFetcher = {
      async fetch() {
        throw new Error("socket exploded");
      },
    };
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [], now: NOW });
    expect(evidence.totalUrls).toBe(0);
    expect(evidence.fetched.every((f) => !f.valid && f.error === "network_error")).toBe(true);
  });

  it("falls back to /sitemap.xml and then /sitemap_index.xml only when robots listed nothing valid", async () => {
    const onlyIndexName = fakeFetcher({ [`${ORIGIN}/sitemap_index.xml`]: { body: urlset([`${ORIGIN}/products/a`]) } });
    const r1 = await readSitemaps({ fetcher: onlyIndexName.fetcher, origin: ORIGIN, robotsSitemapUrls: [], now: NOW });
    expect(onlyIndexName.calls.map((c) => c.url)).toEqual([`${ORIGIN}/sitemap.xml`, `${ORIGIN}/sitemap_index.xml`]);
    expect(r1.evidence.discovered).toEqual([
      { url: `${ORIGIN}/sitemap.xml`, source: "default" },
      { url: `${ORIGIN}/sitemap_index.xml`, source: "default" },
    ]);
    expect(r1.evidence.fetched.map((f) => f.valid)).toEqual([false, true]);
    expect(r1.evidence.totalUrls).toBe(1);

    const firstWorks = fakeFetcher({ [`${ORIGIN}/sitemap.xml`]: { body: urlset([`${ORIGIN}/products/a`]) } });
    await readSitemaps({ fetcher: firstWorks.fetcher, origin: ORIGIN, robotsSitemapUrls: [], now: NOW });
    expect(firstWorks.calls.map((c) => c.url)).toEqual([`${ORIGIN}/sitemap.xml`]);

    const robotsWorks = fakeFetcher({ "https://shop.test/custom-map.xml": { body: urlset([`${ORIGIN}/products/a`]) } });
    await readSitemaps({ fetcher: robotsWorks.fetcher, origin: ORIGIN, robotsSitemapUrls: ["https://shop.test/custom-map.xml"], now: NOW });
    expect(robotsWorks.calls.map((c) => c.url)).toEqual(["https://shop.test/custom-map.xml"]);

    const robotsBroken = fakeFetcher({ [`${ORIGIN}/sitemap.xml`]: { body: urlset([`${ORIGIN}/products/z`]) } });
    const r4 = await readSitemaps({ fetcher: robotsBroken.fetcher, origin: ORIGIN, robotsSitemapUrls: ["https://shop.test/missing.xml"], now: NOW });
    expect(robotsBroken.calls.map((c) => c.url)).toEqual(["https://shop.test/missing.xml", `${ORIGIN}/sitemap.xml`]);
    expect(r4.evidence.discovered.map((d) => d.source)).toEqual(["robots", "default"]);
    expect(r4.evidence.totalUrls).toBe(1);
  });

  it("reports nothing when there is no sitemap at all", async () => {
    const { fetcher } = fakeFetcher({});
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [], now: NOW });
    expect(evidence.totalUrls).toBe(0);
    expect(evidence.fetched.map((f) => f.status)).toEqual([404, 404]);
    expect(evidence.fetched.every((f) => !f.valid)).toBe(true);
  });

  it("ignores sitemaps and URLs that live on another host, but accepts www and apex as one site", async () => {
    const xml = urlset([`${ORIGIN}/products/a`, "https://www.shop.test/products/b", "https://evil.test/products/c", "https://shop.test.evil.test/products/d", "ftp://shop.test/x", "not a url"]);
    const { fetcher, calls } = fakeFetcher({
      [`${ORIGIN}/sitemap.xml`]: { body: xml },
      "https://other.test/sitemap.xml": { body: urlset(["https://other.test/a"]) },
    });
    const { evidence, urls } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: ["https://other.test/sitemap.xml", `${ORIGIN}/sitemap.xml`], now: NOW });
    expect(calls.map((c) => c.url)).toEqual([`${ORIGIN}/sitemap.xml`]);
    expect(evidence.fetched[0]).toMatchObject({ url: "https://other.test/sitemap.xml", valid: false, status: 0 });
    expect(evidence.fetched[0].error).toMatch(/not on the same host/);
    expect(urls.map((u) => u.url)).toEqual([`${ORIGIN}/products/a`, "https://www.shop.test/products/b"]);
    expect(evidence.totalUrls).toBe(2);
  });

  it("does not follow child sitemaps on other hosts from an index", async () => {
    const { fetcher, calls } = fakeFetcher({
      [`${ORIGIN}/sitemap.xml`]: { body: sitemapIndex([`${ORIGIN}/child.xml`, "https://attacker.test/child.xml", "http://127.0.0.1/admin.xml"]) },
      [`${ORIGIN}/child.xml`]: { body: urlset([`${ORIGIN}/products/a`]) },
    });
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/sitemap.xml`], now: NOW });
    expect(calls.map((c) => c.url)).toEqual([`${ORIGIN}/sitemap.xml`, `${ORIGIN}/child.xml`]);
    expect(evidence.fetched.filter((f) => f.error?.includes("not on the same host"))).toHaveLength(2);
    expect(evidence.totalUrls).toBe(1);
  });

  it("keeps an evenly spread sample of at most 50 URLs", async () => {
    const locs = Array.from({ length: 200 }, (_, i) => `${ORIGIN}/products/item-${i}`);
    const { fetcher } = fakeFetcher({ [`${ORIGIN}/sitemap.xml`]: { body: urlset(locs) } });
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/sitemap.xml`], now: NOW });
    expect(evidence.totalUrls).toBe(200);
    expect(evidence.sample).toHaveLength(50);
    expect(evidence.sample[0]).toBe(locs[0]);
    expect(evidence.sample[1]).toBe(locs[4]);
    expect(evidence.sample[49]).toBe(locs[196]);
    expect(new Set(evidence.sample).size).toBe(50);
  });

  it("honours maxFiles across an index", async () => {
    const children = Array.from({ length: 10 }, (_, i) => `${ORIGIN}/s${i}.xml`);
    const routes: Record<string, Spec> = { [`${ORIGIN}/sitemap.xml`]: { body: sitemapIndex(children) } };
    for (const c of children) routes[c] = { body: urlset([`${c}/x`.replace(".xml", "")]) };
    const { fetcher, calls } = fakeFetcher(routes);
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/sitemap.xml`], maxFiles: 3, now: NOW });
    expect(calls).toHaveLength(3);
    expect(evidence.fetched).toHaveLength(3);
    expect(evidence.totalUrls).toBe(2);
  });

  it("honours maxUrls", async () => {
    const locs = Array.from({ length: 100 }, (_, i) => `${ORIGIN}/products/item-${i}`);
    const { fetcher } = fakeFetcher({ [`${ORIGIN}/sitemap.xml`]: { body: urlset(locs) } });
    const { evidence, urls } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/sitemap.xml`], maxUrls: 10, now: NOW });
    expect(evidence.totalUrls).toBe(10);
    expect(urls).toHaveLength(10);
    expect(evidence.fetched[0].urlCount).toBe(10);
  });

  it("shares maxUrls fairly between child sitemaps so one file cannot crowd out the rest", async () => {
    const big = urlset(Array.from({ length: 100 }, (_, i) => `${ORIGIN}/products/p${i}`));
    const small = urlset([`${ORIGIN}/pages/about`, `${ORIGIN}/pages/contact`]);
    const { fetcher } = fakeFetcher({
      [`${ORIGIN}/sitemap.xml`]: { body: sitemapIndex([`${ORIGIN}/big.xml`, `${ORIGIN}/small.xml`]) },
      [`${ORIGIN}/big.xml`]: { body: big },
      [`${ORIGIN}/small.xml`]: { body: small },
    });
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/sitemap.xml`], maxUrls: 20, now: NOW });
    expect(evidence.urlsByType.about).toBe(1);
    expect(evidence.urlsByType.contact).toBe(1);
    expect(evidence.totalUrls).toBe(12);
  });

  it("ignores lastmod dates in the future relative to the injected clock, and unparseable ones", async () => {
    const xml = urlset([
      { loc: `${ORIGIN}/a`, lastmod: "2026-02-15" },
      { loc: `${ORIGIN}/b`, lastmod: "2027-06-01" },
      { loc: `${ORIGIN}/c`, lastmod: "last tuesday" },
      { loc: `${ORIGIN}/d`, lastmod: "2026-03-01T10:00:00+00:00" },
      { loc: `${ORIGIN}/e` },
    ]);
    const { fetcher } = fakeFetcher({ [`${ORIGIN}/sitemap.xml`]: { body: xml } });
    const { evidence, urls } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/sitemap.xml`], now: NOW });
    expect(urls.map((u) => u.lastmod)).toEqual(["2026-02-15", undefined, undefined, "2026-03-01T10:00:00+00:00", undefined]);
    expect(evidence.lastmodCoverage).toBeCloseTo(2 / 5, 5);
    const later = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/sitemap.xml`], now: "2028-01-01T00:00:00Z" });
    expect(later.evidence.lastmodCoverage).toBeCloseTo(3 / 5, 5);
  });

  it("never fabricates lastmod when the file has none", async () => {
    const { fetcher } = fakeFetcher({ [`${ORIGIN}/sitemap.xml`]: { body: urlset([`${ORIGIN}/a`, `${ORIGIN}/b`]) } });
    const { evidence, urls } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/sitemap.xml`], now: NOW });
    expect(evidence.lastmodCoverage).toBe(0);
    expect(urls.every((u) => u.lastmod === undefined)).toBe(true);
  });

  it("de-duplicates URLs that differ only by fragment, trailing slash or tracking parameters", async () => {
    const xml = urlset([`${ORIGIN}/products/a`, `${ORIGIN}/products/a/`, `${ORIGIN}/products/a?utm_source=x`, `${ORIGIN}/products/a#reviews`, `${ORIGIN}/products/b`]);
    const { fetcher } = fakeFetcher({ [`${ORIGIN}/sitemap.xml`]: { body: xml } });
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/sitemap.xml`], now: NOW });
    expect(evidence.totalUrls).toBe(2);
  });

  it("flags a truncated download as such", async () => {
    const { fetcher } = fakeFetcher({ [`${ORIGIN}/sitemap.xml`]: { body: urlset([`${ORIGIN}/a`]), truncated: true } });
    const { evidence } = await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/sitemap.xml`], now: NOW });
    expect(evidence.fetched[0].error).toBe("truncated at the fetch size limit");
    expect(evidence.fetched[0].valid).toBe(true);
  });

  it("requests sitemaps as plain GETs with a large body allowance and any content type", async () => {
    const { fetcher, calls } = fakeFetcher({ [`${ORIGIN}/sitemap.xml`]: { body: urlset([`${ORIGIN}/a`]) } });
    await readSitemaps({ fetcher, origin: ORIGIN, robotsSitemapUrls: [`${ORIGIN}/sitemap.xml`], now: NOW });
    expect(calls[0].method).toBe("GET");
    expect(calls[0].policy?.maxBytes).toBeGreaterThanOrEqual(12_000_000);
    expect(calls[0].policy?.acceptContentTypes?.some((re) => re.test("application/gzip"))).toBe(true);
  });
});

describe("resolveNow", () => {
  it("accepts a Date, ISO string, number or function and falls back to the epoch on garbage", () => {
    expect(resolveNow("2026-03-01T00:00:00Z").toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(resolveNow(new Date("2026-03-01T00:00:00Z")).toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(resolveNow(0).getTime()).toBe(0);
    expect(resolveNow(() => "2026-03-01T00:00:00Z").toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(resolveNow("garbage").getTime()).toBe(0);
  });
});
