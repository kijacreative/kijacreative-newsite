import { describe, expect, it } from "vitest";
import type { FetchSuccess, SafeFetcher, SafeFetchResult } from "@/engine/net/types";
import { crawlSite, matchUrlPattern } from "@/engine/crawl";

/**
 * How the crawler spends its page budget on a hosted print-on-demand store: dozens of near-identical product
 * pages (one design in every garment), a row of category pages with one-word addresses, and a page per design.
 * The shape follows how hosted print-on-demand stores lay out their pages; every page here is invented for the test.
 */

const HOST = "pod.test";
const ORIGIN = `https://${HOST}`;
const NOW = "2026-12-08T12:00:00.000Z";

const DESIGNS = [
  { id: "101", name: "oak-leaf" },
  { id: "202", name: "river-bend" },
  { id: "303", name: "star-field" },
];
const GARMENTS = ["t-shirt", "hoodie", "mug", "sticker", "card"];
const CATEGORIES = ["/t-shirts", "/hoodie", "/hats", "/stickers", "/mugs"];
const ALBUMS = DESIGNS.map((d) => `/albums/${d.id}-${d.name}`);
const PRODUCTS = DESIGNS.flatMap((d) => GARMENTS.map((g) => `/products/${d.id}-${d.name}-${g}`));

const copy = (topic: string) => `${topic} is described on this page in its own plain words, so that every page of the test store carries distinct copy about ${topic} and nothing else at all.`;
const html = (title: string, links: string[], extra = "") =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><nav>${links.map((l) => `<a href="${l}">${l}</a>`).join(" ")}</nav><main><h1>${title}</h1><p>${copy(title)}</p>${extra}</main></body></html>`;
const productHtml = (path: string) => html(path, ["/"], `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"${path}","offers":{"@type":"Offer","price":"27","priceCurrency":"USD"}}</script><button name="add" type="submit">Add to cart</button>`);

function routes(): Record<string, { body: string; type?: string }> {
  const r: Record<string, { body: string; type?: string }> = {
    "/robots.txt": { body: "User-agent: *\nAllow: /\n", type: "text/plain" },
    "/": { body: html("Home", [...CATEGORIES, ...ALBUMS, ...PRODUCTS, "/privacy_policy"]) },
    "/privacy_policy": { body: html("Privacy policy", ["/"]) },
  };
  for (const p of [...CATEGORIES, ...ALBUMS]) r[p] = { body: html(p, ["/"]) };
  for (const p of PRODUCTS) r[p] = { body: productHtml(p) };
  return r;
}

function fetcherFor(table: Record<string, { body: string; type?: string }>): { fetcher: SafeFetcher; fetched: string[] } {
  const fetched: string[] = [];
  const fetcher: SafeFetcher = {
    async fetch(url, policy): Promise<SafeFetchResult> {
      const u = new URL(url);
      const hit = u.hostname === HOST ? table[u.pathname] : undefined;
      if ((policy?.method ?? "GET") === "GET" && hit && u.pathname !== "/robots.txt") fetched.push(u.pathname);
      const body = hit?.body ?? "<html><body>Not found</body></html>";
      const ok: FetchSuccess = {
        ok: true,
        url,
        finalUrl: url,
        status: hit ? 200 : 404,
        headers: { "content-type": hit?.type ?? "text/html; charset=utf-8" },
        body: (policy?.method ?? "GET") === "HEAD" ? "" : body,
        bytes: body.length,
        truncated: false,
        redirects: [],
        ttfbMs: 40,
        totalMs: 90,
        remoteIp: "93.184.216.34",
      };
      return ok;
    },
  };
  return { fetcher, fetched };
}

describe("page type from the address", () => {
  it("treats /albums/<id>-<name> as a collection, as hosted print-on-demand stores use it for each design", () => {
    expect(matchUrlPattern(`${ORIGIN}/albums/9001-sunrise`)?.type).toBe("collection");
    expect(matchUrlPattern(`${ORIGIN}/albums`)?.type).toBe("collection");
  });
  it("does not assume every /albums/ page is a product listing", () => {
    expect(matchUrlPattern(`${ORIGIN}/albums/greatest-hits`)).toBeNull();
  });
});

describe("crawlSite: a store with many near-identical product pages", () => {
  it("reads designs and categories as well as products, and does not read one design in every garment", async () => {
    const { fetcher, fetched } = fetcherFor(routes());
    const result = await crawlSite({ fetcher, seed: ORIGIN, now: NOW, siteKey: "subject" });
    expect(result.pages.length).toBeLessThanOrEqual(12);

    const products = fetched.filter((p) => p.startsWith("/products/"));
    const collections = fetched.filter((p) => p.startsWith("/albums/"));
    const categories = fetched.filter((p) => CATEGORIES.includes(p));

    expect(products.length).toBeLessThanOrEqual(5);
    // Every design is represented before any design is repeated.
    const designsRead = new Set(products.map((p) => p.split("/")[2].split("-")[0]));
    expect(designsRead.size).toBe(DESIGNS.length);
    // The pages that list designs and categories are read too.
    expect(collections.length).toBeGreaterThanOrEqual(2);
    expect(categories.length).toBeGreaterThanOrEqual(1);
    expect(fetched).toContain("/privacy_policy");

    const types = new Set(result.pages.map((p) => p.pageType));
    expect(types.has("collection")).toBe(true);
    expect(types.has("policy")).toBe(true);
  });

  it("reports a crawl that reflects the site: product pages are no longer most of what was read", async () => {
    const { fetcher } = fetcherFor(routes());
    const result = await crawlSite({ fetcher, seed: ORIGIN, now: NOW, siteKey: "subject" });
    const productShare = result.pages.filter((p) => p.pageType === "product").length / result.pages.length;
    expect(productShare).toBeLessThan(0.5);
  });
});
