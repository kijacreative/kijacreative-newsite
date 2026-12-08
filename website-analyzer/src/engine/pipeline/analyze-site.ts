import { EvidenceBundle } from "../core/evidence";
import { EK, type A11yEvidence, type Device, type Evidence, type EvidenceKind, type EvidencePayloads, type FieldPerf, type IndustryClassification, type LabPerf, type PageSignals, type ScreenshotEvidence } from "../core/evidence-kinds";
import { newId } from "../core/ids";
import type { Provenance, ProviderResult } from "../core/provenance";
import { buildBusinessProfile, type BusinessProfile } from "../competitors/profile";
import { platformFromSignals } from "../crawl/platform";
import { crawlSite, type CrawlLimits, type CrawlProgress, type CrawlResult, type EvidenceDraft } from "../crawl";
import { classifyIndustry } from "../industry/classify";
import { profileFor } from "../industry/profiles";
import type { SafeFetcher } from "../net";
import type { BrowserAuditProvider, CruxProvider, PageSpeedProvider, ProviderContext } from "../providers/types";
import { ALL_RULES } from "../rules";
import { scoreSite } from "../scoring/engine";
import type { SiteContext, SiteScore } from "../scoring/types";

/**
 * Everything we can honestly learn about one site, in one pass: crawl it, add measurements
 * from whichever providers are configured, classify the business, and score it with the
 * deterministic engine. Used for the subject and for every peer, so a comparison is always
 * like for like.
 *
 * A capability that is not configured, is switched off, runs out of budget or fails is
 * recorded in `gaps` and the evidence is simply absent. It is never replaced by a guess.
 */

export type ProviderSet = {
  psi?: PageSpeedProvider;
  crux?: CruxProvider;
  browser?: BrowserAuditProvider;
};

export type AnalysisDepth = "quick" | "competitive" | "growth";

export type Gap = {
  capability: "pagespeed" | "crux" | "lighthouse" | "accessibility" | "screenshot" | "crawl";
  provider: string;
  status: "unavailable" | "error" | "not_configured" | "skipped";
  reason?: string;
  message: string;
  device?: Device;
};

export type CapturedScreenshot = { device: Device; fullPage: boolean; bytes: Uint8Array; evidence: Omit<ScreenshotEvidence, "storageKey"> };

export type AnalyzeSiteInput = {
  siteKey: string;
  role: "subject" | "peer";
  label?: string;
  url: string;
  fetcher: SafeFetcher;
  providers?: ProviderSet;
  providerContext: ProviderContext;
  depth?: AnalysisDepth;
  crawl?: Partial<CrawlLimits>;
  onProgress?: (p: CrawlProgress) => void;
  /** A person's correction of the classification. Wins over the automatic result. */
  classification?: IndustryClassification;
  /** Called to keep screenshot bytes. Without it screenshots are measured, not kept. */
  storeScreenshot?: (shot: CapturedScreenshot) => Promise<string | null>;
};

export type SiteAnalysis = {
  siteKey: string;
  role: "subject" | "peer";
  label: string;
  url: string;
  domain: string;
  startedAt: string;
  finishedAt: string;
  crawl: { blocked: boolean; failure?: CrawlResult["failure"]; summary: CrawlResult["summary"]; pageCount: number };
  evidence: Evidence[];
  bundle: EvidenceBundle;
  classification: IndustryClassification;
  businessProfile: BusinessProfile;
  site: SiteContext;
  score: SiteScore;
  gaps: Gap[];
  screenshots: CapturedScreenshot[];
  htmlByUrl: Map<string, string>;
};

const DEVICES: Device[] = ["mobile", "desktop"];

export const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return url;
  }
};

const withId = (d: EvidenceDraft): Evidence => ({ id: newId("evidence"), kind: d.kind, siteKey: d.siteKey, ...(d.url ? { url: d.url } : {}), payload: d.payload, provenance: d.provenance }) as Evidence;

function draftFor<K extends EvidenceKind>(kind: K, siteKey: string, payload: EvidencePayloads[K], provenance: Provenance, url?: string): Evidence {
  return { id: newId("evidence"), kind, siteKey, ...(url ? { url } : {}), payload, provenance } as Evidence;
}

function gapFrom(capability: Gap["capability"], provider: string, r: Exclude<ProviderResult<unknown>, { status: "ok" }>, device?: Device): Gap {
  return r.status === "unavailable"
    ? { capability, provider: r.provider || provider, status: "unavailable", reason: r.reason, message: r.message, ...(device ? { device } : {}) }
    : { capability, provider: r.provider || provider, status: "error", message: r.message, ...(device ? { device } : {}) };
}

