import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import desktopLhr from "./fixtures/providers/google/lhr-desktop.json";
import mobileLhr from "./fixtures/providers/google/lhr-mobile.json";
import envelope from "./fixtures/providers/google/psi-envelope.json";
import { createPsiProvider, mapPsiField } from "@/engine/providers/google-psi";
import type { BudgetDecision, BudgetGate, ProviderContext } from "@/engine/providers/types";

const KEY = "AIzaFixtureKey-1234567890";
const NOW = "2026-12-07T12:00:00.000Z";
const URL_UNDER_TEST = "https://example.test/";

type Seen = { method?: string; url: string; headers: http.IncomingHttpHeaders };
type Mock = { baseUrl: string; seen: Seen[]; close(): Promise<void> };
let mocks: Mock[] = [];
afterEach(async () => {
  await Promise.all(mocks.map((m) => m.close()));
  mocks = [];
});

async function mock(handler: (req: http.IncomingMessage, res: http.ServerResponse, seen: Seen) => void): Promise<Mock> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    const entry: Seen = { method: req.method, url: req.url ?? "", headers: req.headers };
    seen.push(entry);
    handler(req, res, entry);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const m: Mock = {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/pagespeedonline/v5/runPagespeed`,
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

function psiBody(lhr: unknown, over: Record<string, unknown> = {}) {
  return { ...envelope, lighthouseResult: lhr, ...over };
}

function makeCtx(decision?: BudgetDecision, signal: AbortSignal = new AbortController().signal) {
  const reserved: Array<Parameters<BudgetGate["reserve"]>[0]> = [];
  const recorded: Array<Parameters<BudgetGate["record"]>[0]> = [];
  let released = 0;
  const budget: BudgetGate = {
    reserve: async (args) => {
      reserved.push(args);
      return decision ?? { ok: true, release: () => void (released += 1) };
    },
    record: async (args) => void recorded.push(args),
  };
  const ctx: ProviderContext = { signal, budget, now: () => NOW };
  return { ctx, reserved, recorded, released: () => released };
}

const provider = (m: Mock, env: Record<string, string | undefined> = { PAGESPEED_API_KEY: KEY }, extra: { timeoutMs?: number } = {}) => createPsiProvider({ env, baseUrl: m.baseUrl, ...extra });
const dump = (v: unknown) => JSON.stringify(v);

describe("PSI provider: success mapping", () => {
  it("calls the v5 endpoint with url, strategy, the four categories and the key", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, psiBody(mobileLhr)));
    const { ctx } = makeCtx();
    await provider(m).run({ url: URL_UNDER_TEST, device: "mobile" }, ctx);
    expect(m.seen).toHaveLength(1);
    const u = new URL(m.seen[0].url, "http://x");
    expect(m.seen[0].method).toBe("GET");
    expect(u.pathname).toBe("/pagespeedonline/v5/runPagespeed");
    expect(u.searchParams.get("url")).toBe(URL_UNDER_TEST);
    expect(u.searchParams.get("strategy")).toBe("mobile");
    expect(u.searchParams.getAll("category")).toEqual(["performance", "accessibility", "best-practices", "seo"]);
    expect(u.searchParams.get("key")).toBe(KEY);
  });

  it("maps the lighthouse result to LabPerf (scores x100, conditions from the result, source psi)", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, psiBody(mobileLhr)));
    const { ctx } = makeCtx();
    const result = await provider(m).run({ url: URL_UNDER_TEST, device: "mobile" }, ctx);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const lab = result.data.lab;
    expect(lab.source).toBe("psi");
    expect(lab.device).toBe("mobile");
    expect(lab.url).toBe(URL_UNDER_TEST);
    expect(lab.lighthouseVersion).toBe("13.7.0");
    expect(lab.runs).toBe(1);
    expect(lab.aggregate).toBe("single");
    expect(lab.scores).toEqual({ performance: Math.round(mobileLhr.categories.performance.score * 100), accessibility: 100, bestPractices: 77, seo: 100 });
    expect(lab.metrics.lcpMs).toBe(Math.round(mobileLhr.audits["largest-contentful-paint"].numericValue));
    expect(lab.metrics.cls).toBe(mobileLhr.audits["cumulative-layout-shift"].numericValue);
    expect(lab.metrics.inpMs).toBeNull();
    expect(lab.conditions).toMatchObject({ formFactor: "mobile", throttling: "simulated slow 4G, 4x CPU slowdown", cpuSlowdown: 4 });
    expect(lab.opportunities.length).toBeGreaterThan(0);
  });

  it("maps URL-level field data, undoing PSI's x100 CLS scaling and computing the Core Web Vitals verdict", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, psiBody(mobileLhr)));
    const { ctx } = makeCtx();
    const result = await provider(m).run({ url: URL_UNDER_TEST, device: "mobile" }, ctx);
    if (result.status !== "ok") throw new Error("expected ok");
    const field = result.data.field;
    expect(field).toBeDefined();
    expect(field).toMatchObject({ scope: "url", target: "https://example.test/", formFactor: "PHONE", passesCoreWebVitals: true });
    expect(field?.metrics.lcp).toEqual({ p75: 2100, good: 0.7123, needsImprovement: 0.1812, poor: 0.1065, category: "good" });
    expect(field?.metrics.inp.p75).toBe(180);
    expect(field?.metrics.cls).toEqual({ p75: 0.05, good: 0.9017, needsImprovement: 0.0612, poor: 0.0371, category: "good" });
    expect(field?.metrics.fcp.p75).toBe(1650);
    expect(field?.metrics.ttfb.p75).toBe(620);
    expect(field?.period).toEqual({ firstDate: "2026-11-10", lastDate: "2026-12-07" });
  });

  it("records provenance as live PSI with the method and the derived-period note", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, psiBody(mobileLhr)));
    const { ctx } = makeCtx();
    const result = await provider(m).run({ url: URL_UNDER_TEST, device: "mobile" }, ctx);
    if (result.status !== "ok") throw new Error("expected ok");
    expect(result.provenance).toMatchObject({ mode: "live", provider: "psi", collectedAt: NOW, device: "mobile", sourceUrl: URL_UNDER_TEST });
    expect(result.provenance.providerVersion).toContain("v5");
    expect(result.provenance.method).toContain("simulated slow 4G, 4x CPU slowdown");
    expect(result.provenance.note).toContain("28-day");
  });

  it("uses the desktop strategy and desktop conditions, and never labels them as mobile", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, psiBody(desktopLhr)));
    const { ctx } = makeCtx();
    const result = await provider(m).run({ url: URL_UNDER_TEST, device: "desktop" }, ctx);
    expect(new URL(m.seen[0].url, "http://x").searchParams.get("strategy")).toBe("desktop");
    if (result.status !== "ok") throw new Error("expected ok");
    expect(result.data.lab.device).toBe("desktop");
    expect(result.data.lab.conditions.formFactor).toBe("desktop");
    expect(result.data.lab.conditions.throttling).toBe("simulated dense 4G, no CPU slowdown");
    expect(result.data.field?.formFactor).toBe("DESKTOP");
  });

  it("refuses a result that ran in the other form factor", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, psiBody(desktopLhr)));
    const { ctx } = makeCtx();
    const result = await provider(m).run({ url: URL_UNDER_TEST, device: "mobile" }, ctx);
    expect(result.status).toBe("error");
    if (result.status === "error") expect(result.message).toMatch(/desktop result for a mobile request/);
  });

  it("reports a Lighthouse runtime error as a non-retryable error", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, psiBody({ ...mobileLhr, runtimeError: { code: "FAILED_DOCUMENT_REQUEST", message: "boom" } })));
    const { ctx } = makeCtx();
    const result = await provider(m).run({ url: URL_UNDER_TEST, device: "mobile" }, ctx);
    expect(result).toMatchObject({ status: "error", retryable: false });
  });

  it("reports a response without lighthouseResult as an error", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, { kind: "pagespeedonline#result" }));
    const { ctx } = makeCtx();
    expect((await provider(m).run({ url: URL_UNDER_TEST, device: "mobile" }, ctx)).status).toBe("error");
  });
});

describe("PSI field data selection", () => {
  const call = (body: Record<string, unknown>, device: "mobile" | "desktop" = "mobile") => mapPsiField(body, device, NOW);

  it("falls back to origin data when URL-level data is absent", () => {
    const rest: Partial<typeof envelope> = { ...envelope };
    delete rest.loadingExperience;
    const field = call(rest);
    expect(field).toMatchObject({ scope: "origin", target: "https://example.test", formFactor: "PHONE" });
    expect(field?.metrics.lcp.p75).toBe(3400);
    expect(field?.metrics.cls.p75).toBe(0.14);
    expect(field?.passesCoreWebVitals).toBe(false);
  });

  it("labels a loadingExperience flagged origin_fallback as origin scope", () => {
    const field = call({ ...envelope, loadingExperience: { ...envelope.loadingExperience, origin_fallback: true } });
    expect(field?.scope).toBe("origin");
    expect(field?.target).toBe("https://example.test");
  });

  it("returns undefined when neither block has metrics", () => {
    expect(call({ loadingExperience: { id: "https://example.test/" }, originLoadingExperience: { metrics: {} } })).toBeUndefined();
    expect(call({})).toBeUndefined();
  });

  it("gives a null verdict when a Core Web Vital is missing and false when one is poor", () => {
    const withoutInp: Partial<typeof envelope.loadingExperience.metrics> = { ...envelope.loadingExperience.metrics };
    delete withoutInp.INTERACTION_TO_NEXT_PAINT;
    expect(call({ loadingExperience: { ...envelope.loadingExperience, metrics: withoutInp } })?.passesCoreWebVitals).toBeNull();
    const poorLcp = { ...envelope.loadingExperience.metrics, LARGEST_CONTENTFUL_PAINT_MS: { ...envelope.loadingExperience.metrics.LARGEST_CONTENTFUL_PAINT_MS, percentile: 4300, category: "SLOW" } };
    const field = call({ loadingExperience: { ...envelope.loadingExperience, metrics: poorLcp } });
    expect(field?.passesCoreWebVitals).toBe(false);
    expect(field?.metrics.lcp.category).toBe("poor");
  });

  it("derives the category from p75 when the API omits it and reads an unscaled CLS", () => {
    const metrics = {
      CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 0.2, distributions: [{ min: 0, max: 0.1, proportion: 0.6 }, { min: 0.1, max: 0.25, proportion: 0.3 }, { min: 0.25, proportion: 0.1 }] },
      LARGEST_CONTENTFUL_PAINT_MS: { percentile: 3000 },
      INTERACTION_TO_NEXT_PAINT: { percentile: 100 },
    };
    const field = call({ loadingExperience: { id: "https://example.test/", metrics } });
    expect(field?.metrics.cls.p75).toBe(0.2);
    expect(field?.metrics.cls.category).toBe("needs-improvement");
    expect(field?.metrics.lcp.category).toBe("needs-improvement");
    expect(field?.metrics.lcp.good).toBeNull();
    expect(field?.metrics.fcp).toEqual({ p75: null, good: null, needsImprovement: null, poor: null, category: null });
  });
});

describe("PSI provider: credentials and budget", () => {
  it("returns no_credentials without any request when the key is missing or blank", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, psiBody(mobileLhr)));
    for (const env of [{}, { PAGESPEED_API_KEY: "" }, { PAGESPEED_API_KEY: "   " }]) {
      const { ctx, reserved } = makeCtx();
      const result = await provider(m, env).run({ url: URL_UNDER_TEST, device: "mobile" }, ctx);
      expect(result).toMatchObject({ status: "unavailable", reason: "no_credentials", provider: "psi" });
      expect(reserved).toHaveLength(0);
    }
    expect(m.seen).toHaveLength(0);
  });

  it("reads the key when called, not when created", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, psiBody(mobileLhr)));
    const env: Record<string, string | undefined> = {};
    const p = createPsiProvider({ env, baseUrl: m.baseUrl });
    const { ctx } = makeCtx();
    expect((await p.run({ url: URL_UNDER_TEST, device: "mobile" }, ctx)).status).toBe("unavailable");
    env.PAGESPEED_API_KEY = KEY;
    expect((await p.run({ url: URL_UNDER_TEST, device: "mobile" }, ctx)).status).toBe("ok");
  });

  it("refuses non-http URLs without a request", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, psiBody(mobileLhr)));
    const { ctx } = makeCtx();
    for (const url of ["file:///etc/passwd", "ftp://example.test/", "javascript:alert(1)"]) {
      expect(await provider(m).run({ url, device: "mobile" }, ctx)).toMatchObject({ status: "unavailable", reason: "blocked_by_policy" });
    }
    expect(await provider(m).run({ url: "not a url", device: "mobile" }, ctx)).toMatchObject({ status: "unavailable", reason: "unsupported" });
    expect(m.seen).toHaveLength(0);
  });

  it("goes through the budget gate as a free psi call and records the outcome", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, psiBody(mobileLhr)));
    const { ctx, reserved, recorded, released } = makeCtx();
    await provider(m).run({ url: URL_UNDER_TEST, device: "mobile" }, ctx);
    expect(reserved).toEqual([{ provider: "psi", operation: "runPagespeed", capability: "psi", estimatedUsd: 0, units: undefined }]);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ provider: "psi", costUsd: 0, estimated: false, outcome: "ok" });
    expect(released()).toBe(1);
  });

  it("honours a kill switch and a spend cap with zero requests", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, psiBody(mobileLhr)));
    const kill = makeCtx({ ok: false, reason: "kill_switch", message: "PSI switched off by an admin" });
    expect(await provider(m).run({ url: URL_UNDER_TEST, device: "mobile" }, kill.ctx)).toMatchObject({ status: "unavailable", reason: "disabled", message: "PSI switched off by an admin" });
    const cap = makeCtx({ ok: false, reason: "daily_cap", message: "daily cap reached" });
    expect(await provider(m).run({ url: URL_UNDER_TEST, device: "mobile" }, cap.ctx)).toMatchObject({ status: "unavailable", reason: "budget_exceeded" });
    expect(m.seen).toHaveLength(0);
  });
});

describe("PSI provider: failures", () => {
  const run = async (m: Mock, extra: { timeoutMs?: number } = {}, signal?: AbortSignal) => {
    const { ctx } = makeCtx(undefined, signal);
    return provider(m, undefined, extra).run({ url: URL_UNDER_TEST, device: "mobile" }, ctx);
  };

  it("maps 401 and 403 to unauthorized", async () => {
    for (const status of [401, 403]) {
      const m = await mock((_req, res) => sendJson(res, status, { error: { code: status, message: "API has not been used in project 123 before or it is disabled.", status: "PERMISSION_DENIED" } }));
      expect(await run(m)).toMatchObject({ status: "unavailable", reason: "unauthorized", provider: "psi" });
    }
  });

  it("maps Google's HTTP 400 API_KEY_INVALID to unauthorized", async () => {
    const m = await mock((_req, res) => sendJson(res, 400, { error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } }));
    expect(await run(m)).toMatchObject({ status: "unavailable", reason: "unauthorized" });
  });

  it("maps 429 and quota 403 to quota_exhausted", async () => {
    const m429 = await mock((_req, res) => sendJson(res, 429, { error: { code: 429, message: "Quota exceeded for quota metric 'Queries'", status: "RESOURCE_EXHAUSTED" } }));
    expect(await run(m429)).toMatchObject({ status: "unavailable", reason: "quota_exhausted" });
    const m403 = await mock((_req, res) => sendJson(res, 403, { error: { code: 403, message: "Daily Limit Exceeded", status: "PERMISSION_DENIED" } }));
    expect(await run(m403)).toMatchObject({ status: "unavailable", reason: "quota_exhausted" });
  });

  it("maps 500 to a retryable error and 400 to a non-retryable one", async () => {
    const m500 = await mock((_req, res) => sendJson(res, 500, { error: { code: 500, message: "Lighthouse returned error: FAILED_DOCUMENT_REQUEST" } }));
    expect(await run(m500)).toMatchObject({ status: "error", retryable: true });
    const m400 = await mock((_req, res) => sendJson(res, 400, { error: { code: 400, message: "Invalid value at 'url'" } }));
    expect(await run(m400)).toMatchObject({ status: "error", retryable: false });
  });

  it("maps a hanging server to a timeout", async () => {
    const m = await mock(() => undefined); // never answers
    expect(await run(m, { timeoutMs: 120 })).toMatchObject({ status: "unavailable", reason: "timeout" });
  });

  it("maps malformed JSON on a 200 to an error", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, "<html>not json</html>"));
    const result = await run(m);
    expect(result.status).toBe("error");
    const arrayBody = await mock((_req, res) => sendJson(res, 200, "[1,2,3]"));
    expect((await run(arrayBody)).status).toBe("error");
  });

  it("reports an unreachable endpoint as a retryable error", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, {}));
    const dead = { ...m, baseUrl: "http://127.0.0.1:1/pagespeedonline/v5/runPagespeed" };
    expect(await run(dead)).toMatchObject({ status: "error", retryable: true });
  });

  it("reports cancellation without throwing", async () => {
    const m = await mock(() => undefined);
    const controller = new AbortController();
    const pending = run(m, { timeoutMs: 5_000 }, controller.signal);
    setTimeout(() => controller.abort(), 50);
    expect(await pending).toMatchObject({ status: "error", message: "Cancelled", retryable: false });
  });

  it("never puts the API key in a returned message, even when the server echoes the request", async () => {
    const echoes: Array<(req: http.IncomingMessage, res: http.ServerResponse) => void> = [
      (req, res) => sendJson(res, 500, { error: { message: `upstream failed for ${req.url}` } }),
      (req, res) => sendJson(res, 403, { error: { message: `forbidden: GET ${req.url} key=${KEY} Authorization: Bearer ${KEY}` } }),
      (req, res) => sendJson(res, 400, `bad request ${req.url}`),
      (req, res) => sendJson(res, 429, { error: { message: `quota for ${KEY}` } }),
      (req, res) => sendJson(res, 200, `<html>echo ${req.url}</html>`),
    ];
    for (const handler of echoes) {
      const m = await mock(handler);
      const result = await run(m);
      expect(result.status).not.toBe("ok");
      expect(dump(result)).not.toContain(KEY);
    }
    const dead = { baseUrl: `http://127.0.0.1:1/x?key=${KEY}`, seen: [], close: async () => undefined } as Mock;
    expect(dump(await run(dead))).not.toContain(KEY);
  });
});

describe("PSI provider: status", () => {
  it("lists only the names of missing variables and never a value", () => {
    const missing = createPsiProvider({ env: {} }).status();
    expect(missing).toMatchObject({ id: "psi", capability: "psi", configured: false, missing: ["PAGESPEED_API_KEY"], paid: false });
    const configured = createPsiProvider({ env: { PAGESPEED_API_KEY: KEY } }).status();
    expect(configured).toMatchObject({ configured: true, missing: [] });
    expect(dump(configured)).not.toContain(KEY);
  });

  it("states the cost model, the unverified docs flag and the official docs link", () => {
    const s = createPsiProvider({ env: {} }).status();
    expect(s.costModel).toContain("Free");
    expect(s.costModel).toContain("verifiedAgainstDocs: false");
    expect(s.docs).toBe("https://developers.google.com/speed/docs/insights/v5/get-started");
  });
});
