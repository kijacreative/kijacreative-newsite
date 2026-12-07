import { describe, expect, it } from "vitest";
import { closedBudgetGate } from "@/engine/pipeline/budget";
import { runCompetitive, type CandidateInput } from "@/engine/pipeline/competitive";
import { toPublic } from "@/engine/reports/types";
import { DEFAULT_SERVICE_PACKAGES } from "@/engine/reports/packages";
import type { FetchFailure, FetchFailureReason, FetchSuccess, SafeFetcher, SafeFetchResult } from "@/engine/net/types";

/* ------------------------ a small multi-site fake fetcher ------------------------ */

type Spec = { status?: number; body?: string; headers?: Record<string, string>; fail?: FetchFailureReason; message?: string };

function fakeWeb(sites: Record<string, Record<string, Spec>>): { fetcher: SafeFetcher; hosts: () => string[] } {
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

type ShopOptions = { brand: string; noindexProducts?: boolean; withAbout?: boolean; withTrust?: boolean };

function shop(o: ShopOptions): Record<string, Spec> {
  const head = (extra = "") => `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${extra}`;
  const page = (title: string, h1: string, topic: string, links: string[], more = "", robots = "") =>
    `<!doctype html><html lang="en"><head>${head(robots)}<title>${title}</title><meta name="description" content="${title}: western apparel from ${o.brand}."><link rel="canonical" href="/"></head><body><header><nav>${links.map((l) => `<a href="${l}">${l}</a>`).join(" ")}</nav></header><main><h1>${h1}</h1><p>${copy(topic, o.brand)}</p>${more}</main></body></html>`;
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

const NOW = "2026-12-07T12:00:00.000Z";
const src = (url: string) => [{ url, title: "Home page read", retrievedAt: NOW, kind: "home_page_read" }];
const cand = (host: string, label: string): CandidateInput => ({ url: `https://${host}/`, label, origin: "analyst", sources: src(`https://${host}/`) });

async function run(web: ReturnType<typeof fakeWeb>, candidates: CandidateInput[]) {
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

/* ----------------------------------- the tests ----------------------------------- */

describe("runCompetitive: subject plus peers, end to end, no network and no provider keys", () => {
  const sites = () => ({
    "subject.test": shop({ brand: "Subject Shop", noindexProducts: true }),
    "peer-one.test": shop({ brand: "Peer One", withAbout: true, withTrust: true }),
    "peer-two.test": shop({ brand: "Peer Two", withAbout: true }),
    // "gone.test" does not exist: the fake resolver returns a DNS failure for it.
  });

  it("builds a report from measured crawls, compares only the readable peers, and lists the unreadable one without guessing", async () => {
    const web = fakeWeb(sites());
    const { result, statuses } = await run(web, [cand("peer-one.test", "Peer One"), cand("peer-two.test", "Peer Two"), cand("gone.test", "Gone Brand")]);
    const r = result.report;

    expect(statuses[0]).toMatch(/Analysing https:\/\/subject\.test/);
    expect(statuses.at(-1)).toBe("Building the report");

    // Subject measured from the crawl, with a real score and honest provenance.
    expect(r.subject.name).toBe("Subject Shop");
    expect(r.scope.pagesAnalysed).toBeGreaterThan(3);
    expect(r.isLive).toBe(true);

    // Every site in the run was fetched, and nothing outside the five known hosts was touched.
    expect(web.hosts().every((h) => /^(www\.)?(subject|peer-one|peer-two|gone)\.test$/.test(h))).toBe(true);

    // The unreadable candidate is never compared and never given a score. It is reported as
    // rejected with the real failure as the reason, so the reader can see it was tried.
    expect(result.analyses.map((a) => a.label)).not.toContain("Gone Brand");
    expect(r.competitors.map((c) => c.name)).not.toContain("Gone Brand");
    const gone = result.rejected.find((c) => c.name === "Gone Brand");
    expect(gone).toBeDefined();
    expect(gone?.reason).toMatch(/ENOTFOUND|dns|could not be read|resolve/i);
    expect(JSON.stringify(r.notices)).toMatch(/Gone Brand/);

    // Peers that were compared appear in the comparison, measured on shared checks only.
    expect(r.scope.competitorsCompared).toBe(r.comparison ? r.comparison.bars.length - 1 : 0);
    if (r.comparison) {
      expect(r.comparison.sharedChecks).toBeGreaterThan(0);
      expect(r.comparison.fairnessNote).toMatch(/every site/);
    }
  });

  it("withholds the overall score when too little could be measured, instead of inflating it", async () => {
    const { result } = await run(fakeWeb(sites()), [cand("peer-one.test", "Peer One")]);
    const s = result.report.score;
    // A crawl alone cannot measure speed, accessibility or design, so coverage is below the minimum.
    expect(s.overall).toBeNull();
    expect(s.coverage).toBeLessThan(0.6);
    expect(result.report.notices.some((n) => n.level === "caution" && n.area === "score" && /could be measured/.test(n.text))).toBe(true);
    // Categories that did have enough measured checks still carry a score; the rest say why not.
    const seo = s.categories.find((c) => c.id === "seo");
    expect(seo?.score).not.toBeNull();
    const withheld = s.categories.filter((c) => c.score === null);
    expect(withheld.length).toBeGreaterThan(0);
    for (const c of withheld) expect(c.suppressedReason).toMatch(/could be measured/);
  });

  it("is deterministic: the same crawl gives the same scores", async () => {
    const a = await run(fakeWeb(sites()), [cand("peer-one.test", "Peer One")]);
    const b = await run(fakeWeb(sites()), [cand("peer-one.test", "Peer One")]);
    expect(a.result.subject.score.overall).toBe(b.result.subject.score.overall);
    expect(a.result.subject.score.categories.map((c) => [c.id, c.score])).toEqual(b.result.subject.score.categories.map((c) => [c.id, c.score]));
  });

  it("reports missing providers as gaps and never fills them in", async () => {
    const { result } = await run(fakeWeb(sites()), [cand("peer-one.test", "Peer One")]);
    const gaps = result.subject.gaps;
    expect(gaps.length).toBeGreaterThan(0);
    expect(gaps.every((g) => ["unavailable", "error", "not_configured", "skipped"].includes(g.status))).toBe(true);
    expect(gaps.some((g) => g.status === "not_configured")).toBe(true);
    // No field data was invented: the performance section carries no field figures.
    expect(result.report.performance?.field).toBe("unavailable");
    // And the limits section tells the reader so.
    expect(result.report.limitations.join(" ")).toMatch(/not (measured|configured|available)|unavailable|could not be measured/i);
  });

  it("finds the noindex product pages on the subject and does not call them a pass", async () => {
    const { result } = await run(fakeWeb(sites()), [cand("peer-one.test", "Peer One")]);
    const indexRules = result.subject.score.rules.filter((r) => r.ruleId.startsWith("seo.indexability"));
    expect(indexRules.length).toBeGreaterThan(0);
    expect(indexRules.some((r) => r.status === "scored" && (r.score ?? 1) < 0.85)).toBe(true);
  });

  it("keeps internal sales material out of the public render", async () => {
    const { result } = await run(fakeWeb(sites()), [cand("peer-one.test", "Peer One")]);
    expect(result.report.internal).toBeDefined();
    const pub = toPublic(result.report);
    expect(pub.internal).toBeUndefined();
    const text = JSON.stringify(pub);
    expect(text).not.toMatch(/talkingPoints|discoveryQuestions/);
    // Service descriptions are public and never carry a price or a discount.
    for (const p of DEFAULT_SERVICE_PACKAGES) expect(p.publicDescription).not.toMatch(/\$|%|discount|per month|price/i);
    expect(text).not.toMatch(/\$\d|\bdiscount/i);
  });

  it("does not use an aspirational peer without a written justification", async () => {
    const { result } = await run(fakeWeb(sites()), [{ ...cand("peer-one.test", "Peer One"), requested: "aspirational" }]);
    const peer = result.report.competitors.find((c) => c.name === "Peer One");
    expect(peer?.class).not.toBe("aspirational");
  });

  it("stops between candidates when the signal is aborted", async () => {
    const web = fakeWeb(sites());
    const controller = new AbortController();
    let n = 0;
    const result = await runCompetitive({
      subjectUrl: "https://subject.test/",
      candidates: [cand("peer-one.test", "Peer One"), cand("peer-two.test", "Peer Two")],
      fetcher: web.fetcher,
      providerContext: { signal: controller.signal, budget: closedBudgetGate(), now: () => NOW },
      onStatus: (m) => {
        if (m.startsWith("Analysing candidate") && ++n === 1) controller.abort();
      },
    });
    expect(result.analyses.length).toBeLessThanOrEqual(2);
    expect(web.hosts()).not.toContain("peer-two.test");
  });
});
