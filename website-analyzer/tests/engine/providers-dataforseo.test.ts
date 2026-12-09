import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ProviderResult } from "@/engine/core/provenance";
import {
  brandTokenFromDomain,
  createDataForSeoBacklinkProvider,
  createDataForSeoKeywordProvider,
  createDataForSeoSerpProvider,
  isBrandedKeyword,
  languageCode,
  mapLocation,
  normaliseDepth,
  type DataForSeoOptions,
} from "@/engine/providers/dataforseo";
import { estimateUsd, PRICE_OPS } from "@/engine/providers/pricebook";
import type { ProviderContext } from "@/engine/providers/types";
import {
  DAILY_CAP_REFUSAL,
  DFS_BASIC,
  DFS_ENV,
  FakeBudget,
  KILL_SWITCH_REFUSAL,
  NOW,
  allText,
  delay,
  fixture,
  makeCtx,
  reply,
  startMockServer,
  type MockHandler,
  type MockServer,
} from "./fixtures/providers/seo/harness";

const servers: MockServer[] = [];
async function serve(handler: MockHandler): Promise<MockServer> {
  const s = await startMockServer(handler);
  servers.push(s);
  return s;
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const opts = (s: MockServer, extra: Partial<DataForSeoOptions> = {}): DataForSeoOptions => ({ env: DFS_ENV, baseUrl: s.baseUrl, ...extra });

const serpArgs = { query: "best running shoes austin", location: "Austin, Texas, United States", language: "en", device: "mobile" as const, depth: 25, subjectDomain: "acmerunning.com" };
const rankedArgs = { target: "https://www.AcmeRunning.com/shop", location: "United States", language: "en", limit: 100 };
const metricsArgs = { keywords: [" Running Shoes ", "running shoes", "obscure keyword xyz", "missing keyword"], location: "United States", language: "en" };
const backlinkArgs = { target: "https://www.acmerunning.com/page" };

const taskReply = (code: number, message: string, cost?: number) => ({ status_code: 20000, status_message: "Ok.", ...(cost === undefined ? {} : { cost }), tasks: [{ status_code: code, status_message: message, ...(cost === undefined ? {} : { cost }), result: null }] });

type Call = { name: string; run: (o: DataForSeoOptions, ctx: ProviderContext) => Promise<ProviderResult<unknown>> };
const CALLS: Call[] = [
  { name: "serp.search", run: (o, ctx) => createDataForSeoSerpProvider(o).search(serpArgs, ctx) },
  { name: "keywords.rankedKeywords", run: (o, ctx) => createDataForSeoKeywordProvider(o).rankedKeywords(rankedArgs, ctx) },
  { name: "keywords.keywordMetrics", run: (o, ctx) => createDataForSeoKeywordProvider(o).keywordMetrics(metricsArgs, ctx) },
  { name: "backlinks.summary", run: (o, ctx) => createDataForSeoBacklinkProvider(o).summary(backlinkArgs, ctx) },
];

describe("DataForSEO SERP: success mapping", () => {
  it("maps the organic live advanced response into a SerpObservation and records the real cost", async () => {
    const s = await serve((_req, res) => reply(res, 200, fixture("dfs-serp-organic.json")));
    const { ctx, budget } = makeCtx();
    const r = await createDataForSeoSerpProvider(opts(s)).search(serpArgs, ctx);

    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    const d = r.data;
    expect(d).toMatchObject({ query: "best running shoes austin", engine: "google", location: "Austin, Texas, United States", language: "en", device: "mobile", depth: 30, fetchedAt: NOW });
    expect(d.note).toBe("Absence within the sampled depth does not mean the page is not indexed.");
    expect(d.items.map((i) => [i.rank, i.type])).toEqual([
      [1, "ai_overview"],
      [2, "organic"],
      [3, "people_also_ask"],
      [4, "organic"],
      [5, "local_pack"],
      [6, "organic"],
      [7, "image"],
      [8, "video"],
      [9, "other"],
    ]);
    const organic = d.items.filter((i) => i.type === "organic");
    expect(organic[1]).toMatchObject({ url: "https://www.acmerunning.com/shoes/", domain: "acmerunning.com", title: "Running Shoes in Austin | Acme Running" });
    expect(organic[1]!.snippet).toContain("Acme Running");
    expect(d.items.find((i) => i.type === "local_pack")!.url).toBeUndefined();
    expect(d.features).toEqual(["ai_overview", "people_also_ask", "local_pack", "images", "video", "shopping", "knowledge_graph"]);
    // The subject is the FIRST organic result of the registrable domain; rank is rank_group.
    expect(d.subject).toEqual({ rank: 2, url: "https://www.acmerunning.com/shoes/", inSampledDepth: true });

    expect(r.provenance).toMatchObject({ mode: "live", provider: "dataforseo", collectedAt: NOW, device: "mobile", location: "Austin, Texas, United States" });
    expect(r.provenance.method).toContain("rank_group");
    expect(r.costUsd).toBe(0.002);

    // Budget: reserved the estimate for 3 pages, recorded DataForSEO's own figure as actual.
    expect(budget.reserved).toHaveLength(1);
    expect(budget.reserved[0]).toMatchObject({ provider: "dataforseo", capability: "serp", operation: PRICE_OPS.dfsSerpOrganic });
    expect(budget.reserved[0]!.estimatedUsd).toBeCloseTo(0.006, 8);
    expect(budget.recorded).toEqual([{ provider: "dataforseo", operation: PRICE_OPS.dfsSerpOrganic, units: 3, costUsd: 0.002, estimated: false, outcome: "ok" }]);
    expect(budget.released).toBe(1);
  });

  it("builds the request as documented: Basic auth, one task, mapped location, device and os, rounded depth", async () => {
    const s = await serve((_req, res) => reply(res, 200, fixture("dfs-serp-organic.json")));
    await createDataForSeoSerpProvider(opts(s)).search(serpArgs, makeCtx().ctx);
    const req = s.requests[0]!;
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/serp/google/organic/live/advanced");
    expect(req.headers.authorization).toBe(`Basic ${DFS_BASIC}`);
    expect(req.json).toEqual([{ keyword: "best running shoes austin", location_name: "Austin,Texas,United States", language_code: "en", device: "mobile", os: "android", depth: 30 }]);
  });

  it("uses windows for desktop and honours a location_code override", async () => {
    const s = await serve((_req, res) => reply(res, 200, fixture("dfs-serp-organic.json")));
    const p = createDataForSeoSerpProvider(opts(s));
    await p.search({ ...serpArgs, device: "desktop", location: "code:1026201", depth: 10 }, makeCtx().ctx);
    await p.search({ ...serpArgs, location: "2840", depth: 250 }, makeCtx().ctx);
    expect(s.requests[0]!.json).toEqual([{ keyword: "best running shoes austin", location_code: 1026201, language_code: "en", device: "desktop", os: "windows", depth: 10 }]);
    expect((s.requests[1]!.json as Array<Record<string, unknown>>)[0]).toMatchObject({ location_code: 2840, depth: 100 });
  });

  it("reports an honest not-found: rank null, inSampledDepth false, same note, never a claim about indexing", async () => {
    const s = await serve((_req, res) => reply(res, 200, fixture("dfs-serp-organic.json")));
    const r = await createDataForSeoSerpProvider(opts(s)).search({ ...serpArgs, subjectDomain: "https://www.not-in-results.example/" }, makeCtx().ctx);
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.data.subject).toEqual({ rank: null, inSampledDepth: false });
    expect(r.data.note).toBe("Absence within the sampled depth does not mean the page is not indexed.");
    expect(allText(r.data)).not.toMatch(/deindexed/i);
  });

  it("matches the subject by registrable domain (a subdomain or www host is the same site)", async () => {
    const s = await serve((_req, res) => reply(res, 200, fixture("dfs-serp-organic.json")));
    const r = await createDataForSeoSerpProvider(opts(s)).search({ ...serpArgs, subjectDomain: "blog.acmerunning.com" }, makeCtx().ctx);
    expect(r.status === "ok" && r.data.subject.rank).toBe(2);
  });

  it("returns no_data (with cost recorded) when the SERP has no items", async () => {
    const empty = fixture<{ tasks: Array<{ result: Array<{ items: unknown }> }> }>("dfs-serp-organic.json");
    empty.tasks[0]!.result[0]!.items = null;
    const s = await serve((_req, res) => reply(res, 200, empty));
    const { ctx, budget } = makeCtx();
    const r = await createDataForSeoSerpProvider(opts(s)).search(serpArgs, ctx);
    expect(r).toMatchObject({ status: "unavailable", reason: "no_data" });
    expect(budget.recorded[0]).toMatchObject({ costUsd: 0.002, estimated: false, outcome: "unavailable" });
  });

  it("marks the cost as estimated when DataForSEO returns no cost figure", async () => {
    const noCost = fixture<{ cost?: number; tasks: Array<{ cost?: number }> }>("dfs-serp-organic.json");
    delete noCost.cost;
    delete noCost.tasks[0]!.cost;
    const s = await serve((_req, res) => reply(res, 200, noCost));
    const { ctx, budget } = makeCtx();
    const r = await createDataForSeoSerpProvider(opts(s)).search(serpArgs, ctx);
    expect(r.status).toBe("ok");
    expect(budget.recorded[0]).toMatchObject({ estimated: true, costUsd: estimateUsd("dataforseo", PRICE_OPS.dfsSerpOrganic, 3) });
  });

  it("rejects an empty query or location before any budget call or request", async () => {
    const s = await serve((_req, res) => reply(res, 200, {}));
    const { ctx, budget } = makeCtx();
    const p = createDataForSeoSerpProvider(opts(s));
    expect(await p.search({ ...serpArgs, query: "   " }, ctx)).toMatchObject({ status: "error", retryable: false });
    expect(await p.search({ ...serpArgs, location: " " }, ctx)).toMatchObject({ status: "error", retryable: false });
    expect(s.requests).toHaveLength(0);
    expect(budget.reserved).toHaveLength(0);
  });
});

