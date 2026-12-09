/**
 * Public API of the network safety layer. Everything that fetches a
 * customer-supplied or crawled URL goes through createSafeFetcher.
 *
 * The test-only address allowance lives in safe-fetch.ts and is deliberately
 * not reachable from here: the createSafeFetcher exported below refuses any
 * option it does not know.
 */
import { createSafeFetcher as createSafeFetcherWithTestHooks, type SafeFetcherOptions, type SafeFetcherWithRobots } from "./safe-fetch";

export { createUrlGuard, redactUrl } from "./guard";
export type { ResolveFn, ResolvedAddress, UrlGuardOptions } from "./guard";
export { canonicalizeIp, isBlockedIp } from "./ip";
export type { IpVerdict } from "./ip";
export { AI_CRAWLER_AGENTS, crawlDelayFor, describeRobots, isAllowed, parseRobots, robotsFacts, ROBOTS_MAX_BYTES, ROBOTS_PRODUCT_TOKEN } from "./robots";
export type { ParsedRobots, RobotsGroup, RobotsRule } from "./robots";
export { detectBotChallenge } from "./bot-detect";
export type { BotChallengeInput, BotChallengeResult, BotVendor } from "./bot-detect";
export { createConcurrencyLimiter, createHostRateLimiter } from "./rate-limit";
export type { Clock, ConcurrencyLimiter, HostRateLimiter, Sleep } from "./rate-limit";
export type { RobotsReport, SafeFetcherOptions, SafeFetcherWithRobots } from "./safe-fetch";

export { DEFAULT_POLICY } from "./types";
export type {
  FetchFailure,
  FetchFailureReason,
  FetchPolicy,
  FetchSuccess,
  RedirectHop,
  SafeFetcher,
  SafeFetchResult,
  UrlGuard,
  UrlVerdict,
} from "./types";

const PUBLIC_OPTION_KEYS: readonly string[] = ["resolve", "now", "sleep", "defaultPolicy", "maxConcurrency"];

export function createSafeFetcher(options: SafeFetcherOptions = {}): SafeFetcherWithRobots {
  // Only the documented options pass through. Anything else, including hooks that exist only
  // for tests inside safe-fetch.ts, is refused here rather than silently honoured.
  for (const key of Object.keys(options)) {
    if (!PUBLIC_OPTION_KEYS.includes(key)) throw new Error(`createSafeFetcher: unsupported option "${key}"`);
  }
  return createSafeFetcherWithTestHooks({
    resolve: options.resolve,
    now: options.now,
    sleep: options.sleep,
    defaultPolicy: options.defaultPolicy,
    maxConcurrency: options.maxConcurrency,
  });
}
