/**
 * The ONLY way engine code reaches the network for a customer-supplied or
 * crawled URL. Crawler, link checker, sitemap reader and robots reader all take a
 * SafeFetcher. Nothing in src/engine may call fetch() on such a URL directly
 * (a boundary test enforces this).
 */

export type FetchFailureReason =
  | "blocked_by_policy" //   SSRF rule: private/loopback/link-local/metadata address, bad scheme, bad port, userinfo
  | "blocked_by_robots" //   robots.txt disallows this path for our bot
  | "blocked_by_site" //     the site refused us (403/429/bot challenge). We never bypass this
  | "dns_error"
  | "timeout"
  | "too_large"
  | "bad_content_type"
  | "too_many_redirects"
  | "network_error";

export type FetchPolicy = {
  /** Hard cap on bytes read from the body. Reading stops there and `truncated` is set. */
  maxBytes: number;
  timeoutMs: number;
  /** Redirects are followed manually; every hop is re-validated against the full policy. */
  maxRedirects: number;
  userAgent: string;
  /** Body is only read when content-type matches. HEAD requests ignore this. */
  acceptContentTypes: RegExp[];
  respectRobots: boolean;
  /** Minimum gap between requests to the same host. */
  minDelayMs: number;
  /** Defaults to [80, 443]. */
  allowedPorts: number[];
  method: "GET" | "HEAD";
  headers?: Record<string, string>;
};

export const DEFAULT_POLICY: FetchPolicy = {
  maxBytes: 2_000_000,
  timeoutMs: 15_000,
  maxRedirects: 5,
  userAgent: "KijaGrowthIntelligenceBot/1.0 (+https://analyze.kijacreative.com/bot)",
  acceptContentTypes: [/^text\/html/i, /^application\/xhtml\+xml/i, /^application\/xml/i, /^text\/xml/i, /^text\/plain/i, /^application\/json/i],
  respectRobots: true,
  minDelayMs: 750,
  allowedPorts: [80, 443],
  method: "GET",
};

export type RedirectHop = { url: string; status: number };

export type FetchSuccess = {
  ok: true;
  url: string;
  finalUrl: string;
  status: number;
  headers: Record<string, string>; // lower-cased names
  body: string;
  bytes: number;
  truncated: boolean;
  redirects: RedirectHop[];
  ttfbMs: number;
  totalMs: number;
  /** The IP the connection was pinned to after validation. */
  remoteIp: string;
};

export type FetchFailure = {
  ok: false;
  reason: FetchFailureReason;
  message: string;
  url: string;
  /** Present when the server answered (for example 403 with a bot challenge). */
  status?: number;
  headers?: Record<string, string>;
  redirects: RedirectHop[];
};

export type SafeFetchResult = FetchSuccess | FetchFailure;

export interface SafeFetcher {
  fetch(url: string, policy?: Partial<FetchPolicy>): Promise<SafeFetchResult>;
}

/** Result of validating a URL and the addresses it resolves to, before any connection. */
export type UrlVerdict = { ok: true; url: URL; addresses: string[] } | { ok: false; reason: "blocked_by_policy" | "dns_error"; message: string };

export interface UrlGuard {
  check(url: string, opts?: { allowedPorts?: number[] }): Promise<UrlVerdict>;
}