describe("DataForSEO ranked keywords and keyword metrics", () => {
  it("maps ranked keywords: bucket counts for the whole target, branded share for the returned sample", async () => {
    const s = await serve((_req, res) => reply(res, 200, fixture("dfs-ranked-keywords.json")));
    const { ctx, budget } = makeCtx();
    const r = await createDataForSeoKeywordProvider(opts(s)).rankedKeywords(rankedArgs, ctx);
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.data).toMatchObject({ target: "acmerunning.com", location: "United States", total: 240, top3: 8, top10: 28, top20: 58, brandedShare: 0.5 });
    // Sorted by rank; the paid item and the item without a rank are skipped, never invented.
    expect(r.data.items.map((i) => [i.keyword, i.rank, i.branded, i.volume])).toEqual([
      ["acme running shoes", 1, true, 880],
      ["AcmeRunning reviews", 2, true, null],
      ["running store austin", 4, false, 1900],
      ["trail running shoes", 9, false, 33100],
    ]);
    expect(r.data.items[0]!.url).toBe("https://www.acmerunning.com/shoes/");
    expect(r.provenance.note).toContain("returned sample of 4");
    expect(s.requests[0]!.path).toBe("/dataforseo_labs/google/ranked_keywords/live");
    expect(s.requests[0]!.json).toEqual([{ target: "acmerunning.com", location_name: "United States", language_code: "en", limit: 100 }]);
    expect(budget.reserved[0]!.estimatedUsd).toBeCloseTo(0.02, 8);
    expect(budget.recorded[0]).toMatchObject({ costUsd: 0.0124, estimated: false, outcome: "ok", units: 100 });
  });

  it("clamps the limit to 1..1000", async () => {
    const s = await serve((_req, res) => reply(res, 200, fixture("dfs-ranked-keywords.json")));
    const p = createDataForSeoKeywordProvider(opts(s));
    await p.rankedKeywords({ ...rankedArgs, limit: 50_000 }, makeCtx().ctx);
    await p.rankedKeywords({ ...rankedArgs, limit: 0 }, makeCtx().ctx);
    expect((s.requests[0]!.json as Array<{ limit: number }>)[0]!.limit).toBe(1000);
    expect((s.requests[1]!.json as Array<{ limit: number }>)[0]!.limit).toBe(1);
  });

  it("returns no_data, not zero rankings, when DataForSEO has no ranked keywords for the domain", async () => {
    const empty = fixture<{ tasks: Array<{ result: Array<{ total_count: number; items: unknown }> }> }>("dfs-ranked-keywords.json");
    empty.tasks[0]!.result[0]!.total_count = 0;
    empty.tasks[0]!.result[0]!.items = null;
    const s = await serve((_req, res) => reply(res, 200, empty));
    const r = await createDataForSeoKeywordProvider(opts(s)).rankedKeywords(rankedArgs, makeCtx().ctx);
    expect(r).toMatchObject({ status: "unavailable", reason: "no_data" });
    expect(r.status === "unavailable" && r.message).toContain("does not mean");
  });

  it("counts buckets from the sample when the response has no bucket metrics, and says so", async () => {
    const f = fixture<{ tasks: Array<{ result: Array<{ metrics: unknown }> }> }>("dfs-ranked-keywords.json");
    f.tasks[0]!.result[0]!.metrics = {};
    const s = await serve((_req, res) => reply(res, 200, f));
    const r = await createDataForSeoKeywordProvider(opts(s)).rankedKeywords(rankedArgs, makeCtx().ctx);
    expect(r.status === "ok" && [r.data.top3, r.data.top10, r.data.top20]).toEqual([2, 4, 4]);
    expect(r.status === "ok" && r.provenance.note).toContain("returned sample only");
  });

  it("leaves brandedShare null when the domain label is too short to make a brand token", async () => {
    const s = await serve((_req, res) => reply(res, 200, fixture("dfs-ranked-keywords.json")));
    const r = await createDataForSeoKeywordProvider(opts(s)).rankedKeywords({ ...rankedArgs, target: "ab.com" }, makeCtx().ctx);
    expect(r.status === "ok" && r.data.brandedShare).toBeNull();
    expect(r.status === "ok" && r.data.items.every((i) => i.branded === undefined)).toBe(true);
  });

  it("maps keyword metrics with null (never 0) for absent volumes and sends a clean keyword list", async () => {
    const s = await serve((_req, res) => reply(res, 200, fixture("dfs-search-volume.json")));
    const { ctx, budget } = makeCtx();
    const tooLong = "x".repeat(81);
    const tooManyWords = "one two three four five six seven eight nine ten eleven";
    const r = await createDataForSeoKeywordProvider(opts(s)).keywordMetrics({ ...metricsArgs, keywords: [...metricsArgs.keywords, tooLong, tooManyWords, ""] }, ctx);
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.data.location).toBe("United States");
    expect(r.data.items).toEqual([
      { keyword: "running shoes", volume: 673000, cpc: 1.31, competition: 0.87 },
      { keyword: "obscure keyword xyz", volume: null, cpc: null, competition: null },
      { keyword: "missing keyword", volume: null, cpc: null, competition: null },
    ]);
    expect(r.provenance.note).toContain("never shown as 0");
    expect(r.provenance.note).toContain("2 keyword(s) were skipped");
    expect(s.requests[0]!.path).toBe("/keywords_data/google_ads/search_volume/live");
    expect(s.requests[0]!.json).toEqual([{ keywords: ["running shoes", "obscure keyword xyz", "missing keyword"], location_name: "United States", language_code: "en" }]);
    expect(budget.recorded[0]).toMatchObject({ operation: PRICE_OPS.dfsSearchVolume, costUsd: 0.09, estimated: false, outcome: "ok" });
  });

  it("refuses a keyword list with nothing usable, without a request", async () => {
    const s = await serve((_req, res) => reply(res, 200, {}));
    const r = await createDataForSeoKeywordProvider(opts(s)).keywordMetrics({ ...metricsArgs, keywords: ["", "  ", "y".repeat(90)] }, makeCtx().ctx);
    expect(r).toMatchObject({ status: "error", retryable: false });
    expect(s.requests).toHaveLength(0);
  });
});

