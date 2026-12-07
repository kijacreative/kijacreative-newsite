import type { Device, FieldMetric, FieldPerf, LabPerf } from "../core/evidence-kinds";
import { failed, ok, unavailable, type ProviderResult } from "../core/provenance";
import { withBudget } from "./budget-helpers";
import {
  asArr,
  asRec,
  categoryFromP75,
  emptyFieldMetric,
  googleJsonCall,
  guarded,
  passesCoreWebVitals,
  readKey,
  toNumber,
  UNVERIFIED_NOTE,
  type FieldMetricKey,
  type GoogleProviderOptions,
} from "./google-crux";
import { mapLighthouseResult } from "./lighthouse-map";
import type { PageSpeedProvider, ProviderContext, ProviderStatus } from "./types";

/**
 * PageSpeed Insights API v5: one call returns a Lighthouse lab run AND the Chrome UX
 * Report field data for the URL (and its origin). We map both.
 * https://developers.google.com/speed/docs/insights/v5/get-started
 */

export const PSI_ENDPOINT = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed";
export const PSI_DOCS = "https://developers.google.com/speed/docs/insights/v5/get-started";
const PROVIDER = "psi";
const CATEGORIES = ["performance", "accessibility", "best-practices", "seo"];

const PSI_METRIC_IDS: Record<FieldMetricKey, string> = {
  lcp: "LARGEST_CONTENTFUL_PAINT_MS",
  inp: "INTERACTION_TO_NEXT_PAINT",
  cls: "CUMULATIVE_LAYOUT_SHIFT_SCORE",
  fcp: "FIRST_CONTENTFUL_PAINT_MS",
  ttfb: "EXPERIMENTAL_TIME_TO_FIRST_BYTE",
};

const CATEGORY_FROM_PSI: Record<string, FieldMetric["category"]> = { FAST: "good", AVERAGE: "needs-improvement", SLOW: "poor" };

function mapPsiMetric(key: FieldMetricKey, raw: unknown): FieldMetric {
  const m = asRec(raw);
  if (!m) return emptyFieldMetric();
  const dist = asArr(m.distributions).map(asRec);
  const [good, ni, poor] = dist.length === 3 ? dist.map((d) => toNumber(d?.proportion)) : [null, null, null];
  let p75 = toNumber(m.percentile);
  if (key === "cls" && p75 !== null) {
    // PSI reports CLS multiplied by 100 (an integer, with bucket bounds 10 and 25). Undo that, but only
    // when the bucket bounds or the integer value say it is scaled, so a future unscaled response still reads right.
    const firstMax = toNumber(dist[0]?.max);
    const scaled = firstMax !== null ? firstMax >= 1 : Number.isInteger(p75);
    if (scaled) p75 = Math.round(p75) / 100;
  }
  const fromApi = typeof m.category === "string" ? CATEGORY_FROM_PSI[m.category] : undefined;
  return { p75, good, needsImprovement: ni, poor, category: fromApi ?? categoryFromP75(key, p75) };
}

function hasMetrics(exp: Record<string, unknown> | null): exp is Record<string, unknown> {
  const metrics = asRec(exp?.metrics);
  return !!metrics && Object.keys(metrics).length > 0;
}

function originOf(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    return value;
  }
}

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Picks URL-level field data when it exists, otherwise origin-level. PSI's own origin_fallback
 * flag on loadingExperience means that block is already origin data, so it is labelled as such.
 */
export function mapPsiField(json: unknown, device: Device, nowIso: string): FieldPerf | undefined {
  const root = asRec(json);
  const loading = asRec(root?.loadingExperience);
  const origin = asRec(root?.originLoadingExperience);
  const candidates: Array<{ exp: Record<string, unknown> | null; scope: "url" | "origin" }> = [
    { exp: loading, scope: loading?.origin_fallback === true ? "origin" : "url" },
    { exp: origin, scope: "origin" },
  ];
  const picked = candidates.find((c) => hasMetrics(c.exp));
  if (!picked || !picked.exp) return undefined;
  const metrics = asRec(picked.exp.metrics) ?? {};
  const mapped = {
    lcp: mapPsiMetric("lcp", metrics[PSI_METRIC_IDS.lcp]),
    inp: mapPsiMetric("inp", metrics[PSI_METRIC_IDS.inp]),
    cls: mapPsiMetric("cls", metrics[PSI_METRIC_IDS.cls]),
    fcp: mapPsiMetric("fcp", metrics[PSI_METRIC_IDS.fcp]),
    ttfb: mapPsiMetric("ttfb", metrics[PSI_METRIC_IDS.ttfb]),
  };
  const id = typeof picked.exp.id === "string" ? picked.exp.id : "";
  const lastDate = new Date(nowIso);
  const firstDate = new Date(lastDate.getTime() - 27 * 86_400_000);
  return {
    scope: picked.scope,
    target: picked.scope === "origin" ? originOf(id) : id,
    formFactor: device === "mobile" ? "PHONE" : "DESKTOP",
    // PSI does not return the collection dates; it documents a trailing 28-day window, so the period is derived from the analysis date.
    period: { firstDate: isoDate(firstDate), lastDate: isoDate(lastDate) },
    metrics: mapped,
    passesCoreWebVitals: passesCoreWebVitals(mapped),
  };
}

