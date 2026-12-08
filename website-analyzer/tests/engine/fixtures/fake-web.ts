import type { FetchFailure, FetchFailureReason, FetchSuccess, SafeFetcher, SafeFetchResult } from "@/engine/net/types";
import type { CandidateInput } from "@/engine/pipeline/competitive";
import { closedBudgetGate } from "@/engine/pipeline/budget";
import { runCompetitive } from "@/engine/pipeline/competitive";

/**
 * A tiny in-memory web for tests: several shops on several hosts, each with a handful of pages, and a
 * resolver that fails DNS for any host that is not defined. Nothing here touches the network, and
 * nothing here is a measurement of a real site.
 */

type Spec = { status?: number; body?: string; headers?: Record<string, string>; fail?: FetchFailureReason; message?: string };

export function fakeWeb(sites: Record<string, Record<string, Spec>>): { fetcher: SafeFetcher; hosts: () => string[] } {
  const seenHosts = new Set<string>();
  const fetcher: SafeFetcher = {
    async fetch(url, policy): Promise<SafeFetchResult> {
      const u = new URL(url);
      seenHosts.add(u.hostname);
      const host = u.hostname.replace(/^www\./, "");
      const spec: Spec = sites[host]?.[`${u.origin.replace(`//www.${host}`, `//${host}`)}${u.pathname}`] ?? sites[host]?.[u.pathname] ?? (sites[host] ? { status: 404, body: "<html><body>Not found</body></html>" } : { fail: "dns_error", message: `getaddrinfo ENOTFOUND ${u.hostname}` });
      if (spec.fail) {
        const failure: FetchFailure = { ok: false, reason: spec.fail, message: spec.message ?? spec.fail, url, redirects: [] };
        return failure;
      }
      const method = policy?.method ?? "GET";
      const body = method === "HEAD" ? "" : (spec.body ?? "");
      const ok: FetchSuccess = {
        ok: true,
        url,
        finalUrl: url,
        status: spec.status ?? 200,
        headers: { "content-type": u.pathname === "/robots.txt" ? "text/plain" : "text/html; charset=utf-8", ...(spec.headers ?? {}) },
        body,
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
  return { fetcher, hosts: () => [...seenHosts] };
}

const copy = (topic: string, brand: string) =>
  `${brand} sells ${topic}. Western graphic tees, hoodies and hats for people who love the West, made in small runs and shipped from the United States. Every design is drawn by hand and every order is packed with care. This page covers ${topic} in plain words.`;

export type ShopOptions = { brand: string; noindexProducts?: boolean; withAbout?: boolean; withTrust?: boolean; /** Page source carries a Shopify marker, so the platform is detected as an open (not hosted) storefront. */ shopify?: boolean };

export function shop(o: ShopOptions): Record<string, Spec> {
  const head = (extra = "") => `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${extra}`;
  const page = (title: string, h1: string, topic: string, links: string[], more = "", robots = "") =>
    `<!doctype html><html lang="en"><head>${head(`${robots}${o.shopify ? `<script>window.Shopify = { theme: { name: "Dawn" } };</script>` : ""}`)}<title>${title}</title><meta name="description" content="${title}: western apparel from ${o.brand}."><link rel="canonical" href="/"></head><body><header><nav>${links.map((l) => `<a href="${l}">${l}</a>`).join(" ")}</nav></header><main><h1>${h1}</h1><p>${copy(topic, o.brand)}</p>${more}</main></body></html>`;
  const links = ["/collections/all", "/products/a", "/products/b", ...(o.withAbout ? ["/pages/about"] : []), "/pages/contact", ...(o.withTrust ? ["/policies/shipping-policy", "/policies/refund-policy"] : [])];
  const productRobots = o.noindexProducts ? `<meta name="robots" content="noindex, nofollow">` : "";
  const product = (n: string) =>
    page(`${n} western tee | ${o.brand}`, `${n} western tee`, `the ${n} western graphic tee`, ["/", "/collections/all"], `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"${n}","offers":{"@type":"Offer","price":"32","priceCurrency":"USD"}}</script><button name="add" type="submit">Add to cart</button>`, productRobots);
  const site: Record<string, Spec> = {
    "/robots.txt": { body: "User-agent: *\nAllow: /\n" },
    "/": { body: page(`${o.brand} | Western apparel`, `${o.brand}`, "western apparel", links), headers: { "strict-transport-security": "max-age=31536000" } },
    "/collections/all": { body: page(`All western tees | ${o.brand}`, "All western tees", "all western tees", ["/", "/products/a", "/products/b"]) },
    "/products/a": { body: product("Rodeo") },
    "/products/b": { body: product("Saddle") },
    "/pages/contact": { body: page(`Contact | ${o.brand}`, "Contact us", "contacting the shop", ["/"]) },
  };
  if (o.withAbout) site["/pages/about"] = { body: page(`About | ${o.brand}`, `About ${o.brand}`, "the story of the brand", ["/"]) };
  if (o.withTrust) {
    site["/policies/shipping-policy"] = { body: page(`Shipping | ${o.brand}`, "Shipping policy", "shipping times and costs", ["/"]) };
    site["/policies/refund-policy"] = { body: page(`Returns | ${o.brand}`, "Refund policy", "returns and refunds", ["/"]) };
  }
  return site;
}

export const NOW = "2026-12-07T12:00:00.000Z";
export const src = (url: string) => [{ url, title: "Home page read", retrievedAt: NOW, kind: "home_page_read" }];
export const cand = (host: string, label: string): CandidateInput => ({ url: `https://${host}/`, label, origin: "analyst", sources: src(`https://${host}/`) });

export async function run(web: ReturnType<typeof fakeWeb>, candidates: CandidateInput[]) {
  const controller = new AbortController();
  const statuses: string[] = [];
  const result = await runCompetitive({
    subjectUrl: "https://subject.test/",
    subjectLabel: "Subject Shop",
    candidates,
    fetcher: web.fetcher,
    providerContext: { signal: controller.signal, budget: closedBudgetGate(), now: () => NOW },
    depth: "competitive",
    onStatus: (m) => statuses.push(m),
  });
  return { result, statuses };
}