describe("DataForSEO backlinks summary", () => {
  it("maps the summary and labels it a third-party estimate", async () => {
    const s = await serve((_req, res) => reply(res, 200, fixture("dfs-backlinks-summary.json")));
    const { ctx, budget } = makeCtx();
    const r = await createDataForSeoBacklinkProvider(opts(s)).summary(backlinkArgs, ctx);
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.data).toEqual({ target: "acmerunning.com", referringDomains: 410, backlinks: 15234, rank: 312, spamShare: null, label: "third_party_estimate" });
    expect(r.provenance.note).toContain("Third-party link index estimate");
    expect(s.requests[0]!.path).toBe("/backlinks/summary/live");
    expect(s.requests[0]!.json).toEqual([{ target: "acmerunning.com", include_subdomains: true }]);
    expect(budget.reserved[0]).toMatchObject({ capability: "backlinks" });
    expect(budget.recorded[0]).toMatchObject({ costUsd: 0.024036, estimated: false, outcome: "ok" });
  });

  it("falls back to referring_domains and reports missing figures as null, not 0", async () => {
    const f = fixture<{ tasks: Array<{ result: Array<Record<string, unknown>> }> }>("dfs-backlinks-summary.json");
    delete f.tasks[0]!.result[0]!.referring_main_domains;
    delete f.tasks[0]!.result[0]!.rank;
    delete f.tasks[0]!.result[0]!.backlinks;
    const s = await serve((_req, res) => reply(res, 200, f));
    const r = await createDataForSeoBacklinkProvider(opts(s)).summary(backlinkArgs, makeCtx().ctx);
    expect(r.status === "ok" && r.data).toMatchObject({ referringDomains: 640, backlinks: null, rank: null });
  });

  it("maps access denied (40204) to unauthorized with the Backlinks subscription message", async () => {
    const s = await serve((_req, res) => reply(res, 200, taskReply(40204, "Access denied. Activate your subscription.")));
    const r = await createDataForSeoBacklinkProvider(opts(s)).summary(backlinkArgs, makeCtx().ctx);
    expect(r).toMatchObject({ status: "unavailable", reason: "unauthorized" });
    expect(r.status === "unavailable" && r.message).toContain("Backlinks API subscription is not active");
  });

  it("uses the generic subscription message for 40204 on the other APIs", async () => {
    const s = await serve((_req, res) => reply(res, 200, taskReply(40204, "Access denied.")));
    const r = await createDataForSeoSerpProvider(opts(s)).search(serpArgs, makeCtx().ctx);
    expect(r.status === "unavailable" && r.message).toContain("subscription for it is not active");
    expect(r.status === "unavailable" && r.message).not.toContain("Backlinks");
  });
});