function notConfigured(capability: Gap["capability"], provider: string, missing: string[], device?: Device): Gap {
  return { capability, provider, status: "not_configured", message: missing.length ? `Not configured: set ${missing.join(", ")} on the server.` : "Not configured.", ...(device ? { device } : {}) };
}

export async function analyzeSite(input: AnalyzeSiteInput): Promise<SiteAnalysis> {
  const { siteKey, role, url, providerContext: ctx } = input;
  const depth = input.depth ?? "competitive";
  const providers = input.providers ?? {};
  const startedAt = ctx.now();
  const domain = hostOf(url);
  const gaps: Gap[] = [];
  const evidence: Evidence[] = [];
  const screenshots: CapturedScreenshot[] = [];

  const crawl = await crawlSite({
    fetcher: input.fetcher,
    seed: url,
    now: ctx.now,
    siteKey,
    ...(input.crawl ? { limits: input.crawl } : {}),
    ...(input.onProgress ? { onProgress: input.onProgress } : {}),
  });
  for (const d of crawl.drafts) evidence.push(withId(d));
  if (crawl.failure) {
    gaps.push({ capability: "crawl", provider: "kija-crawler", status: crawl.blocked ? "unavailable" : "error", reason: crawl.failure.reason, message: crawl.failure.message });
  }

  const home = crawl.pages.find((p) => p.pageType === "home") ?? crawl.pages[0];
  const homeUrl = home?.finalUrl ?? url;
  const origin = (() => {
    try {
      return new URL(homeUrl).origin;
    } catch {
      return url;
    }
  })();

  // Measurements are only attempted when there is a page to measure.
  if (home && !ctx.signal.aborted) {
    await collectFieldData({ providers, siteKey, origin, ctx, evidence, gaps });
    if (depth !== "quick") await collectLabData({ providers, siteKey, homeUrl, ctx, evidence, gaps, depth, screenshots, storeScreenshot: input.storeScreenshot });
  }

  const classification = input.classification ?? classifyIndustry({ pages: crawl.pages, domain });
  evidence.push(draftFor(EK.CLASSIFICATION, siteKey, classification, { mode: "live", provider: "kija-classifier", collectedAt: ctx.now(), method: `signal tally over ${crawl.pages.length} crawled pages` }));

  const label = input.label?.trim() || labelFromPages(crawl.pages, domain);
  const sitemap = evidence.find((e) => e.kind === EK.SITEMAPS)?.payload as EvidencePayloads[typeof EK.SITEMAPS] | undefined;
  const businessProfile = buildBusinessProfile({ url: homeUrl, name: label, pages: crawl.pages, classification, ...(sitemap ? { sitemap } : {}) });

  const platform = home?.tech.platform ?? platformFromSignals(crawl.pages).platform;
  const bundle = new EvidenceBundle(evidence);
  const site: SiteContext = {
    siteKey,
    label,
    domain,
    industry: classification.industry,
    businessModel: classification.businessModel,
    ...(platform ? { platform } : {}),
  };
  const score = scoreSite({ rules: ALL_RULES, bundle, site, profile: profileFor(classification.industry), now: ctx.now() });

  return {
    siteKey,
    role,
    label,
    url: homeUrl,
    domain,
    startedAt,
    finishedAt: ctx.now(),
    crawl: { blocked: crawl.blocked, ...(crawl.failure ? { failure: crawl.failure } : {}), summary: crawl.summary, pageCount: crawl.pages.length },
    evidence,
    bundle,
    classification,
    businessProfile,
    site,
    score,
    gaps,
    screenshots,
    htmlByUrl: crawl.htmlByUrl,
  };
}

/** A readable name: the site's own brand name from structured data when present, else the page title stem, else the domain. */
function labelFromPages(pages: PageSignals[], domain: string): string {
  const home = pages.find((p) => p.pageType === "home") ?? pages[0];
  const t = home?.title?.trim();
  if (t) {
    const stem = t.split(/\s[|:\p{Pd}]\s/u)[0]?.trim();
    if (stem && stem.length >= 2 && stem.length <= 40) return stem;
  }
  return domain;
}

/* ---------------------------------- providers ---------------------------------- */

type CollectBase = { providers: ProviderSet; siteKey: string; ctx: ProviderContext; evidence: Evidence[]; gaps: Gap[] };

