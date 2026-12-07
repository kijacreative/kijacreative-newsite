import type { Device, FieldMetric, FieldPerf } from "../core/evidence-kinds";
import { failed, ok, unavailable, type ProviderResult } from "../core/provenance";
import { withBudget } from "./budget-helpers";
import { classifyHttpFailure, networkFailure, providerFetch, redactSecrets } from "./http";
import type { CruxProvider, ProviderContext, ProviderStatus } from "./types";

/**
 * Chrome UX Report API (real-user field data).
 * https://developer.chrome.com/docs/crux/api
 *
 * This module also holds the small helpers the other Google providers share
 * (field metric mapping, the Core Web Vitals verdict, Google error classification).
 */

export type GoogleProviderOptions = {
  env?: Record<string, string | undefined>;
  /** Overrides the endpoint, for tests that run a local mock server. */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

export const CRUX_ENDPOINT = "https://chromeuxreport.googleapis.com/v1/records:queryRecord";
export const CRUX_DOCS = "https://developer.chrome.com/docs/crux/api";
export const CRUX_NO_DATA_MESSAGE = "No field data is available for this site. This is normal for sites without enough Chrome traffic.";

/** Recorded in every Google provider's costModel so nobody mistakes a from-memory integration for a verified one. */
export const UNVERIFIED_NOTE = "verifiedAgainstDocs: false (endpoint, parameters and response shape follow the published schema as known when this was written; the official docs could not be reached from the build sandbox, so confirm against them before relying on edge cases).";

const PROVIDER = "crux";
const CRUX_METRICS = ["largest_contentful_paint", "interaction_to_next_paint", "cumulative_layout_shift", "first_contentful_paint", "experimental_time_to_first_byte"];

/* ------------------------------ shared helpers ------------------------------ */

type Rec = Record<string, unknown>;
export const asRec = (v: unknown): Rec | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
export const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Google returns some numbers as strings ("0.05"). Accepts either. */
export function toNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function readKey(env: Record<string, string | undefined>, ...names: string[]): string | null {
  for (const name of names) {
    const v = env[name]?.trim();
    if (v) return v;
  }
  return null;
}

export type FieldMetricKey = "lcp" | "inp" | "cls" | "fcp" | "ttfb";

/** Google's published thresholds: p75 at or below `good` is good, at or below `poor` needs improvement, above is poor. */
export const FIELD_THRESHOLDS: Record<FieldMetricKey, { good: number; poor: number }> = {
  lcp: { good: 2500, poor: 4000 },
  inp: { good: 200, poor: 500 },
  cls: { good: 0.1, poor: 0.25 },
  fcp: { good: 1800, poor: 3000 },
  ttfb: { good: 800, poor: 1800 },
};

export const emptyFieldMetric = (): FieldMetric => ({ p75: null, good: null, needsImprovement: null, poor: null, category: null });

export function categoryFromP75(key: FieldMetricKey, p75: number | null): FieldMetric["category"] {
  if (p75 === null) return null;
  const t = FIELD_THRESHOLDS[key];
  return p75 <= t.good ? "good" : p75 <= t.poor ? "needs-improvement" : "poor";
}

/** True only when LCP, INP and CLS p75 all exist and all are good. Otherwise null: a missing metric is not a pass. */
export function passesCoreWebVitals(metrics: FieldPerf["metrics"]): boolean | null {
  const { lcp, inp, cls } = metrics;
  if (lcp.p75 === null || inp.p75 === null || cls.p75 === null) return null;
  return lcp.p75 <= FIELD_THRESHOLDS.lcp.good && inp.p75 <= FIELD_THRESHOLDS.inp.good && cls.p75 <= FIELD_THRESHOLDS.cls.good;
}

/** Common failure path for Google JSON APIs. Never returns data and never includes the key. */
export type GoogleCall = { ok: true; json: Rec } | { ok: false; result: ProviderResult<never> };

export async function googleJsonCall(args: {
  provider: string;
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  key: string;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Returned for HTTP 404 instead of the generic "not found" error. */
  onNotFound?: ProviderResult<never>;
}): Promise<GoogleCall> {
  const secrets = [args.key];
  let res;
  try {
    res = await providerFetch({ url: args.url, method: args.method, headers: args.headers, body: args.body, timeoutMs: args.timeoutMs, signal: args.signal, secrets, fetchImpl: args.fetchImpl });
  } catch (e) {
    return { ok: false, result: networkFailure(args.provider, e, secrets) };
  }
  if (res.ok) {
    const json = asRec(res.json);
    if (!json) return { ok: false, result: failed(args.provider, `${args.provider} returned a response that is not valid JSON`, true) };
    return { ok: true, json };
  }
  if (res.status === 404 && args.onNotFound) return { ok: false, result: args.onNotFound };
  // Google answers an invalid key with HTTP 400 (API_KEY_INVALID), not 401.
  if (res.status === 400 && /API_KEY_INVALID|API key not valid|API key expired/i.test(res.text)) {
    return { ok: false, result: unavailable(args.provider, "unauthorized", `${args.provider} rejected the API key as invalid or expired (HTTP 400).`) };
  }
  return { ok: false, result: classifyHttpFailure(args.provider, res, secrets) };
}

/** A thrown error inside a provider body becomes a redacted error result, never an exception. */
export function guarded<T>(provider: string, secrets: string[], run: () => Promise<ProviderResult<T>>): Promise<ProviderResult<T>> {
  return run().catch((e) => failed(provider, redactSecrets((e as Error).message ?? "Unexpected error", secrets), false));
}

/* ------------------------------ CrUX mapping ------------------------------ */

function densityOf(bin: unknown): number | null {
  return toNumber(asRec(bin)?.density);
}

function mapCruxMetric(key: FieldMetricKey, raw: unknown): FieldMetric {
  const m = asRec(raw);
  if (!m) return emptyFieldMetric();
  const p75 = toNumber(asRec(m.percentiles)?.p75);
  const hist = asArr(m.histogram);
  const [good, ni, poor] = hist.length === 3 ? hist.map(densityOf) : [null, null, null];
  return { p75, good, needsImprovement: ni, poor, category: categoryFromP75(key, p75) };
}

const pad = (n: number) => String(n).padStart(2, "0");
function dateOf(v: unknown): string | null {
  const d = asRec(v);
  const y = toNumber(d?.year);
  const m = toNumber(d?.month);
  const day = toNumber(d?.day);
  if (y === null || m === null || day === null) return null;
  return `${y}-${pad(m)}-${pad(day)}`;
}

export function mapCruxRecord(json: unknown, args: { target: string; scope: "url" | "origin"; formFactor: FieldPerf["formFactor"] }): FieldPerf | null {
  const record = asRec(asRec(json)?.record);
  const metrics = asRec(record?.metrics);
  const period = asRec(record?.collectionPeriod);
  const firstDate = dateOf(period?.firstDate);
  const lastDate = dateOf(period?.lastDate);
  if (!record || !metrics || !firstDate || !lastDate) return null;
  const mapped = {
    lcp: mapCruxMetric("lcp", metrics.largest_contentful_paint),
    inp: mapCruxMetric("inp", metrics.interaction_to_next_paint),
    cls: mapCruxMetric("cls", metrics.cumulative_layout_shift),
    fcp: mapCruxMetric("fcp", metrics.first_contentful_paint),
    ttfb: mapCruxMetric("ttfb", metrics.experimental_time_to_first_byte ?? metrics.time_to_first_byte),
  };
  return { scope: args.scope, target: args.target, formFactor: args.formFactor, period: { firstDate, lastDate }, metrics: mapped, passesCoreWebVitals: passesCoreWebVitals(mapped) };
}

/* ------------------------------ provider ------------------------------ */

const FORM_FACTOR: Record<Device | "all", { request?: "PHONE" | "DESKTOP"; field: FieldPerf["formFactor"] }> = {
  mobile: { request: "PHONE", field: "PHONE" },
  desktop: { request: "DESKTOP", field: "DESKTOP" },
  all: { field: "ALL" },
};

function parseHttpUrl(value: string): URL | null {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}

export function createCruxProvider(opts: GoogleProviderOptions = {}): CruxProvider {
  const env = () => opts.env ?? process.env;

  return {
    status(): ProviderStatus {
      const e = env();
      const missing = readKey(e, "CRUX_API_KEY", "PAGESPEED_API_KEY") ? [] : ["CRUX_API_KEY", "PAGESPEED_API_KEY"];
      return {
        id: PROVIDER,
        label: "Chrome UX Report API",
        capability: "crux",
        configured: missing.length === 0,
        missing,
        paid: false,
        costModel: `Free within Google's default API quota. One request per site and device. Needs CRUX_API_KEY, or PAGESPEED_API_KEY when the same Google Cloud key has both APIs enabled. ${UNVERIFIED_NOTE}`,
        docs: CRUX_DOCS,
      };
    },

    async query({ target, scope, device }, ctx: ProviderContext) {
      const key = readKey(env(), "CRUX_API_KEY", "PAGESPEED_API_KEY");
      if (!key) return unavailable(PROVIDER, "no_credentials", "CRUX_API_KEY (or PAGESPEED_API_KEY) is not set, so Chrome UX Report data was not requested.");
      const parsed = parseHttpUrl(target);
      if (!parsed) return unavailable(PROVIDER, "unsupported", "The target is not a valid http or https URL.");

      const ff = FORM_FACTOR[device];
      const requestTarget = scope === "origin" ? parsed.origin : target;
      const body: Record<string, unknown> = { [scope === "origin" ? "origin" : "url"]: requestTarget, metrics: CRUX_METRICS };
      if (ff.request) body.formFactor = ff.request;
      const url = new URL(opts.baseUrl ?? CRUX_ENDPOINT);
      url.searchParams.set("key", key);

      // CrUX is grouped under the "psi" kill switch: both are Google performance data.
      return withBudget(ctx, { provider: PROVIDER, operation: "queryRecord", capability: "psi", estimatedUsd: 0 }, () =>
        guarded(PROVIDER, [key], async () => {
          const call = await googleJsonCall({
            provider: PROVIDER,
            url: url.toString(),
            method: "POST",
            body,
            key,
            signal: ctx.signal,
            fetchImpl: opts.fetchImpl,
            timeoutMs: opts.timeoutMs ?? 20_000,
            onNotFound: unavailable(PROVIDER, "no_data", CRUX_NO_DATA_MESSAGE),
          });
          if (!call.ok) return call.result;
          const field = mapCruxRecord(call.json, { target: requestTarget, scope, formFactor: ff.field });
          if (!field) return failed(PROVIDER, "Chrome UX Report returned a record without metrics or a collection period.", false);
          return ok(field, {
            mode: "live",
            provider: PROVIDER,
            providerVersion: "v1",
            collectedAt: ctx.now(),
            sourceUrl: requestTarget,
            ...(device === "all" ? {} : { device }),
            method: `CrUX API v1 records:queryRecord, ${scope}-level, form factor ${ff.field}, rolling 28-day collection period`,
          });
        }).then((result) => ({ result, costUsd: 0, estimated: false })),
      );
    },
  };
}