describe("DataForSEO task status codes (kept apart from the HTTP status)", () => {
  const cases: Array<{ code: number; expected: Record<string, unknown> }> = [
    { code: 40100, expected: { status: "unavailable", reason: "unauthorized" } },
    { code: 40101, expected: { status: "error", retryable: true } },
    { code: 40102, expected: { status: "unavailable", reason: "no_data" } },
    { code: 40200, expected: { status: "unavailable", reason: "quota_exhausted" } },
    { code: 40210, expected: { status: "unavailable", reason: "quota_exhausted" } },
    { code: 40201, expected: { status: "unavailable", reason: "unauthorized" } },
    { code: 40203, expected: { status: "unavailable", reason: "quota_exhausted" } },
    { code: 40207, expected: { status: "unavailable", reason: "unauthorized" } },
    { code: 40501, expected: { status: "error", retryable: false } },
    { code: 50000, expected: { status: "error", retryable: true } },
    { code: 50301, expected: { status: "error", retryable: true } },
  ];
  for (const c of cases) {
    it(`maps task status ${c.code}`, async () => {
      const s = await serve((_req, res) => reply(res, 200, taskReply(c.code, "Some message", 0.002)));
      const { ctx, budget } = makeCtx();
      const r = await createDataForSeoSerpProvider(opts(s)).search(serpArgs, ctx);
      expect(r).toMatchObject(c.expected);
      // Billable failures (and no-data answers) still record the cost DataForSEO reports.
      expect(budget.recorded[0]).toMatchObject({ costUsd: 0.002, estimated: false });
    });
  }

  it("40100 and 40101 are NOT treated alike: 40101 is a search-engine error, not an authentication error", async () => {
    const s = await serve((_req, res) => reply(res, 200, taskReply(40101, "Internal SE error")));
    const r = await createDataForSeoSerpProvider(opts(s)).search(serpArgs, makeCtx().ctx);
    expect(r.status).toBe("error");
  });

  it("insufficient balance is quota_exhausted whether it arrives as task status or over HTTP 402", async () => {
    const s = await serve((_req, res) => reply(res, 402, { status_code: 40200, status_message: "Payment Required." }));
    const r = await createDataForSeoSerpProvider(opts(s)).search(serpArgs, makeCtx().ctx);
    expect(r).toMatchObject({ status: "unavailable", reason: "quota_exhausted" });
    expect(r.status === "unavailable" && r.message).toContain("balance");
  });

  it("a top-level non-20000 status is an error even when HTTP is 200", async () => {
    const s = await serve((_req, res) => reply(res, 200, { status_code: 50000, status_message: "Internal Error.", tasks: [] }));
    expect(await createDataForSeoSerpProvider(opts(s)).search(serpArgs, makeCtx().ctx)).toMatchObject({ status: "error", retryable: true });
  });
});

