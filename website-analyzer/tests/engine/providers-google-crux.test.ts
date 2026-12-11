import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import notFound from "./fixtures/providers/google/crux-not-found.json";
import record from "./fixtures/providers/google/crux-record.json";
import { createCruxProvider, mapCruxRecord, CRUX_NO_DATA_MESSAGE } from "@/engine/providers/google-crux";
import type { BudgetDecision, BudgetGate, ProviderContext } from "@/engine/providers/types";

const KEY = "AIzaCruxFixtureKey-987654321";
const NOW = "2026-12-07T12:00:00.000Z";

type Seen = { method?: string; url: string; headers: http.IncomingHttpHeaders; body: string };
type Mock = { baseUrl: string; seen: Seen[]; close(): Promise<void> };
let mocks: Mock[] = [];
afterEach(async () => {
  await Promise.all(mocks.map((m) => m.close()));
  mocks = [];
});

async function mock(handler: (req: http.IncomingMessage, res: http.ServerResponse, seen: Seen) => void): Promise<Mock> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const entry: Seen = { method: req.method, url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString() };
      seen.push(entry);
      handler(req, res, entry);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const m: Mock = {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/records:queryRecord`,
    seen,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
  mocks.push(m);
  return m;
}

const sendJson = (res: http.ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};

function makeCtx(decision?: BudgetDecision, signal: AbortSignal = new AbortController().signal) {
  const reserved: Array<Parameters<BudgetGate["reserve"]>[0]> = [];
  const recorded: Array<Parameters<BudgetGate["record"]>[0]> = [];
  const budget: BudgetGate = {
    reserve: async (args) => {
      reserved.push(args);
      return decision ?? { ok: true, release: () => undefined };
    },
    record: async (args) => void recorded.push(args),
  };
  const ctx: ProviderContext = { signal, budget, now: () => NOW };
  return { ctx, reserved, recorded };
}

const provider = (m: Mock, env: Record<string, string | undefined> = { CRUX_API_KEY: KEY }, extra: { timeoutMs?: number } = {}) => createCruxProvider({ env, baseUrl: m.baseUrl, ...extra });
const dump = (v: unknown) => JSON.stringify(v);

describe("CrUX provider: request", () => {
  it("POSTs a url query with the form factor, the five metrics and the key as a query parameter", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, record));
    const { ctx } = makeCtx();
    await provider(m).query({ target: "https://example.test/", scope: "url", device: "mobile" }, ctx);
    expect(m.seen).toHaveLength(1);
    expect(m.seen[0].method).toBe("POST");
    expect(new URL(m.seen[0].url, "http://x").searchParams.get("key")).toBe(KEY);
    expect(m.seen[0].headers["content-type"]).toContain("application/json");
    expect(JSON.parse(m.seen[0].body)).toEqual({
      url: "https://example.test/",
      formFactor: "PHONE",
      metrics: ["largest_contentful_paint", "interaction_to_next_paint", "cumulative_layout_shift", "first_contentful_paint", "experimental_time_to_first_byte"],
    });
  });

  it("queries the origin for origin scope, normalising a full URL to its origin", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, record));
    const { ctx } = makeCtx();
    await provider(m).query({ target: "https://example.test/products/shirt?x=1", scope: "origin", device: "desktop" }, ctx);
    const body = JSON.parse(m.seen[0].body);
    expect(body.origin).toBe("https://example.test");
    expect(body.url).toBeUndefined();
    expect(body.formFactor).toBe("DESKTOP");
  });

  it("omits formFactor for all form factors", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, record));
    const { ctx } = makeCtx();
    const result = await provider(m).query({ target: "https://example.test", scope: "origin", device: "all" }, ctx);
    expect("formFactor" in JSON.parse(m.seen[0].body)).toBe(false);
    if (result.status !== "ok") throw new Error("expected ok");
    expect(result.data.formFactor).toBe("ALL");
    expect(result.provenance.device).toBeUndefined();
  });
});

describe("CrUX provider: mapping", () => {
  it("maps histograms, string and numeric p75, the collection period and the verdict", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, record));
    const { ctx } = makeCtx();
    const result = await provider(m).query({ target: "https://example.test/", scope: "url", device: "mobile" }, ctx);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data).toMatchObject({ scope: "url", target: "https://example.test/", formFactor: "PHONE", period: { firstDate: "2026-10-26", lastDate: "2026-11-22" }, passesCoreWebVitals: true });
    expect(result.data.metrics.lcp).toEqual({ p75: 2300, good: 0.7423, needsImprovement: 0.1712, poor: 0.0865, category: "good" });
    expect(result.data.metrics.cls).toEqual({ p75: 0.05, good: 0.8812, needsImprovement: 0.0712, poor: 0.0476, category: "good" }); // "0.05" was a string
    expect(result.data.metrics.inp.p75).toBe(190);
    expect(result.data.metrics.fcp.p75).toBe(1722);
    expect(result.data.metrics.ttfb).toMatchObject({ p75: 640, category: "good" });
    expect(result.provenance).toMatchObject({ mode: "live", provider: "crux", providerVersion: "v1", collectedAt: NOW, device: "mobile" });
    expect(result.provenance.method).toContain("url-level");
  });

  it("accepts p75 as a number or a string for any metric", () => {
    const mk = (cls: unknown, lcp: unknown) => ({
      record: { metrics: { cumulative_layout_shift: { percentiles: { p75: cls } }, largest_contentful_paint: { percentiles: { p75: lcp } } }, collectionPeriod: record.record.collectionPeriod },
    });
    const a = mapCruxRecord(mk("0.12", "2600"), { target: "t", scope: "origin", formFactor: "ALL" });
    const b = mapCruxRecord(mk(0.12, 2600), { target: "t", scope: "origin", formFactor: "ALL" });
    expect(a?.metrics.cls.p75).toBe(0.12);
    expect(a?.metrics.cls.category).toBe("needs-improvement");
    expect(a?.metrics.lcp.p75).toBe(2600);
    expect(a).toEqual(b);
  });

  it("leaves absent metrics null and the verdict null rather than guessing", () => {
    const partial = { record: { metrics: { largest_contentful_paint: record.record.metrics.largest_contentful_paint, cumulative_layout_shift: record.record.metrics.cumulative_layout_shift }, collectionPeriod: record.record.collectionPeriod } };
    const field = mapCruxRecord(partial, { target: "t", scope: "url", formFactor: "PHONE" });
    expect(field?.metrics.inp).toEqual({ p75: null, good: null, needsImprovement: null, poor: null, category: null });
    expect(field?.passesCoreWebVitals).toBeNull();
  });

  it("flags a failing Core Web Vital", () => {
    const poor = { record: { ...record.record, metrics: { ...record.record.metrics, largest_contentful_paint: { ...record.record.metrics.largest_contentful_paint, percentiles: { p75: 4500 } } } } };
    const field = mapCruxRecord(poor, { target: "t", scope: "url", formFactor: "PHONE" });
    expect(field?.metrics.lcp.category).toBe("poor");
    expect(field?.passesCoreWebVitals).toBe(false);
  });

  it("applies the 2500 / 200 / 0.1 good thresholds inclusively", () => {
    const edge = { record: { ...record.record, metrics: { ...record.record.metrics, largest_contentful_paint: { percentiles: { p75: 2500 } }, interaction_to_next_paint: { percentiles: { p75: 200 } }, cumulative_layout_shift: { percentiles: { p75: "0.10" } } } } };
    expect(mapCruxRecord(edge, { target: "t", scope: "url", formFactor: "PHONE" })?.passesCoreWebVitals).toBe(true);
    const over = { record: { ...record.record, metrics: { ...record.record.metrics, cumulative_layout_shift: { percentiles: { p75: "0.11" } } } } };
    expect(mapCruxRecord(over, { target: "t", scope: "url", formFactor: "PHONE" })?.passesCoreWebVitals).toBe(false);
  });

  it("returns null for a record without a collection period or metrics", () => {
    expect(mapCruxRecord({ record: { metrics: record.record.metrics } }, { target: "t", scope: "url", formFactor: "ALL" })).toBeNull();
    expect(mapCruxRecord({ record: { collectionPeriod: record.record.collectionPeriod } }, { target: "t", scope: "url", formFactor: "ALL" })).toBeNull();
    expect(mapCruxRecord({}, { target: "t", scope: "url", formFactor: "ALL" })).toBeNull();
  });

  it("reports a record that cannot be mapped as a non-retryable error", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, { record: { metrics: {} } }));
    const { ctx } = makeCtx();
    expect(await provider(m).query({ target: "https://example.test/", scope: "url", device: "mobile" }, ctx)).toMatchObject({ status: "error", retryable: false });
  });
});

describe("CrUX provider: no data", () => {
  it("turns a 404 into unavailable no_data with the plain-language message", async () => {
    const m = await mock((_req, res) => sendJson(res, 404, notFound));
    const { ctx } = makeCtx();
    const result = await provider(m).query({ target: "https://tiny.example.test/", scope: "url", device: "mobile" }, ctx);
    expect(result).toEqual({ status: "unavailable", reason: "no_data", provider: "crux", message: "No field data is available for this site. This is normal for sites without enough Chrome traffic." });
    expect(CRUX_NO_DATA_MESSAGE).toBe(result.status === "unavailable" ? result.message : "");
  });

  it("does not silently retry at origin scope when the URL has no data", async () => {
    const m = await mock((_req, res) => sendJson(res, 404, notFound));
    const { ctx } = makeCtx();
    await provider(m).query({ target: "https://tiny.example.test/page", scope: "url", device: "mobile" }, ctx);
    expect(m.seen).toHaveLength(1);
    expect("origin" in JSON.parse(m.seen[0].body)).toBe(false);
  });
});

describe("CrUX provider: credentials and budget", () => {
  it("prefers CRUX_API_KEY and falls back to PAGESPEED_API_KEY", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, record));
    const { ctx } = makeCtx();
    await provider(m, { CRUX_API_KEY: "crux-key-aaaa", PAGESPEED_API_KEY: "psi-key-bbbb" }).query({ target: "https://example.test/", scope: "url", device: "mobile" }, ctx);
    expect(new URL(m.seen[0].url, "http://x").searchParams.get("key")).toBe("crux-key-aaaa");
    await provider(m, { PAGESPEED_API_KEY: "psi-key-bbbb" }).query({ target: "https://example.test/", scope: "url", device: "mobile" }, ctx);
    expect(new URL(m.seen[1].url, "http://x").searchParams.get("key")).toBe("psi-key-bbbb");
    await provider(m, { CRUX_API_KEY: "  ", PAGESPEED_API_KEY: "psi-key-bbbb" }).query({ target: "https://example.test/", scope: "url", device: "mobile" }, ctx);
    expect(new URL(m.seen[2].url, "http://x").searchParams.get("key")).toBe("psi-key-bbbb");
  });

  it("returns no_credentials with zero requests when neither key is set", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, record));
    const { ctx, reserved } = makeCtx();
    expect(await provider(m, {}).query({ target: "https://example.test/", scope: "url", device: "mobile" }, ctx)).toMatchObject({ status: "unavailable", reason: "no_credentials", provider: "crux" });
    expect(m.seen).toHaveLength(0);
    expect(reserved).toHaveLength(0);
  });

  it("refuses a target that is not an http(s) URL without a request", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, record));
    const { ctx } = makeCtx();
    for (const target of ["example.test", "ftp://example.test", ""]) {
      expect(await provider(m).query({ target, scope: "origin", device: "mobile" }, ctx)).toMatchObject({ status: "unavailable", reason: "unsupported" });
    }
    expect(m.seen).toHaveLength(0);
  });

  it("goes through the budget gate as a free call and records the outcome", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, record));
    const { ctx, reserved, recorded } = makeCtx();
    await provider(m).query({ target: "https://example.test/", scope: "url", device: "mobile" }, ctx);
    expect(reserved).toEqual([{ provider: "crux", operation: "queryRecord", capability: "psi", estimatedUsd: 0, units: undefined }]);
    expect(recorded[0]).toMatchObject({ provider: "crux", costUsd: 0, estimated: false, outcome: "ok" });
  });

  it("records a 404 as unavailable usage, not an error", async () => {
    const m = await mock((_req, res) => sendJson(res, 404, notFound));
    const { ctx, recorded } = makeCtx();
    await provider(m).query({ target: "https://example.test/", scope: "url", device: "mobile" }, ctx);
    expect(recorded[0].outcome).toBe("unavailable");
  });

  it("honours budget refusals with zero requests", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, record));
    const kill = makeCtx({ ok: false, reason: "disabled", message: "off" });
    expect(await provider(m).query({ target: "https://example.test/", scope: "url", device: "mobile" }, kill.ctx)).toMatchObject({ status: "unavailable", reason: "disabled" });
    const cap = makeCtx({ ok: false, reason: "scan_cap", message: "scan cap" });
    expect(await provider(m).query({ target: "https://example.test/", scope: "url", device: "mobile" }, cap.ctx)).toMatchObject({ status: "unavailable", reason: "budget_exceeded" });
    expect(m.seen).toHaveLength(0);
  });
});

describe("CrUX provider: failures", () => {
  const run = async (m: Mock, extra: { timeoutMs?: number } = {}) => {
    const { ctx } = makeCtx();
    return provider(m, undefined, extra).query({ target: "https://example.test/", scope: "url", device: "mobile" }, ctx);
  };

  it("maps 401 and 403 to unauthorized", async () => {
    for (const status of [401, 403]) {
      const m = await mock((_req, res) => sendJson(res, status, { error: { code: status, message: "Chrome UX Report API has not been used in project 1 before or it is disabled.", status: "PERMISSION_DENIED" } }));
      expect(await run(m)).toMatchObject({ status: "unavailable", reason: "unauthorized", provider: "crux" });
    }
  });

  it("maps an invalid key (HTTP 400 API_KEY_INVALID) to unauthorized", async () => {
    const m = await mock((_req, res) => sendJson(res, 400, { error: { code: 400, message: "API key not valid. Please pass a valid API key.", details: [{ reason: "API_KEY_INVALID" }] } }));
    expect(await run(m)).toMatchObject({ status: "unavailable", reason: "unauthorized" });
  });

  it("maps 429 to quota_exhausted", async () => {
    const m = await mock((_req, res) => sendJson(res, 429, { error: { code: 429, message: "Quota exceeded", status: "RESOURCE_EXHAUSTED" } }));
    expect(await run(m)).toMatchObject({ status: "unavailable", reason: "quota_exhausted" });
  });

  it("maps 500 to a retryable error", async () => {
    const m = await mock((_req, res) => sendJson(res, 500, { error: { code: 500, message: "Internal error" } }));
    expect(await run(m)).toMatchObject({ status: "error", retryable: true });
  });

  it("maps a hanging server to a timeout", async () => {
    const m = await mock(() => undefined);
    expect(await run(m, { timeoutMs: 120 })).toMatchObject({ status: "unavailable", reason: "timeout" });
  });

  it("maps malformed JSON to an error", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, "{not json"));
    expect((await run(m)).status).toBe("error");
  });

  it("never puts the key in a returned message, even when the server echoes the request", async () => {
    const echoes: Array<(req: http.IncomingMessage, res: http.ServerResponse) => void> = [
      (req, res) => sendJson(res, 500, { error: { message: `failed ${req.url}` } }),
      (req, res) => sendJson(res, 403, { error: { message: `denied for key=${KEY} at ${req.url}` } }),
      (req, res) => sendJson(res, 400, `bad request ${req.url}`),
      (req, res) => sendJson(res, 404, { error: { message: req.url } }),
      (req, res) => sendJson(res, 200, `<html>${req.url}</html>`),
    ];
    for (const handler of echoes) {
      const m = await mock(handler);
      const result = await run(m);
      expect(dump(result)).not.toContain(KEY);
    }
    const dead = { baseUrl: `http://127.0.0.1:1/v1?key=${KEY}`, seen: [], close: async () => undefined } as Mock;
    expect(dump(await run(dead))).not.toContain(KEY);
  });
});

describe("CrUX provider: status", () => {
  it("lists missing variable names only, and is configured by either key", () => {
    expect(createCruxProvider({ env: {} }).status()).toMatchObject({ id: "crux", configured: false, missing: ["CRUX_API_KEY", "PAGESPEED_API_KEY"], paid: false });
    expect(createCruxProvider({ env: { PAGESPEED_API_KEY: KEY } }).status()).toMatchObject({ configured: true, missing: [] });
    const s = createCruxProvider({ env: { CRUX_API_KEY: KEY } }).status();
    expect(s.configured).toBe(true);
    expect(dump(s)).not.toContain(KEY);
  });

  it("states cost, the unverified flag and the docs link", () => {
    const s = createCruxProvider({ env: {} }).status();
    expect(s.costModel).toContain("Free");
    expect(s.costModel).toContain("verifiedAgainstDocs: false");
    expect(s.docs).toBe("https://developer.chrome.com/docs/crux/api");
  });
});