export function createPsiProvider(opts: GoogleProviderOptions = {}): PageSpeedProvider {
  const env = () => opts.env ?? process.env;

  return {
    status(): ProviderStatus {
      const missing = readKey(env(), "PAGESPEED_API_KEY") ? [] : ["PAGESPEED_API_KEY"];
      return {
        id: PROVIDER,
        label: "Google PageSpeed Insights API v5",
        capability: "psi",
        configured: missing.length === 0,
        missing,
        paid: false,
        costModel: `Free within Google's default API quota; an API key is required because unkeyed calls share a very small quota. One call returns lab (Lighthouse) and field data. ${UNVERIFIED_NOTE}`,
        docs: PSI_DOCS,
      };
    },

    async run({ url, device }, ctx: ProviderContext): Promise<ProviderResult<{ lab: LabPerf; field?: FieldPerf }>> {
      const key = readKey(env(), "PAGESPEED_API_KEY");
      if (!key) return unavailable(PROVIDER, "no_credentials", "PAGESPEED_API_KEY is not set, so PageSpeed Insights was not called. Unkeyed calls share a tiny quota and are not used.");
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return unavailable(PROVIDER, "unsupported", "The URL is not valid.");
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return unavailable(PROVIDER, "blocked_by_policy", "Only http and https URLs can be analysed.");

      const endpoint = new URL(opts.baseUrl ?? PSI_ENDPOINT);
      endpoint.searchParams.set("url", url);
      endpoint.searchParams.set("strategy", device);
      for (const c of CATEGORIES) endpoint.searchParams.append("category", c);
      endpoint.searchParams.set("key", key);

      return withBudget(ctx, { provider: PROVIDER, operation: "runPagespeed", capability: "psi", estimatedUsd: 0 }, () =>
        guarded(PROVIDER, [key], async () => {
          const call = await googleJsonCall({ provider: PROVIDER, url: endpoint.toString(), method: "GET", key, signal: ctx.signal, fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs ?? 120_000 });
          if (!call.ok) return call.result;
          const lhr = asRec(call.json.lighthouseResult);
          if (!lhr) return failed(PROVIDER, "PageSpeed Insights returned no lighthouseResult.", false);
          const runtimeError = asRec(lhr.runtimeError);
          if (runtimeError) return failed(PROVIDER, `Lighthouse could not analyse the page (${String(runtimeError.code ?? "unknown error")}).`, false);

          const lab = mapLighthouseResult(lhr, { device, runs: 1, url, source: "psi" });
          // Mobile and desktop results must never be mixed: refuse a result that ran in the other form factor.
          if (lab.conditions.formFactor !== device) return failed(PROVIDER, `PageSpeed Insights returned a ${lab.conditions.formFactor} result for a ${device} request.`, false);
          const collectedAt = ctx.now();
          const field = mapPsiField(call.json, device, collectedAt);
          return ok(
            { lab, ...(field ? { field } : {}) },
            {
              mode: "live",
              provider: PROVIDER,
              providerVersion: `v5 (lighthouse ${lab.lighthouseVersion})`,
              collectedAt,
              sourceUrl: url,
              device,
              method: `PageSpeed Insights API v5, strategy ${device}, ${lab.conditions.throttling}`,
              ...(field ? { note: "Field data period is derived: PageSpeed Insights reports a trailing 28-day window without exact dates." } : {}),
            },
          );
        }).then((result) => ({ result, costUsd: 0, estimated: false })),
      );
    },
  };
}