describe("DataForSEO failure modes, every method", () => {
  for (const call of CALLS) {
    describe(call.name, () => {
      it("missing credentials: unavailable(no_credentials), zero requests, no budget reservation, names only", async () => {
        const s = await serve((_req, res) => reply(res, 200, {}));
        const { ctx, budget } = makeCtx();
        const r = await call.run({ env: {}, baseUrl: s.baseUrl }, ctx);
        expect(r).toMatchObject({ status: "unavailable", reason: "no_credentials" });
        expect(r.status === "unavailable" && r.message).toContain("DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD");
        expect(s.requests).toHaveLength(0);
        expect(budget.reserved).toHaveLength(0);
        expect(budget.recorded).toHaveLength(0);
      });

      it("reports only the missing variable when one of two is set", async () => {
        const s = await serve((_req, res) => reply(res, 200, {}));
        const r = await call.run({ env: { DATAFORSEO_LOGIN: DFS_ENV.DATAFORSEO_LOGIN }, baseUrl: s.baseUrl }, makeCtx().ctx);
        expect(r.status === "unavailable" && r.message).toContain("DATAFORSEO_PASSWORD");
        expect(r.status === "unavailable" && r.message).not.toContain("DATAFORSEO_LOGIN");
        expect(s.requests).toHaveLength(0);
      });

      it("reads credentials at call time, not at construction", async () => {
        const s = await serve((_req, res) => reply(res, 200, {}));
        const env: Record<string, string | undefined> = {};
        const { ctx } = makeCtx();
        expect((await call.run({ env, baseUrl: s.baseUrl }, ctx)).status).toBe("unavailable");
        env.DATAFORSEO_LOGIN = DFS_ENV.DATAFORSEO_LOGIN;
        env.DATAFORSEO_PASSWORD = DFS_ENV.DATAFORSEO_PASSWORD;
        const r = await call.run({ env, baseUrl: s.baseUrl }, ctx);
        expect(s.requests.length).toBe(1);
        expect(r.status === "unavailable" && r.reason).not.toBe("no_credentials");
      });

      for (const status of [401, 403]) {
        it(`HTTP ${status}: unauthorized`, async () => {
          const s = await serve((_req, res) => reply(res, status, { status_code: 40100, status_message: "You are not authorized to access this resource." }));
          const { ctx, budget } = makeCtx();
          const r = await call.run(opts(s), ctx);
          expect(r).toMatchObject({ status: "unavailable", reason: "unauthorized" });
          expect(budget.recorded[0]).toMatchObject({ outcome: "unavailable" });
        });
      }

      it("HTTP 429: quota_exhausted", async () => {
        const s = await serve((_req, res) => reply(res, 429, { status_code: 40202, status_message: "Rate limit." }));
        expect(await call.run(opts(s), makeCtx().ctx)).toMatchObject({ status: "unavailable", reason: "quota_exhausted" });
      });

      for (const status of [500, 502, 503]) {
        it(`HTTP ${status}: retryable error`, async () => {
          const s = await serve((_req, res) => reply(res, status, "upstream failure"));
          const { ctx, budget } = makeCtx();
          const r = await call.run(opts(s), ctx);
          expect(r).toMatchObject({ status: "error", retryable: true });
          expect(budget.recorded[0]).toMatchObject({ outcome: "error" });
        });
      }

      it("HTTP 400: non-retryable error", async () => {
        const s = await serve((_req, res) => reply(res, 400, { status_message: "bad" }));
        expect(await call.run(opts(s), makeCtx().ctx)).toMatchObject({ status: "error", retryable: false });
      });

      it("timeout: unavailable(timeout)", async () => {
        const s = await serve(async (_req, res) => {
          await delay(400);
          reply(res, 200, {});
        });
        const r = await call.run(opts(s, { timeoutMs: 60 }), makeCtx().ctx);
        expect(r).toMatchObject({ status: "unavailable", reason: "timeout" });
      });

      it("cancellation through the context signal: non-retryable error", async () => {
        const s = await serve(async (_req, res) => {
          await delay(400);
          reply(res, 200, {});
        });
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 40);
        const r = await call.run(opts(s), makeCtx(new FakeBudget(), controller.signal).ctx);
        expect(r).toMatchObject({ status: "error", retryable: false });
      });

      it("malformed JSON on HTTP 200: retryable error", async () => {
        const s = await serve((_req, res) => reply(res, 200, "<html>this is not json"));
        const r = await call.run(opts(s), makeCtx().ctx);
        expect(r).toMatchObject({ status: "error", retryable: true });
        expect(r.status === "error" && r.message).toContain("not valid JSON");
      });

      it("valid JSON of an unexpected shape: non-retryable error", async () => {
        const s = await serve((_req, res) => reply(res, 200, { hello: "world" }));
        expect(await call.run(opts(s), makeCtx().ctx)).toMatchObject({ status: "error", retryable: false });
      });

      it("budget refusal: unavailable(budget_exceeded), zero requests", async () => {
        const s = await serve((_req, res) => reply(res, 200, {}));
        const { ctx, budget } = makeCtx(new FakeBudget(DAILY_CAP_REFUSAL));
        const r = await call.run(opts(s), ctx);
        expect(r).toMatchObject({ status: "unavailable", reason: "budget_exceeded", message: DAILY_CAP_REFUSAL.message });
        expect(s.requests).toHaveLength(0);
        expect(budget.reserved).toHaveLength(1);
        expect(budget.recorded).toHaveLength(0);
      });

      it("kill switch: unavailable(disabled), zero requests", async () => {
        const s = await serve((_req, res) => reply(res, 200, {}));
        const r = await call.run(opts(s), makeCtx(new FakeBudget(KILL_SWITCH_REFUSAL)).ctx);
        expect(r).toMatchObject({ status: "unavailable", reason: "disabled" });
        expect(s.requests).toHaveLength(0);
      });

      it("never leaks the login, password or Basic token, even when the server echoes them back", async () => {
        const echo = `upstream echo: Authorization: Basic ${DFS_BASIC} login=${DFS_ENV.DATAFORSEO_LOGIN} password=${DFS_ENV.DATAFORSEO_PASSWORD}`;
        const handlers: MockHandler[] = [
          (_r, res) => reply(res, 401, { status_code: 40100, status_message: echo }),
          (_r, res) => reply(res, 500, echo),
          (_r, res) => reply(res, 400, echo),
          (_r, res) => reply(res, 200, taskReply(40501, echo)),
          (_r, res) => reply(res, 200, taskReply(40100, echo)),
          (_r, res) => reply(res, 200, { status_code: 40501, status_message: echo }),
        ];
        for (const h of handlers) {
          const s = await serve(h);
          const r = await call.run(opts(s), makeCtx().ctx);
          const text = allText(r);
          expect(text).not.toContain(DFS_ENV.DATAFORSEO_PASSWORD);
          expect(text).not.toContain(DFS_ENV.DATAFORSEO_LOGIN);
          expect(text).not.toContain(DFS_BASIC);
        }
      });
    });
  }
});

