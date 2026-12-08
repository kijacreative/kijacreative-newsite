/** Public API of the crawler and page extraction layer. */
export { extractPage, type ExtractContext } from "./extract";
export { classifyPageType, predictPageTypeFromUrl, matchUrlPattern, hostKey, sameHost, registrableDomain, normalizeCrawlUrl, parseHttpUrl, type PageTypeInput, type UrlMatch } from "./page-type";
export { detectPlatform, platformFromSignals, HOSTED_STOREFRONT_PLATFORMS, platformLabel, type PlatformGuess } from "./platform";
export { sanitizeText, screenInjection, quoteUntrusted, escapeHtml, type InjectionScreen } from "./sanitize";
export { readSitemaps, readRobots, parseRobots, analyseRobots, buildRobotsEvidence, parseSitemapXml, resolveNow, safeFetch, type Now, type ReadSitemapsOptions, type RobotsReading } from "./sitemap";
export { checkLinks, type CheckLinksOptions, type LinkToCheck } from "./link-check";
export {
  crawlSite,
  looksLikeBotChallenge,
  CRAWLER_PROVIDER,
  DEFAULT_LIMITS,
  type CrawlFailure,
  type CrawlLimits,
  type CrawlOptions,
  type CrawlProgress,
  type CrawlResult,
  type EvidenceDraft,
  type EvidenceDraftOf,
} from "./crawler";