async function collectFieldData(a: CollectBase & { origin: string }): Promise<void> {
  const { providers, siteKey, ctx, evidence, gaps, origin } = a;
  if (!providers.crux) {
    gaps.push({ capability: "crux", provider: "google-crux", status: "not_configured", message: "No CrUX provider is wired." });
    return;
  }
  const st = providers.crux.status();
  if (!st.configured) {
    gaps.push(notConfigured("crux", st.id, st.missing));
    return;
  }
  for (const device of DEVICES) {
    if (ctx.signal.aborted) return;
    const r = await providers.crux.query({ target: origin, scope: "origin", device }, ctx);
    if (r.status === "ok") evidence.push(draftFor(EK.FIELD_PERF, siteKey, r.data, r.provenance, origin));
    else gaps.push(gapFrom("crux", st.id, r, device));
  }
}

async function collectLabData(a: CollectBase & { homeUrl: string; depth: AnalysisDepth; screenshots: CapturedScreenshot[]; storeScreenshot: AnalyzeSiteInput["storeScreenshot"] }): Promise<void> {
  const { providers, siteKey, ctx, evidence, gaps, homeUrl, depth } = a;

  // PageSpeed Insights: Google's own Lighthouse run, plus field data for this URL when it has any.
  if (providers.psi) {
    const st = providers.psi.status();
    if (!st.configured) gaps.push(notConfigured("pagespeed", st.id, st.missing));
    else {
      for (const device of DEVICES) {
        if (ctx.signal.aborted) return;
        const r = await providers.psi.run({ url: homeUrl, device }, ctx);
        if (r.status === "ok") {
          evidence.push(draftFor(EK.LAB_PERF, siteKey, r.data.lab as LabPerf, r.provenance, homeUrl));
          const field = r.data.field as FieldPerf | undefined;
          const haveField = evidence.some((e) => e.kind === EK.FIELD_PERF && (e.payload as FieldPerf).scope === field?.scope && (e.payload as FieldPerf).formFactor === field?.formFactor);
          if (field && !haveField) evidence.push(draftFor(EK.FIELD_PERF, siteKey, field, r.provenance, homeUrl));
        } else gaps.push(gapFrom("pagespeed", st.id, r, device));
      }
    }
  } else gaps.push({ capability: "pagespeed", provider: "google-psi", status: "not_configured", message: "No PageSpeed provider is wired." });

  // Local browser: Lighthouse only if PageSpeed did not already give lab data for the device, then accessibility and screenshots.
  if (!providers.browser) {
    gaps.push({ capability: "lighthouse", provider: "browser-audit", status: "not_configured", message: "No local browser audit is available in this environment." });
    return;
  }
  const bst = providers.browser.status();
  if (!bst.configured) {
    gaps.push(notConfigured("lighthouse", bst.id, bst.missing));
    return;
  }
  for (const device of DEVICES) {
    if (ctx.signal.aborted) return;
    const haveLab = evidence.some((e) => e.kind === EK.LAB_PERF && (e.payload as LabPerf).device === device);
    if (!haveLab) {
      const r = await providers.browser.lighthouse({ url: homeUrl, device, runs: depth === "growth" ? 3 : 1 }, ctx);
      if (r.status === "ok") evidence.push(draftFor(EK.LAB_PERF, siteKey, r.data, r.provenance, homeUrl));
      else gaps.push(gapFrom("lighthouse", bst.id, r, device));
    }
    const ax = await providers.browser.accessibility({ url: homeUrl, device }, ctx);
    if (ax.status === "ok") evidence.push(draftFor(EK.A11Y, siteKey, ax.data as A11yEvidence, ax.provenance, homeUrl));
    else gaps.push(gapFrom("accessibility", bst.id, ax, device));

    const shot = await providers.browser.screenshot({ url: homeUrl, device, fullPage: false }, ctx);
    if (shot.status === "ok") {
      const captured: CapturedScreenshot = { device, fullPage: false, bytes: shot.data.bytes, evidence: shot.data.evidence };
      a.screenshots.push(captured);
      const key = a.storeScreenshot ? await a.storeScreenshot(captured) : null;
      if (key) evidence.push(draftFor(EK.SCREENSHOT, siteKey, { ...shot.data.evidence, storageKey: key }, shot.provenance, homeUrl));
    } else gaps.push(gapFrom("screenshot", bst.id, shot, device));
  }
}
