import { EvidenceBundle } from "../core/evidence";
import { EK, type SitemapEvidence } from "../core/evidence-kinds";
import { buildBusinessProfile } from "../competitors/profile";
import { platformFromSignals } from "../crawl/platform";
import { profileFor } from "../industry/profiles";
import { ALL_RULES } from "../rules";
import { scoreSite } from "../scoring/engine";
import type { SiteContext } from "../scoring/types";
import type { SiteAnalysis } from "./analyze-site";

/**
 * Re-derives everything that is a pure function of saved evidence: the platform, the business profile
 * and the score. Nothing is fetched. A stored snapshot can therefore be re-scored whenever a rule, the
 * profile builder or the platform detector improves, and the result is exactly what a fresh scan of the
 * same pages would produce.
 *
 * What it cannot do is change what was read from the pages. Extraction fixes (how a form or a lazy image
 * was understood at crawl time) only reach a snapshot when the site is crawled again.
 */

/** A saved analysis as it is written to disk: page bodies and screenshot bytes are not kept. */
export type SavedAnalysis = Omit<SiteAnalysis, "bundle" | "htmlByUrl" | "screenshots"> & Partial<Pick<SiteAnalysis, "bundle" | "htmlByUrl" | "screenshots">>;

export function rescoreAnalysis(saved: SavedAnalysis, opts: { now: string }): SiteAnalysis {
  const bundle = new EvidenceBundle(saved.evidence);
  const pages = bundle.all(EK.PAGE).map((e) => e.payload);
  const sitemap = bundle.payload(EK.SITEMAPS) as SitemapEvidence | undefined;
  const classification = bundle.payload(EK.CLASSIFICATION) ?? saved.classification;

  const home = pages.find((p) => p.pageType === "home" && p.status >= 200 && p.status < 300) ?? pages.find((p) => p.status >= 200 && p.status < 300);
  const platform = home?.tech.platform ?? platformFromSignals(pages.filter((p) => p.status >= 200 && p.status < 300)).platform;

  const site: SiteContext = {
    siteKey: saved.siteKey,
    label: saved.label,
    domain: saved.domain,
    industry: classification.industry,
    businessModel: classification.businessModel,
    ...(platform ? { platform } : {}),
  };
  const businessProfile = buildBusinessProfile({ url: saved.url, name: saved.label, pages, classification, ...(sitemap ? { sitemap } : {}) });
  const score = scoreSite({ rules: ALL_RULES, bundle, site, profile: profileFor(classification.industry), now: opts.now });

  return {
    ...saved,
    bundle,
    htmlByUrl: saved.htmlByUrl ?? new Map(),
    screenshots: saved.screenshots ?? [],
    classification,
    businessProfile,
    site,
    score,
  };
}