describe("status()", () => {
  const providers = [
    { name: "serp", make: (o: DataForSeoOptions) => createDataForSeoSerpProvider(o), capability: "serp" },
    { name: "keywords", make: (o: DataForSeoOptions) => createDataForSeoKeywordProvider(o), capability: "keywords" },
    { name: "backlinks", make: (o: DataForSeoOptions) => createDataForSeoBacklinkProvider(o), capability: "backlinks" },
  ];
  for (const p of providers) {
    it(`${p.name}: lists missing variable NAMES only, is paid, explains cost and links the docs`, () => {
      const missing = p.make({ env: {} }).status();
      expect(missing).toMatchObject({ capability: p.capability, configured: false, missing: ["DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"], paid: true });
      expect(missing.costModel.length).toBeGreaterThan(30);
      expect(missing.docs).toMatch(/^https:\/\/docs\.dataforseo\.com\//);
      const configured = p.make({ env: DFS_ENV }).status();
      expect(configured).toMatchObject({ configured: true, missing: [] });
      expect(allText(configured)).not.toContain(DFS_ENV.DATAFORSEO_PASSWORD);
      expect(allText(configured)).not.toContain(DFS_ENV.DATAFORSEO_LOGIN);
    });
  }

  it("the backlinks cost model warns that the API needs its own subscription", () => {
    expect(createDataForSeoBacklinkProvider({ env: {} }).status().costModel).toMatch(/own DataForSEO subscription/);
  });
});

describe("pure helpers", () => {
  it("mapLocation normalises commas, expands US and UK, and supports a code override", () => {
    expect(mapLocation("Texas,United States")).toEqual({ location_name: "Texas,United States" });
    expect(mapLocation("Austin, Texas, United States")).toEqual({ location_name: "Austin,Texas,United States" });
    expect(mapLocation("Texas, US")).toEqual({ location_name: "Texas,United States" });
    expect(mapLocation("UK")).toEqual({ location_name: "United Kingdom" });
    expect(mapLocation("code:2840")).toEqual({ location_code: 2840 });
    expect(mapLocation("1026201")).toEqual({ location_code: 1026201 });
    expect(mapLocation("   ")).toBeNull();
  });

  it("normaliseDepth rounds up to a multiple of 10 within 10..100", () => {
    expect([1, 10, 11, 25, 99, 100, 101, 5000, Number.NaN].map(normaliseDepth)).toEqual([10, 10, 20, 30, 100, 100, 100, 100, 10]);
  });

  it("languageCode keeps the primary subtag and the Chinese variants", () => {
    expect([languageCode("en-US"), languageCode("FR"), languageCode("zh_tw"), languageCode("zh-cn"), languageCode("")]).toEqual(["en", "fr", "zh-TW", "zh-CN", "en"]);
  });

  it("brand heuristic: second-level label, letters and digits only, at least 3 characters", () => {
    expect(brandTokenFromDomain("www.my-brand.co.uk")).toBe("mybrand");
    expect(brandTokenFromDomain("https://Acme-Running.com/shop")).toBe("acmerunning");
    expect(brandTokenFromDomain("ab.com")).toBeNull();
    expect(brandTokenFromDomain("localhost")).toBeNull();
  });

  it("branded keywords: long tokens match as substrings, short tokens only as whole words", () => {
    expect(isBrandedKeyword("blue bottle coffee near me", "bluebottle")).toBe(true);
    expect(isBrandedKeyword("AcmeRunning reviews", "acmerunning")).toBe(true);
    expect(isBrandedKeyword("running shoes", "acmerunning")).toBe(false);
    expect(isBrandedKeyword("nike shoes sale", "nike")).toBe(true);
    expect(isBrandedKeyword("nikeland tours", "nike")).toBe(false);
    expect(isBrandedKeyword("cargo shorts", "car")).toBe(false);
    expect(isBrandedKeyword("anything", null)).toBe(false);
  });
});

describe("repo style for the files in this module", () => {
  const files = ["dataforseo.ts", "pricebook.ts"];
  for (const f of files) {
    it(`${f} has no dashes, console calls or any`, () => {
      const src = readFileSync(path.join(process.cwd(), "src/engine/providers", f), "utf8");
      expect(src).not.toMatch(new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`));
      expect(src).not.toMatch(/console\./);
      expect(src).not.toMatch(/:\s*any\b|\bas any\b|<any>/);
    });
  }
});
